import { useViewport } from './test-viewport'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, cleanup } from 'vitest-browser-svelte'
import { tick } from 'svelte'
import type { SubsonicAPI } from 'subsonic-api'
import { session } from './api.svelte'
import { registerWallRest } from './browse-source'
import {
  library,
  mountCollections,
  pick,
  playDisplayed,
  gridFor,
  setMode,
  songsOf,
  tileIdOf,
  watchCatalog,
} from './library.svelte'
import { catalogSearch, disposeCatalogSearch, moreCatalogSearch, startCatalogSearch } from './catalog-search.svelte'
import { catalogSource, primePlayback, setCatalogEnabled } from './catalog-source.svelte'
import {
  collectionPlayback,
  disposePlayback,
  enqueue,
  play,
  player,
  next,
  prev,
  setOrder,
  replayHistory,
} from './player.svelte'
import { watchQueueMetadata } from './queue-metadata.svelte'
import Queue from './Queue.svelte'
import { trackSleeve } from './sleeves.svelte'
import { selectEdition } from './sleeve-preferences.svelte'
import { listeningHistory } from './listening-history.svelte'
import { playbackResolver, resolveTrackPlayback } from './playback-ref'
import { albumPlays, catalog, metadata, saveMetadata, syncDecisions, loadCatalog } from './discovery.svelte'
import { activity, loadActivity, resetActivity, undoActivity } from './activity.svelte'
import {
  createCatalogBridge,
  createFakeCatalogService,
  type CatalogBridge,
  type CatalogService,
  type ScanFile,
  type SuggestedTrack,
} from './catalog'
import type { JobsStatus } from './jobs.svelte'
import AlbumReview from './album-review.svelte'
import ActivityPanel from './activity-panel.svelte'
import CollectionDetails from './CollectionDetails.svelte'
import Settings from './Settings.svelte'
import Grid from './Grid.svelte'

const T1 = 1000,
  T2 = 2000
const SIZE = 4096
const SEARCH_SETTLE = 400,
  SAVE_DELAY = 300
// A background refresh is debounced and then reads the whole catalog; under a loaded browser that outlasts waitFor's 1 s default.
const REFRESH_WAIT = { timeout: 5000 }
const ADOPT_SETTLE = 700

const MANY_ALBUMS = 60
const policy = { analysisAllowed: true, network: 'none' } as const
const route = { kind: 'route', id: 'route-release' } as const
type Bridge = NonNullable<Window['musicCatalog']>
const ok = <T>(value: T) => ({ status: 'ok', ...value })
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((yes) => {
    resolve = yes
  })
  return { promise, resolve }
}
const song = (name: string, album: string, track: number, tags: ScanFile['tags']): ScanFile => ({
  path: `${album}/${name}.flac`,
  contentHash: `hash-${album}-${name}`,
  size: SIZE,
  track,
  providerTrackId: `song-${album}-${name}`,
  providerAlbumId: album,
  tags,
})
const record = { album: 'Record', albumArtist: 'Band', artist: 'Band', year: 1999, genre: 'Rock' }
const LIBRARY = [
  song('one', 'nd-record', 1, { ...record, title: 'First' }),
  song('two', 'nd-record', 2, { ...record, title: 'Second' }),
  song('solo', 'nd-other', 1, { album: 'Another', artist: 'Aardvark', title: 'Morning light' }),
]
// What the music server lists for the same files, under its own IDs and with a title of its own.
const serverAlbums = [
  { id: 'nd-record', name: 'Record (server)', artist: 'Band', songCount: 2 },
  { id: 'nd-other', name: 'Another (server)', artist: 'Aardvark', songCount: 1 },
]
const api = (overrides: Record<string, unknown> = {}) =>
  ({
    getPlaylists: vi.fn(async () => ok({ playlists: { playlist: [{ id: 'pl', name: 'Mix', songCount: 1 }] } })),
    getPlaylist: vi.fn(async () =>
      ok({
        playlist: {
          entry: [
            {
              id: 'song-nd-record-one',
              title: 'First',
              albumId: 'nd-record',
              album: 'Record (server)',
              artist: 'Band',
            },
          ],
        },
      }),
    ),
    getAlbum: vi.fn(async () =>
      ok({
        album: {
          song: [
            {
              id: 'song-nd-record-one',
              title: 'First',
              albumId: 'nd-record',
              album: 'Record (server)',
              artist: 'Band',
            },
          ],
        },
      }),
    ),
    getAlbumList2: vi.fn(async () => ok({ albumList2: { album: serverAlbums } })),
    search3: vi.fn(async () => ok({ searchResult3: {} })),
    scrobble: vi.fn(async () => ok({})),
    ...overrides,
  }) as unknown as SubsonicAPI
class TestAudio extends EventTarget {
  static made: TestAudio[] = []
  src = ''
  paused = true
  currentTime = 0
  duration = 180
  volume = 1
  constructor() {
    super()
    TestAudio.made.push(this)
  }
  async play() {
    this.paused = false
    this.dispatchEvent(new Event('play'))
  }
  pause() {
    this.paused = true
    this.dispatchEvent(new Event('pause'))
  }
  load() {}
  removeAttribute() {
    this.src = ''
  }
}

let service: CatalogService,
  bridge: CatalogBridge,
  clock = T2
const listeners = new Set<() => void>()
const changed = () => {
  for (const listener of [...listeners]) listener()
}
const scan = (files: ScanFile[], observedAt = T1) =>
  service.ingestScan({
    sourceId: 'folder-a',
    providerSourceId: 'navidrome',
    observedAt,
    rootAvailable: true,
    complete: true,
    files,
  })
const install = (overrides: Partial<Bridge> = {}) => {
  window.musicCatalog = {
    ...bridge,
    onChange: (callback) => {
      listeners.add(callback)
      return () => {
        listeners.delete(callback)
      }
    },
    ...overrides,
  }
}
const jobs = (queued: number) => {
  window.musicJobs = {
    reportPlayback() {},
    status: async (): Promise<JobsStatus> => ({
      mode: 'idle',
      classes: { hash: { queued, running: 0, done: 0, failed: 0 } },
    }),
    onChange: () => () => {},
    analysisCoverage: async () => undefined,
    pauseAnalysis: async () => ({ mode: 'idle', classes: {} }),
    restartAnalysis: async () => undefined,
  }
}
const anchor = async (providerAlbumId: string) => (await bridge.albums()).albums[providerAlbumId].albumId
const tileOf = (title: string) => library.tiles.find((tile) => tile.title === title)!
const propose = async (id: string, operations: Parameters<CatalogService['commitChangeSet']>[0]['operations']) =>
  service.commitChangeSet({
    id,
    author: route,
    operations,
    evidence: [{ supports: true, sourceId: 'musicbrainz' }],
    baseVersion: (await service.listCatalogAlbums({})).version,
    committedAt: ++clock,
  })
const settled = () => vi.waitFor(() => expect(catalogSearch.loading).toBe(false), { timeout: SEARCH_SETTLE * 3 })

beforeEach(async () => {
  playbackResolver.clear()
  vi.stubGlobal('Audio', TestAudio)
  TestAudio.made = []
  service = createFakeCatalogService()
  await service.registerSource({
    id: 'folder-a',
    kind: 'local-folder',
    label: 'Music',
    evidenceClass: 'deterministic',
    licence: 'user',
    policy,
  })
  await service.registerSource({
    id: 'navidrome',
    kind: 'navidrome',
    label: 'Navidrome',
    evidenceClass: 'deterministic',
    licence: 'user',
    policy: { analysisAllowed: true, network: 'lan' },
  })
  await service.registerSource({
    id: 'musicbrainz',
    kind: 'musicbrainz',
    label: 'MusicBrainz',
    evidenceClass: 'deterministic',
    licence: 'CC0-1.0',
    policy: { analysisAllowed: false, network: 'internet', consent: 'online-lookups' },
  })
  await scan(LIBRARY)
  clock = T2
  bridge = createCatalogBridge(service, { now: () => ++clock })
  session.api = api()
  session.username = crypto.randomUUID()
  session.base = 'http://localhost:1234'
  session.authQs = 'u=me'
  library.tiles = []
  library.revision = 0
  library.details = undefined
  library.mode = 'albums'
  player.queue = []
  player.index = -1
  player.order = 'normal'
  player.collectionOperations = []
  player.error = ''
  player.view = ''
  player.queueOpen = false
  setCatalogEnabled(true)
  loadCatalog()
  catalog.items = {}
  catalog.estimated = {}
  catalog.stats = {}
  catalog.error = ''
})
afterEach(async () => {
  cleanup()
  disposeCatalogSearch()
  disposePlayback()
  resetActivity()
  await new Promise((resolve) => setTimeout(resolve, SAVE_DELAY))
  listeners.clear()
  delete window.musicCatalog
  delete window.musicJobs
  session.api = null
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('which catalog the window browses', () => {
  it('browses the library catalog through the bridge, with anchors as album IDs and the server links for covers', async () => {
    install()
    jobs(0)
    await setMode('albums')
    expect([catalogSource.active, catalogSource.fallback]).toEqual(['virtual', ''])
    const recordId = await anchor('nd-record')
    // In the artist order the wall sorts by, with the titles the library holds, not the server's.
    expect(library.tiles.map((tile) => [tile.title, tile.sub, tile.count])).toEqual([
      ['Another', 'Aardvark', 1],
      ['Record', 'Band', 2],
    ])
    const tile = tileOf('Record')
    expect([tile.id, tile.rawId, tile.aliases]).toEqual([
      `local:album:${recordId}`,
      recordId,
      ['local:album:nd-record'],
    ])
    expect(tile.cover).toBe('http://localhost:1234/rest/getCoverArt?id=al-nd-record&size=300&u=me')
    expect(session.api!.getAlbumList2).not.toHaveBeenCalled()
    // Playlists stay with the music server, also while albums come from the library.
    await setMode('playlists')
    expect(library.tiles.map((item) => [item.id, item.title])).toEqual([['local:playlist:pl', 'Mix']])
    expect(catalogSource.active).toBe('virtual')
  })

  it('leaves out albums whose drive is away without falling back to the server, and brings them back with it', async () => {
    install()
    jobs(0)
    await service.ingestScan({ sourceId: 'folder-a', observedAt: T2, rootAvailable: false, complete: false, files: [] })
    await setMode('albums')
    expect([catalogSource.active, library.tiles.length]).toEqual(['virtual', 0])
    const stop = watchCatalog()
    await scan(LIBRARY, ++clock)
    changed()
    await vi.waitFor(() => expect(library.tiles.map((tile) => tile.title)).toEqual(['Another', 'Record']), REFRESH_WAIT)
    stop()
  })

  it('takes over from the music server once the files are read, but not under a user who scrolled', async () => {
    install()
    jobs(2)
    await setMode('albums')
    expect(catalogSource.fallback).toBe('catching-up')
    let resting = false
    const forget = registerWallRest(() => resting),
      stop = watchCatalog()
    jobs(0)
    changed()
    await new Promise((resolve) => setTimeout(resolve, ADOPT_SETTLE))
    expect(catalogSource.active).toBe('navidrome')
    resting = true
    await vi.waitFor(() => expect(catalogSource.active).toBe('virtual'), REFRESH_WAIT)
    stop()
    forget()
  })

  it('waits for an artist filter to clear before adopting the newly ready catalog', async () => {
    session.api = api({ getArtist: async () => ok({ artist: { album: [serverAlbums[0]] } }) })
    install()
    jobs(2)
    await setMode('albums')
    const stop = watchCatalog()
    try {
      await pick({
        id: 'local:artist:band',
        rawId: 'band',
        source: 'local',
        kind: 'artist',
        title: 'Band',
        sub: 'Artist',
        cover: '',
        count: 1,
        available: true,
      })
      jobs(0)
      changed()
      await new Promise((resolve) => setTimeout(resolve, ADOPT_SETTLE))
      expect(library.artistFilter).toBe('Band')
      expect(catalogSource.active).toBe('navidrome')
      library.artistFilter = ''
      await vi.waitFor(() => expect(catalogSource.active).toBe('virtual'), REFRESH_WAIT)
    } finally {
      stop()
    }
  })

  it('falls back to the music server without the bridge, with the setting off, while empty, while files are read and when the bridge fails', async () => {
    const served = () => library.tiles.map((tile) => tile.id)
    const fromServer = ['local:album:nd-record', 'local:album:nd-other']
    // A browser or a phone: no bridge.
    await setMode('albums')
    expect([catalogSource.active, catalogSource.fallback, served()]).toEqual(['navidrome', 'unavailable', fromServer])
    // An older desktop build: the bridge without the read model.
    install({ catalogAlbums: undefined })
    await setMode('albums')
    expect([catalogSource.active, catalogSource.fallback, served()]).toEqual(['navidrome', 'unavailable', fromServer])
    // The first scan has not been read yet.
    install({ catalogAlbums: async () => ({ albums: [], total: 0, version: 0 }) })
    await setMode('albums')
    expect([catalogSource.active, catalogSource.fallback, served()]).toEqual(['navidrome', 'empty', fromServer])
    // Files are still being read: the library lists only some albums.
    install()
    jobs(3)
    await setMode('albums')
    expect([catalogSource.active, catalogSource.fallback, served()]).toEqual(['navidrome', 'catching-up', fromServer])
    // The bridge answers the first question and then fails.
    jobs(0)
    const real = bridge.catalogAlbums
    install({
      catalogAlbums: vi.fn(real).mockImplementationOnce(real).mockRejectedValueOnce(new Error('The library is closed')),
    })
    await setMode('albums')
    expect([catalogSource.active, catalogSource.fallback, served(), library.error]).toEqual([
      'navidrome',
      'failed',
      fromServer,
      '',
    ])
    install({
      catalogAlbums: async () => {
        throw new Error('The library is closed')
      },
    })
    await setMode('albums')
    expect([catalogSource.active, catalogSource.fallback, served()]).toEqual(['navidrome', 'failed', fromServer])
    // The setting, last: the bridge works and is not asked.
    const asked = vi.fn(real)
    install({ catalogAlbums: asked })
    setCatalogEnabled(false)
    await setMode('albums')
    expect([catalogSource.active, catalogSource.fallback, served(), asked.mock.calls.length]).toEqual([
      'navidrome',
      'off',
      fromServer,
      0,
    ])
    setCatalogEnabled(true)
    await setMode('albums')
    expect(catalogSource.active).toBe('virtual')
  })

  it('keeps the albums on screen when a refresh of the library catalog fails, and does not swap catalogs', async () => {
    const real = bridge.catalogAlbums,
      pages = vi.fn(real)
    install({ catalogAlbums: pages })
    jobs(0)
    await setMode('albums')
    const shown = library.tiles
    pages.mockRejectedValueOnce(new Error('The library is busy'))
    await setMode('albums', true)
    expect([library.tiles, catalogSource.active, library.error]).toEqual([shown, 'virtual', 'The library is busy'])
    expect(session.api!.getAlbumList2).not.toHaveBeenCalled()
    await setMode('albums', true)
    expect([library.tiles.map((tile) => tile.id), library.error]).toEqual([shown.map((tile) => tile.id), ''])
  })

  it('offers the choice in Settings on the desktop and loads the library again when it changes', async () => {
    install()
    jobs(0)
    await setMode('albums')
    render(Settings, { coversOnly: false, motion: false, initialTab: 'library', onclose: () => {} })
    const row = () =>
      [...document.querySelectorAll('.setting')].find((item) => item.textContent?.includes('as Kept identified them'))!
    const box = () => row().querySelector('input')!
    // Not something to meet at first sight.
    const advanced = row().closest('details')!
    expect([advanced.open, advanced.querySelector('summary')?.textContent]).toEqual([false, 'Advanced'])
    expect([box().checked, row().querySelector('[role=status]')?.textContent]).toEqual([true, ''])
    box().click()
    await vi.waitFor(() =>
      expect(library.tiles.map((tile) => tile.title)).toEqual(['Record (server)', 'Another (server)']),
    )
    expect([
      catalogSource.active,
      localStorage.getItem('library.catalog'),
      row().querySelector('[role=status]')?.textContent,
    ]).toEqual(['navidrome', 'navidrome', ''])
    box().click()
    await vi.waitFor(() => expect(library.tiles.map((tile) => tile.title)).toEqual(['Another', 'Record']))
    expect(localStorage.getItem('library.catalog')).toBeNull()
  })
})

describe('browse, search and details on the same anchor', () => {
  it('agree on the title and the track list, also after a correction', async () => {
    install()
    jobs(0)
    const recordId = await anchor('nd-record')
    await bridge.setField({ albumId: recordId, field: 'title', value: 'Record (Remastered)' })
    await setMode('albums')
    const tile = tileOf('Record (Remastered)')
    const tracks = await songsOf(tile)
    expect(tracks.map((track) => [track.title, track.album, track.albumId])).toEqual([
      ['First', 'Record (Remastered)', tile.id],
      ['Second', 'Record (Remastered)', tile.id],
    ])
    // The album found by its new title is the very tile the wall shows.
    startCatalogSearch('remastered', 'all')
    await settled()
    expect(catalogSearch.collections).toEqual([tile])
    // A track found by its title is the track of the album details, played from that album.
    startCatalogSearch('second', 'all')
    await settled()
    const [found] = catalogSearch.tracks
    expect([found.id, found.rawId, found.album, found.cover, found.playbackOrigin]).toEqual([
      tracks[1].id,
      tracks[1].rawId,
      tracks[1].album,
      tracks[1].cover,
      tile,
    ])
    expect(catalogSearch.collections).toEqual([tile])
    // The artist found opens the same album.
    startCatalogSearch('band', 'all')
    await settled()
    expect(catalogSearch.artists.map((item) => item.title)).toEqual(['Band'])
    await pick(catalogSearch.artists[0])
    expect(library.artistAlbums).toEqual(new Set([tile.id]))
    expect(library.tiles).toHaveLength(2)
    // The details view lists the same tracks under the same title.
    render(CollectionDetails, { tile, onclose: () => {} })
    await vi.waitFor(() =>
      expect([...document.querySelectorAll('.track-name')].map((row) => row.textContent)).toEqual(['First', 'Second']),
    )
    expect(document.querySelector('h1')?.textContent).toBe('Record (Remastered)')
  })

  it('loads more search results page by page and keeps the rows already shown in place', async () => {
    const PAGE = 50,
      TOTAL = 120
    await scan(
      [
        ...LIBRARY,
        ...Array.from({ length: TOTAL }, (_, index) =>
          song(`t${index}`, 'nd-long', index + 1, {
            album: 'Long',
            artist: 'Band',
            title: `Take ${String(index).padStart(3, '0')}`,
          }),
        ),
      ],
      T2,
    )
    const search = vi.fn(bridge.catalogSearch)
    install({ catalogSearch: search })
    jobs(0)
    await setMode('albums')
    startCatalogSearch('take', 'all')
    await settled()
    expect([catalogSearch.tracks.length, catalogSearch.moreLocal]).toEqual([PAGE, true])
    const first = catalogSearch.tracks.map((track) => track.id)
    moreCatalogSearch()
    await settled()
    expect(catalogSearch.tracks.map((track) => track.id).slice(0, PAGE)).toEqual(first)
    expect(catalogSearch.tracks.length).toBe(PAGE * 2)
    // Only the kind with more to give is asked again.
    expect(search.mock.calls.at(-1)![0]).toEqual({
      query: 'take',
      albums: undefined,
      artists: undefined,
      tracks: { offset: PAGE, limit: PAGE },
    })
    moreCatalogSearch()
    await settled()
    expect([
      catalogSearch.tracks.length,
      catalogSearch.moreLocal,
      new Set(catalogSearch.tracks.map((track) => track.id)).size,
    ]).toEqual([TOTAL, false, TOTAL])
  })

  it('continues through the displayed albums and lets the card play only one album', async () => {
    await useViewport('desktop')
    install()
    jobs(0)
    await setMode('albums')
    render(Grid, { tiles: library.tiles, onpick: pick, hidden: false })
    await tick()
    const first = document.querySelector<HTMLElement>('.tile-wrap')!
    first.querySelector<HTMLButtonElement>('.tile-play button')!.click()
    await vi.waitFor(() =>
      expect(player.queue.map((track) => track.title)).toEqual(['Morning light', 'First', 'Second']),
    )
    next()
    await vi.waitFor(() => expect(player.song?.title).toBe('First'))
    prev()
    expect(player.song?.title).toBe('Morning light')
    first.querySelector<HTMLButtonElement>('[aria-label^="Play only this album"]')!.click()
    await vi.waitFor(() => expect(player.queue.map((track) => track.title)).toEqual(['Morning light']))
    expect(library.details).toBeUndefined()
  })

  it('starts at the selected result and replays random draws in listening order', async () => {
    install()
    jobs(0)
    await setMode('albums')
    const view = [tileOf('Another'), tileOf('Record')]
    await playDisplayed(view[1], view)
    await vi.waitFor(() => expect(player.playing).toBe(true))
    await vi.waitFor(() =>
      expect(player.queue.map((track) => track.title)).toEqual(['First', 'Second', 'Morning light']),
    )
    const initial = listeningHistory.entries[0]
    setOrder('random', () => gridFor(view))
    view.length = 0
    next()
    await vi.waitFor(() => expect(player.index === 1 && player.playing).toBe(true))
    next()
    await vi.waitFor(() => expect(player.index === 2 && player.playing).toBe(true))
    const sequence = player.queue.map((track) => track.title)
    expect(sequence.slice(1).sort()).toEqual(['Morning light', 'Second'])
    prev()
    expect(player.song?.title).toBe(sequence[1])
    next()
    expect(player.song?.title).toBe(sequence[2])
    replayHistory(initial)
    expect(player.song?.title).toBe(sequence[0])
    next()
    expect(player.song?.title).toBe(sequence[1])
    next()
    expect(player.song?.title).toBe(sequence[2])
  })

  it('plays a catalog track through its server link without asking the catalog at play time', async () => {
    const album = vi.fn(bridge.catalogAlbum)
    install({ catalogAlbum: album })
    jobs(0)
    await setMode('albums')
    const tile = tileOf('Record'),
      tracks = await songsOf(tile)
    const asked = album.mock.calls.length
    expect(tracks.map((track) => resolveTrackPlayback(track))).toEqual([
      { kind: 'navidrome-stream', songId: 'song-nd-record-one' },
      { kind: 'navidrome-stream', songId: 'song-nd-record-two' },
    ])
    await pick(tile)
    await vi.waitFor(() => expect(player.playing).toBe(true))
    expect(player.song?.catalogRef).toEqual({ kind: 'asset', id: tracks[0].rawId })
    expect(TestAudio.made.some((audio) => audio.src.includes('/rest/stream?id=song-nd-record-one&'))).toBe(true)
    expect(collectionPlayback(tile).current).toBe(true)
    // pick listed the album once more; starting the track asked nothing further.
    expect(album.mock.calls.length).toBe(asked + 1)
  })

  it('drops stale provider album titles when a playlist stays open across account changes', async () => {
    install()
    jobs(0)
    await setMode('albums')
    const album = { ...tileOf('Record'), id: 'spotify:album:record', source: 'spotify' as const, aliases: [] }
    try {
      mountCollections([album])
      await setMode('playlists')
      const [song] = await songsOf(tileOf('Mix'))
      const remote = { ...song, source: album.source, albumId: album.id, album: 'Track title fallback', cover: '' }
      mountCollections([{ ...album, title: 'Updated album' }])
      expect(trackSleeve(remote)?.title).toBe('Updated album')
      mountCollections([])
      expect(trackSleeve(remote)?.title).toBe(remote.album)
    } finally {
      mountCollections([])
    }
  })

  it('keeps a remixed catalog sleeve when the playlist uses the server album name and ID', async () => {
    install()
    jobs(0)
    await setMode('albums')
    const album = tileOf('Record')
    selectEdition(album.id, 'new')
    await setMode('playlists')
    const [song] = await songsOf(tileOf('Mix'))
    const illustrated = { ...song, cover: '/server-art.png' }
    expect(trackSleeve(illustrated)).toEqual({ id: album.id, title: album.title })
    session.api = api()
    await setMode('playlists')
    expect(trackSleeve(illustrated)).toBeUndefined()
  })

  it('answers to the server ID of an album: playing from a playlist lights the catalog tile, and its plays count', async () => {
    install()
    jobs(0)
    await setMode('albums')
    const tile = tileOf('Record')
    expect([tileIdOf('local:album:nd-record'), tileIdOf('local:album:unknown'), tileIdOf(undefined)]).toEqual([
      tile.id,
      'local:album:unknown',
      undefined,
    ])
    player.queue = [
      {
        id: 'local:track:song-nd-record-one',
        rawId: 'song-nd-record-one',
        source: 'local',
        title: 'First',
        albumId: 'local:album:nd-record',
        cover: '',
        available: true,
      },
    ]
    player.index = 0
    expect(collectionPlayback(tile).current).toBe(true)
    expect(collectionPlayback(tileOf('Another')).current).toBe(false)
    catalog.stats = { 'local:album:nd-record': { plays: 3, lastPlayed: T1 }, [tile.id]: { plays: 2, lastPlayed: T2 } }
    expect([albumPlays(tile), albumPlays(tileOf('Another'))]).toEqual([5, 0])
  })

  it('keeps hand-set tags and favourites on the anchor, and shows the genre and year of the catalog', async () => {
    install()
    jobs(0)
    await setMode('albums')
    const tile = tileOf('Record'),
      recordId = tile.rawId
    saveMetadata(tile.id, { favorite: true, traits: { energy: 80 } })
    await vi.waitFor(async () =>
      expect((await bridge.catalogAlbum({ albumId: recordId })).album).toMatchObject({
        favorite: true,
        traits: { energy: { value: 80, provenance: 'hand-set' } },
      }),
    )
    // The same decisions show under the server's ID, for when the app falls back to its list.
    catalog.items = {}
    await syncDecisions()
    expect([catalog.items[tile.id], catalog.items['local:album:nd-record']]).toEqual([
      { favorite: true, traits: { energy: 80 }, colorReady: false },
      { favorite: true, traits: { energy: 80 }, colorReady: false },
    ])
    // A genre typed on this device long ago does not hide what the catalog says, and fills in where it says nothing.
    catalog.items['local:album:nd-record'] = { genres: ['Typed'], year: 1901 }
    catalog.items['local:album:nd-other'] = { genres: ['Typed'], year: 1901 }
    expect([
      metadata(tile).genres,
      metadata(tile).year,
      metadata(tileOf('Another')).genres,
      metadata(tileOf('Another')).year,
    ]).toEqual([['Rock'], 1999, ['Typed'], 1901])
  })

  it('learns how tracks kept from an earlier run play before one is played', async () => {
    install()
    jobs(0)
    const { album } = await bridge.catalogAlbum({ albumId: await anchor('nd-other') })
    const kept = {
      id: 'local:track:x',
      rawId: album!.tracks[0].assetId,
      source: 'local' as const,
      title: 'Morning light',
      cover: '',
      available: true,
      catalogRef: { kind: 'asset' as const, id: album!.tracks[0].assetId },
    }
    expect(resolveTrackPlayback(kept)).toBeUndefined()
    await primePlayback([kept, { ...kept, catalogRef: { kind: 'asset', id: 'asset:gone' } }])
    expect(resolveTrackPlayback(kept)).toEqual({ kind: 'navidrome-stream', songId: 'song-nd-other-solo' })
  })
})

describe('priming playback', () => {
  it('reports failure so a caller can keep entries unavailable', async () => {
    install({
      playbackLinks: async () => {
        throw new Error('bridge down')
      },
    })
    jobs(0)
    const id = 'asset:never-seen'
    const kept = {
      id: 'local:track:y',
      rawId: id,
      source: 'local' as const,
      title: 'Morning light',
      cover: '',
      available: true,
      catalogRef: { kind: 'asset' as const, id },
    }
    expect(await primePlayback([kept])).toBe(false)
    expect(resolveTrackPlayback(kept)).toBeUndefined()
  })
})

describe('responses that arrive late', () => {
  it('ignores a library page superseded by a newer load', async () => {
    const real = bridge.catalogAlbums,
      gate = deferred<void>()
    let held = true
    install({
      catalogAlbums: async (request) => {
        const page = await real(request)
        if (held && request?.limit !== 1) {
          held = false
          await gate.promise
          return { ...page, albums: page.albums.map((album) => ({ ...album, title: 'Stale' })) }
        }
        return page
      },
    })
    jobs(0)
    const first = setMode('albums')
    await vi.waitFor(() => expect(held).toBe(false))
    await setMode('albums')
    const shown = library.tiles.map((tile) => tile.title)
    gate.resolve()
    await first
    await tick()
    expect(library.tiles.map((tile) => tile.title)).toEqual(shown)
    expect(shown).toEqual(['Another', 'Record'])
  })

  it('ignores search results for a query the user has moved on from', async () => {
    const real = bridge.catalogSearch,
      gate = deferred<void>()
    install({
      catalogSearch: async (request) => {
        if (request.query === 'record') await gate.promise
        return real(request)
      },
    })
    jobs(0)
    await setMode('playlists')
    startCatalogSearch('record', 'all')
    await new Promise((resolve) => setTimeout(resolve, SEARCH_SETTLE))
    startCatalogSearch('another', 'all')
    await settled()
    const shown = catalogSearch.collections.map((tile) => tile.title)
    gate.resolve()
    await new Promise((resolve) => setTimeout(resolve, SAVE_DELAY))
    expect([catalogSearch.collections.map((tile) => tile.title), shown]).toEqual([['Another'], ['Another']])
  })

  it('ignores the review of an album the details view has left', async () => {
    const real = bridge.albumReview,
      gate = deferred<void>(),
      recordId = await anchor('nd-record'),
      otherId = await anchor('nd-other')
    install({
      albumReview: async (request) => {
        if (request.albumId === recordId) await gate.promise
        return real(request)
      },
    })
    const view = render(AlbumReview, { albumId: recordId, title: 'Record' })
    await view.rerender({ albumId: otherId, title: 'Another' })
    await vi.waitFor(() => expect(document.querySelector<HTMLInputElement>('#review-title')?.value).toBe('Another'))
    gate.resolve()
    await new Promise((resolve) => setTimeout(resolve, SAVE_DELAY))
    expect(document.querySelector<HTMLInputElement>('#review-title')?.value).toBe('Another')
  })
})

describe('a change in the library while the wall is open', () => {
  it('replaces albums in place: the order, the scroll position and the focused tile stay, new albums are appended', async () => {
    const many = Array.from({ length: MANY_ALBUMS }, (_, index) =>
      song('a', `nd-${String(index).padStart(2, '0')}`, 1, {
        album: `Album ${String(index).padStart(2, '0')}`,
        artist: `Artist ${String(index).padStart(2, '0')}`,
        title: 'Song',
      }),
    )
    await scan(many, T2)
    install()
    jobs(0)
    const stop = watchCatalog()
    await setMode('albums')
    const view = render(Grid, { tiles: library.tiles, onpick: () => {}, hidden: false })
    await tick()
    const scroller = document.querySelector<HTMLElement>('.scroll')!
    const order = () => library.tiles.map((tile) => tile.id)
    const before = order(),
      revision = library.revision
    scroller.scrollTop = 600
    scroller.dispatchEvent(new Event('scroll'))
    await tick()
    const top = scroller.scrollTop
    expect(top).toBeGreaterThan(0)
    const focused = [...document.querySelectorAll<HTMLButtonElement>('.tile')].find((button) => {
      const box = button.getBoundingClientRect()
      return box.top > 0 && box.bottom < innerHeight
    })!
    focused.focus({ preventScroll: true })
    const focusedId = focused.dataset.collectionId!,
      wall = () => [...document.querySelectorAll<HTMLElement>('.tile')].map((button) => button.dataset.collectionId)
    const shownBefore = wall()
    // A repair renames an artist so that it would sort first, and a scan brings a new album that would sort first too.
    const renamed = await anchor('nd-30')
    await propose('repair-1', [
      { kind: 'set-field', subject: { kind: 'album', id: renamed }, field: 'artist', value: 'AAA First' },
    ])
    await scan([...many, song('new', 'nd-new', 1, { album: 'Newcomer', artist: 'AAA Newest', title: 'Song' })], T2 + 1)
    changed()
    changed()
    await vi.waitFor(() => expect(library.revision).toBeGreaterThan(revision), REFRESH_WAIT)
    await view.rerender({ tiles: library.tiles })
    await tick()
    const newcomer = tileOf('Newcomer')
    expect(order()).toEqual([...before, newcomer.id])
    expect(library.tiles.find((tile) => tile.rawId === renamed)?.sub).toBe('AAA First')
    expect(wall()).toEqual(shownBefore)
    expect(scroller.scrollTop).toBe(top)
    expect((document.activeElement as HTMLElement).dataset.collectionId).toBe(focusedId)
    // Changes that arrive together were one refresh.
    expect(library.revision).toBe(revision + 1)
    stop()
  })

  it('includes guest credits and ignores a late artist lookup after reset', async () => {
    const guest = 'Guest'
    await scan(
      [
        ...LIBRARY,
        song('solo', 'nd-solo', 1, { album: 'Solo', albumArtist: guest, artist: guest, title: 'Single' }),
        song('guest', 'nd-credit', 1, { album: 'Credit', albumArtist: 'Band', artist: guest, title: 'Duet' }),
      ],
      T2,
    )
    const gate = deferred<void>()
    let held = false
    install({
      catalogAlbums: async (request) => {
        if (held) await gate.promise
        return bridge.catalogAlbums(request)
      },
    })
    jobs(0)
    await setMode('albums')
    startCatalogSearch(guest, 'all')
    await settled()
    const artist = catalogSearch.artists[0]
    const view = render(Grid, { tiles: library.tiles, onpick: pick, hidden: false })
    const selected = pick(artist)
    await tick()
    await selected
    await tick()
    expect(tileOf('Credit').sub).toBe('Band')
    expect([...document.querySelectorAll<HTMLElement>('.tile')].map((button) => button.dataset.collectionId)).toEqual([
      tileOf('Credit').id,
      tileOf('Solo').id,
    ])
    held = true
    const lookup = pick(artist)
    library.artistFilter = ''
    gate.resolve()
    await lookup
    await tick()
    expect(library.artistAlbums).toBeUndefined()
    expect(document.querySelectorAll('.tile')).toHaveLength(library.tiles.length)
    view.unmount()
  })

  it('lets an artist the user opened finish loading when the library changes meanwhile', async () => {
    const gate = deferred<void>()
    let held = false
    install({
      catalogAlbums: async (request) => {
        if (held) await gate.promise
        return bridge.catalogAlbums(request)
      },
    })
    jobs(0)
    const stop = watchCatalog()
    await setMode('albums')
    held = true
    const opened = pick({
      id: 'local:artist:Aardvark',
      rawId: 'artist:Aardvark',
      source: 'local',
      kind: 'artist',
      title: 'Aardvark',
      sub: 'Artist',
      cover: '',
      count: 1,
      available: true,
    })
    changed()
    await new Promise((resolve) => setTimeout(resolve, SEARCH_SETTLE))
    gate.resolve()
    await opened
    await new Promise((resolve) => setTimeout(resolve, REFRESH_WAIT.timeout / 2))
    const view = render(Grid, { tiles: library.tiles, onpick: pick, hidden: false })
    await tick()
    const shown = () =>
      [...document.querySelectorAll<HTMLElement>('.tile')].map((button) => button.dataset.collectionId)
    expect(shown()).toEqual([tileOf('Another').id])
    library.artistFilter = ''
    await tick()
    expect(shown()).toEqual(library.tiles.map((tile) => tile.id))
    view.unmount()
    stop()
  })

  it('refreshes the open album in place when a repair renames a track, and leaves the server catalog alone', async () => {
    install()
    jobs(0)
    const stop = watchCatalog()
    await setMode('albums')
    const tile = tileOf('Record')
    render(CollectionDetails, { tile, onclose: () => {} })
    await vi.waitFor(() =>
      expect([...document.querySelectorAll('.track-name')].map((row) => row.textContent)).toEqual(['First', 'Second']),
    )
    const row = document.querySelector<HTMLButtonElement>('.track-row .track')!
    row.focus()
    const { album } = await bridge.catalogAlbum({ albumId: tile.rawId })
    await propose('repair-2', [
      {
        kind: 'set-field',
        subject: { kind: 'asset', id: album!.tracks[1].assetId },
        field: 'title',
        value: 'Second (live)',
      },
    ])
    changed()
    await vi.waitFor(() =>
      expect([...document.querySelectorAll('.track-name')].map((item) => item.textContent)).toEqual([
        'First',
        'Second (live)',
      ]),
    )
    expect(document.activeElement).toBe(row)
    stop()
    // While the music server's list is browsed, a change in the library reloads nothing.
    setCatalogEnabled(false)
    await setMode('albums')
    const stopServer = watchCatalog(),
      revision = library.revision
    changed()
    await new Promise((resolve) => setTimeout(resolve, SEARCH_SETTLE))
    expect(library.revision).toBe(revision)
    stopServer()
  })
})

describe('reviewing an album', () => {
  const field = (name: string) => document.querySelector<HTMLElement>(`.field[data-field=${name}]`)!
  const input = (name: string) => field(name).querySelector('input')!
  const button = (name: string, label: string) =>
    [...field(name).querySelectorAll('button')].find((item) => item.textContent === label)!
  const origin = (name: string) => [field(name).dataset.origin, field(name).querySelector('.origin')?.textContent]
  const note = () => document.querySelector('.note')?.textContent
  const type = (name: string, value: string) => {
    input(name).focus()
    input(name).value = value
    input(name).dispatchEvent(new Event('input', { bubbles: true }))
  }

  it('shows where each field comes from, saves a correction as the user and undoes it field by field', async () => {
    install()
    const recordId = await anchor('nd-record')
    render(AlbumReview, { albumId: recordId, title: 'Record' })
    await vi.waitFor(() => expect(input('title').value).toBe('Record'))
    expect([origin('title'), origin('year'), input('year').value, input('genre').value]).toEqual([
      ['tags', 'From the file tags'],
      ['tags', 'From the file tags'],
      '1999',
      'Rock',
    ])
    expect(button('title', 'Undo').disabled).toBe(true)
    // A route repairs the title: it shows as Kept's change, with an undo.
    await propose('repair-1', [
      { kind: 'set-field', subject: { kind: 'album', id: recordId }, field: 'title', value: 'Record (Deluxe)' },
    ])
    changed()
    await vi.waitFor(() => expect(input('title').value).toBe('Record (Deluxe)'))
    expect([origin('title'), button('title', 'Undo').disabled]).toEqual([
      ['route', 'Changed by Kept (route-release)'],
      false,
    ])
    // The user corrects it: shown as theirs at once, stored as a change of their own.
    type('title', 'Record (Mine)')
    input('title').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await vi.waitFor(() => expect(origin('title')).toEqual(['user', 'Set by you']))
    expect((await bridge.catalogAlbum({ albumId: recordId })).album?.title).toBe('Record (Mine)')
    expect(note()).toBe('Title saved. Undo brings back what was there.')
    // Undo, field by field: first the user's value, then Kept's, and then nothing is left to undo.
    button('title', 'Undo').click()
    await vi.waitFor(() => expect([input('title').value, origin('title')[0]]).toEqual(['Record (Deluxe)', 'route']))
    button('title', 'Undo').focus()
    button('title', 'Undo').click()
    await vi.waitFor(() => expect([input('title').value, origin('title')[0]]).toEqual(['Record', 'tags']))
    await vi.waitFor(() => expect(button('title', 'Undo').disabled).toBe(true))
    // Focus did not fall out of the row when its button was disabled.
    await vi.waitFor(() => expect(document.activeElement).toBe(input('title')))
    expect((await bridge.activity()).entries.map((entry) => [entry.actor, entry.undone])).toEqual([
      ['you', true],
      ['kept', true],
    ])
    // The year is checked before anything is sent.
    type('year', 'ninety')
    input('year').dispatchEvent(new Event('change', { bubbles: true }))
    await vi.waitFor(() => expect(note()).toBe('A year is a number, such as 1971.'))
    expect((await bridge.catalogAlbum({ albumId: recordId })).album?.year).toBe(1999)
    input('year').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await vi.waitFor(() => expect(input('year').value).toBe('1999'))
  })

  it('locks a field against Kept, keeps it open to the user, and unlocks it', async () => {
    install()
    const recordId = await anchor('nd-record')
    render(AlbumReview, { albumId: recordId, title: 'Record' })
    await vi.waitFor(() => expect(input('artist').value).toBe('Band'))
    button('artist', 'Lock').click()
    // Pressed on the same frame, confirmed by the library after.
    await tick()
    expect(field('artist').querySelector('.lock')?.getAttribute('aria-pressed')).toBe('true')
    await vi.waitFor(() => expect(note()).toBe('Kept will not change the artist of this album.'))
    expect((await bridge.catalogAlbum({ albumId: recordId })).album?.locks).toEqual(['artist'])
    expect(
      (
        await propose('repair-1', [
          { kind: 'set-field', subject: { kind: 'album', id: recordId }, field: 'artist', value: 'The Band' },
        ])
      ).status,
    ).toBe('rejected')
    type('artist', 'Band & Friends')
    input('artist').dispatchEvent(new Event('change', { bubbles: true }))
    await vi.waitFor(() => expect(origin('artist')).toEqual(['user', 'Set by you']))
    button('artist', 'Locked').click()
    await vi.waitFor(() => expect(note()).toBe('Kept may change the artist of this album again.'))
    expect((await bridge.catalogAlbum({ albumId: recordId })).album?.locks).toEqual([])
    expect(
      (
        await propose('repair-2', [
          { kind: 'set-field', subject: { kind: 'album', id: recordId }, field: 'artist', value: 'The Band' },
        ])
      ).status,
    ).toBe('applied')
  })

  it('puts a lock back and says so when the library refuses, and keeps what is typed through a background update', async () => {
    const recordId = await anchor('nd-record')
    install({
      lockField: async () => {
        throw new Error('The library is closed')
      },
    })
    render(AlbumReview, { albumId: recordId, title: 'Record' })
    await vi.waitFor(() => expect(input('title').value).toBe('Record'))
    button('title', 'Lock').click()
    await vi.waitFor(() => expect(note()).toBe('That could not be saved. Nothing was changed.'))
    expect(field('title').querySelector('.lock')?.getAttribute('aria-pressed')).toBe('false')
    type('genre', 'Roc')
    await propose('repair-1', [
      { kind: 'set-field', subject: { kind: 'album', id: recordId }, field: 'title', value: 'Record (Deluxe)' },
    ])
    changed()
    await vi.waitFor(() => expect(input('title').value).toBe('Record (Deluxe)'))
    expect([input('genre').value, document.activeElement]).toEqual(['Roc', input('genre')])
  })

  it('opens from the album menu for a catalog album only, and closes with Escape before the album does', async () => {
    install()
    jobs(0)
    await setMode('albums')
    const close = vi.fn()
    const view = render(CollectionDetails, { tile: tileOf('Record'), onclose: close })
    const openMenu = async () => {
      document.querySelector<HTMLButtonElement>('[aria-label="Album menu"]')!.click()
      await tick()
    }
    const item = () =>
      [...document.querySelectorAll<HTMLButtonElement>('#album-actions button')].find(
        (entry) => entry.textContent === 'Album details & changes',
      )
    await openMenu()
    item()!.click()
    await vi.waitFor(() => expect(input('title').value).toBe('Record'))
    expect(document.activeElement).toBe(document.querySelector('[aria-label="Album menu"]'))
    document
      .querySelector('#album-view')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await tick()
    expect([document.querySelector('.review'), close.mock.calls.length]).toEqual([null, 0])
    await view.unmount()
    // An album of the music server's own list has nothing to review.
    render(CollectionDetails, {
      tile: {
        id: 'local:album:nd-record',
        rawId: 'nd-record',
        source: 'local',
        kind: 'album',
        title: 'Record (server)',
        sub: 'Band',
        cover: '',
        count: 1,
        available: true,
      },
      onclose: close,
    })
    await openMenu()
    expect(item()).toBeUndefined()
  })

  it('names the reviewed track as the list shows it after its title is corrected', async () => {
    install()
    jobs(0)
    const stop = watchCatalog()
    await setMode('albums')
    const tracks = await songsOf(tileOf('Record'))
    render(CollectionDetails, { tile: tileOf('Record'), onclose: () => {} })
    const heading = () => document.querySelector('section[aria-label^="Details of the track"] h3')?.textContent
    const opener = await vi.waitFor(() => {
      const button = document.querySelector<HTMLButtonElement>('[aria-label="Details and suggestions for Second"]')
      expect(button).toBeTruthy()
      return button!
    })
    opener.click()
    await vi.waitFor(() => expect(heading()).toBe('Track details: Second'))
    // What the user is typing in the review stays, with focus, through the refresh.
    const own = document.querySelector<HTMLInputElement>(
      'section[aria-label^="Details of the track"] fieldset[data-field=artist] input[type=text]',
    )!
    own.focus()
    own.value = 'Band Two'
    own.dispatchEvent(new Event('input', { bubbles: true }))
    await tick()
    await bridge.applyTrackReview({ assetId: tracks[1].rawId, values: { title: 'Second (Live)' } })
    changed()
    await vi.waitFor(() => expect(heading()).toBe('Track details: Second (Live)'), REFRESH_WAIT)
    const after = document.querySelector<HTMLInputElement>(
      'section[aria-label^="Details of the track"] fieldset[data-field=artist] input[type=text]',
    )!
    expect([after.value, document.activeElement]).toEqual(['Band Two', after])
    stop()
  })

  it('lets Escape in a track review and in the album-wide summary close only them, and leaves focus the user moved alone', async () => {
    let offered = true,
      answer = () => {},
      suggested: SuggestedTrack[] = []
    install({
      albumSuggestions: async ({ albumId }) => ({ albumId, complete: true, tracks: offered ? suggested : [] }),
      applyAlbumSuggestions: async ({ changeId }) => {
        await new Promise<void>((resolve) => {
          answer = resolve
        })
        offered = false
        return { applied: true, changeId: changeId!, changes: 1, tracks: 1, skipped: 0 }
      },
    })
    jobs(0)
    await setMode('albums')
    const tracks = await songsOf(tileOf('Record'))
    suggested = [
      {
        assetId: tracks[1].rawId,
        title: 'Second',
        changes: [{ field: 'title', from: 'Second', to: 'Second (Live)', by: ['MusicBrainz'] }],
      },
    ]
    const close = vi.fn()
    render(CollectionDetails, { tile: tileOf('Record'), onclose: close })
    const escape = (target: Element) =>
      target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    const trackReview = () => document.querySelector('section[aria-label^="Details of the track"]')

    // A typed value is dropped first, then the review closes and gives focus back to its row. The album stays.
    const details = await vi.waitFor(() => {
      const opener = document.querySelector<HTMLButtonElement>('[aria-label="Details and suggestions for Second"]')
      expect(opener).toBeTruthy()
      return opener!
    })
    details.click()
    const own = await vi.waitFor(() => {
      const text = trackReview()?.querySelector<HTMLInputElement>('fieldset[data-field=title] input[type=text]')
      expect(text).toBeTruthy()
      return text!
    })
    own.focus()
    own.value = 'Mine'
    own.dispatchEvent(new Event('input', { bubbles: true }))
    await tick()
    // The album menu lies over the review: Escape closes it first, and the draft stays.
    const menu = document.querySelector<HTMLButtonElement>('[aria-label="Album menu"]')!
    menu.click()
    await tick()
    escape(document.querySelector('#album-actions button')!)
    await tick()
    expect([document.querySelector('#album-actions'), own.value, !!trackReview(), document.activeElement]).toEqual([
      null,
      'Mine',
      true,
      menu,
    ])
    own.focus()
    escape(own)
    await tick()
    expect([own.value, !!trackReview(), close.mock.calls.length]).toEqual(['', true, 0])
    escape(own)
    await tick()
    expect([trackReview(), document.activeElement, close.mock.calls.length]).toEqual([null, details, 0])

    // Escape in the album-wide summary closes the summary, not the album's details.
    document.querySelector<HTMLButtonElement>('[aria-label="Album menu"]')!.click()
    await tick()
    ;[...document.querySelectorAll<HTMLButtonElement>('#album-actions button')]
      .find((entry) => entry.textContent === 'Album details & changes')!
      .click()
    const toggle = await vi.waitFor(() => {
      const button = document.querySelector<HTMLButtonElement>('.suggest .toggle')
      expect(button?.disabled).toBe(false)
      return button!
    })
    toggle.click()
    await tick()
    const accept = document.querySelector<HTMLButtonElement>('.suggest .go')!
    accept.focus()
    escape(accept)
    await tick()
    expect([
      document.querySelector('.suggest .summary'),
      !!document.querySelector('.suggest'),
      document.activeElement,
      close.mock.calls.length,
    ]).toEqual([null, true, toggle, 0])

    // While it is saved the user moves on to another control: focus stays there once nothing is left to accept.
    toggle.click()
    await tick()
    document.querySelector<HTMLButtonElement>('.suggest .go')!.click()
    const back = document.querySelector<HTMLButtonElement>('[aria-label="Back to music"]')!
    back.focus()
    // Focus the user took elsewhere is theirs, also once it has fallen back to the page.
    back.blur()
    answer()
    await vi.waitFor(() => expect(toggle.disabled).toBe(true))
    await tick()
    expect([document.activeElement, close.mock.calls.length]).toEqual([document.body, 0])
  })
})

describe('the activity list', () => {
  const rows = () => [...document.querySelectorAll('.activity ol > li')]
  const compared = (row: Element) =>
    [...row.querySelectorAll('.compare li')].map((item) => [
      item.querySelector('.what')?.textContent,
      item.querySelector('.before')?.textContent,
      item.querySelector('.after')?.textContent,
      item.classList.contains('undone'),
    ])

  it('compares what a route changed, before and after, and undoes one operation or all of them', async () => {
    install()
    const recordId = await anchor('nd-record'),
      otherId = await anchor('nd-other')
    await bridge.setFavorite({ albumId: recordId, value: true })
    await propose('repair-1', [
      { kind: 'set-field', subject: { kind: 'album', id: recordId }, field: 'title', value: 'Record (Deluxe)' },
      { kind: 'set-field', subject: { kind: 'album', id: otherId }, field: 'year', value: 1971 },
    ])
    await loadActivity()
    const view = render(ActivityPanel, {
      entries: activity.entries,
      onundo: (id: string, operation?: number) => void undoActivity(id, operation),
    })
    const [kept, mine] = rows()
    expect(kept.querySelector('.meta')?.textContent).toContain('Kept (route-release)')
    expect(compared(kept)).toEqual([
      ['Title', 'was Record', 'now Record (Deluxe)', false],
      ['Year', 'was not set', 'now 1971', false],
    ])
    // A change the user made is a receipt with an undo, without a comparison.
    expect([mine.querySelector('.meta')?.textContent?.startsWith('You'), mine.querySelector('.compare')]).toEqual([
      true,
      null,
    ])
    expect(kept.querySelector(':scope > [data-slot=button]')?.textContent).toBe('Undo all')
    // One operation: the year goes back, the title stays.
    const partBox = kept.querySelectorAll<HTMLElement>('.compare [data-slot=button]')[1].getBoundingClientRect()
    kept.querySelectorAll<HTMLButtonElement>('.compare [data-slot=button]')[1].click()
    await vi.waitFor(async () => expect((await bridge.catalogAlbum({ albumId: otherId })).album?.year).toBeUndefined())
    await vi.waitFor(() => expect(activity.entries[0].operations?.map((item) => item.undone)).toEqual([false, true]))
    await view.rerender({ entries: activity.entries })
    expect(compared(rows()[0]).map((item) => item[3])).toEqual([false, true])
    // "Undone" takes the box of the button it replaced, so the row does not move.
    const stateBox = rows()[0].querySelector<HTMLElement>('.compare .state')!.getBoundingClientRect()
    expect([stateBox.width, stateBox.height, stateBox.left]).toEqual([partBox.width, partBox.height, partBox.left])
    expect((await bridge.catalogAlbum({ albumId: recordId })).album?.title).toBe('Record (Deluxe)')
    // All of it: the entry is struck through, and Kept is told not to make the change again.
    rows()[0].querySelector<HTMLButtonElement>(':scope > [data-slot=button]')!.click()
    await vi.waitFor(async () => expect((await bridge.catalogAlbum({ albumId: recordId })).album?.title).toBe('Record'))
    await vi.waitFor(() =>
      expect(activity.entries[0]).toMatchObject({ undone: true, detail: 'Kept will not make this change again.' }),
    )
    await view.rerender({ entries: activity.entries })
    expect([
      rows()[0].classList.contains('undone'),
      rows()[0].querySelector(':scope > .state')?.textContent,
      rows()[0].querySelectorAll('.compare [data-slot=button]').length,
    ]).toEqual([true, 'Undone', 0])
  })

  it('puts an operation back and says why when the library refuses to undo it', async () => {
    install({ undo: async () => ({ status: 'blocked', reason: 'changed-since', blockedBy: [] }) })
    const recordId = await anchor('nd-record'),
      otherId = await anchor('nd-other')
    await propose('repair-1', [
      { kind: 'set-field', subject: { kind: 'album', id: recordId }, field: 'title', value: 'Record (Deluxe)' },
      { kind: 'set-field', subject: { kind: 'album', id: otherId }, field: 'year', value: 1971 },
    ])
    await loadActivity()
    await undoActivity('repair-1', 0)
    expect([activity.entries[0].operations?.map((item) => item.undone), activity.error]).toEqual([
      [false, false],
      'This was changed again since, so it was left as it is.',
    ])
  })
})

describe('a corrected title already in the queue', () => {
  it('is shown in place by the queue and the now-playing entry, and again after an undo, without touching ids, order or the audio', async () => {
    install()
    jobs(0)
    await setMode('albums')
    const tile = tileOf('Record'),
      tracks = await songsOf(tile)
    await play(
      tracks.map((track) => ({ ...track, playbackOrigin: tile })),
      1,
    )
    await vi.waitFor(() => expect(player.playing).toBe(true))
    const stop = watchQueueMetadata()
    render(Queue, { onclose: () => {}, options: (() => {}) as never })
    await tick()
    const entries = () => player.queue.map((entry) => [entry.queueEntryId, entry.id, entry.catalogRef])
    const before = entries(),
      audios = TestAudio.made.length,
      main = TestAudio.made.find((audio) => !audio.paused)!,
      src = main.src
    const names = () => [...document.querySelectorAll('.song .t')].map((item) => item.firstChild?.textContent)
    expect(names()).toEqual(['First', 'Second'])

    const { assetId } = (await bridge.catalogAlbum({ albumId: tile.rawId })).album!.tracks[1]
    expect(assetId).toBe(tracks[1].rawId)
    const applied = await bridge.applyTrackReview({
      assetId,
      values: { title: 'Second (Remastered)', artist: 'Band Two' },
      changeId: 'change:queue-1',
    })
    expect(applied.applied).toBe(true)
    changed()
    await vi.waitFor(() => expect(names()).toEqual(['First', 'Second (Remastered)']), REFRESH_WAIT)
    expect([player.song?.title, player.song?.artist]).toEqual(['Second (Remastered)', 'Band Two'])
    // Only the text changed: entry IDs, catalog refs, order, the current occurrence and the audio are as they were.
    expect([entries(), player.index, player.playing, TestAudio.made.length, main.src, main.paused]).toEqual([
      before,
      1,
      true,
      audios,
      src,
      false,
    ])

    expect(await bridge.undo({ id: 'change:queue-1' })).toEqual({ status: 'undone' })
    changed()
    await vi.waitFor(() => expect(names()).toEqual(['First', 'Second']), REFRESH_WAIT)
    expect([entries(), player.index, player.song?.artist, main.paused]).toEqual([before, 1, 'Band', false])
    stop()
  })

  it('shows the corrected title on a catalog track that joins the queue later with the old one', async () => {
    install()
    jobs(0)
    await setMode('albums')
    const tile = tileOf('Record'),
      tracks = await songsOf(tile)
    await play([{ ...tracks[0], playbackOrigin: tile }], 0)
    const stop = watchQueueMetadata()
    await bridge.applyTrackReview({ assetId: tracks[1].rawId, values: { title: 'Second (Remastered)' } })
    changed()
    await new Promise((resolve) => setTimeout(resolve, SAVE_DELAY * 2))
    // A phone whose album view is older than the correction adds the track as it knew it.
    enqueue([{ ...tracks[1], playbackOrigin: tile }], { revealQueue: false })
    const added = player.queue[1].queueEntryId
    expect(player.queue[1].title).toBe('Second')
    await vi.waitFor(
      () => expect(player.queue.map((entry) => entry.title)).toEqual(['First', 'Second (Remastered)']),
      REFRESH_WAIT,
    )
    expect(player.queue[1].queueEntryId).toBe(added)
    stop()
  })

  it('writes nothing from an album read that a newer catalog change overtook', async () => {
    const reads: { release: () => void }[] = []
    let holding = false
    // The read takes what the catalog says when it is asked, and answers when the test lets it.
    const read = vi.fn(async (request: { albumId: string }) => {
      const answer = await bridge.catalogAlbum(request)
      if (holding)
        await new Promise<void>((resolve) => {
          reads.push({ release: resolve })
        })
      return answer
    })
    install({ catalogAlbum: read })
    jobs(0)
    await setMode('albums')
    const tile = tileOf('Record'),
      tracks = await songsOf(tile)
    await play(
      tracks.map((track) => ({ ...track, playbackOrigin: tile })),
      0,
    )
    const stop = watchQueueMetadata()
    await new Promise((resolve) => setTimeout(resolve, SAVE_DELAY * 2))
    holding = true
    await bridge.applyTrackReview({ assetId: tracks[0].rawId, values: { title: 'Older' } })
    changed()
    await vi.waitFor(() => expect(reads).toHaveLength(1), REFRESH_WAIT)
    holding = false
    await bridge.applyTrackReview({ assetId: tracks[0].rawId, values: { title: 'Newer' } })
    changed()
    // The older read answers before the refresh for the newer change has started: it is not shown.
    reads[0].release()
    await tick()
    await tick()
    expect(player.queue[0].title).toBe('First')
    await vi.waitFor(() => expect(player.queue[0].title).toBe('Newer'), REFRESH_WAIT)
    stop()
  })

  it('asks for no more albums once disposed, even when the read it was waiting on fails', async () => {
    let fail = () => {},
      watching = false
    const asked: string[] = []
    // Only the watcher's reads are counted; the first of them fails when the test says so.
    const read = vi.fn(async (request: { albumId: string }) => {
      if (watching) {
        asked.push(request.albumId)
        if (asked.length === 1)
          await new Promise<void>((_, reject) => {
            fail = () => reject(new Error('offline'))
          })
      }
      return bridge.catalogAlbum(request)
    })
    install({ catalogAlbum: read })
    jobs(0)
    await setMode('albums')
    const record = tileOf('Record'),
      other = tileOf('Another')
    await play(
      [
        ...(await songsOf(record)).map((track) => ({ ...track, playbackOrigin: record })),
        ...(await songsOf(other)).map((track) => ({ ...track, playbackOrigin: other })),
      ],
      0,
    )
    watching = true
    const stop = watchQueueMetadata()
    await vi.waitFor(() => expect(asked).toHaveLength(1), REFRESH_WAIT)
    stop()
    fail()
    await new Promise((resolve) => setTimeout(resolve, SAVE_DELAY))
    expect(asked).toHaveLength(1)
  })

  it('keeps what the queue shows when the album cannot be read, and stops watching when disposed', async () => {
    const read = vi.fn(bridge.catalogAlbum)
    install({ catalogAlbum: read })
    jobs(0)
    await setMode('albums')
    const tile = tileOf('Record'),
      tracks = await songsOf(tile)
    await play(
      tracks.map((track) => ({ ...track, playbackOrigin: tile })),
      0,
    )
    const stop = watchQueueMetadata()
    read.mockRejectedValueOnce(new Error('offline'))
    changed()
    await new Promise((resolve) => setTimeout(resolve, SAVE_DELAY * 2))
    expect(player.queue.map((entry) => entry.title)).toEqual(['First', 'Second'])
    stop()
    const asked = read.mock.calls.length
    await bridge.applyTrackReview({ assetId: tracks[0].rawId, values: { title: 'Changed' } })
    changed()
    await new Promise((resolve) => setTimeout(resolve, SAVE_DELAY * 2))
    expect([read.mock.calls.length, player.queue[0].title]).toEqual([asked, 'First'])
  })
})
