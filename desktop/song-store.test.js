import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { NAVIDROME_SOURCE } from './catalog-ingest.js'
import { CatalogStore } from './catalog-store.js'
import { MAX_SONG_WINDOW } from './song-store.js'

// The editor's list of songs and the edits made from it.

const T1 = 1000, T2 = 2000, T3 = 3000
const SIZE = 4096
const ALL_FIELDS = { genre: 'Dub', year: 1999, bpm: 120, composer: 'Ines Corvo', comment: 'x' }
const FOLDER = { id: 'folder-a', kind: 'local-folder', label: 'Music', evidenceClass: 'deterministic', licence: 'user', policy: { analysisAllowed: true, network: 'none' } }
const song = (file, album, track, tags = {}) => ({
  path: file, contentHash: `hash-${file.replace(/[^a-z0-9]/gi, '-')}`, size: SIZE, track, disc: 1, providerTrackId: `nd-${file}`, providerAlbumId: `nd-${album}`,
  tags: { title: `Song ${track}`, artist: 'Ines Corvo', album, albumArtist: 'Ines Corvo', artwork: true, ...tags },
})
const open = t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'kept-songs-')), store = new CatalogStore(path.join(directory, 'library.sqlite'))
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }) })
  store.registerSource(FOLDER)
  store.registerSource(NAVIDROME_SOURCE)
  const scan = (files, observedAt = T1, rootAvailable = true) => store.ingestScan({ sourceId: FOLDER.id, providerSourceId: NAVIDROME_SOURCE.id, observedAt, rootAvailable, complete: rootAvailable, files })
  const list = (query = {}, keep) => store.call('openSongs', { query, keep })
  const rows = (query = {}) => { const { listId } = list(query); return store.call('songWindow', { listId, offset: 0, limit: MAX_SONG_WINDOW }).rows }
  let batches = 0
  // Edits the named files, as the editor does, to the end.
  const edit = (files, request, now = T2) => {
    const { listId } = list(), at = rows().flatMap((row, position) => (files.includes(row.filename) ? [[position, position]] : []))
    const batch = `edit-${++batches}`
    let outcome = store.call('editSongs', { listId, ranges: at, batch, now, action: 'edit', ...request })
    while (outcome.status === 'running') outcome = store.call('continueSongEdit', { batch })
    return outcome
  }
  const shown = name => Object.fromEntries(rows().map(row => [row.filename, row.values[name]]))
  return { store, scan, list, rows, edit, shown }
}
const undo = (store, batch) => { for (let step = { remaining: true }, before; step.remaining; before = step.before) step = store.undoBatch({ batch, undoneAt: T3, before }) }

test('lists songs with what is missing, and each number is the number of songs its filter lists', t => {
  const { scan, list, rows } = open(t)
  scan([song('A/1.flac', 'Held Notes', 1, ALL_FIELDS), song('A/2.flac', 'Held Notes', 2), song('B/03 Track.flac', 'Reels', 3, { title: 'Track 03', artwork: false })])
  const { counts, total } = list()
  assert.deepEqual([total, counts.songs, counts.missing.cover, counts.missing.title, counts.missing.genre, counts.missingGroups.basic, counts.edits], [3, 3, 1, 1, 1, 1, { suggested: 0, confirmed: 0, unedited: 3 }])
  // The second song has no genre of its own and shows its album's.
  assert.deepEqual(rows({ missing: ['genre'] }).map(row => row.filename), ['03 Track.flac'])
  assert.equal(rows()[1].values.genre, 'Dub')
  for (const name of Object.keys(counts.missing)) assert.equal(list({ missing: [name] }).total, counts.missing[name], name)
  for (const kind of Object.keys(counts.edits)) assert.equal(list({ edits: [kind] }).total, counts.edits[kind], kind)
  assert.deepEqual(rows({ text: 'held  SONG 2' }).map(row => row.filename), ['2.flac'])
  assert.equal(list({ text: 'reels' }).counts.missing.genre, 1)
  assert.deepEqual(rows({ sort: 'track', descending: true }).map(row => row.values.track), [3, 2, 1])
})

test('a list keeps its order and its songs while they change, and a new one finds the selection again', t => {
  const { store, scan, list } = open(t)
  const files = [song('A/1.flac', 'Held Notes', 1), song('A/2.flac', 'Held Notes', 2), song('B/1.flac', 'Reels', 1)]
  scan(files)
  const first = list({ missing: ['genre'] })
  store.call('editSongs', { listId: first.listId, ranges: [[0, 0]], batch: 'b', now: T2, action: 'edit', values: { genre: 'Dub' } })
  const { rows } = store.call('songWindow', { listId: first.listId, offset: 0, limit: 10 })
  assert.deepEqual(rows.map(row => [row.filename, row.values.genre]), [['1.flac', 'Dub'], ['2.flac', undefined], ['1.flac', undefined]])
  assert.equal(store.call('songCounts', { query: { missing: ['genre'] } }).total, 2)
  assert.deepEqual(list({ sort: 'path', descending: true }, { listId: first.listId, ranges: [[0, 1]] }).ranges, [[1, 2]])
  // A drive that leaves: its songs stay listed, not available, and no edit reaches them.
  scan([], T3, false)
  assert.deepEqual(store.call('songWindow', { listId: first.listId, offset: 0, limit: 10 }).rows.map(row => row.available), [false, false, false])
  assert.deepEqual([store.call('songSelection', { listId: first.listId, ranges: [[0, 2]] }).songs, list().total], [0, 0])
  assert.throws(() => store.call('songWindow', { listId: 'songs:99', offset: 0, limit: 10 }), /songs-list-expired/)
  assert.throws(() => store.call('songSelection', { listId: first.listId, ranges: [[0, 3]] }), /ranges/)
})

test('an edited song is confirmed, a scan leaves it alone, and one undo takes the whole edit back', t => {
  const { store, scan, rows, edit, shown } = open(t)
  const files = Array.from({ length: 300 }, (_, at) => song(`A/${at}.flac`, 'Held Notes', at + 1))
  scan(files)
  const names = files.map(file => path.basename(file.path)), outcome = edit(names, { values: { genre: ' Dub ', composer: 'Ada Quill' } })
  assert.deepEqual([outcome.status, outcome.songs, outcome.changed], ['done', 300, 600])
  scan(files.map(file => ({ ...file, tags: { ...file.tags, genre: 'Pop' } })), T3)
  assert.deepEqual([...new Set(rows().map(row => `${row.values.genre}/${row.states.genre}`))], ['Dub/confirmed'])
  // The album follows what its songs now say.
  assert.equal(store.listCatalogAlbums().albums[0].genre, 'Dub')
  undo(store, outcome.batch)
  assert.deepEqual([...new Set(Object.values(shown('genre')))], ['Pop'])
  assert.equal(rows()[0].states.genre, undefined)
  for (const values of [{ year: 'soon' }, { track: '0' }, { cover: 'al-1' }, { nothing: 'x' }]) assert.throws(() => edit([names[0]], { values }), /invalid-request/)
})

test('changing an album for some of its songs asks first, and does what was chosen', t => {
  const { store, scan, edit, shown } = open(t)
  scan([1, 2, 3].map(at => song(`A/${at}.flac`, 'Held Notes', at, at === 3 ? { artist: 'Guest Act' } : {})))
  const ask = edit(['1.flac'], { values: { albumArtist: 'Ada Quill' } })
  assert.deepEqual([ask.status, ask.kinds, ask.albums.map(({ selected, total }) => [selected, total]), shown('albumArtist')['1.flac']], ['choose', ['own', 'album'], [[1, 3]], 'Ines Corvo'])
  // The album changed since the question: it is asked again.
  assert.equal(edit(['1.flac', '2.flac'], { values: { albumArtist: 'Ada Quill' }, scope: { kind: 'album' }, token: ask.token }).status, 'choose')
  const whole = edit(['1.flac'], { values: { albumArtist: 'Ada Quill' }, scope: { kind: 'album' }, token: ask.token })
  // Songs by the old album artist follow, the guest does not.
  assert.deepEqual([shown('albumArtist')['3.flac'], shown('artist')], ['Ada Quill', { '1.flac': 'Ada Quill', '2.flac': 'Ada Quill', '3.flac': 'Guest Act' }])
  undo(store, whole.batch)
  assert.equal(shown('artist')['2.flac'], 'Ines Corvo')
  edit(['1.flac'], { values: { album: 'Alone' }, scope: { kind: 'own' }, token: ask.token })
  assert.deepEqual([shown('album'), shown('albumArtist')['1.flac']], [{ '1.flac': 'Alone', '2.flac': 'Held Notes', '3.flac': 'Held Notes' }, 'Ines Corvo'])
  assert.equal(store.listCatalogAlbums().total, 2)
})

test('songs of several albums given one title can become one album, also one that exists', t => {
  const { store, scan, edit, shown } = open(t)
  scan([song('A/1.flac', 'One', 1), song('A/2.flac', 'Two', 2), song('A/3.flac', 'Three', 3), song('A/4.flac', 'Three', 4), song('B/5.flac', 'Mix', 5)])
  const values = { album: 'mix' }, files = ['1.flac', '2.flac', '3.flac'], ask = edit(files, { values })
  assert.deepEqual([ask.existing.map(({ title, total }) => [title, total]), ask.albumCount, ask.albumSongs], [[['Mix', 1]], 3, 4])
  const own = edit(files, { values, scope: { kind: 'own' }, token: ask.token }), albums = () => store.listCatalogAlbums({ sort: 'title' }).albums.map(({ title, trackCount }) => [title, trackCount]).sort(([a], [b]) => (a < b ? -1 : 1))
  assert.deepEqual(albums(), [['Mix', 1], ['Three', 1], ['mix', 3]])
  undo(store, own.batch)
  assert.deepEqual(albums(), [['Mix', 1], ['One', 1], ['Three', 2], ['Two', 1]])
  edit(files, { values, scope: { kind: 'into', albumId: ask.existing[0].albumId }, token: ask.token })
  assert.deepEqual([albums(), shown('album')['1.flac']], [[['Mix', 4], ['Three', 1]], 'Mix'])
})

test('confirming keeps what is shown and reverting goes back to the file', t => {
  const { store, scan, rows, edit, list } = open(t)
  const files = [song('A/1.flac', 'Held Notes', 1, ALL_FIELDS), song('A/2.flac', 'Held Notes', 2)]
  scan(files)
  edit(['1.flac', '2.flac'], { values: { album: 'Kept Notes', title: 'Kite', track: '' } })
  const selected = () => store.call('songSelection', { listId: list().listId, ranges: [[0, 1]] })
  assert.equal(selected().confirmable, true)
  edit(['1.flac', '2.flac'], { action: 'confirm' })
  assert.equal(selected().confirmable, false)
  scan(files.map(file => ({ ...file, tags: { ...file.tags, artist: 'Other', genre: 'Pop', bpm: 99 } })), T3)
  const [first] = rows()
  assert.deepEqual([first.values.artist, first.values.genre, first.values.bpm, first.states.artist, first.values.track], ['Ines Corvo', 'Dub', 120, 'confirmed', undefined])
  const selection = selected()
  assert.deepEqual([selection.edited, selection.fields.title.value, selection.fields.track.missing, selection.fields.bpm.mixed], [true, 'Kite', 2, true])
  const ask = edit(['1.flac'], { action: 'revert' })
  assert.deepEqual(ask.kinds, ['songs', 'album'])
  edit(['1.flac'], { action: 'revert', scope: { kind: 'songs' }, token: ask.token })
  assert.deepEqual(rows().map(row => [row.values.album, row.values.title, row.values.track]), [['Kept Notes', 'Song 1', 1], ['Kept Notes', 'Kite', undefined]])
  edit(['1.flac', '2.flac'], { action: 'revert' })
  assert.deepEqual(rows().map(row => [row.values.album, row.values.title, row.values.genre, row.states]), [['Held Notes', 'Song 1', 'Pop', {}], ['Held Notes', 'Song 2', 'Pop', {}]])
})
