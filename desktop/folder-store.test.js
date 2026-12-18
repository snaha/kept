import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { folderLabel, folderTitle } from '../shared/folder-albums.js'
import { NAVIDROME_SOURCE } from './catalog-ingest.js'
import { CatalogStore } from './catalog-store.js'
import { MUSICBRAINZ_SOURCE_ID, runLadder } from '../shared/reconstruct.js'

// Songs without an album tag become one album per folder, once, and the user's say over them lasts.

const T1 = 1000,
  T2 = 2000,
  T3 = 3000,
  T4 = 4000
const SIZE = 4096
const UNKNOWN_ALBUM = '[Unknown Album]'
const FOLDER = {
  id: 'folder-a',
  kind: 'local-folder',
  label: 'Music',
  evidenceClass: 'deterministic',
  licence: 'user',
  policy: { analysisAllowed: true, network: 'none' },
}

// As the music server files it: by its artist, under a placeholder.
const song = (file, artist, extra = {}) => ({
  path: file,
  contentHash: `hash-${file.replace(/[^a-z0-9]/gi, '-')}`,
  size: SIZE,
  providerTrackId: `nd-${file}`,
  providerAlbumId: `nd-${artist}-${extra.album ?? 'none'}`,
  tags: { title: path.basename(file, '.flac'), artist, album: extra.album ?? UNKNOWN_ALBUM, albumArtist: artist },
})
const open = (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), 'kept-folders-'))
  const store = new CatalogStore(path.join(directory, 'library.sqlite'))
  t.after(() => {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  })
  store.registerSource(FOLDER)
  store.registerSource(NAVIDROME_SOURCE)
  const scan = (files, observedAt = T1) =>
    store.ingestScan({
      sourceId: FOLDER.id,
      providerSourceId: NAVIDROME_SOURCE.id,
      observedAt,
      rootAvailable: true,
      complete: true,
      files,
    })
  const group = (now = T2) => {
    const total = { songs: 0, albums: 0 }
    for (let remaining = true; remaining;) {
      const step = store.call('groupByFolder', { batch: `run-${now}`, now })
      total.songs += step.songs
      total.albums += step.albums
      remaining = step.remaining
    }
    return total
  }
  const shelf = () =>
    store.listCatalogAlbums({ sort: 'title' }).albums.map(({ id }) => {
      const { album } = store.getCatalogAlbum({ albumId: id })
      return [album.title ?? `(${album.folder})`, album.artist, album.tracks.map((track) => track.title)]
    })
  return { store, scan, group, shelf }
}

test('a folder name is an album title unless it says nothing about the album', () => {
  const acts = ['Ines Corvo', 'The Paper Lamps']
  for (const [folder, title] of [
    ['Mixes/Long Drive', 'Long Drive'],
    ['Ines Corvo - Held Notes', 'Held Notes'],
    ['2004 - Held Notes [FLAC]', 'Held Notes'],
    ['Held_Notes (2004)', 'Held Notes'],
    ['Summer 98', 'Summer 98'],
    ['Downloads', undefined],
    ['Mixes/New Folder (2)', undefined],
    ['Music 3', undefined],
    ['Ines Corvo', undefined],
    ['The Paper Lamps', undefined],
    ['2004', undefined],
    ['', undefined],
  ])
    assert.equal(folderTitle(folder, acts), title, folder)
  assert.equal(folderLabel(['Mixes/Long Drive/CD1/a.flac', 'Mixes/Long Drive/CD2/b.flac']), 'Long Drive')
  assert.equal(folderLabel(['A/a.flac', 'B/b.flac']), undefined)
})

test('songs without an album are grouped by folder, whatever the music server made of them', async (t) => {
  const { store, scan, group, shelf } = open(t)
  scan([
    song('Long Drive/a.flac', 'Ines Corvo'),
    song('Long Drive/b.flac', 'The Paper Lamps'),
    song('Long Drive/c.flac', 'Ada Quill'),
    song('Long Drive/d.flac', 'Moss & Wire'),
    song('Downloads/e.flac', 'Ines Corvo'),
    song('Downloads/f.flac', 'Ada Quill'),
    song('Box/CD1/g.flac', 'Ines Corvo'),
    song('Box/CD2/h.flac', 'Ines Corvo'),
    song('Held Notes/i.flac', 'Ines Corvo', { album: 'Held Notes' }),
  ])
  assert.equal(store.listCatalogAlbums({}).total, 5)
  assert.ok(group().songs > 0)
  assert.deepEqual(shelf(), [
    ['Box', 'Ines Corvo', ['g', 'h']],
    ['(Downloads)', 'Ines Corvo', ['e', 'f']],
    ['Held Notes', 'Ines Corvo', ['i']],
    ['Long Drive', 'Various Artists', ['a', 'b', 'c', 'd']],
  ])
  const box = store.searchCatalog({ query: 'box', kinds: ['album'] }).albums[0]
  assert.deepEqual(
    store.getCatalogAlbum({ albumId: box.id }).album.tracks.map((track) => track.disc),
    [1, 2],
  )
  assert.equal(
    store.searchCatalog({ query: 'downloads', kinds: ['album'] }).albums.length,
    1,
    'an untitled album is found by its folder',
  )
  assert.deepEqual(store.verifyProjections().differing, [])
})

test('a new song joins the album of its folder, also after the user renamed it', async (t) => {
  const { store, scan, group, shelf } = open(t)
  const files = [
    song('Downloads/a.flac', 'Ines Corvo'),
    song('Downloads/b.flac', 'Ada Quill'),
    song('Tapes/c.flac', 'Ines Corvo'),
  ]
  scan(files)
  group()
  const [{ id }] = store.searchCatalog({ query: 'downloads', kinds: ['album'] }).albums
  store.commitChangeSet({
    id: 'rename',
    author: { kind: 'user' },
    operations: [{ kind: 'set-field', subject: { kind: 'album', id }, field: 'title', value: 'Finds' }],
    committedAt: T2,
  })
  scan([...files, song('Downloads/d.flac', 'Ines Corvo'), song('Tapes/e.flac', 'Ada Quill')], T3)
  assert.equal(group(T4).albums > 0, true)
  assert.deepEqual(shelf(), [
    ['Finds', 'Ines Corvo', ['a', 'b', 'd']],
    ['Tapes', 'Ines Corvo', ['c', 'e']],
  ])
  assert.equal(group(T4).songs, 0)
})

test('what the user undid or moved is not grouped again', async (t) => {
  const { store, scan, group, shelf } = open(t)
  const files = [
    song('Downloads/a.flac', 'Ines Corvo'),
    song('Downloads/b.flac', 'Ada Quill'),
    song('Tapes/c.flac', 'Ines Corvo'),
    song('Tapes/d.flac', 'Ada Quill'),
  ]
  scan(files)
  const before = shelf()
  group()
  const grouped = shelf()
  assert.notDeepEqual(grouped, before)
  for (let request = { batch: `run-${T2}`, undoneAt: T3 }; ;) {
    const { remaining, before: next, skipped } = store.undoBatch(request)
    assert.equal(skipped, 0)
    if (!remaining) break
    request = { ...request, before: next }
  }
  assert.deepEqual(
    shelf().map(([, , tracks]) => tracks),
    before.map(([, , tracks]) => tracks),
  )
  scan(files, T3)
  assert.equal(group(T4).songs, 0)
  assert.deepEqual(store.verifyProjections().differing, [])
})

test('a folder shared with an album lends it no name, and a locked album keeps its songs', async (t) => {
  const { store, scan, group, shelf } = open(t)
  scan([
    song('Attic/a.flac', 'Ines Corvo', { album: 'Held Notes' }),
    song('Attic/b.flac', 'Ada Quill'),
    song('Tapes/c.flac', 'Moss & Wire'),
    song('Reels/d.flac', 'Moss & Wire'),
  ])
  const [{ albumId }] = store.searchCatalog({ query: 'moss', kinds: ['track'] }).tracks
  store.commitChangeSet({
    id: 'lock',
    author: { kind: 'user' },
    operations: [{ kind: 'lock-field', subject: { kind: 'album', id: albumId }, field: 'tracks', locked: true }],
    committedAt: T2,
  })
  assert.equal(group().songs, 0)
  assert.deepEqual(
    shelf().map(([title, , tracks]) => [title, tracks]),
    [
      ['(undefined)', ['d', 'c']],
      ['(Attic)', ['b']],
      ['Held Notes', ['a']],
    ],
  )
})

test('an album title made from a folder name is not sent anywhere, unless a tag or the user says it too', async (t) => {
  const { store, scan, group } = open(t)
  scan(['One', 'Two', 'Three', 'Four'].map((name) => song(`Trip with Ada/${name}.flac`, `Act ${name}`)))
  group()
  const [{ id }] = store.listCatalogAlbums({}).albums
  const search = async (embedded) => {
    const asked = []
    const provider = {
      requests: () => 0,
      searchReleases: async ({ title }) => {
        asked.push(title)
        return []
      },
      searchRecordings: async () => [],
      release: async () => undefined,
    }
    const cluster = {
      ...store.reconstruct.reconstructionCluster({ albumId: id }),
      permissions: { [MUSICBRAINZ_SOURCE_ID]: { status: 'permitted' } },
    }
    assert.equal(cluster.albums.find((album) => album.id === id).title, 'Trip with Ada')
    await runLadder(cluster, { provider, cachedProvider: provider, readEmbedded: async () => embedded })
    return [...new Set(asked)]
  }
  assert.deepEqual(await search({}), [])
  assert.deepEqual(await search({ album: 'Trip with Ada' }), ['Trip with Ada'])
  // Nor when another album takes the title over within one run.
  const cluster = store.reconstruct.reconstructionCluster({ albumId: id }),
    asked = []
  const untitled = {
    ...cluster.albums[0],
    id: 'album:other',
    title: '',
    titleMade: undefined,
    observedTitles: undefined,
    artist: cluster.albums[0].artist,
  }
  const numbered = cluster.tracks.map((track, at) => ({ ...track, track: at + 1 }))
  const more = numbered.flatMap((track, at) =>
    [0, 1].map((copy) => ({
      ...track,
      assetId: `${track.assetId}-${copy}`,
      albumId: 'album:other',
      track: numbered.length + at * 2 + copy + 1,
    })),
  )
  const provider = {
    requests: () => 0,
    searchReleases: async ({ title }) => {
      asked.push(title)
      return []
    },
    searchRecordings: async () => [],
    release: async () => undefined,
  }
  const { changeSets } = await runLadder(
    {
      ...cluster,
      albums: [cluster.albums[0], untitled],
      tracks: [...numbered, ...more],
      permissions: { [MUSICBRAINZ_SOURCE_ID]: { status: 'permitted' } },
    },
    { provider, cachedProvider: provider },
  )
  assert.ok(changeSets.some((set) => set.operations.some((operation) => operation.kind === 'merge-albums')))
  assert.deepEqual(asked, [])

  // A song taken out of the album carries its title on, and by the song neither is sent.
  const assets = store.membersOf(id).map((member) => member.assetId)
  const { createdAlbumId } = store.commitChangeSet({
    id: 'split',
    author: { kind: 'user' },
    committedAt: T2 + 1,
    operations: [{ kind: 'split-album', albumId: id, assetIds: [assets[0]], fields: { title: 'Trip with Ada' } }],
  }).changeSet.operations[0]
  assert.ok(
    store.reconstruct.reconstructionCluster({ albumId: createdAlbumId }).albums.every((album) => album.titleMade),
  )
  assert.deepEqual(
    assets.map((assetId) => store.suggestions.albumContext(assetId)),
    [undefined, undefined, undefined, undefined],
  )
  store.commitChangeSet({
    id: 'confirm',
    author: { kind: 'user' },
    committedAt: T3,
    operations: [
      { kind: 'set-field', subject: { kind: 'album', id }, field: 'title', value: 'Trip with Ada', lock: true },
    ],
  })
  assert.deepEqual(await search({}), ['Trip with Ada'])
  assert.equal(store.suggestions.albumContext(assets[1]).title, 'Trip with Ada')
})
