import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createCatalogBridge } from '../shared/catalog-bridge.js'
import { runCatalogContractSuite } from '../shared/catalog-contract-suite.js'
import { CatalogDatabase } from './catalog-database.js'
import { nativeHistory, mergePlaylists } from './shared-library.js'
import { CATALOG_SCHEMA_VERSION, CatalogStore } from './catalog-store.js'

const T1 = 1000,
  T2 = 2000
const SIZE = 4096
const ENERGY = 80
const SUGGESTION_ALBUM_SCHEMA = 7 // before the suggestions kept their album
const FUTURE_VERSION = CATALOG_SCHEMA_VERSION + 1
const LEGACY_LOCATION_SCHEMA = 4
const temporary = () => mkdtempSync(path.join(os.tmpdir(), 'kept-catalog-'))
const folder = {
  id: 'folder-a',
  kind: 'local-folder',
  label: 'Music',
  evidenceClass: 'deterministic',
  licence: 'user',
  policy: { analysisAllowed: true, network: 'none' },
}
const navidrome = {
  id: 'navidrome',
  kind: 'navidrome',
  label: 'Navidrome',
  evidenceClass: 'deterministic',
  licence: 'user',
  policy: { analysisAllowed: true, network: 'lan' },
}
const snapshot = {
  sourceId: folder.id,
  providerSourceId: navidrome.id,
  observedAt: T1,
  rootAvailable: true,
  complete: true,
  files: [
    {
      path: 'Artist/Album/one.flac',
      contentHash: 'hash-one',
      size: SIZE,
      track: 1,
      providerTrackId: 'nd-one',
      providerAlbumId: 'nd-album',
    },
  ],
}

// The same suite as the fake, through the worker thread and a real library.sqlite.
runCatalogContractSuite('sqlite catalog service', () => {
  const directory = temporary()
  const file = path.join(directory, 'library.sqlite')
  let database = new CatalogDatabase(file)
  return {
    service: database.service,
    // The worker is closed and the file opened again, as a restart of the app does.
    restart: async () => {
      await database.close()
      database = new CatalogDatabase(file)
      return database.service
    },
    dispose: async () => {
      await database.close()
      rmSync(directory, { recursive: true, force: true })
    },
  }
})

test('the catalog survives a restart with its anchors, decisions and consent', (t) => {
  const directory = temporary()
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const file = path.join(directory, 'library.sqlite')
  let store = new CatalogStore(file)
  store.call('registerSource', folder)
  store.call('registerSource', navidrome)
  const {
    albumIds: [albumId],
    assetIds,
  } = store.call('ingestScan', snapshot)
  const album = { kind: 'album', id: albumId }
  store.call('recordUserDecision', { kind: 'trait', subject: album, trait: 'energy', value: ENERGY, decidedAt: T1 })
  store.call('recordUserDecision', { kind: 'favorite', subject: album, value: true, decidedAt: T1 })
  store.call('setConsent', { consent: 'online-lookups', value: 'granted', decidedAt: T1 })
  const before = store.call('getAlbum', { albumId })
  store.close()
  store = new CatalogStore(file)
  t.after(() => store.close())
  assert.equal(store.schemaVersion(), CATALOG_SCHEMA_VERSION)
  assert.deepEqual(store.call('getAlbum', { albumId }), before)
  assert.equal(before.album.traits.energy.value, ENERGY)
  assert.equal(before.album.favorite, true)
  assert.deepEqual(store.call('getConsent'), {
    'online-lookups': 'granted',
    acoustid: 'not-asked',
    spotify: 'not-asked',
  })
  assert.deepEqual(store.call('ingestScan', { ...snapshot, observedAt: T2 }), {
    assetIds,
    albumIds: [albumId],
    conflicts: [],
  })
  assert.deepEqual(store.call('resolveProviderId', { sourceId: navidrome.id, kind: 'album', externalId: 'nd-album' }), {
    subject: album,
  })
})

test('projections that were never written, or written in another format, are rebuilt on open', (t) => {
  const directory = temporary()
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const file = path.join(directory, 'library.sqlite')
  let store = new CatalogStore(file)
  store.call('registerSource', folder)
  store.call('registerSource', navidrome)
  const [tagged] = snapshot.files
  const {
    albumIds: [albumId],
  } = store.call('ingestScan', {
    ...snapshot,
    files: [{ ...tagged, tags: { title: 'One', artist: 'Artist', album: 'Album' } }],
  })
  store.call('commitChangeSet', {
    id: 'change-1',
    author: { kind: 'user' },
    operations: [{ kind: 'set-field', subject: { kind: 'album', id: albumId }, field: 'title', value: 'Renamed' }],
    committedAt: T2,
  })
  const before = store.call('getCatalogAlbum', { albumId })
  assert.equal(before.album.title, 'Renamed')
  store.close()
  // As a library from before the read model existed: nothing projected, nothing indexed.
  const raw = new DatabaseSync(file)
  raw.exec(
    "DELETE FROM album_projection; DELETE FROM search_rows; DELETE FROM catalog_fts; UPDATE catalog_meta SET value=0 WHERE key='projection_format'",
  )
  raw.close()
  store = new CatalogStore(file)
  t.after(() => store.close())
  const after = store.call('getCatalogAlbum', { albumId })
  assert.deepEqual(after.album, { ...before.album, version: after.version })
  assert.ok(after.version > before.version, 'every album counts as changed, so nothing computed earlier applies blind')
  assert.deepEqual(
    store.call('searchCatalog', { query: 'renamed' }).albums.map((album) => album.id),
    [albumId],
  )
  assert.deepEqual(store.call('verifyProjections'), { consistent: true, albums: 1, differing: [] })
})

test('upgrading a legacy catalog keeps its streams until ingest can replace them', async (t) => {
  const directory = temporary()
  const file = path.join(directory, 'library.sqlite')
  let database
  t.after(async () => {
    await database?.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const seed = new CatalogStore(file)
  seed.call('registerSource', folder)
  seed.call('registerSource', navidrome)
  const {
    albumIds: [albumId],
    assetIds: [assetId],
  } = seed.call('ingestScan', snapshot)
  const copy = { ...folder, id: 'legacy-copy' }
  const copyId = 'nd-copy'
  seed.call('registerSource', copy)
  seed.call('ingestScan', {
    ...snapshot,
    sourceId: copy.id,
    files: [{ ...snapshot.files[0], providerTrackId: copyId }],
  })
  seed.close()
  const raw = new DatabaseSync(file)
  // The old schema recorded track links on assets, with no per-location IDs.
  raw.exec(`
    ALTER TABLE locations DROP COLUMN legacy_playback;
    ALTER TABLE locations DROP COLUMN provider_source_id;
    ALTER TABLE locations DROP COLUMN provider_track_id;
    ALTER TABLE album_tracks DROP COLUMN scan_numbering;
    ALTER TABLE file_hashes DROP COLUMN file_version;
    DROP INDEX search_rows_artist;
    DROP TABLE suggestion_cache;
    DROP TABLE folder_placements; DROP TABLE song_rows; DROP TABLE sound_matches;
    DROP TABLE title_checks; DROP TABLE library_health;
    ALTER TABLE locations DROP COLUMN title_evidence;
    ALTER TABLE album_projection DROP COLUMN playable;
    DELETE FROM catalog_meta WHERE key='projection_format';
    PRAGMA user_version=${LEGACY_LOCATION_SCHEMA};
  `)
  raw.close()
  database = new CatalogDatabase(file)
  const bridge = createCatalogBridge(database.service)
  const expectStreams = async (...ids) => {
    const { album } = await bridge.catalogAlbum({ albumId })
    const links = ids.map((externalId) => ({ sourceId: navidrome.id, externalId }))
    assert.equal(album.tracks[0].availability, 'available')
    assert.deepEqual(album.tracks[0].links, links)
    assert.deepEqual((await bridge.playbackLinks({ assetIds: [assetId] })).links[assetId], links)
  }
  await expectStreams(copyId, snapshot.files[0].providerTrackId)
  await database.service.ingestScan({
    ...snapshot,
    sourceId: copy.id,
    observedAt: T2,
    rootAvailable: false,
    complete: false,
    files: [],
  })
  await expectStreams()
  const providerTrackId = 'nd-after-upgrade'
  await database.service.ingestScan({ ...snapshot, observedAt: T2, files: [{ ...snapshot.files[0], providerTrackId }] })
  await expectStreams(providerTrackId)
})

test('a commit that fails before it is durable leaves no change, no receipt and no projection', (t) => {
  const directory = temporary()
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const store = new CatalogStore(path.join(directory, 'library.sqlite'))
  t.after(() => store.close())
  store.call('registerSource', folder)
  store.call('registerSource', navidrome)
  const {
    albumIds: [albumId],
  } = store.call('ingestScan', snapshot)
  const change = {
    id: 'change-1',
    author: { kind: 'user' },
    operations: [{ kind: 'set-field', subject: { kind: 'album', id: albumId }, field: 'title', value: 'Renamed' }],
    committedAt: T2,
  }
  const before = store.call('getCatalogAlbum', { albumId })
  const { insertChangeSet } = store
  store.insertChangeSet = () => {
    throw new Error('disk full')
  }
  assert.throws(() => store.call('commitChangeSet', change), /disk full/)
  store.insertChangeSet = insertChangeSet
  assert.deepEqual(store.call('getCatalogAlbum', { albumId }), before)
  assert.equal(store.call('getAlbum', { albumId }).album.fields.title, undefined)
  assert.equal(store.call('listChangeSets', {}).total, 0)
  assert.equal(store.call('verifyProjections').consistent, true)
  // The same change set ID is free to be committed for real.
  const result = store.call('commitChangeSet', change)
  assert.deepEqual([result.status, result.replayed, result.version], ['applied', false, before.version + 1])
  assert.equal(store.call('getCatalogAlbum', { albumId }).album.title, 'Renamed')
})

test('a library from a newer schema is refused and left untouched', (t) => {
  const directory = temporary()
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const file = path.join(directory, 'library.sqlite')
  new CatalogStore(file).close()
  const raw = new DatabaseSync(file)
  raw.exec(`PRAGMA user_version=${FUTURE_VERSION}`)
  raw.close()
  assert.throws(() => new CatalogStore(file), /newer version of Kept/)
  const check = new DatabaseSync(file)
  t.after(() => check.close())
  assert.equal(check.prepare('PRAGMA user_version').get().user_version, FUTURE_VERSION)
  assert.equal(check.prepare('SELECT count(*) AS n FROM sources').get().n, 1)
})

test('the worker rejects unknown operations and a failed open rejects every call', async (t) => {
  const directory = temporary()
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const database = new CatalogDatabase(path.join(directory, 'library.sqlite'))
  await assert.rejects(database.client.call('dropEverything'), /Unknown catalog operation/)
  await database.close()
  await assert.rejects(database.service.getConsent(), /closing/)
  const broken = new CatalogDatabase(path.join(directory, 'missing-folder', 'library.sqlite'))
  await assert.rejects(broken.service.getConsent())
  await broken.close()
})

test('the scanner remembers and prunes file hashes per source', (t) => {
  const directory = temporary()
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const store = new CatalogStore(path.join(directory, 'library.sqlite'))
  t.after(() => store.close())
  store.call('registerSource', folder)
  const entry = (name, modifiedMs = T1) => ({
    path: `${name}.mp3`,
    fileSize: SIZE,
    modifiedMs,
    contentHash: `hash-${name}`,
    size: SIZE,
  })
  store.call('storeFileHashes', { sourceId: folder.id, entries: [entry('one'), entry('two')] })
  store.call('storeFileHashes', { sourceId: folder.id, entries: [entry('one', T2)], prune: true })
  assert.deepEqual(store.call('fileHashes', { sourceId: folder.id }), { entries: [entry('one', T2)] })
  assert.throws(() => store.call('fileHashes', { sourceId: 'folder-none' }), /^Error: unknown-source:/)
})

test('a catalog saved before suggestions kept the album they read gains the column and keeps its answers', (t) => {
  const directory = temporary()
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const file = path.join(directory, 'library.sqlite')
  new CatalogStore(file).close()
  const raw = new DatabaseSync(file)
  raw.exec(`
    ALTER TABLE suggestion_cache DROP COLUMN album;
    DROP TABLE folder_placements; DROP TABLE song_rows; DROP TABLE sound_matches;
    DROP TABLE title_checks; DROP TABLE library_health;
    ALTER TABLE locations DROP COLUMN title_evidence;
    ALTER TABLE album_projection DROP COLUMN playable;
    INSERT INTO suggestion_cache(asset_id, source_id, query, candidates, fetched_at, issued) VALUES('asset:old', 'musicbrainz', 'q', '[]', ${T1}, ${T1});
    PRAGMA user_version=${SUGGESTION_ALBUM_SCHEMA};
  `)
  raw.close()
  const store = new CatalogStore(file)
  t.after(() => store.close())
  assert.equal(store.schemaVersion(), CATALOG_SCHEMA_VERSION)
  assert.deepEqual(
    store.all('SELECT asset_id, album FROM suggestion_cache').map((row) => ({ ...row })),
    [{ asset_id: 'asset:old', album: null }],
  )
})

test('native inventory keeps an existing album and route intact and indexes new records without a server', (t) => {
  const store = new CatalogStore(':memory:')
  t.after(() => store.close())
  for (const source of [folder, navidrome]) store.registerSource(source)
  store.ingestScan({
    ...snapshot,
    files: [{ ...snapshot.files[0], tags: { album: 'Initial title', albumArtist: 'Initial artist' } }],
  })
  const [original] = store.playbackSnapshot().albums
  const { path, contentHash, size } = snapshot.files[0]
  const cover = 'kept:' + 'a'.repeat(64)
  const native = {
    ...snapshot,
    providerSourceId: folder.id,
    observedAt: T2,
    files: [
      { path, contentHash, size, providerAlbumId: 'local-one', tags: { title: 'Different scanner title' } },
      {
        path: 'new.flac',
        contentHash: 'hash-two',
        size,
        providerAlbumId: 'local-two',
        tags: { album: 'Synthetic album', title: 'Tone', cover },
      },
    ],
  }
  store.ingestScan(native)
  const { albums } = store.playbackSnapshot()
  assert.equal(albums.length, 2)
  assert.deepEqual(
    albums.find((a) => a.id === original.id),
    original,
  )
  const added = albums.find((a) => a.id !== original.id)
  assert.equal(added.cover, cover)
  assert.equal(added.tracks[0].title, 'Tone')
  store.ingestScan({ ...native, observedAt: T2 + 1, complete: false, files: [] })
  assert.equal(store.playbackSnapshot().albums.length, 2)
  store.ingestScan({ ...native, observedAt: T2 + 2, files: [native.files[0]] })
  assert.deepEqual(store.playbackSnapshot().albums, [original])
  store.ingestScan({
    ...native,
    observedAt: T2 + 3,
    files: [
      native.files[0],
      {
        ...native.files[1],
        contentHash: 'hash-three',
        providerAlbumId: 'local-one',
        tags: { title: 'Guest', artist: 'Other artist', album: 'Other title' },
      },
    ],
  })
  const expanded = store.playbackSnapshot().albums
  assert.equal(expanded.length, 1)
  assert.equal(expanded[0].id, original.id)
  assert.equal(expanded[0].title, original.title)
  assert.equal(expanded[0].artist, original.artist)
  assert.equal(expanded[0].tracks.length, original.tracks.length + 1)
  store.ingestScan({ ...native, rootAvailable: false, complete: false, files: [] })
  assert.deepEqual(store.playbackSnapshot().offline, [folder.id])
  assert.deepEqual(store.playbackSnapshot().albums, [])
  store.ingestScan(native)
  assert.deepEqual(store.playbackSnapshot().offline, [])
})

test('legacy import reads only the signed-in account and preserves repeated positions', async (t) => {
  const root = temporary()
  const file = path.join(root, 'old.db')
  const source = new DatabaseSync(file)
  source.exec(`
    CREATE TABLE library(id INTEGER, path TEXT);
    CREATE TABLE media_file(id TEXT, path TEXT, library_id INTEGER, size INTEGER, updated_at TEXT, missing INTEGER);
    INSERT INTO library VALUES (1,'direct'), (2,'old/Music/music-folders');
    INSERT INTO media_file VALUES
      ('x','one.flac',1,${SIZE},'1970-01-01 00:00:01.000000000+00:00',0),
      ('y','folder-a/one.flac',2,${SIZE},'1970-01-01 00:00:01+00:00',0),
      ('changed','one.flac',1,${SIZE},'1970-01-01 00:00:02+00:00',0),
      ('other','folder-b/one.flac',2,${SIZE},'1970-01-01 00:00:01+00:00',0);
    CREATE TABLE user(id TEXT, user_name TEXT);
    CREATE TABLE playlist(id TEXT, name TEXT, owner_id TEXT, song_count INTEGER, updated_at TEXT);
    CREATE TABLE playlist_tracks(id INTEGER, playlist_id TEXT, media_file_id TEXT);
    INSERT INTO user VALUES ('a','admin'), ('b','other');
    INSERT INTO playlist VALUES ('one','List','a',3,'today'), ('two','Hidden','b',1,'today');
    INSERT INTO playlist_tracks VALUES (2,'one','y'), (1,'one','x'), (3,'one','x'), (1,'two','z');
  `)
  source.close()
  const catalog = new CatalogDatabase(path.join(root, 'catalog.sqlite'))
  t.after(async () => {
    await catalog.close()
    rmSync(root, { recursive: true, force: true })
  })
  assert.equal(catalog.service.legacyPlaylists, undefined)
  await catalog.store.registerSource(folder)
  const song = { ...snapshot.files[0], path: 'one.flac', providerTrackId: undefined }
  const {
    assetIds: [id],
  } = await catalog.store.ingestScan({ ...snapshot, providerSourceId: folder.id, files: [song] })
  await catalog.store.storeFileHashes({ sourceId: folder.id, entries: [{ ...song, fileSize: SIZE, modifiedMs: T1 }] })
  const request = {
    file,
    username: 'admin',
    roots: [['direct', folder.id]],
  }
  await catalog.store.ingestScan({ ...snapshot, providerSourceId: folder.id, rootAvailable: false, files: [] })
  assert.equal((await catalog.store.legacyPlaylists({ ...request, username: 'empty' })).pending, true)
  await catalog.store.ingestScan({ ...snapshot, providerSourceId: folder.id, files: [song] })
  assert.deepEqual(await catalog.store.legacyPlaylists({ ...request, historyOnly: true }), {
    pending: false,
    lists: [],
  })
  const { lists } = await catalog.store.legacyPlaylists(request)
  const pairs = await catalog.store.legacyAssets({ ids: ['x', 'y', 'changed', 'other'] })
  assert.deepEqual(pairs, [
    ['x', id],
    ['y', id],
  ])
  assert.deepEqual(mergePlaylists(pairs, lists, []).lists[0].ids, [id, id, id])
  const track = { rawId: 'x', source: 'local', available: true }
  const queue = [track, { ...track, rawId: 'changed' }, { ...track }, { ...track, source: 'spotify' }]
  const context = { queue, permutation: [2, 0, 1, 3], order: 'shuffle' }
  const page = await nativeHistory({ entries: [{ context, index: 2 }] }, catalog.store)
  const [played] = page.entries
  assert.deepEqual(played.context.permutation, [2, 0, 1, 3])
  assert.deepEqual(played.context.queue[played.index].catalogRef, { kind: 'asset', id })
  assert.deepEqual(
    queue.map((song) => song.rawId),
    [id, 'changed', id, 'x'],
  )
  assert.equal(queue[1].available, false)
  assert.deepEqual(
    lists.map((list) => list.entries),
    [['x', 'y', 'x']],
  )
})

test('playlist recovery keeps provider identities through a native rename and an offline drive', async (t) => {
  const root = temporary()
  const catalog = new CatalogDatabase(path.join(root, 'catalog.sqlite'))
  t.after(async () => {
    await catalog.close()
    rmSync(root, { recursive: true, force: true })
  })
  const { store } = catalog
  await store.registerSource(folder)
  await store.registerSource(navidrome)
  const { assetIds } = await store.ingestScan(snapshot)
  const files = [{ ...snapshot.files[0], path: 'renamed.flac', providerTrackId: undefined }]
  await store.ingestScan({ ...snapshot, providerSourceId: folder.id, observedAt: T2, files })
  const ids = ['nd-one', 'missing']
  const expected = [['nd-one', assetIds[0]]]
  assert.deepEqual(await store.legacyAssets({ ids }), expected)
  await store.ingestScan({ ...snapshot, rootAvailable: false, files: [], observedAt: T2 + 1 })
  assert.deepEqual(await store.legacyAssets({ ids }), expected)
})
