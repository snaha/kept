import { createLibraryCheck } from './library-check.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { deflateSync } from 'node:zlib'
import { createTitleRecovery } from './title-recovery.js'
import { CatalogDatabase } from './catalog-database.js'
import { CatalogStore } from './catalog-store.js'

const folder = {
  id: 'folder-a',
  kind: 'local-folder',
  label: 'Music',
  evidenceClass: 'deterministic',
  licence: 'user',
  policy: { analysisAllowed: true, network: 'none' },
}
const files = ['01 - Test Écho', '02 - Test Signal', '03 - Test Existing'].map((name, i) => ({
  path: `Example/${name}.flac`,
  contentHash: `test-hash-${i}`,
  size: 1000,
  track: i + 1,
  disc: 1,
  titleEvidence: { titleFallback: i !== 2, albumFallback: false },
  providerAlbumId: 'nd-example',
  tags: { album: 'Example', title: i === 2 ? 'Keep this title' : name },
}))
function setup(t, songs = files, durationIndex) {
  const db = new CatalogStore(':memory:')
  db.registerSource(folder)
  db.ingestScan({
    sourceId: folder.id,
    providerSourceId: folder.id,
    observedAt: 1,
    rootAvailable: true,
    complete: true,
    files: songs,
  })
  const owner = new EventEmitter()
  let changes = 0
  const service = createTitleRecovery({
    durationIndex,
    store: {
      reviewableTitles: (args) => db.call('reviewableTitles', args),
      titlePage: (args) => db.call('titlePage', args),
      applyTitles: (args) => db.call('applyTitles', args),
      dismissTitle: (args) => db.call('dismissTitle', args),
    },
    onCatalogChange: () => changes++,
  })
  t.after(async () => {
    await service.dispose()
    db.close()
  })
  const call = (action, args) => service.request(owner, { token: 'test', action, ...args })
  return { db, call, owner, changes: () => changes }
}

test('the packaged Rust module cannot import network, clock or filesystem functions', async () => {
  const bytes = await readFile(new URL('./bin/title-recovery.wasm', import.meta.url))
  assert.deepEqual(WebAssembly.Module.imports(await WebAssembly.compile(bytes)), [])
})

test('preview is read-only, protects existing titles, applies only the selection and supports undo', async (t) => {
  const { db, call, changes } = setup(t)
  const before = db.version()
  const { album } = await call('open')
  assert.equal(db.version(), before)
  assert.equal(changes(), 0)
  assert.deepEqual(
    album.items.map((item) => item.value),
    ['Test Écho', 'Test Signal'],
  )
  const ids = album.items.map((item) => item.assetId)
  const values = () => db.songs.rowsOf(ids).map((row) => row.values.title)
  const selected = { albumId: album.albumId, ids: ids.slice(0, 1) }
  await assert.rejects(call('apply', { ...selected, ids: ['other'] }))
  const { batch, filled } = await call('apply', selected)
  assert.equal(filled, 1)
  assert.equal(changes(), 1)
  assert.deepEqual(values(), ['Test Écho', '02 - Test Signal'])
  assert.deepEqual(db.songs.updatedAlbums(), [album.albumId])
  await assert.rejects(call('apply', selected))
  db.undoBatch({ batch, undoneAt: Date.now() })
  assert.deepEqual(db.songs.updatedAlbums(), [])
  assert.deepEqual(values(), ['01 - Test Écho', '02 - Test Signal'])
  const again = await call('open')
  assert.deepEqual(
    again.album.items.map((item) => item.value),
    ['Test Signal'],
  )
})

test('a change to album evidence invalidates the whole preview', async (t) => {
  const { db, call, changes } = setup(t)
  const { album } = await call('open')
  db.run("UPDATE song_rows SET available=0 WHERE body LIKE '%Keep this title%'")
  await assert.rejects(call('apply', { albumId: album.albumId, ids: [album.items[0].assetId] }), /album changed/)
  assert.equal(changes(), 0)
})

test('closing a window or superseding a request retires its review', async (t) => {
  const { call, owner } = setup(t)
  const first = call('open')
  const second = call('open', { token: 'replacement' })
  await assert.rejects(first)
  await second
  await call('close')
  assert.equal(owner.listenerCount('destroyed'), 1)
  owner.emit('destroyed')
  await assert.rejects(call('next', { token: 'replacement' }))
  assert.equal(owner.listenerCount('did-start-loading'), 0)
})

test('the desktop catalog worker pages whole albums and leaves skipped albums untouched', async (t) => {
  const albumCount = 11
  const database = new CatalogDatabase(':memory:')
  const { store } = database
  const service = createTitleRecovery({ store, onCatalogChange: () => assert.fail('Unexpected catalog update') })
  t.after(async () => {
    await service.dispose()
    await database.close()
  })
  await store.registerSource(folder)
  await store.ingestScan({
    sourceId: folder.id,
    providerSourceId: folder.id,
    observedAt: 1,
    rootAvailable: true,
    complete: true,
    files: Array.from({ length: albumCount }, (_, index) =>
      files.map((file) => ({
        ...file,
        path: `${index}/${file.path}`,
        contentHash: `${file.contentHash}-${index}`,

        providerAlbumId: `nd-${index}`,
        tags: { ...file.tags, album: `Example ${index}`, title: file.track === 1 ? undefined : file.tags.title },
      })),
    ).flat(),
  })
  const owner = new EventEmitter()
  const seen = new Set()
  for (let index = 0; index < albumCount; index++) {
    const { album, more } = await service.request(owner, { token: 'pages', action: index ? 'next' : 'open' })
    assert.equal(album.items.length, 2)
    assert.equal(album.items[0].before, '')
    seen.add(album.albumId)
    assert.equal(more, index + 1 < albumCount)
  }
  assert.equal(seen.size, albumCount)
  const { album } = await service.request(owner, { token: 'pages', action: 'next' })
  assert.equal(album, undefined)
  assert.equal(owner.listenerCount('destroyed'), 0)
})

test('a tagged title equal to the stem and a second tagged copy both block recovery', async (t) => {
  const tagged = { titleFallback: false, albumFallback: false }
  const { call } = setup(t, [
    { ...files[0], titleEvidence: tagged },
    files[1],
    { ...files[1], path: 'Other/02 - Test Signal.flac', titleEvidence: tagged },
    files[2],
  ])
  assert.equal((await call('open')).album, undefined)
})

test('a rescan can supply or withdraw title evidence without changing the payload', async (t) => {
  const legacy = files.map(({ titleEvidence, ...file }) => file)
  const { db, call } = setup(t, legacy)
  assert.equal((await call('open')).album, undefined)
  const scan = (songs, observedAt) =>
    db.ingestScan({
      sourceId: folder.id,
      providerSourceId: folder.id,
      rootAvailable: true,
      complete: true,
      observedAt,
      files: songs,
    })
  scan(files, 2)
  const { album } = await call('open')
  assert.equal(album.items.length, 2)
  scan(
    files.map((file) => ({ ...file, titleEvidence: { titleFallback: false, albumFallback: false } })),
    3,
  )
  await assert.rejects(call('apply', { albumId: album.albumId, ids: [album.items[0].assetId] }), /album changed/)
  assert.equal((await call('open')).album, undefined)
})

test('a fallback folder allows repeated artist-title patterns and only approved songs change', async (t) => {
  const songs = files.map((file, i) => {
    const stem = ['AA - Test one', 'BB - Test two', 'CC - Test three'][i]
    return {
      ...file,
      path: `Example/${stem}.flac`,
      tags: { album: 'Example', title: stem },
      titleEvidence: { titleFallback: true, albumFallback: true },
    }
  })
  const { call, db } = setup(t, songs)
  const { album } = await call('open')
  assert.equal(album.items.length, songs.length)
  const item = album.items[0]
  assert.equal(item.reason, 'Artist and title')
  assert.equal(item.tier, 'review')
  const applied = await call('apply', { albumId: album.albumId, ids: [item.assetId] })
  assert.equal(applied.filled, 1)
  assert.equal(db.songs.rowsOf([item.assetId])[0].values.title, item.value)
  db.undoBatch({ batch: applied.batch, undoneAt: Date.now() })
  assert.equal(db.songs.rowsOf([item.assetId])[0].values.title, item.before)
})

test('spelling uses matching headings only, and the renderer never receives the heading field', async (t) => {
  const songs = files.map((file, i) => ({
    ...file,
    titleEvidence: { ...file.titleEvidence, heading: i === 0 ? 'Test Échó' : 'Unrelated fragment' },
  }))
  const { call } = setup(t, songs)
  const { album } = await call('open')
  assert.deepEqual(
    album.items.map((x) => x.value),
    ['Test Échó', 'Test Signal'],
  )
  assert.equal(album.items[0].reason, 'Matching lyric heading')
  assert.equal(album.items[0].tier, 'review')
  assert.equal(album.items[1].tier, 'supported')
  assert.equal(JSON.stringify(album).includes('Unrelated fragment'), false)
})

test('conflicting filenames on duplicate recordings block suggestions in either import order', async (t) => {
  const other = {
    ...files[0],
    path: 'Other/01 - Test Alternate.flac',
    tags: { album: 'Example', title: '01 - Test Alternate' },
  }
  for (const pair of [
    [files[0], other],
    [other, files[0]],
  ]) {
    const { call } = setup(t, [...pair, ...files.slice(1)])
    const { album } = await call('open')
    assert.deepEqual(
      album.items.map((item) => item.value),
      ['Test Signal'],
    )
  }
})

test('only clear media cleanup is preselected among artist splits and review remains opt-in', async (t) => {
  const songs = ['AA - Test one (Official Video)', 'AA - Test two (Audio)', 'Test three [Official Video] - CC'].map(
    (stem, i) => ({
      ...files[i],
      path: `Example/${stem}.flac`,
      tags: { album: 'Example', title: stem },
      titleEvidence: { titleFallback: true, albumFallback: true },
    }),
  )
  const { call, db } = setup(t, songs)
  const { album } = await call('open')
  const ids = album.items.filter((x) => x.tier === 'supported').map((x) => x.assetId)
  assert.deepEqual(
    album.items.map((x) => [x.value, x.tier]),
    [
      ['Test one', 'supported'],
      ['Test two', 'review'],
      ['Test three', 'review'],
    ],
  )
  const { filled, batch } = await call('apply', { albumId: album.albumId, ids })
  assert.equal(filled, 1)
  const titles = () => db.songs.rowsOf(album.items.map((x) => x.assetId)).map((row) => row.values.title)
  assert.deepEqual(titles(), ['Test one', songs[1].tags.title, songs[2].tags.title])
  db.undoBatch({ batch, undoneAt: Date.now() })
  assert.deepEqual(
    titles(),
    songs.map((x) => x.tags.title),
  )
})

test('artist evidence comes from repeated available catalog credits and stays inside the review', async (t) => {
  const local = 'Zzqfixture 71592'
  const stems = [local + ' - Signal test', 'Zzqfixture 81921 - Other test', 'Zzqfixture 81922 - Third test']
  const candidates = stems.map((stem, i) => ({
    ...files[i],
    path: `Example/${stem}.flac`,
    tags: { album: 'Example', title: stem },
    titleEvidence: { titleFallback: true, albumFallback: true },
  }))
  const known = files.slice(0, 2).map((file, i) => ({
    ...file,
    path: `Known/0${i + 1}.flac`,
    contentHash: `known-${i}`,
    providerAlbumId: 'known',
    tags: { album: 'Known', artist: local, title: `Fixture ${i + 1}` },
    titleEvidence: { titleFallback: false, albumFallback: false },
  }))
  const { call } = setup(t, [...candidates, ...known])
  const result = await call('open')
  assert.equal(result.artists, undefined)
  const item = result.album.items.find((x) => x.value === 'Signal test')
  assert.equal(item.reason, 'Artist in your library')
  assert.equal(item.tier, 'supported')
  const isolated = setup(t, [...candidates, known[0]])
  assert.equal((await isolated.call('open')).album.items.find((x) => x.value === 'Signal test').tier, 'review')
})

function tidyAlbum(index) {
  return [
    'ZZQ871 - Trial One (Official Video)',
    'ZZQ871 - Trial Two (Official Video)',
    'ZZQ871 - Trial Three (Official Video)',
  ].map((stem, i) => ({
    ...files[i],
    path: `Example ${index}/${stem}.flac`,
    providerAlbumId: `group-${index}`,
    contentHash: `item-${index}-${i}`,
    tags: { album: `Example ${index}`, title: stem },
    titleEvidence: { titleFallback: true, artistMissing: true, albumFallback: true },
  }))
}
test('automatic split cleanup preserves the visible filename credit while the artist needs review', async (t) => {
  const { db, call } = setup(t, tidyAlbum(1))
  const {
    albums: [offer],
  } = await call('scan')
  const album = db.songs.titleAlbum(offer.albumId)
  const titles = offer.items.filter((item) => item.field === 'title')
  assert.equal(titles.length, files.length)
  assert.ok(titles.every((item) => item.tier === 'review'))
  const result = db.songs.applyTitles({
    albums: [{ ...album, items: offer.items }],
    batch: 'preserve-credit',
    automatic: true,
  })
  assert.equal(result.filled, 0)
  assert.deepEqual(
    db.songs.rowsOf(album.rows.map((row) => row.assetId)).map((row) => row.values),
    album.rows.map((row) => row.values),
  )
})

test('all pages form a single reversible catalog batch with independent title and artist selections', async (t) => {
  const albumCount = 10
  const { db, call, changes } = setup(t, Array.from({ length: albumCount }, (_, i) => tidyAlbum(i)).flat())
  const version = db.version()
  const first = await call('scan')
  assert.equal(first.songs, albumCount * files.length)
  assert.equal(first.more, true)
  const ids = first.albums[0].items.map((item) => item.id)
  await assert.rejects(call('commit', { ids }))
  const last = await call('continue')
  assert.equal(last.more, false)
  assert.equal(last.missingArtists, albumCount * files.length)
  assert.equal(last.missingTitles, albumCount * files.length)
  const albums = first.albums.concat(last.albums)
  const offered = albums.flatMap((a) => a.items)
  assert.equal(offered.length, albumCount * files.length * 2)
  assert.equal(db.version(), version)
  assert.equal(changes(), 0)
  const artist = offered.find((item) => item.field === 'artist')
  const title = offered.at(-1)
  const chosen = [artist, albums.at(-1).items.find((item) => item.field === 'title')]
  assert.notEqual(chosen[0].assetId, title.assetId)
  await assert.rejects(call('commit', { ids: [artist.id, artist.id] }))
  await assert.rejects(call('commit', { ids: ['forged'] }))
  const values = () => db.songs.rowsOf(chosen.map((item) => item.assetId)).map((row) => row.values)
  const before = values()
  const result = await call('commit', { ids: chosen.map((item) => item.id) })
  assert.equal(result.filled, 2)
  assert.equal(changes(), 1)
  const [acceptedArtist, acceptedTitle] = db.songs.rowsOf(chosen.map((item) => item.assetId))
  assert.deepEqual(acceptedArtist.states, { artist: 'confirmed' })
  assert.deepEqual(acceptedTitle.states, { title: 'confirmed' })
  assert.equal(db.songs.songCounts({ query: { edits: ['suggested'] } }).total, 0)
  assert.equal(values()[0].artist, artist.value)
  assert.equal(values()[0].title, before[0].title)
  assert.equal(values()[1].title, chosen[1].value)
  assert.equal(values()[1].artist, before[1].artist)
  db.undoBatch({ batch: result.batch, undoneAt: Date.now() })
  assert.deepEqual(values(), before)
})
test('dismissal persists across reviews, can be restored and does not suppress the other field', async (t) => {
  const { call } = setup(t, tidyAlbum(1))
  const { albums } = await call('scan')
  const item = albums[0].items.find((x) => x.field === 'artist')
  await call('dismiss', { id: item.id })
  await assert.rejects(call('commit', { ids: [item.id] }))
  await call('close')
  const again = await call('scan')
  const pair = again.albums[0].items.filter((x) => x.assetId === item.assetId)
  assert.equal(pair.find((x) => x.field === 'artist').dismissed, true)
  assert.equal(pair.find((x) => x.field === 'title').dismissed, false)
  await call('restore', { id: item.id })
  const restored = await call('scan')
  assert.equal(
    restored.albums[0].items.some((x) => x.dismissed),
    false,
  )
})
test('a stale second album prevents writing the first and protected artist copies stay untouched', async (t) => {
  const songs = tidyAlbum(1)
  const protectedCopy = {
    ...songs[0],
    path: 'Other/ZZQ871 - Trial One (Official Video).flac',
    titleEvidence: { ...songs[0].titleEvidence, artistMissing: false },
  }
  const { call, db } = setup(t, [...songs, protectedCopy, ...tidyAlbum(2)])
  const { albums } = await call('scan')
  assert.equal(albums.flatMap((a) => a.items).filter((x) => x.field === 'artist').length, 5)
  const chosen = albums.map((a) => a.items[0])
  const prior = db.songs.rowsOf([chosen[0].assetId])[0].values
  db.run("UPDATE locations SET title_evidence='{}' WHERE asset_id=?", chosen[1].assetId)
  await assert.rejects(call('commit', { ids: chosen.map((i) => i.id) }), /album changed/)
  assert.deepEqual(db.songs.rowsOf([chosen[0].assetId])[0].values, prior)
})

test('the split does not prove its own direction and a tagged title can corroborate an artist', async (t) => {
  const songs = tidyAlbum(1).map((song, i) => {
    const stem = `QZX${i}872 - Fixture ${i} (Official Video)`
    return {
      ...song,
      path: `Example/${stem}.flac`,
      tags: { album: 'Example', title: i === 0 ? 'Fixture 0' : stem },
      titleEvidence: { ...song.titleEvidence, titleFallback: i !== 0 },
    }
  })
  const { call } = setup(t, songs)
  const { albums } = await call('scan')
  const artists = albums.flatMap((a) => a.items).filter((x) => x.field === 'artist')
  assert.deepEqual(
    artists.map((item) => [item.value, item.tier]),
    [['QZX0872', 'review']],
  )
})

test('one undo restores both fields across ledger chunks and keeps the reverted values dismissed', async (t) => {
  const albums = 45
  const { db, call, changes } = setup(t, Array.from({ length: albums }, (_, index) => tidyAlbum(index)).flat())
  const scan = async () => {
    const items = []
    let page = await call('scan')
    for (;;) {
      items.push(...page.albums.flatMap((a) => a.items))
      if (!page.more) return items
      page = await call('continue')
    }
  }
  const items = await scan()
  assert.equal(items.length, albums * files.length * 2)
  const { filled, batch } = await call('commit', { ids: items.map((x) => x.id) })
  assert.equal(filled, items.length)
  assert.equal(changes(), 1)
  const artist = items.find((item) => item.field === 'artist')
  const title = items.find((item) => item.field === 'title' && item.assetId === artist.assetId)
  const values = () => db.songs.rowsOf([artist.assetId])[0].values
  assert.equal(values().artist, artist.value)
  assert.equal(values().title, title.value)
  const undo = db.undoBatch({ batch, undoneAt: Date.now() })
  assert.equal(undo.undone, filled)
  assert.equal(values().title, title.before)
  assert.equal(values().artist || '', '')
  assert.deepEqual(await scan(), [])
})

test('accepting only an artist leaves the original cleaned title available for a later review', async (t) => {
  const { call } = setup(t, tidyAlbum(1))
  const { albums } = await call('scan')
  const artist = albums[0].items.find((item) => item.field === 'artist')
  const title = albums[0].items.find((item) => item.field === 'title' && item.assetId === artist.assetId)
  await call('commit', { ids: [artist.id] })
  const next = await call('scan')
  const remaining = next.albums.flatMap((a) => a.items).filter((item) => item.assetId === artist.assetId)
  assert.equal(remaining[0].tier, 'review')
  assert.deepEqual(
    remaining.map((item) => [item.field, item.value]),
    [['title', title.value]],
  )
})

test('three tagged album tracks can suggest a missing artist without replacing the title', async (t) => {
  const songs = [...files, files[0]].map((song, i) => {
    const title = `Trial ${i + 1}`
    const missing = i === files.length
    return {
      ...song,
      track: i + 1,
      path: `Example/0${i + 1} - ${title}.flac`,
      contentHash: `album-test-${i}`,
      tags: { album: 'Example', title, artist: missing ? undefined : 'ZZQ871' },
      titleEvidence: { titleFallback: false, albumFallback: false, artistMissing: missing },
    }
  })
  const { call, db } = setup(t, songs)
  const { albums } = await call('scan')
  const items = albums.flatMap((album) => album.items)
  assert.deepEqual(
    items.map(({ field, value, tier }) => [field, value, tier]),
    [['artist', 'ZZQ871', 'review']],
  )
  const [item] = items
  await call('commit', { ids: [item.id] })
  const { artist, title } = db.songs.rowsOf([item.assetId])[0].values
  assert.equal(artist, 'ZZQ871')
  assert.equal(title, songs.at(-1).tags.title)
})

const seconds = [61, 93, 128, 185, 225, 304]
const moment = (duration, i) => ({
  ...files[0],
  duration,
  track: i + 1,
  path: `Example/File${i}.flac`,
  contentHash: `test-duration-${i}`,
  titleEvidence: { titleFallback: true, albumFallback: true, artistMissing: true },
  tags: { title: `File${i}`, album: 'Example' },
})

async function indexFor(t, editions) {
  const dir = await mkdtemp(join(tmpdir(), 'kept-duration-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'album-durations.sqlite')
  const db = new DatabaseSync(file)
  db.exec(
    'PRAGMA user_version=1; CREATE TABLE signatures(id INTEGER PRIMARY KEY,width INTEGER,durations BLOB); CREATE TABLE labels(id INTEGER PRIMARY KEY,payload BLOB)',
  )
  const lengths = Buffer.alloc(seconds.length * Uint16Array.BYTES_PER_ELEMENT)
  const deciseconds = 10
  seconds.forEach((s, i) => lengths.writeUInt16LE(s * deciseconds, i * Uint16Array.BYTES_PER_ELEMENT))
  db.prepare('INSERT INTO signatures VALUES (1,?,?)').run(seconds.length, Buffer.concat(editions.map(() => lengths)))
  db.prepare('INSERT INTO labels VALUES (1,?)').run(deflateSync(JSON.stringify(editions)))
  db.close()
  return file
}

const exampleLabels = seconds.map((_, i) => ['ZZQ871', `Trial ${i + 1}`])

test('duration matches stay unchecked, skip disputed editions and expire if a duration changes', async (t) => {
  const editions = [
    ['Test edition', exampleLabels],
    ['Other edition', exampleLabels.map(([artist, title], i) => [artist, i === 0 ? 'Other title' : title])],
  ]
  const { call, db } = setup(t, seconds.map(moment), await indexFor(t, editions))
  const before = db.version()
  const { albums } = await call('scan')
  const changes = albums.flatMap((a) => a.items)
  assert.equal(db.version(), before)
  assert.equal(changes.length, (seconds.length - 1) * 2)
  assert.ok(changes.every((x) => x.tier === 'review' && x.filename !== 'File0.flac'))
  const [first] = changes
  db.run('UPDATE assets SET duration=duration+1 WHERE id=?', first.assetId)
  await assert.rejects(call('commit', { ids: [first.id] }))
})

test('offline album identification protects existing tags and refuses a partial sequence', async (t) => {
  const songs = seconds.map(moment)
  songs[0].tags.artist = 'ZZQ872'
  songs[0].titleEvidence.artistMissing = false
  songs[1].tags.title = 'User title'
  songs[1].titleEvidence.titleFallback = false
  const { call, db } = setup(t, songs, await indexFor(t, [['Test edition', exampleLabels]]))
  const { albums } = await call('scan')
  const changes = albums.flatMap((a) => a.items)
  assert.equal(changes.length, (seconds.length - 2) * 2)
  assert.ok(
    changes.every((x) => x.reason.includes('Test edition') && !['File0.flac', 'File1.flac'].includes(x.filename)),
  )
  db.run('UPDATE assets SET duration=NULL WHERE id=?', changes[0].assetId)
  assert.deepEqual((await call('scan')).albums, [])
})

test('a missing or unsupported duration pack leaves offline filename review available', async (t) => {
  const file = await indexFor(t, [['Test edition', exampleLabels]])
  const db = new DatabaseSync(file)
  db.exec('PRAGMA user_version=0')
  db.close()
  for (const candidate of [file, file + '.absent']) {
    const { call } = setup(t, files, candidate)
    const { albums } = await call('scan')
    assert.deepEqual(
      albums.flatMap((album) => album.items.map((item) => item.value)),
      ['Test Écho', 'Test Signal'],
    )
  }
})

test('profile check outlives review, reuses cached albums and drops dismissed suggestions from health', async (t) => {
  const { db, call } = setup(t)
  const waiting = await call('scan', { readyOnly: true })
  assert.ok(waiting.pending > 0)
  assert.equal(waiting.checked, 0)
  await call('close')
  const fresh = await call('scan')
  assert.equal(fresh.pending, 0)
  assert.ok(fresh.albums.length)
  await call('close')
  const store = Object.fromEntries(
    ['titlePage', 'libraryHealth', 'reviewableTitles'].map((name) => [name, async (args) => db.call(name, args)]),
  )
  let done
  let finished = new Promise((resolve) => (done = resolve))
  const job = createLibraryCheck({
    store,
    delay: 0,
    publish: (s) => {
      if (['done', 'failed'].includes(s.phase)) done(s)
    },
  })
  t.after(() => job.dispose())
  await job.command('manual')
  job.schedule()
  const first = await finished
  assert.equal(first.phase, 'done')
  assert.equal(first.ready, 2)
  assert.equal(first.health.complete, 0)
  assert.equal(first.health.missing, 1)
  for (const health of ['complete', 'recommended', 'review', 'missing']) {
    assert.equal(db.call('openSongs', { query: { health } }).total, first.health[health])
  }
  const { albums, missingTitles } = await call('scan', { readyOnly: true })
  assert.equal(missingTitles, 2)
  assert.equal(albums[0].items.length, 2)
  await call('dismiss', { id: albums[0].items[0].id })
  await call('close')
  assert.equal((await job.command('pause')).phase, 'paused')
  await job.dispose()
  const restarted = createLibraryCheck({
    store,
    delay: 0,
    publish: (s) => {
      if (['done', 'failed'].includes(s.phase)) done(s)
    },
  })
  t.after(() => restarted.dispose())
  restarted.schedule()
  const paused = await restarted.command()
  assert.equal(paused.phase, 'paused')
  assert.equal(paused.automatic, false)
  assert.deepEqual(paused.health, first.health)
  finished = new Promise((resolve) => (done = resolve))
  await restarted.command('resume')
  assert.equal((await finished).ready, 1)
  assert.equal((await store.libraryHealth({})).health.missing, 2)
  assert.equal(db.get('select count(*) as count from title_checks').count, 1)
})

test('automatic checks wait for indexing, keep uncertain items optional and respect undo across rescans', async (t) => {
  const songs = files.map((song, i) => ({
    ...song,
    titleEvidence: { ...song.titleEvidence, heading: i === 0 ? 'Test Échó' : undefined },
  }))
  const { db } = setup(t, songs)
  const store = Object.fromEntries(
    ['titlePage', 'libraryHealth', 'reviewableTitles', 'applyTitles'].map((name) => [
      name,
      async (args) => db.call(name, args),
    ]),
  )
  const run = async (canApply) => {
    const { promise, resolve } = Promise.withResolvers()
    const check = createLibraryCheck({
      store,
      delay: 0,
      canApply: () => canApply,
      publish: (s) => {
        if (['done', 'failed'].includes(s.phase)) resolve(s)
      },
    })
    check.schedule()
    const result = await promise
    await check.dispose()
    assert.equal(result.phase, 'done')
    return result
  }
  assert.equal((await run(false)).ready, 2)
  assert.equal(db.listChangeSets().total, 0)
  const done = await run(true)
  assert.equal(done.recent.filled, 1)
  assert.equal(done.ready, 1)
  assert.equal(done.health.review, 1)
  const {
    changeSets: [step],
  } = db.listChangeSets()
  assert.equal(step.batch, 'auto-title:' + done.recent.batch)
  assert.equal(db.undoBatch({ batch: step.batch, undoneAt: Date.now() }).undone, 1)
  assert.equal((await run(true)).ready, 1)
  assert.equal(db.listChangeSets().total, 1)
})

test('automatic artist and title recovery can be undone separately', async (t) => {
  const { db, call } = setup(t, tidyAlbum(1))
  const { albums } = await call('scan')
  const candidate = albums[0]
  const album = db.songs.titleAlbum(candidate.albumId)
  // Synthetic trusted pair, independent of bundled index revisions.
  const items = candidate.items.map((i) => ({ ...i, tier: 'supported' }))
  const apply = () => db.songs.applyTitles({ albums: [{ ...album, items }], batch: 'fixture', automatic: true })
  assert.equal(apply().filled, items.length)
  assert.equal(apply().filled, 0)
  assert.equal(db.undoBatch({ batch: 'auto-artist:fixture', undoneAt: Date.now() }).undone, files.length)
  const rows = db.songs.rowsOf(album.rows.map((r) => r.assetId))
  assert.ok(rows.every((r) => !r.values.artist && r.states.title === 'suggested'))
  assert.equal(db.undoBatch({ batch: 'auto-title:fixture', undoneAt: Date.now() }).undone, files.length)
  assert.equal(apply().filled, 0)
})

test('undoing a recovery step across pages preserves later manual edits', async (t) => {
  const albumCount = 24
  const { db } = setup(
    t,
    Array.from({ length: albumCount }, (_, n) =>
      files.map((file, i) => ({
        ...file,
        contentHash: `step-${n}-${i}`,
        path: `Group ${n}/${file.path}`,
        providerAlbumId: `group-${n}`,
      })),
    ).flat(),
  )
  const store = Object.fromEntries(
    ['titlePage', 'libraryHealth', 'reviewableTitles', 'applyTitles'].map((name) => [
      name,
      async (args) => db.call(name, args),
    ]),
  )
  const { promise, resolve } = Promise.withResolvers()
  const check = createLibraryCheck({
    store,
    delay: 0,
    publish: (s) => {
      if (['done', 'failed'].includes(s.phase)) resolve(s)
    },
  })
  t.after(() => check.dispose())
  check.schedule()
  const done = await promise
  assert.equal(done.recent.filled, albumCount * 2)
  const { listId } = db.call('openSongs', { query: {} })
  const read = () => db.call('songWindow', { listId, offset: 0, limit: 1 }).rows[0]
  assert.equal(read().states.title, 'suggested')
  db.call('editSongs', {
    listId,
    ranges: [[0, 0]],
    values: { title: 'Custom test title' },
    action: 'edit',
    batch: 'my-edit',
    now: Date.now(),
  })
  let undone = 0,
    skipped = 0,
    before
  for (;;) {
    const result = db.undoBatch({ batch: 'auto-title:' + done.recent.batch, undoneAt: Date.now(), before })
    undone += result.undone
    skipped += result.skipped
    if (!result.remaining) break
    before = result.before
  }
  assert.equal(undone, albumCount * 2 - 1)
  assert.equal(skipped, 1)
  assert.equal(read().values.title, 'Custom test title')
})

test('a scan drains the active title page and suppresses retries until the final catalog', async () => {
  const CHECK_WINDOW_MS = 20
  const entered = Promise.withResolvers()
  const page = Promise.withResolvers()
  const complete = Promise.withResolvers()
  let reads = 0
  const check = createLibraryCheck({
    store: {
      libraryHealth: async () => ({}),
      titlePage: async () => {
        reads++
        entered.resolve()
        return page.promise
      },
      reviewableTitles: async () => [],
    },
    delay: 0,
    publish: ({ phase }) => {
      if (phase === 'done') complete.resolve()
    },
  })
  try {
    check.schedule()
    await entered.promise
    const drain = check.setCatalogOnly(true)
    page.resolve({ albums: [], cached: [], unresolved: [], excluded: [] })
    await drain
    await check.command('retry')
    check.schedule()
    await new Promise((resolve) => setTimeout(resolve, CHECK_WINDOW_MS))
    assert.equal(reads, 1)
    await check.setCatalogOnly(false)
    await complete.promise
    assert.equal(reads, 2)
  } finally {
    await check.dispose()
  }
})

test('tagged artist and numbered fallback titles lose video labels once, keeping the version and credit', async (t) => {
  const examples = [
    ['01 - QZX872 - Sample Melody (Official Video)', 'Sample Melody'],
    ['02 - QZX872 - Another (Live) [OFFICIAL MUSIC VIDEO]', 'Another (Live)'],
    ['03 - Final feat. QZX871 (Official Video)', 'Final feat. QZX871'],
  ]
  const songs = examples.map(([stem], index) => ({
    ...files[index],
    path: 'Example/' + stem + '.flac',
    tags: { artist: 'QZX872', album: 'Example', title: stem },
    titleEvidence: { titleFallback: true, albumFallback: false },
  }))
  const { db, call } = setup(t, songs)
  const { albums } = await call('scan')
  const items = albums.flatMap((album) => album.items)
  assert.deepEqual(Object.fromEntries(items.map((item) => [item.before, item.value])), Object.fromEntries(examples))
  const { batch } = await call('commit', { ids: items.map((item) => item.id) })
  const rows = () => db.songs.rowsOf(items.map((item) => item.assetId))
  assert.ok(rows().every((row) => row.states.title === 'confirmed'))
  assert.equal(db.songs.songCounts({ query: { edits: ['suggested'] } }).total, 0)
  db.undoBatch({ batch, undoneAt: Date.now() })
  assert.deepEqual(
    rows().map((row) => row.values.title),
    items.map((item) => item.before),
  )
  assert.deepEqual((await call('scan')).albums, [])
})

test('reverting accepted or edited suggestions keeps the automatic proposal suppressed', async (t) => {
  const { db, call } = setup(t, tidyAlbum(1))
  const {
    albums: [candidate],
  } = await call('scan')
  const album = db.songs.titleAlbum(candidate.albumId)
  const items = candidate.items.map((item) => ({ ...item, tier: 'supported' }))
  const values = () => db.songs.rowsOf(album.rows.map((row) => row.assetId)).map((row) => row.values)
  const original = values()
  const apply = (batch) => db.songs.applyTitles({ albums: [{ ...album, items }], batch, automatic: true })
  assert.equal(apply('initial').filled, items.length)
  const selection = () => {
    const { listId, total } = db.call('openSongs', { query: {} })
    return { listId, ranges: [[0, total - 1]] }
  }
  const change = (batch, action, options = {}) => {
    const result = db.call('editSongs', { ...selection(), batch, action, now: Date.now(), ...options })
    assert.equal(result.status, 'done')
  }
  change('accept', 'confirm', { review: db.call('songSelection', selection()).suggestions })
  change('adjust', 'edit', { values: { title: 'Edited title' } })
  change('restore', 'revert')
  assert.deepEqual(values(), original)
  assert.equal(apply('recheck').filled, 0)
})

test('numbered album inference preserves an untagged artist prefix for review', async (t) => {
  const songs = tidyAlbum(1).map((song, index) => {
    const title = 'ZZQ871 - Fixture album - 0' + (index + 1) + ' - ' + ['One', 'Two', 'Three'][index]
    return { ...song, path: 'Example/' + title + '.flac', tags: { ...song.tags, title } }
  })
  const { call } = setup(t, songs)
  const {
    albums: [offer],
  } = await call('scan')
  const titles = offer.items.filter((item) => item.field === 'title')
  assert.equal(titles.length, songs.length)
  assert.ok(titles.every((item) => item.tier === 'review'))
})

test('automatic cleanup keeps differing compilation credits even with an artist value', async (t) => {
  const songs = tidyAlbum(1).map((song, index) => {
    const title = ['X', 'Y', 'Z'][index] + ' - B - 0' + (index + 1) + ' ' + ['One', 'Two', 'Three'][index]
    return {
      ...song,
      path: 'Example/' + title + '.flac',
      tags: { ...song.tags, album: 'B', artist: 'Various Artists', title },
      titleEvidence: { titleFallback: true, artistMissing: false, albumFallback: false },
    }
  })
  const { call } = setup(t, songs)
  const {
    albums: [offer],
  } = await call('scan')
  const titles = offer.items.filter((item) => item.field === 'title')
  assert.equal(titles.length, songs.length)
  assert.ok(titles.every((item) => item.tier === 'review'))
})

test('the notification totals automatic changes across successive passes until cleared', async (t) => {
  const { promise, resolve } = Promise.withResolvers()
  let writes = 0
  const offer = { albumId: 'fixture', items: [{ assetId: 'asset', field: 'title', value: 'Title', tier: 'supported' }] }
  const check = createLibraryCheck({
    store: {
      libraryHealth: async () => ({}),
      titlePage: async () => ({ albums: [], cached: [offer], songs: 1, unresolved: ['asset'], excluded: [] }),
      reviewableTitles: async () => (writes < 2 ? [offer] : []),
      applyTitles: async () => ({ filled: ++writes }),
    },
    delay: 0,
    publish: (s) => {
      if (['done', 'failed'].includes(s.phase)) resolve(s)
    },
  })
  t.after(() => check.dispose())
  check.schedule()
  const done = await promise
  assert.equal(done.phase, 'done')
  assert.equal(done.recent.filled, 3)
  assert.equal((await check.command('clear-recent')).recent, undefined)
})

test('pausing a title check drains an outstanding repair before releasing sound analysis', async (t) => {
  const started = Promise.withResolvers()
  const write = Promise.withResolvers()
  const check = createLibraryCheck({
    store: {
      libraryHealth: async () => ({}),
      titlePage: async () => ({ albums: [], cached: [], unresolved: [], excluded: [] }),
      reviewableTitles: async () => [{ items: [{ tier: 'supported', field: 'title', value: 'Test' }] }],
      applyTitles: () => {
        started.resolve()
        return write.promise
      },
    },
    delay: 0,
    publish: () => {},
  })
  t.after(async () => {
    write.resolve({ filled: 1 })
    await check.dispose()
  })
  const events = []
  const ready = check.setCatalogOnly(false).then(() => events.push('released'))
  await started.promise
  await check.command('pause')
  events.push('paused')
  write.resolve({ filled: 1 })
  await ready
  assert.deepEqual(events, ['paused', 'released'])
})

test('a failed resume cannot leave the post-scan title check holding analysis indefinitely', async (t) => {
  const reading = Promise.withResolvers()
  const page = Promise.withResolvers()
  const empty = { albums: [], cached: [], unresolved: [], excluded: [] }
  const check = createLibraryCheck({
    store: {
      async libraryHealth({ paused }) {
        if (paused === false) throw new Error('Write failed')
        return {}
      },
      titlePage() {
        reading.resolve()
        return page.promise
      },
      reviewableTitles: async () => [],
    },
    delay: 0,
    publish: () => {},
  })
  t.after(() => check.dispose())
  const ready = check.setCatalogOnly(false)
  await reading.promise
  await check.command('pause')
  await assert.rejects(check.command('resume'), /Write failed/)
  page.resolve(empty)
  assert.equal((await check.command()).phase, 'paused')
  await ready
})
