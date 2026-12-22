import { createRawSnippet, tick } from 'svelte'
import { render, cleanup } from 'vitest-browser-svelte'
import CollectionDetails from './CollectionDetails.svelte'
import CatalogSearch from './CatalogSearch.svelte'
import { catalogSearch, disposeCatalogSearch, startCatalogSearch } from './catalog-search.svelte'
import { expect, test, vi } from 'vitest'
import { library, mountCollections, setMode, songsOf, trackPages } from './library.svelte'
import { createProvider, spotifyProvider } from './providers.svelte'
import { initSpotify, refreshSpotifyLibrary, spotify, type SpotifyStatus } from './spotify.svelte'
import { forgetCollections, providerCache, purgeExpired } from './provider-cache'
import type { Song } from '../../../plugins/library-plugin'
import type { Collection } from './music'

const interval = 60_000
const info = {
  name: 'Spotify',
  devices: true,
  search: true,
  open: true,
  cache: { collectionsMs: interval, tracksMs: interval },
}
const album: Collection = {
  source: 'spotify',
  kind: 'album',
  id: 'spotify:album:a',
  rawId: 'a',
  title: 'Fixture',
  count: 2,
  sub: '',
  cover: '',
  available: true,
}
const song = { id: 'a', title: 'Fixture', album: '', artist: '', duration: 1 }

test('a mounted library pages tracks, retains a failed refresh and drops late results on disconnect', async () => {
  const status = { info, connected: true, account: 'fixture', deviceId: '', deviceName: '', clientId: '', error: '' }
  let change!: (next: SpotifyStatus) => void
  const page = vi.fn(async ({ kind, offset }: { kind: string; offset: number }) => {
    if (kind === 'album') return { tracks: [song], next: offset ? undefined : 1 }
    if (kind === 'playlists')
      return { collections: [{ ...album, id: 'spotify:playlist:liked', kind: 'playlist', title: 'Liked Songs' }] }
    return { collections: kind === 'albums' ? [album] : [] }
  })
  vi.stubGlobal('musicProviders', {
    spotify: {
      status: async () => status,
      library: page,
      onChange: (listener: typeof change) => {
        change = listener
        return () => {}
      },
    },
  })
  const dispose = initSpotify(mountCollections)
  try {
    await vi.waitFor(() => expect(spotify.collectionCount).toBe(2))
    expect(library.tiles).toEqual([album])
    expect((await songsOf(album)).map((track) => track.albumId)).toEqual([album.id, album.id])
    page.mockClear()
    expect(await songsOf(album)).toHaveLength(2)
    expect(page).not.toHaveBeenCalled()
    await refreshSpotifyLibrary()
    page.mockClear()
    expect(await songsOf(album)).toHaveLength(2)
    expect(page).toHaveBeenCalledTimes(2)
    page.mockRejectedValueOnce(new Error('offline'))
    await refreshSpotifyLibrary()
    expect(spotify.libraryError).toBe('offline')
    expect(library.tiles).toEqual([album])
    await setMode('playlists')
    expect(library.tiles[0].title).toBe('Liked Songs')
    library.details = library.tiles[0]
    const pending = refreshSpotifyLibrary()
    change({ ...status, connected: false, account: '' })
    await pending
    expect(library.tiles).toEqual([])
    expect(library.details).toBeUndefined()
    expect(spotify.refreshing).toBe(false)
  } finally {
    dispose()
    vi.unstubAllGlobals()
    await setMode('albums')
  }
})

test('retry the exact provider page after cooldown unless the queue changed', async () => {
  const status = {
    info: { ...info, cache: undefined },
    connected: true,
    account: 'fixture',
    deviceId: '',
    deviceName: '',
    clientId: '',
    error: '',
  }
  const delay = 1500
  const page = vi.fn(
    async ({
      kind,
    }: {
      kind: string
    }): Promise<{ tracks?: (typeof song)[]; collections?: Collection[]; retryAfterMs?: number }> =>
      kind === 'album' ? { tracks: [song] } : { collections: [] },
  )
  vi.stubGlobal('musicProviders', { spotify: { status: async () => status, library: page, onChange: () => () => {} } })
  const dispose = initSpotify()
  try {
    await vi.waitFor(() => expect(spotify.connected && !spotify.refreshing).toBe(true))
    vi.useFakeTimers()
    const limited = async () => ({ retryAfterMs: delay })
    page.mockClear().mockImplementationOnce(limited)
    const pending = trackPages(album, () => true, true).next()
    await vi.advanceTimersByTimeAsync(delay - 1)
    expect(page).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1)
    expect((await pending).value).toHaveLength(1)
    expect(page.mock.calls[0]).toEqual(page.mock.calls[1])
    let current = true
    page.mockClear().mockImplementationOnce(limited)
    const cancelled = trackPages(album, () => current, true).next()
    await vi.advanceTimersByTimeAsync(1)
    current = false
    await vi.advanceTimersByTimeAsync(delay)
    expect((await cancelled).done).toBe(true)
    expect(page).toHaveBeenCalledOnce()
    page.mockImplementationOnce(limited)
    await expect(songsOf(album)).rejects.toThrow('rate-limiting')
  } finally {
    dispose()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

test('restores only connected account collections, replaces equal counts and purges on logout', async () => {
  const status = {
    info,
    connected: true,
    account: 'cache-owner',
    deviceId: '',
    deviceName: '',
    clientId: '',
    error: '',
  }
  let change!: (next: SpotifyStatus) => void
  let release!: () => void
  const blocked = new Promise<void>((resolve) => {
    release = resolve
  })
  const page = vi.fn(async ({ kind }: { kind: string }) => ({ collections: kind === 'albums' ? [album] : [] }))
  vi.stubGlobal('musicProviders', {
    spotify: {
      status: async () => status,
      library: page,
      onChange: (listener: typeof change) => {
        change = listener
        return () => {}
      },
    },
  })
  let dispose = initSpotify(mountCollections)
  try {
    await vi.waitFor(() => expect(spotify.collectionCount === 1 && !spotify.refreshing).toBe(true))
    dispose()
    page.mockImplementationOnce(async () => {
      await blocked
      return { collections: [{ ...album, title: 'Updated' }] }
    })
    dispose = initSpotify(mountCollections)
    await vi.waitFor(() => expect(library.tiles).toEqual([album]))
    library.details = library.tiles[0]
    release()
    await vi.waitFor(() => expect(library.tiles[0]?.title).toBe('Updated'))
    expect(library.details?.title).toBe('Updated')
    change({ ...status, connected: false, account: '' })
    page.mockRejectedValueOnce(new Error('offline'))
    change(status)
    await vi.waitFor(() => expect(spotify.libraryError).toBe('offline'))
    expect(await providerCache('spotify', status.account, info.cache).restore()).toBeUndefined()
    expect(library.tiles).toEqual([])
  } finally {
    release()
    dispose()
    vi.unstubAllGlobals()
  }
})

test('provider policies isolate accounts, expire metadata and require opt-in', async () => {
  const source = 'plugin:cache-test'
  const tile: Collection = { ...album, source, revision: 'r1' }
  const pages = { albums: { collections: [tile] } }
  const cache = providerCache(source, 'first', { collectionsMs: 'persistent', tracksMs: interval })
  const denied = providerCache(source, 'first', {})
  await denied.commit(pages, new Map())
  await denied.save(tile, [song])
  expect(await cache.restore()).toBeUndefined()
  expect(await cache.read(tile)).toBeUndefined()
  await cache.commit(pages, new Map())
  await cache.save(tile, [song])
  expect(await providerCache('plugin:other', 'first', info.cache).restore()).toBeUndefined()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + interval)
  try {
    await purgeExpired()
    expect(await cache.restore()).toEqual(pages)
    expect(await cache.read(tile)).toBeUndefined()
    await cache.save(tile, [song])
    expect(await providerCache(source, 'second', info.cache).restore()).toBeUndefined()
    expect(await cache.restore()).toBeUndefined()
    expect(await cache.read(tile)).toBeUndefined()
  } finally {
    clock.mockRestore()
    await forgetCollections(source)
  }
})

test('background sync reuses unchanged pages across restarts and invalidates only changed lists', async () => {
  const status = {
    info: {
      ...info,
      cache: { collectionsMs: 'persistent', tracksMs: 'persistent', syncIntervalMs: interval, maxSyncPages: 1 },
    },
    connected: true,
    account: 'sync-owner',
    deviceId: '',
    deviceName: '',
    clientId: '',
    error: '',
  }
  const first = { ...album, revision: 'r1' }
  const second = { ...first, rawId: 'b', id: 'spotify:album:b' }
  let changed = false
  let unchanged = 0
  const tracks = vi.fn(() => ({ tracks: [song, song] }))
  const page = vi.fn(async ({ kind, offset, validator }: { kind: string; offset: number; validator?: string }) => {
    if (kind === 'album') return tracks()
    if (kind === 'playlists') return { collections: [] }
    if (offset) return { collections: [{ ...second, revision: changed ? 'r2' : 'r1' }] }
    if (validator === 'page-one') {
      unchanged++
      return { unchanged: true }
    }
    return { collections: [first], next: 1, validator: 'page-one' }
  })
  vi.stubGlobal('musicProviders', { spotify: { status: async () => status, library: page, onChange: () => () => {} } })
  let dispose = initSpotify(mountCollections)
  try {
    await vi.waitFor(() => expect(spotify.collectionCount === 2 && !spotify.refreshing).toBe(true))
    await songsOf(first)
    await songsOf(second)
    dispose()
    vi.useFakeTimers()
    dispose = initSpotify(mountCollections)
    await vi.waitFor(() => expect(unchanged === 1 && !spotify.refreshing).toBe(true))
    expect(await songsOf(first)).toHaveLength(2)
    expect(await songsOf(second)).toHaveLength(2)
    expect(tracks).toHaveBeenCalledTimes(2)
    changed = true
    await vi.advanceTimersByTimeAsync(interval)
    await vi.waitFor(() => expect(unchanged === 2 && !spotify.refreshing).toBe(true))
    expect(tracks).toHaveBeenCalledTimes(3)
    await songsOf(first)
    expect(tracks).toHaveBeenCalledTimes(3)
    await songsOf(second)
    expect(tracks).toHaveBeenCalledTimes(3)
    dispose()
    page.mockClear()
    await vi.advanceTimersByTimeAsync(interval)
    expect(page).not.toHaveBeenCalled()
  } finally {
    dispose()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    await forgetCollections('spotify')
  }
})

test('track-only retention survives a cold listing and removes absent and superseded versions', async () => {
  const source = 'plugin:tracks-only'
  const tile: Collection = { ...album, source, revision: 'one' }
  const cache = providerCache(source, 'owner', { tracksMs: 'persistent' })
  const items = new Map([[tile.id, tile]])
  try {
    await cache.save(tile, [song])
    const restored = providerCache(source, 'owner', { tracksMs: 'persistent' })
    expect(await restored.restore()).toBeUndefined()
    expect(await restored.commit({}, items)).toEqual([])
    expect(await restored.read(tile)).toEqual([song])
    const changed = { ...tile, revision: 'two' }
    expect(await restored.commit({}, new Map([[tile.id, changed]]))).toEqual([changed])
    expect(await restored.read(tile)).toBeUndefined()
    await restored.save(changed, [song])
    await restored.commit({}, new Map())
    expect(await restored.read(changed)).toBeUndefined()
    await restored.save(tile, [song])
    await providerCache(source, 'owner', { tracksMs: 0 }).restore()
    expect(await restored.read(tile)).toBeUndefined()
  } finally {
    await forgetCollections(source)
  }
})

test('playlist artwork survives restart but a shorter artwork policy evicts legacy listings', async () => {
  const source = 'plugin:art-test'
  const cover = 'https://example.invalid/playlist'
  const tile: Collection = { ...album, source, kind: 'playlist', cover }
  const listing = { playlists: { collections: [tile] } }
  const open = (collectionsMs: number) => providerCache(source, 'first', { collectionsMs })
  try {
    await open(interval).commit(listing, new Map())
    expect((await open(interval).restore())?.playlists.collections[0].cover).toBe(cover)
    expect(await open(interval / 2).restore()).toBeUndefined()
  } finally {
    await forgetCollections(source)
  }
})

test('cached listings retain visibility flags and ignore validators from before the plugin supplied them', async () => {
  const source = 'plugin:visibility'
  const tile: Collection = { ...album, source }
  const cache = providerCache(source, 'owner', info.cache, ['hide'])
  try {
    await providerCache(source, 'owner', info.cache).commit(
      { albums: { collections: [tile], validator: 'old' } },
      new Map(),
    )
    expect(await cache.restore()).toBeUndefined()
    const pages = { albums: { collections: [{ ...tile, hiddenBy: 'hide' }], validator: 'new' } }
    await cache.commit(pages, new Map())
    expect(await providerCache(source, 'owner', info.cache, ['hide']).restore()).toEqual(pages)
  } finally {
    await forgetCollections(source)
  }
})

test('new visibility keys retire stale validators without clearing the last successful view', async () => {
  const account = 'visibility-change'
  const status = {
    info: { ...info, playlists: false },
    connected: true,
    account,
    deviceId: '',
    deviceName: '',
    clientId: '',
    error: '',
  }
  let change!: (next: SpotifyStatus) => void
  const page = vi.fn(async () => ({ collections: [album], validator: 'previous' }))
  vi.stubGlobal('musicProviders', {
    spotify: {
      status: async () => status,
      library: page,
      onChange: (listener: typeof change) => {
        change = listener
        return () => {}
      },
    },
  })
  const dispose = initSpotify(mountCollections)
  try {
    await vi.waitFor(() => expect(spotify.collectionCount).toBe(1))
    page.mockClear()
    page.mockRejectedValueOnce(new Error('offline'))
    change({ ...status, settings: [{ type: 'toggle', key: 'hide', label: 'Hide restricted', value: true }] })
    await vi.waitFor(() => expect(spotify.libraryError).toBe('offline'))
    expect(library.tiles).toEqual([album])
    page.mockResolvedValueOnce({ collections: [{ ...album, hiddenBy: 'hide' }], validator: 'current' })
    await refreshSpotifyLibrary()
    expect(page).toHaveBeenLastCalledWith({ kind: 'albums', offset: 0 })
    expect(library.tiles).toEqual([])
    const saved = await providerCache('spotify', account, info.cache, ['hide']).restore()
    expect(saved?.['albums/0'].validator).toBe('current')
  } finally {
    dispose()
    await forgetCollections('spotify')
    vi.unstubAllGlobals()
  }
})

test('a filtered empty list does not mask recovery and cached songs survive a live search miss', async () => {
  await forgetCollections('spotify')
  const tile = { ...album, revision: 'stable' }
  const status = {
    info,
    connected: true,
    account: 'fixture-index',
    deviceId: '',
    deviceName: '',
    clientId: '',
    error: '',
  }
  const read = vi.fn(async () => ({ tracks: [song, song] })).mockResolvedValueOnce({ tracks: [] })
  const search = vi.fn(async () => ({ tracks: [] }))
  vi.stubGlobal('musicProviders', {
    spotify: {
      status: async () => status,
      search,
      library: ({ kind }: { kind: string }) =>
        kind === 'album' ? read() : { collections: kind === 'albums' ? [tile] : [] },
      onChange: () => () => {},
    },
  })
  let dispose = initSpotify(mountCollections)
  try {
    await vi.waitFor(() => expect(spotify.collectionCount).toBe(1))
    expect(await songsOf(tile)).toEqual([])
    expect(await songsOf(tile)).toHaveLength(2)
    expect(read).toHaveBeenCalledTimes(2)
    startCatalogSearch(song.title, 'spotify')
    await vi.waitFor(() => expect(search).toHaveBeenCalledOnce())
    const result = catalogSearch.providerResults[0]
    expect(result.tracks.map((track) => track.albumId)).toEqual([tile.id])
    expect(result.tracks[0].origins).toHaveLength(1)
    dispose()
    expect(result.tracks).toHaveLength(0)
    dispose = initSpotify(mountCollections)
    await vi.waitFor(() => expect(result.tracks).toHaveLength(1))
    expect(read).toHaveBeenCalledTimes(2)
  } finally {
    disposeCatalogSearch()
    dispose()
    await forgetCollections('spotify')
    vi.unstubAllGlobals()
  }
})

test('manual indexing publishes only complete pages and revokes coverage on cancellation', async () => {
  const status = {
    info: { ...info, search: false },
    connected: true,
    account: 'fixture-coverage',
    deviceId: '',
    deviceName: '',
    clientId: '',
    error: '',
  }
  type Reply = { tracks: (typeof song)[] }
  let finish!: (value: Reply) => void
  const pending = new Promise<Reply>((resolve) => {
    finish = resolve
  })
  const read = vi.fn(async () => pending)
  vi.stubGlobal('musicProviders', {
    spotify: {
      status: async () => status,
      library: ({ kind }: { kind: string }) =>
        kind === 'album' ? read() : { collections: kind === 'albums' ? [album] : [] },
      onChange: () => () => {},
    },
  })
  const dispose = initSpotify(mountCollections)
  try {
    await vi.waitFor(() => expect(spotify.collectionCount === 1 && !spotify.refreshing).toBe(true))
    const canceled = spotifyProvider.indexLibrary()
    await vi.waitFor(() => expect(read).toHaveBeenCalledOnce())
    spotifyProvider.stopIndexing()
    finish({ tracks: [song, song] })
    await canceled
    expect(spotifyProvider.coverage.loaded).toBe(0)
    await spotifyProvider.indexLibrary()
    expect(spotifyProvider.coverage.loaded).toBe(1)
    startCatalogSearch(song.title, 'spotify')
    expect(catalogSearch.providerCount).toBe(1)
  } finally {
    disposeCatalogSearch()
    dispose()
    await forgetCollections('spotify')
    vi.unstubAllGlobals()
  }
})

const LARGE_LIBRARY_SIZE = 520
const TRACKS_PER_ALBUM = 10
const LARGE_LIBRARY_TIMEOUT_MS = 30_000
test(
  'a large versioned library retains early and recent tracks across cache instances',
  async () => {
    const account = 'fixture-large'
    const cache = providerCache('spotify', account, info.cache)
    const restored = new Map<string, number>()
    try {
      for (let i = 0; i < LARGE_LIBRARY_SIZE; i++) {
        const tile = { ...album, id: album.id + i, revision: 'v1', count: TRACKS_PER_ALBUM }
        await cache.save(
          tile,
          Array.from({ length: TRACKS_PER_ALBUM }, (_, n) => ({ ...song, id: tile.id + '-' + n })),
        )
      }
      const reopened = providerCache('spotify', account, info.cache, [], (id, list) => {
        if (list) restored.set(id, list.songs.length)
      })
      await reopened.hydrate()
      expect(restored.size).toBe(LARGE_LIBRARY_SIZE)
      expect(restored.get(album.id + 0)).toBe(TRACKS_PER_ALBUM)
      expect(restored.get(album.id + (LARGE_LIBRARY_SIZE - 1))).toBe(TRACKS_PER_ALBUM)
    } finally {
      await forgetCollections('spotify')
    }
  },
  LARGE_LIBRARY_TIMEOUT_MS,
)

test('a long listing cooldown releases refresh controls and retains track loading', async () => {
  const account = 'fixture-listing-delay'
  const status = { info, connected: true, account, deviceId: '', deviceName: '', clientId: '', error: '' }
  let limited = false
  const listing = { ...album, revision: 'v1' }
  const page = vi.fn(async ({ kind }: { kind: string }) => {
    if (kind === 'album') return { tracks: [song] }
    if (limited) return { retryAfterMs: interval }
    return { collections: kind === 'albums' ? [listing] : [] }
  })
  vi.stubGlobal('musicProviders', { spotify: { status: async () => status, library: page, onChange: () => () => {} } })
  const dispose = initSpotify(mountCollections)
  try {
    await vi.waitFor(() => expect(spotify.account === account && !spotify.refreshing).toBe(true))
    limited = true
    await refreshSpotifyLibrary()
    expect(spotify.refreshing).toBe(false)
    expect(spotify.libraryError).toContain('albums. Kept will retry automatically after')
    expect(spotifyProvider.coverage).toEqual({ loaded: 0, total: 1 })
    await spotifyProvider.indexLibrary()
    expect(spotifyProvider.coverage).toEqual({ loaded: 1, total: 1 })
  } finally {
    dispose()
    await forgetCollections('spotify')
    vi.unstubAllGlobals()
  }
})

const INDEX_INTERVAL = 2_000
const INDEX_COOLDOWN = 8_000
test('automatic indexing uses bundled tracks, waits for the blocked page and resumes only missing work after restart', async () => {
  const account = 'fixture-background'
  const policy = { ...info.cache, indexIntervalMs: INDEX_INTERVAL }
  const status = {
    info: { ...info, search: false, cache: policy },
    connected: true,
    account,
    deviceId: '',
    deviceName: '',
    clientId: '',
    error: '',
  }
  const first = { ...album, revision: 'v1' }
  const second = { ...first, rawId: 'b', id: 'spotify:album:b' }
  const read = vi
    .fn()
    .mockResolvedValueOnce({ tracks: [song], next: 1 })
    .mockResolvedValueOnce({ retryAfterMs: INDEX_COOLDOWN })
    .mockResolvedValueOnce({ tracks: [{ ...song, id: 'second' }] })
  const page = async ({ kind, id, offset }: { kind: string; id?: string; offset: number }) => {
    if (kind === 'albums') return { collections: [first, second], included: [{ id: first.id, songs: [song, song] }] }
    if (kind === 'playlists') return { collections: [] }
    return read(id, offset)
  }
  vi.stubGlobal('musicProviders', { spotify: { status: async () => status, library: page, onChange: () => () => {} } })
  let dispose = initSpotify(mountCollections)
  try {
    await vi.waitFor(() =>
      expect(spotify.account === account && !spotify.refreshing && spotifyProvider.coverage.loaded === 1).toBe(true),
    )
    vi.useFakeTimers()
    // Start the timer under the test clock.
    spotifyProvider.toggleIndex()
    spotifyProvider.toggleIndex()
    await vi.advanceTimersByTimeAsync(INDEX_INTERVAL * 2)
    expect(read.mock.calls).toEqual([
      ['b', 0],
      ['b', 1],
    ])
    expect(spotifyProvider.coverage.loaded).toBe(1)
    expect(spotify.indexStatus).toContain('rate limit')
    await vi.advanceTimersByTimeAsync(INDEX_COOLDOWN - 1)
    expect(read).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(read).toHaveBeenLastCalledWith('b', 1)
    vi.useRealTimers()
    await vi.waitFor(() => expect(spotifyProvider.coverage.loaded).toBe(2))
    dispose()
    dispose = initSpotify(mountCollections)
    await vi.waitFor(() =>
      expect(spotify.account === account && !spotify.refreshing && spotifyProvider.coverage.loaded === 2).toBe(true),
    )
    expect(spotifyProvider.known.map((t) => t.rawId)).toEqual(['a', 'second'])
    expect(read).toHaveBeenCalledTimes(3)
  } finally {
    dispose()
    vi.useRealTimers()
    await forgetCollections('spotify')
    vi.unstubAllGlobals()
  }
})

test('only matching revisions resume private pages and rotation survives metadata expiry', async () => {
  const account = 'fixture-progress'
  const first = { ...album, revision: 'snapshot' }
  const changes = vi.fn()
  const open = () => providerCache('spotify', account, info.cache, [], changes)
  const started = Date.now()
  try {
    const cache = open()
    await cache.checkpoint(first, { started, offset: 1, pages: 1, songs: [song] })
    await cache.advance('album', 1)
    const reopened = open()
    await reopened.hydrate()
    expect(changes).not.toHaveBeenCalled()
    expect(reopened.resume(first)?.offset).toBe(1)
    expect(reopened.resume({ ...first, revision: 'changed' })).toBeUndefined()
    expect(await reopened.read(first)).toBeUndefined()
    vi.spyOn(Date, 'now').mockReturnValue(started + interval)
    await purgeExpired()
    const expired = open()
    await expired.hydrate()
    expect(expired.resume(first)).toBeUndefined()
    expect(expired.positions.get('album')).toBe(1)
    await forgetCollections('spotify')
    const cleared = open()
    await cleared.hydrate()
    expect(cleared.positions.size).toBe(0)
  } finally {
    vi.restoreAllMocks()
    await forgetCollections('spotify')
  }
})

test('a blocked playlist inventory preserves existing playlists while new albums become searchable', async () => {
  const account = 'fixture-independent'
  const status = {
    info: { ...info, cache: { ...info.cache, indexIntervalMs: INDEX_INTERVAL } },
    connected: true,
    account,
    deviceId: '',
    deviceName: '',
    clientId: '',
    error: '',
  }
  const first = { ...album, revision: 'r1' }
  const second = { ...album, id: 'spotify:playlist:b', kind: 'playlist', rawId: 'b', revision: 'r2' }
  let limited = false
  const page = vi.fn(async ({ kind }: { kind: string }) => {
    if (kind === 'albums')
      return limited ? { collections: [first], included: [{ id: first.id, songs: [song] }] } : { collections: [] }
    if (kind === 'playlists') return limited ? { quota: true, retryAfterMs: interval } : { collections: [second] }
    return { tracks: [song] }
  })
  vi.stubGlobal('musicProviders', { spotify: { status: async () => status, library: page, onChange: () => () => {} } })
  const dispose = initSpotify(mountCollections)
  try {
    await vi.waitFor(() =>
      expect(spotify.account === account && !spotify.refreshing && spotify.collectionCount === 1).toBe(true),
    )
    limited = true
    await refreshSpotifyLibrary()
    expect(spotify.libraryError).toContain('quota')
    expect(spotifyProvider.coverage).toEqual({ loaded: 1, total: 2 })
    expect(spotifyProvider.known.map((t) => t.rawId)).toEqual([song.id])
    page.mockClear()
    await refreshSpotifyLibrary()
    expect(page.mock.calls.map(([r]) => r.kind)).toEqual(['albums'])
  } finally {
    dispose()
    await forgetCollections('spotify')
    vi.unstubAllGlobals()
  }
})

const DAY_MS = 86_400_000
const THIRTY_DAYS_MS = 30 * DAY_MS
test('a longer track policy preserves age across restarts and snapshot checks, and resets only replaced playlists', async () => {
  const source = 'plugin:monthly'
  const first: Collection = { ...album, source, kind: 'playlist', id: 'first', revision: 'r1' }
  const second = { ...first, id: 'second' }
  const expired = { ...first, id: 'expired' }
  const pending = { ...first, id: 'partial' }
  const start = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(start)
  const open = (tracksMs = THIRTY_DAYS_MS) =>
    providerCache(source, 'owner', { tracksMs, collectionsMs: THIRTY_DAYS_MS })
  try {
    const old = open(2 * DAY_MS)
    await old.save(first, [song])
    await old.save(second, [song])
    await old.save(expired, [song], start - DAY_MS)
    await old.checkpoint(pending, { offset: 1, pages: 1, songs: [song], started: start })
    clock.mockReturnValue(start + DAY_MS)
    const upgrade = open()
    await upgrade.hydrate()
    expect(await upgrade.read(expired)).toBeUndefined()
    clock.mockReturnValue(start + THIRTY_DAYS_MS - DAY_MS)
    await purgeExpired()
    const cache = open()
    await cache.hydrate()
    expect(cache.resume(pending)?.offset).toBe(1)
    const sync = (tiles: Collection[]) =>
      cache.commit({ 'playlists/0': { collections: tiles } }, new Map(tiles.map((tile) => [tile.id, tile])))
    expect(await sync([first, second, pending])).toEqual([])
    expect(await cache.read(first)).toEqual([song])
    const replacement = { ...second, revision: 'r2' }
    expect(await sync([first, replacement, pending])).toEqual([replacement])
    expect(await cache.read(second)).toBeUndefined()
    await cache.save(replacement, [song])
    clock.mockReturnValue(start + THIRTY_DAYS_MS)
    await purgeExpired()
    const restarted = open()
    await restarted.hydrate()
    expect(restarted.resume(pending)).toBeUndefined()
    expect(await restarted.read(first)).toBeUndefined()
    expect(await restarted.read(replacement)).toEqual([song])
    clock.mockReturnValue(start + THIRTY_DAYS_MS * 2 - DAY_MS)
    expect(await restarted.read(replacement)).toBeUndefined()
  } finally {
    clock.mockRestore()
    await forgetCollections(source)
  }
})

test('legacy inventory survives a blocked refresh without a sliding deadline', async () => {
  const source = 'plugin:monthly-listing'
  const start = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(start)
  const legacyListingMaxMs = 2 * DAY_MS
  const listing = { 'albums/0': { collections: [album], expires: start + DAY_MS } }
  const items = new Map([[album.id, album]])
  const open = () =>
    providerCache(source, 'owner', {
      collectionsMs: THIRTY_DAYS_MS,
      indexIntervalMs: INDEX_INTERVAL,
      legacyListingMaxMs,
    })
  try {
    await providerCache(source, 'owner', { collectionsMs: legacyListingMaxMs }).commit(listing, items)
    const cache = open()
    const pages = await cache.restore()
    expect(pages?.['albums/0'].expires).toBe(start + THIRTY_DAYS_MS - DAY_MS)
    await cache.commit(pages ?? {}, items, new Set(['albums']))
    clock.mockReturnValue(start + legacyListingMaxMs)
    const restored = await open().restore()
    expect(restored?.['albums/0'].expires).toBe(start + THIRTY_DAYS_MS - DAY_MS)
    clock.mockReturnValue(start + THIRTY_DAYS_MS - DAY_MS)
    expect(await open().restore()).toBeUndefined()
  } finally {
    clock.mockRestore()
    await forgetCollections(source)
  }
})

test('complete unversioned lists are immediately searchable with no track request and stay session-only', async () => {
  const account = 'fixture-session-bundle'
  const cache = { ...info.cache, indexIntervalMs: INDEX_INTERVAL }
  const status = {
    info: { ...info, search: false, cache },
    connected: true,
    account,
    deviceId: '',
    deviceName: '',
    clientId: '',
    error: '',
  }
  const tile: Collection = { ...album, kind: 'playlist', rawId: 'saved', id: 'spotify:playlist:saved', count: 1 }
  let saved = song
  const page = vi.fn(async ({ kind }: { kind: string }) => {
    if (kind === 'playlists') return { collections: [tile], included: [{ id: tile.id, songs: [saved] }] }
    if (kind === 'albums') return { collections: [] }
    throw new Error('Unexpected track request')
  })
  vi.stubGlobal('musicProviders', { spotify: { status: async () => status, library: page, onChange: () => () => {} } })
  const dispose = initSpotify(mountCollections)
  try {
    await vi.waitFor(() =>
      expect(spotify.account === account && !spotify.refreshing && spotifyProvider.coverage.loaded === 1).toBe(true),
    )
    expect(spotifyProvider.known.map((t) => t.rawId)).toEqual([song.id])
    expect(await songsOf(tile)).toHaveLength(1)
    saved = { ...song, id: 'replacement' }
    await refreshSpotifyLibrary()
    expect(spotifyProvider.known.map((t) => t.rawId)).toEqual([saved.id])
    expect(page.mock.calls.map(([r]) => r.kind)).toEqual(['albums', 'playlists', 'albums', 'playlists'])
    const changed = vi.fn()
    await providerCache('spotify', account, cache, [], changed).hydrate()
    expect(changed).not.toHaveBeenCalled()
  } finally {
    dispose()
    await forgetCollections('spotify')
    vi.unstubAllGlobals()
  }
})

test('fast provider publishes bundled songs before playlists, restores without calls and refreshes only due inventories', async () => {
  const account = 'fixture-fast'
  const fastIndexMs = 750
  const cache = {
    ...info.cache,
    collectionsMs: DAY_MS,
    tracksMs: DAY_MS,
    indexIntervalMs: INDEX_INTERVAL,
    fastIndexMs,
    syncIntervalMs: interval * 2,
    savedSyncMs: interval,
    albumSyncMs: DAY_MS,
    maxSyncIntervalMs: DAY_MS,
  }
  const status = {
    info: { ...info, cache, manualSearch: true },
    connected: true,
    account,
    deviceId: '',
    deviceName: '',
    clientId: '',
    error: '',
  }
  const tile = { ...album, revision: 'v1' }
  const saved: Collection = {
    ...album,
    kind: 'playlist',
    rawId: 'liked',
    id: 'spotify:playlist:liked',
    indexGroup: 'liked',
    revision: 'head',
  }
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  const page = vi.fn(async ({ kind }: { kind: string }) => {
    if (kind === 'playlists') {
      await pending
      return { collections: [] }
    }
    const item = kind === 'saved' ? saved : tile
    return { collections: [item], included: [{ id: item.id, songs: [{ ...song, id: item.rawId }] }] }
  })
  vi.stubGlobal('musicProviders', { spotify: { status: async () => status, library: page, onChange: () => () => {} } })
  let dispose = initSpotify(mountCollections)
  try {
    await vi.waitFor(() => expect(spotifyProvider.known.length).toBe(2))
    expect(spotify.refreshing).toBe(true)
    release()
    await vi.waitFor(() => expect(spotify.refreshing).toBe(false))
    expect(page.mock.calls.map(([r]) => r.kind)).toEqual(['albums', 'saved', 'playlists'])
    dispose()
    page.mockClear()
    vi.useFakeTimers()
    dispose = initSpotify(mountCollections)
    await vi.waitFor(() => expect(!spotify.refreshing && spotifyProvider.known.length === 2).toBe(true))
    expect(page).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(interval)
    await vi.waitFor(() => expect(spotify.refreshing).toBe(false))
    expect(page.mock.calls.map(([r]) => r.kind)).toEqual(['saved'])
    page.mockClear()
    await refreshSpotifyLibrary()
    expect(page.mock.calls.map(([r]) => r.kind)).toEqual(['albums', 'saved', 'playlists'])
  } finally {
    release()
    dispose()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    await forgetCollections('spotify')
  }
})

test('duplicate inventory entries back off normally and only a scheduled renewal replaces searchable tracks', async () => {
  await forgetCollections('spotify')
  vi.useFakeTimers()
  const window = interval
  const lifetime = 4 * interval
  const cache = {
    collectionsMs: lifetime,
    tracksMs: lifetime,
    renewalWindowMs: window,
    indexIntervalMs: INDEX_INTERVAL,
    fastIndexMs: 750,
    playlistPageSize: 100,
    syncIntervalMs: interval,
    maxSyncIntervalMs: interval * 2,
  }
  const status = {
    info: { ...info, albums: false, cache },
    connected: true,
    account: 'fixture-renew',
    deviceId: '',
    deviceName: '',
    clientId: '',
    error: '',
  }
  const tile = { ...album, id: 'spotify:playlist:x', rawId: 'x', kind: 'playlist', revision: 'stable' }
  const inventory = vi.fn(async () => ({ collections: [tile, tile] }))
  const tracks = vi.fn<
    () => Promise<{ tracks?: Song[]; exclusions?: { local: number }; quota?: boolean; retryAfterMs?: number }>
  >(async () => ({ tracks: [song], exclusions: { local: 1 } }))
  vi.stubGlobal('musicProviders', {
    spotify: {
      status: async () => status,
      onChange: () => () => {},
      library: ({ kind }: { kind: string }) => (kind === 'playlists' ? inventory() : tracks()),
    },
  })
  const dispose = initSpotify(mountCollections)
  try {
    await vi.waitFor(() => expect(spotifyProvider.coverage.loaded).toBe(1))
    const first = spotifyProvider.collectionHealth[0]
    expect(first.reasons).toEqual(['1 local'])
    expect(first.remaining).toBe(0)
    await vi.advanceTimersByTimeAsync(interval)
    await vi.waitFor(() => expect(inventory).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(spotify.refreshing).toBe(false))
    await vi.advanceTimersByTimeAsync(interval)
    expect(inventory).toHaveBeenCalledTimes(2)
    expect(tracks).toHaveBeenCalledOnce()
    expect(spotifyProvider.collectionHealth[0].due).toBe(first.due)
    const retry = INDEX_INTERVAL * 2
    tracks.mockImplementationOnce(async () => ({ quota: true, retryAfterMs: retry }))
    await vi.advanceTimersByTimeAsync(first.due! - Date.now() + INDEX_INTERVAL)
    await vi.waitFor(() => expect(spotifyProvider.collectionHealth[0].status).toBe('Waiting for quota'))
    expect(spotifyProvider.coverage.loaded).toBe(1)
    expect(spotifyProvider.known[0].title).toBe(song.title)
    expect(spotifyProvider.collectionHealth[0].remaining).toBe(1)
    tracks.mockResolvedValueOnce({ tracks: [song, { ...song, id: 'previously-absent', unavailableReason: 'market' }] })
    await vi.advanceTimersByTimeAsync(retry + INDEX_INTERVAL)
    await vi.waitFor(() => expect(spotifyProvider.collectionHealth[0].due).toBeGreaterThan(first.due!))
    expect(spotifyProvider.known.find((t) => t.rawId === 'previously-absent')?.available).toBe(false)
    expect(spotifyProvider.collectionHealth[0]).toMatchObject({ loaded: 2, playable: 1, received: 2, unexplained: 0 })
    expect(tracks).toHaveBeenCalledTimes(3)
  } finally {
    dispose()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    await forgetCollections('spotify')
  }
})

test('cached search reconciles unplayable songs and excluded rows without extra reads', async () => {
  await forgetCollections('spotify')
  const status = {
    info: { ...info, manualSearch: true },
    connected: true,
    account: 'fixture-availability',
    deviceId: '',
    deviceName: '',
    clientId: '',
    error: '',
  }
  const tile = { ...album, revision: 'stable', count: 5 }
  const daily = { ...album, id: 'spotify:album:b', rawId: 'b', revision: 'stable' }
  const blocked = { ...song, id: 'blocked', unavailableReason: 'market' }
  const read = vi.fn(async (id: string) =>
    id === 'a'
      ? { tracks: [blocked, song, song], exclusions: { local: 1 } }
      : { tracks: [], exclusions: { unsupported: 1, missing: 1 } },
  )
  const search = vi.fn()
  vi.stubGlobal('musicProviders', {
    spotify: {
      status: async () => status,
      onChange: () => () => {},
      search,
      library: ({ kind, id }: { kind: string; id: string }) =>
        kind === 'album' ? read(id) : { collections: kind === 'albums' ? [tile, daily] : [] },
    },
  })
  let dispose = initSpotify(mountCollections)
  try {
    await vi.waitFor(() => expect(spotify.collectionCount).toBe(2))
    expect((await songsOf(tile)).map((track) => track.available)).toEqual([false, true, true])
    expect(await songsOf(daily)).toEqual([])
    await vi.waitFor(() => expect(spotifyProvider.coverage.loaded).toBe(2))
    dispose()
    dispose = initSpotify(mountCollections)
    await vi.waitFor(() => expect(spotifyProvider.coverage.loaded).toBe(2))
    expect(spotifyProvider.collectionHealth.find((row) => row.id === tile.id)).toMatchObject({
      loaded: 3,
      playable: 2,
      received: 4,
      unexplained: 1,
      reasons: ['1 local', '1 region restricted', '1 unexplained'],
    })
    expect(spotifyProvider.collectionHealth.find((row) => row.id === daily.id)).toMatchObject({
      loaded: 0,
      playable: 0,
      received: 2,
      unexplained: 0,
      remaining: 0,
    })
    expect(await songsOf(daily)).toEqual([])
    startCatalogSearch(song.title, 'spotify')
    await vi.waitFor(() =>
      expect(catalogSearch.providerResults[0].tracks.find((t) => t.rawId === blocked.id)).toMatchObject({
        available: false,
        unavailableReason: 'market',
      }),
    )
    expect(search).not.toHaveBeenCalled()
    expect(read).toHaveBeenCalledTimes(2)
  } finally {
    disposeCatalogSearch()
    dispose()
    await forgetCollections('spotify')
    vi.unstubAllGlobals()
  }
})

test('opening a cached playlist does not subscribe the details view to its own hit counter', async () => {
  await forgetCollections('spotify')
  const tile: Collection = {
    ...album,
    id: 'spotify:playlist:fixture',
    kind: 'playlist',
    rawId: 'fixture',
    revision: 'one',
  }
  const status = {
    info,
    connected: true,
    account: 'fixture-details',
    deviceId: '',
    deviceName: '',
    clientId: '',
    error: '',
  }
  const cache = providerCache('spotify', status.account, info.cache)
  await cache.save(tile, [song, song])
  const read = vi.fn(async ({ kind }: { kind: string }) => ({ collections: kind === 'playlists' ? [tile] : [] }))
  vi.stubGlobal('musicProviders', { spotify: { status: async () => status, library: read, onChange: () => () => {} } })
  const dispose = initSpotify(mountCollections)
  const original = spotifyProvider.pages
  // Bound a regression so a reactive loop fails the assertion instead of hanging the browser.
  const pages = vi
    .spyOn(spotifyProvider, 'pages')
    .mockImplementationOnce(original)
    .mockImplementation(() => {
      throw new Error('Unexpected repeated load')
    })
  try {
    await vi.waitFor(() => expect(spotifyProvider.coverage.loaded).toBe(1))
    const hits = spotify.cacheHits
    render(CollectionDetails, { tile, onclose: () => {} })
    await tick()
    await vi.waitFor(() => expect(pages).toHaveBeenCalled())
    await tick()
    expect(pages).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(document.querySelectorAll('.track-row')).toHaveLength(2))
    expect(spotify.cacheHits).toBe(hits + 1)
    expect(read.mock.calls.some(([request]) => request.kind === 'playlist')).toBe(false)
  } finally {
    cleanup()
    pages.mockRestore()
    dispose()
    await forgetCollections('spotify')
    vi.unstubAllGlobals()
  }
})

test('compact results keep the entire unavailable reason visible beside long metadata', async () => {
  const long = 'Unusually long fixture metadata '.repeat(12)
  const previous = catalogSearch.tracks
  catalogSearch.tracks = [
    {
      ...song,
      source: 'local',
      rawId: song.id,
      cover: '',
      artist: long,
      album: long,
      available: false,
      unavailableReason: 'market',
    },
  ]
  try {
    const card = createRawSnippet(() => ({ render: () => '<span></span>' }))
    render(CatalogSearch, {
      scope: 'Local',
      broaderSearch: false,
      kind: 'all',
      top: 0,
      card,
      onartist: () => {},
      onclear: () => {},
    })
    await tick()
    const row = document.querySelector<HTMLButtonElement>('.song:disabled')!
    expect(row).toBeTruthy()
    const reason = row.querySelector<HTMLElement>('.restriction')!
    expect(reason?.textContent?.trim()).toBe('Unavailable in your region')
    expect(reason.offsetWidth).toBeGreaterThan(0)
    expect(reason.scrollWidth).toBeLessThanOrEqual(reason.clientWidth)
    expect(reason.scrollHeight).toBeLessThanOrEqual(reason.clientHeight)
  } finally {
    cleanup()
    catalogSearch.tracks = previous
  }
})

test('a full persisted library stays searchable across refreshes without rotating out cached lists', async () => {
  await forgetCollections('spotify')
  vi.useFakeTimers()
  const policy = { ...info.cache, indexIntervalMs: INDEX_INTERVAL }
  const status = {
    info: { ...info, playlists: false, cache: policy },
    connected: true,
    account: 'fixture-full',
    deviceId: '',
    deviceName: '',
    clientId: '',
    error: '',
  }
  const cache = providerCache('spotify', status.account, policy)
  const full = { ...album, count: cache.maxTracks, revision: 'one' }
  const pending = { ...album, rawId: 'b', id: 'spotify:album:b', revision: 'two' }
  const tracks = vi.fn(async () => ({ tracks: [song, song] }))
  const inventory = vi.fn(async () => ({ collections: [full, pending] }))
  vi.stubGlobal('musicProviders', {
    spotify: {
      status: async () => status,
      onChange: () => () => {},
      library: ({ kind }: { kind: string }) => (kind === 'albums' ? inventory() : tracks()),
    },
  })
  await cache.save(
    full,
    Array.from({ length: cache.maxTracks }, () => song),
  )
  const dispose = initSpotify(mountCollections)
  try {
    await vi.waitFor(() => expect(spotifyProvider.coverage.loaded).toBe(1))
    await refreshSpotifyLibrary()
    await vi.advanceTimersByTimeAsync(INDEX_INTERVAL * 2)
    expect(spotifyProvider.collectionHealth.find((item) => item.id === pending.id)?.status).toBe('Cache limit reached')
    expect(tracks).not.toHaveBeenCalled()
    expect(spotifyProvider.collectionHealth.find((item) => item.id === full.id)?.loaded).toBe(cache.maxTracks)
    inventory.mockResolvedValue({ collections: [pending] })
    await refreshSpotifyLibrary()
    await vi.advanceTimersByTimeAsync(INDEX_INTERVAL * 2)
    await vi.waitFor(() => expect(tracks).toHaveBeenCalledOnce())
  } finally {
    dispose()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    await forgetCollections('spotify')
  }
})

test('reinstall restores same-account playlists and tracks under quota until automatic retry succeeds', async () => {
  const account = 'fixture-reinstall'
  const cache = { collectionsMs: DAY_MS, tracksMs: DAY_MS, syncIntervalMs: interval }
  const status = {
    info: { ...info, cache, albums: false },
    connected: true,
    account,
    deviceId: '',
    deviceName: '',
    clientId: '',
    error: '',
  }
  const tile: Collection = { ...album, kind: 'playlist', id: 'spotify:playlist:fixture', revision: 'original' }
  const owner = providerCache('spotify', account, cache)
  const open = () => createProvider('spotify', 'Spotify', () => window.musicProviders?.spotify)
  const retry = INDEX_COOLDOWN
  const page = vi.fn().mockResolvedValue({ quota: true, retryAfterMs: retry })
  vi.stubGlobal('musicProviders', { spotify: { status: async () => status, library: page, onChange: () => () => {} } })
  await forgetCollections('spotify')
  await owner.commit({ 'playlists/0': { collections: [tile] } }, new Map([[tile.id, tile]]))
  await owner.save(tile, [song])
  let dispose = () => {}
  try {
    const locked = open()
    status.connected = false
    status.account = ''
    const hidden = vi.fn()
    dispose = locked.init(hidden)
    await vi.waitFor(() => expect(locked.state.info.cache).toEqual(cache))
    expect(hidden.mock.calls.flat(2)).toEqual([])
    expect(locked.known).toEqual([])
    await locked.removePlugin()
    dispose()
    status.connected = true
    status.account = account
    const installed = open()
    dispose = installed.init()
    await vi.waitFor(() => expect(installed.state.libraryError).toContain('quota'))
    await installed.removePlugin()
    expect(installed.state.collectionCount).toBe(0)
    dispose()
    vi.useFakeTimers()
    const started = Date.now()
    const reinstalled = open()
    const publish = vi.fn()
    dispose = reinstalled.init(publish)
    await vi.waitFor(() => expect(reinstalled.libraryNotice).toContain('quota reached for playlists'))
    expect(reinstalled.libraryNotice).toContain('retry automatically after')
    expect(publish).toHaveBeenLastCalledWith([tile])
    expect(reinstalled.known.map((t) => t.rawId)).toEqual([song.id])
    page.mockClear()
    await reinstalled.refresh()
    expect(page).not.toHaveBeenCalled()
    const updated = { ...tile, title: 'Updated fixture' }
    page.mockResolvedValue({ collections: [updated] })
    expect(reinstalled.state.nextSync).toBeLessThanOrEqual(started + retry + INDEX_INTERVAL)
    await vi.advanceTimersByTimeAsync(reinstalled.state.nextSync - Date.now() - 1)
    expect(page).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await vi.waitFor(() => expect(publish).toHaveBeenLastCalledWith([updated]))
    expect(page).toHaveBeenCalledOnce()
    expect(reinstalled.libraryNotice).toBeUndefined()
    dispose()
    vi.useRealTimers()
    status.account = 'fixture-unrelated'
    page.mockResolvedValue({ quota: true, retryAfterMs: retry })
    const other = open()
    const otherPublish = vi.fn()
    dispose = other.init(otherPublish)
    await vi.waitFor(() => expect(other.libraryNotice).toContain('quota'))
    expect(otherPublish.mock.calls.flat(2)).toEqual([])
    expect(other.known).toEqual([])
  } finally {
    dispose()
    vi.useRealTimers()
    await forgetCollections('spotify')
    vi.unstubAllGlobals()
  }
})

test('removing a plugin during sign-out cannot keep its cached listing', async () => {
  const account = 'fixture-removing'
  const status = { info, connected: true, account, deviceId: '', deviceName: '', clientId: '', error: '' }
  const owner = providerCache('spotify', account, info.cache)
  let release!: () => void
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  const disconnect = vi.fn(async () => {
    await held
    return { ...status, connected: false, account: '' }
  })
  const provider = createProvider('spotify', 'Spotify', () => window.musicProviders?.spotify)
  const page = async ({ kind }: { kind: string }) => ({ collections: kind === 'albums' ? [album] : [] })
  vi.stubGlobal('musicProviders', {
    spotify: { status: async () => status, library: page, disconnect, onChange: () => () => {} },
  })
  const dispose = provider.init()
  try {
    await vi.waitFor(() => expect(provider.state.collectionCount).toBe(1))
    expect(await owner.restore()).toBeDefined()
    const pending = provider.disconnect()
    await vi.waitFor(() => expect(disconnect).toHaveBeenCalledOnce())
    await provider.removePlugin()
    release()
    await pending
    expect(await owner.restore()).toBeUndefined()
  } finally {
    release()
    dispose()
    await forgetCollections('spotify')
    vi.unstubAllGlobals()
  }
})

test('sign-out clears a queued listing write without deleting the next session', async () => {
  const source = 'plugin:queued'
  const cache = providerCache(source, 'fixture-queued', info.cache)
  const write = () => cache.commit({ 'albums/0': { collections: [album] } }, new Map([[album.id, album]]))
  void write()
  await forgetCollections(source)
  expect(await cache.restore()).toBeUndefined()
  void forgetCollections(source)
  await write()
  expect(await cache.restore()).toBeDefined()
  await forgetCollections(source)
})

test('interrupted logout is retried before a restarted cache can read private data', async () => {
  const source = 'plugin:interrupted'
  const account = 'fixture-aborted'
  const cache = providerCache(source, account, info.cache)
  await cache.commit({ 'albums/0': { collections: [album] } }, new Map([[album.id, album]]))
  expect(await cache.restore()).toBeDefined()
  const abort = vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementationOnce(function (this: IDBObjectStore) {
    this.transaction.abort()
    throw new Error('injected storage failure')
  })
  try {
    expect(await forgetCollections(source)).toBeUndefined()
    expect(abort).toHaveBeenCalledOnce()
  } finally {
    abort.mockRestore()
  }
  vi.resetModules()
  const fresh = await import('./provider-cache')
  expect(await fresh.providerCache(source, account, info.cache).restore()).toBeUndefined()
  await forgetCollections(source)
})

test('dismissed quota notices stay quiet across extensions until each inventory recovers', async () => {
  vi.useFakeTimers()
  const retry = INDEX_COOLDOWN
  const status = {
    info: { ...info, cache: { ...info.cache, indexIntervalMs: INDEX_INTERVAL } },
    connected: true,
    account: 'fixture-notices',
    clientId: '',
    deviceId: '',
    deviceName: '',
    error: '',
  }
  const page = vi.fn().mockResolvedValue({ quota: true, retryAfterMs: retry })
  const provider = createProvider('spotify', 'Spotify', () => window.musicProviders?.spotify)
  vi.stubGlobal('musicProviders', { spotify: { status: async () => status, library: page, onChange: () => () => {} } })
  const dispose = provider.init()
  try {
    await vi.waitFor(() => expect(provider.libraryNotice).toContain('playlists'))
    expect(provider.libraryNotice).toContain('albums')
    provider.dismissLibraryNotice()
    await vi.advanceTimersByTimeAsync(retry)
    await vi.waitFor(() => expect(page).toHaveBeenCalledTimes(4))
    expect(provider.libraryNotice).toBeUndefined()
    page.mockResolvedValue({ collections: [] })
    await vi.advanceTimersByTimeAsync(retry)
    await vi.waitFor(() => expect(provider.state.libraryError).toBe(''))
    page.mockResolvedValue({ quota: true, retryAfterMs: retry })
    await provider.refresh()
    expect(provider.libraryNotice).toContain('playlists')
  } finally {
    dispose()
    vi.useRealTimers()
    await forgetCollections('spotify')
    vi.unstubAllGlobals()
  }
})

test('late cache restore fills quota-blocked playlists without replacing fresh albums', async () => {
  const account = 'fixture-late-inventory'
  const cache = { collectionsMs: DAY_MS, tracksMs: DAY_MS, indexIntervalMs: INDEX_INTERVAL }
  const owner = providerCache('spotify', account, cache)
  const playlist: Collection = { ...album, id: 'spotify:playlist:late', kind: 'playlist', rawId: 'late' }
  await forgetCollections('spotify')
  await owner.commit(
    { 'albums/0': { collections: [album] }, 'playlists/0': { collections: [playlist] } },
    new Map([
      [album.id, album],
      [playlist.id, playlist],
    ]),
  )
  const status = {
    info: { ...info, cache },
    connected: true,
    account,
    clientId: '',
    deviceId: '',
    deviceName: '',
    error: '',
  }
  const fresh = { ...album, title: 'Fresh fixture' }
  const page = vi.fn(async ({ kind }: { kind: string }) =>
    kind === 'albums' ? { collections: [fresh] } : { quota: true, retryAfterMs: interval },
  )
  let change!: (next: SpotifyStatus) => void
  const onChange = (listener: typeof change) => {
    change = listener
    return () => {}
  }
  vi.stubGlobal('musicProviders', { spotify: { status: async () => status, onChange, library: page } })
  vi.useFakeTimers()
  const provider = createProvider('spotify', 'Spotify', () => window.musicProviders?.spotify)
  const publish = vi.fn()
  const dispose = provider.init(publish)
  try {
    change(status)
    // Expire the foreground budget synchronously, before IndexedDB dispatches a read.
    vi.advanceTimersByTime(INDEX_INTERVAL)
    await vi.waitFor(() => expect(provider.libraryNotice).toContain('playlists'))
    await vi.waitFor(() => expect(publish).toHaveBeenLastCalledWith([fresh, playlist]))
    expect(publish).toHaveBeenCalledWith([fresh])
    const restored = await owner.restore()
    expect(restored?.['playlists/0'].collections).toEqual([playlist])
    expect(restored?.['albums/0'].collections).toEqual([fresh])
  } finally {
    dispose()
    vi.useRealTimers()
    await forgetCollections('spotify')
    vi.unstubAllGlobals()
  }
})

test('quota recovery survives a failed retry even without regular polling', async () => {
  vi.useFakeTimers()
  const status = {
    info: { ...info, albums: false },
    connected: true,
    account: 'fixture-offline-retry',
    clientId: '',
    deviceId: '',
    deviceName: '',
    error: '',
  }
  const page = vi
    .fn()
    .mockResolvedValueOnce({ quota: true, retryAfterMs: INDEX_COOLDOWN })
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ collections: [] })
  vi.stubGlobal('musicProviders', { spotify: { status: async () => status, library: page, onChange: () => () => {} } })
  const provider = createProvider('spotify', 'Spotify', () => window.musicProviders?.spotify)
  const dispose = provider.init()
  try {
    await vi.waitFor(() => expect(provider.libraryNotice).toContain('quota'))
    await vi.advanceTimersByTimeAsync(INDEX_COOLDOWN)
    expect(provider.libraryNotice).toContain('could not refresh playlists')
    await vi.advanceTimersByTimeAsync(interval)
    expect(page).toHaveBeenCalledTimes(3)
    expect(provider.libraryNotice).toBeUndefined()
    expect(provider.state.nextSync).toBe(0)
  } finally {
    dispose()
    vi.useRealTimers()
    await forgetCollections('spotify')
    vi.unstubAllGlobals()
  }
})
