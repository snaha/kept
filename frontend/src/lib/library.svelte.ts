import { QueuePlan, type QueueRange, songIdentity } from './queue-plan'
import type { Song } from '../../../plugins/library-plugin'
import { refreshFavorites } from './server-favorites.svelte'
import type { ScanStatus } from 'subsonic-api'
import { ok, session } from './api.svelte'
import {
  setOrder,
  continueQueue,
  playPlan,
  appendToSession,
  enqueue,
  play,
  player,
  beginCollectionOperation,
  queueSession,
  remote,
  type Grid,
} from './player.svelte'
import { type Collection, type Source, type Track } from './music'
import { isVirtualCollection } from './virtual-catalog'
import { localCatalog } from './local-catalog'
export { album, playlist, localTrack } from './local-catalog'
import { providerFor } from './providers.svelte'
import { browseItems, wallAtRest, type BrowseCollection, type BrowseItem } from './browse-source'
import {
  albumPages,
  artistAlbumsOf,
  catalogAwaited,
  catalogReady,
  catalogSource,
  chooseCatalog,
  fallBackToServer,
  resetCatalogChoice,
  trackPagesOf,
} from './catalog-source.svelte'

export type Tile = Collection
type AlbumIdentity = Pick<Tile, 'id' | 'title'>

function indexAlbums(items: Tile[]) {
  const identities = new Map<string, AlbumIdentity>()
  for (const item of items) {
    if (item.kind !== 'album') continue
    const identity = { id: item.id, title: item.title }
    identities.set(item.id, identity)
    for (const alias of item.aliases ?? []) identities.set(alias, identity)
  }
  return identities
}

export const MODES = ['albums', 'playlists'] as const
export type Mode = (typeof MODES)[number]
// Dig is an album browser, never a separate provider catalog.
export const BROWSE_MODES = [...MODES, 'dig'] as const
class LibraryState {
  mode = $state<Mode>('albums')
  tiles = $state.raw<Tile[]>([])
  revision = $state(0)
  loading = $state(false)
  private artistName = $state('')
  selectedArtist = $state.raw<Tile>()
  artistAlbums = $state.raw<ReadonlySet<string>>()
  artistLoading = $state(false)
  get artistFilter() {
    return this.artistName
  }
  set artistFilter(name: string) {
    this.artistName = name
    this.selectedArtist = undefined
    this.artistAlbums = undefined
    this.artistLoading = false
  }
  error = $state('')
  source = $state<Source | 'all'>('all')
  scan = $state({ scanning: false, count: 0, checked: false, error: '', pending: false, startError: '' })
  private selection = $state.raw<{ tile: Tile; followPlayback: boolean; takeFocus: boolean }>()
  get details() {
    return this.selection?.tile
  }
  set details(tile: Tile | undefined) {
    this.selection = tile && { tile, followPlayback: false, takeFocus: true }
  }
  get followingPlayback() {
    return this.selection?.followPlayback ?? false
  }
  get focusDetailsOnOpen() {
    return this.selection?.takeFocus ?? true
  }
  showPlayingDetails(tile: Tile, takeFocus = true) {
    this.selection = { tile, followPlayback: true, takeFocus }
  }
  refreshProviderDetails(items: Tile[]) {
    const current = this.selection
    if (!current || current.tile.source === 'local') return
    const tile = items.find((item) => item.id === current.tile.id)
    this.selection = tile && { ...current, tile }
  }
  // Keep album identity while browsing playlists, whose tracks use server IDs.
  albumIdentities = $state.raw<ReadonlyMap<string, AlbumIdentity>>(new Map())
}
export const library = new LibraryState()
let localTiles: Tile[] = [],
  req = 0,
  pickRequest = 0
let viewAccount: typeof session.api
// Provider snapshots can refresh or disappear independently of the local library mode.
let providerAlbums = $state.raw(indexAlbums([]))
export const albumIdentity = (id: string) => library.albumIdentities.get(id) ?? providerAlbums.get(id)

/** The tile a collection ID names here: itself, or the catalog album the music server knows by that ID. */
export const tileIdOf = (id: string | undefined) => (id === undefined ? undefined : (albumIdentity(id)?.id ?? id))

let mounted: Tile[] = []
export const mountedCollections = () => mounted

export function mountCollections(items: Tile[]) {
  mounted = items
  providerAlbums = indexAlbums(items)
  library.refreshProviderDetails(items)
  publish(true)
  library.revision++
}

function publish(preserve: boolean) {
  const kind = library.mode === 'albums' ? 'album' : 'playlist'
  const next = [...localTiles, ...mounted.filter((tile) => tile.kind === kind)]
  if (kind === 'album') library.albumIdentities = indexAlbums(localTiles)
  if (preserve) {
    const map = new Map(next.map((t) => [t.id, t]))
    const old = new Set(library.tiles.map((t) => t.id))
    library.tiles = [
      ...library.tiles.filter((t) => map.has(t.id)).map((t) => map.get(t.id)!),
      ...next.filter((t) => !old.has(t.id)),
    ]
  } else library.tiles = next
}

async function allAlbums(
  type: 'alphabeticalByArtist' | 'newest',
  mine: number,
  refresh: boolean,
  firstPageDeadline?: number,
) {
  const api = session.api!,
    out: Tile[] = []
  for await (const page of albumPages(api, type, firstPageDeadline)) {
    if (mine !== req || api !== session.api) return
    out.push(...page)
    if (!refresh) {
      localTiles = out.slice()
      publish(true)
    }
  }
  if (mine === req && api === session.api) {
    localTiles = out
    publish(true)
  }
}
export async function setMode(mode: Mode, refresh = false) {
  const api = session.api,
    mine = ++req
  const current = () => mine === req && api === session.api
  const sameAccount = api === viewAccount
  const fresh = !refresh || !sameAccount
  const keepTiles = mode === library.mode && sameAccount
  if (!sameAccount) {
    library.albumIdentities = new Map()
    resetCatalogChoice()
  }
  viewAccount = api
  if (!sameAccount || mode !== library.mode) library.artistFilter = ''
  library.mode = mode
  library.loading = true
  library.error = ''
  if (!keepTiles) {
    localTiles = []
    publish(false)
  }
  try {
    if (!api) return
    if (mode === 'albums') {
      if (fresh) void refreshFavorites()
      // A refresh keeps the source already on screen. Playlists have no catalog dependency.
      const previousSource = catalogSource.active
      const firstPageDeadline = fresh ? await chooseCatalog(api, current) : undefined
      if (!current()) return
      try {
        await allAlbums(
          'alphabeticalByArtist',
          mine,
          keepTiles && previousSource === catalogSource.active,
          firstPageDeadline,
        )
      } catch (error) {
        // The library's own catalog failed on a fresh load: the music server serves it. A failed refresh keeps what is shown.
        if (!fresh || catalogSource.active !== 'virtual' || !current()) throw error
        fallBackToServer()
        await allAlbums('alphabeticalByArtist', mine, false)
      }
    } else {
      const result = await localCatalog.playlists(api)
      if (current()) {
        localTiles = result
        publish(keepTiles)
      }
    }
    if (current()) {
      library.revision++
      if (library.selectedArtist) {
        if (isVirtualCollection(library.selectedArtist) !== (catalogSource.active === 'virtual'))
          library.artistFilter = ''
        else if (!library.artistLoading) void refreshArtist(library.selectedArtist)
      }
    }
  } catch (error) {
    if (current()) library.error = (error as Error).message
  } finally {
    if (mine === req) library.loading = false
  }
}

// Navidrome extends the Subsonic scan status with completion and failure details.
type LibraryScanStatus = ScanStatus & { lastScan?: string | Date; error?: string }
// A scan request owns the scan buttons until a poll that began after the start answered has reported: the gap before
// the watcher sees the scan, or a library refresh skipping polls, must not let a second start through. A failed start
// releases them and reports why in `startError`, which lives here so it outlives Settings. The request remembers the
// account (api) it was made for: an account change drops another account's request with the rest of the scan state,
// but keeps one made for the new account before the watcher noticed the change
let polls = 0,
  scanRequested = -1,
  scanOwner: typeof session.api = null
const SCAN_TICK_MS = 1000
const IDLE_SCAN_TICKS = 5
let scanWake = 0

// A folder change schedules a server rescan asynchronously. Keep watching through
// the next idle interval even if the first response still says idle.
export function expectScan() {
  scanWake++
}

export async function requestScan(full: boolean): Promise<void> {
  const api = session.api
  if (!api || library.scan.pending) return
  library.scan.pending = true
  library.scan.startError = ''
  scanRequested = Infinity
  scanOwner = api
  try {
    ok(await api.startScan({ fullScan: full }))
    if (api === session.api) scanRequested = polls
  } catch (error) {
    if (api !== session.api) return
    library.scan.pending = false
    scanRequested = -1
    library.scan.startError = `The scan could not start: ${(error as Error).message}`
  } finally {
    if (api === session.api) expectScan()
  }
}
export function watchScan() {
  let skipTicks = 0
  let seenWake = scanWake
  let fastPolls = 0
  let busy = false,
    stopped = false,
    lastApi: typeof session.api = null
  let previous: { scanning: boolean; count: number; lastScan: string } | undefined
  let refreshPending = false,
    lastRefresh = Number.NEGATIVE_INFINITY
  const timer = setInterval(async () => {
    if (busy) return
    const api = session.api
    if (api !== lastApi) {
      lastApi = api
      skipTicks = 0
      fastPolls = IDLE_SCAN_TICKS
      previous = undefined
      refreshPending = false
      lastRefresh = Number.NEGATIVE_INFINITY
      const mine = scanOwner === api
      if (!mine) scanRequested = -1
      library.scan = {
        scanning: false,
        count: 0,
        checked: false,
        error: '',
        pending: mine && library.scan.pending,
        startError: mine ? library.scan.startError : '',
      }
    }
    if (!api) return
    // Keep the cheap account check responsive. Only skip the network request.
    // Slow requests and refreshes must not consume the next burst of polls.
    if (seenWake !== scanWake) {
      seenWake = scanWake
      fastPolls = IDLE_SCAN_TICKS
    }
    if (skipTicks > 0 && !library.scan.pending && !fastPolls) {
      skipTicks--
      return
    }
    if (fastPolls) fastPolls--
    skipTicks = 0
    busy = true
    const poll = ++polls
    try {
      const s: LibraryScanStatus = ok(await api.getScanStatus()).scanStatus
      if (stopped || api !== session.api) return
      const next = { scanning: s.scanning, count: s.count ?? 0, lastScan: String(s.lastScan ?? '') }
      library.scan = {
        scanning: next.scanning,
        count: next.count,
        checked: true,
        error: s.error ? `Kept indexing failed: ${s.error}` : '',
        pending: library.scan.pending && poll <= scanRequested,
        startError: next.scanning ? '' : library.scan.startError,
      }
      // A small scan can finish before the first poll, or entirely between polls.
      // Refresh the first snapshot and any completed scan, even without seeing it start.
      if (
        !previous ||
        previous.count !== next.count ||
        previous.lastScan !== next.lastScan ||
        (previous.scanning && !next.scanning)
      ) {
        refreshPending = true
        library.revision++
      }
      previous = next
      const now = performance.now()
      if (!library.loading && (!next.scanning ? refreshPending : now - lastRefresh >= 5000)) {
        refreshPending = false
        lastRefresh = now
        await setMode(library.mode, true)
      }
      if (!next.scanning && !refreshPending && !library.scan.pending) skipTicks = IDLE_SCAN_TICKS - 1
    } catch (error) {
      if (!stopped && api === session.api)
        library.scan.error = `Cannot check music indexing: ${(error as Error).message}`
    } finally {
      busy = false
    }
  }, SCAN_TICK_MS)
  return () => {
    stopped = true
    clearInterval(timer)
  }
}

// The library's own catalog says when it changed: a scan was read in, a repair was applied, a change was undone.
// The albums on screen are then read again and replaced in place. Changes that arrive together are one refresh.
const CATALOG_REFRESH_DELAY = 300,
  CATALOG_REFRESH_RETRY = 1000
export function watchCatalog() {
  let timer: ReturnType<typeof setTimeout> | undefined
  const refresh = () => {
    timer = undefined
    if (!session.api) return
    if (catalogSource.active !== 'virtual') {
      void adopt()
      return
    }
    if (library.loading) {
      timer = setTimeout(refresh, CATALOG_REFRESH_RETRY)
      return
    }
    void setMode(library.mode, true)
  }
  // A library that was empty or still being read when it was loaded gets its own catalog once that is filled, at a
  // moment when the wall can change without the user losing their place.
  const adopt = async () => {
    if (!catalogAwaited() || library.mode !== 'albums' || !(await catalogReady()) || !catalogAwaited() || stopped)
      return
    if (library.mode !== 'albums') return
    if (library.loading || library.artistFilter || !wallAtRest()) {
      timer ??= setTimeout(refresh, CATALOG_REFRESH_RETRY)
      return
    }
    void setMode('albums')
  }
  let stopped = false
  const unwatch = window.musicCatalog?.onChange(() => {
    if (timer === undefined) timer = setTimeout(refresh, CATALOG_REFRESH_DELAY)
  })
  return () => {
    stopped = true
    unwatch?.()
    clearTimeout(timer)
  }
}

const rnd = <T>(a: T[]) => a[Math.floor(Math.random() * a.length)]
export async function songsOf(t: Tile): Promise<Track[]> {
  const tracks: Track[] = []
  for await (const page of trackPages(t)) tracks.push(...page)
  return tracks
}
export async function* trackPages(t: Tile, current = () => true, wait = false): AsyncGenerator<Track[]> {
  if (t.source !== 'local') {
    const provider = providerFor(t.source)
    if (!provider) throw new Error('This library plugin is not installed.')
    yield* provider.pages(t, current, wait)
    return
  }
  if (t.indexing) throw new Error('This album is still being indexed. Its included tracks will appear shortly.')
  if (!t.available) throw new Error('This collection has no playable tracks. Check your music folders in Settings.')
  const api = session.api
  if (!api) throw new Error('Your library is not connected.')
  yield* trackPagesOf(api, t)
}
export async function albumSample(album: Collection, position: number, current: () => boolean, wait = false) {
  for await (const page of trackPages(album, current, wait)) {
    if (!current()) return
    const playable = page.filter((track) => track.available)
    if (!playable.length) continue
    const song = playable[Math.floor(position * playable.length)]
    return {
      ...song,
      playbackOriginIndex: undefined,
      playbackOrigin: album,
      albumInfo: album,
      cover: song.cover || album.cover,
    }
  }
}
const playable = (item: BrowseItem) =>
  item.available &&
  (!('kind' in item) || !item.indexing) &&
  (item.source === 'local' || !!remote.send || providerFor(item.source)?.ready())

const PLAYLIST_PAGE_SIZE = 64

async function* displayedPages(items: BrowseItem[], current: () => boolean, streaming: boolean) {
  for (const [index, item] of items.entries()) {
    if (!current()) return
    if (!('kind' in item)) {
      yield [item]
      continue
    }
    let started = false
    try {
      if (item.samplePosition !== undefined) {
        const track = await albumSample(item, item.samplePosition, current, true)
        if (track && current()) yield [track]
        continue
      }
      for await (const page of trackPages(item, current, true)) {
        if (!current()) return
        const included = page.filter((track) => track.available).map((track) => ({ ...track, playbackOrigin: item }))
        if (included.length) {
          started = true
          if (streaming && item.kind === 'playlist' && item.source !== 'local') {
            // A cached provider page can contain the entire playlist.
            for (let offset = 0; offset < included.length && current(); offset += PLAYLIST_PAGE_SIZE)
              yield included.slice(offset, offset + PLAYLIST_PAGE_SIZE)
          } else yield included
        }
        if (!current()) return
      }
    } catch (error) {
      if (!current()) return
      if (index === 0 && !started) throw error
      player.error = `Skipped ${item.title}. ${error instanceof Error ? error.message : String(error)}`
    }
  }
}

export async function playDisplayed(selected?: BrowseItem, view = browseItems(library.tiles)) {
  if (selected && 'kind' in selected && selected.indexing) return pick(selected)
  // Direct Spotify clicks retain the setup prompt. Automatic playback skips unavailable providers.
  const items = view.filter((item) => playable(item) || (item.available && item.id === selected?.id))
  const index = selected ? items.findIndex((item) => item.id === selected.id) : 0
  if (!items[index]) return
  if (remote.send)
    return remote.send({ type: 'command', name: 'displayed', collections: items, index, playView: !selected })
  const ordered = index ? [...items.slice(index), ...items.slice(0, index)] : items
  return startSelection(ordered, items, !!selected)
}

// A guest credit can match an album with a different display artist. Keep
// those IDs alongside the filter, never in place of the complete wall.
let artistRequest = 0
async function refreshArtist(artist: Tile) {
  const api = session.api
  if (!api) return
  const mine = ++artistRequest
  const revision = library.revision
  const current = () => mine === artistRequest && library.selectedArtist === artist && api === session.api
  library.artistLoading = true
  try {
    const albums = await artistAlbumsOf(api, artist)
    if (current()) library.artistAlbums = new Set(albums.map((album) => album.id))
  } catch (error) {
    if (current() && !library.artistAlbums) library.error = (error as Error).message
  } finally {
    if (mine === artistRequest) library.artistLoading = false
    if (current() && revision !== library.revision && !library.loading) void refreshArtist(artist)
  }
}

export async function pick(t: Tile) {
  // Browsing stays on this device even when playback is controlled remotely.
  if (t.kind === 'artist') {
    if (library.mode !== 'albums') void setMode('albums')
    library.error = ''
    library.artistFilter = t.title
    library.selectedArtist = t
    if (!library.loading) return refreshArtist(t)
    return
  }
  if (remote.send) return remote.send({ type: 'command', name: 'play', collection: t })
  return startSelection([t])
}

const PLAN_THRESHOLD = 512
const MAX_PLANNED_TRACKS = 1_000_000
const RECENT_COLLECTIONS = 8
async function selectionPlan(items: BrowseItem[], currentSelection: () => boolean) {
  if (
    items.some(
      (item) => 'kind' in item && (!Number.isSafeInteger(item.count) || item.count < 0 || item.kind === 'artist'),
    )
  )
    return
  const size = items.reduce((sum, item) => sum + ('kind' in item ? itemCount(item) : 1), 0)
  if (size > MAX_PLANNED_TRACKS) throw new Error('Too many songs to queue at once. Narrow your selection.')
  // Local server album counts can be stale. In order, use the actual returned
  // rows so the queue stays fully navigable even after a catalog refresh.
  const largeTrackList = size >= PLAN_THRESHOLD && items.every((item) => !('kind' in item))
  if (
    player.order !== 'shuffle' &&
    !largeTrackList &&
    !items.some((item) => 'kind' in item && item.kind === 'playlist' && item.source !== 'local')
  )
    return
  const recent = new Map<string, Song[]>()
  const collections = new Map<string, Track[]>()
  const api = session.api
  const ranges = items.map((item): QueueRange => {
    if (!('kind' in item)) return { count: 1, identity: () => songIdentity(item), read: async () => item }
    const provider = item.source === 'local' ? undefined : providerFor(item.source)
    const account = provider?.state.account
    if (item.samplePosition !== undefined) {
      const sample = item.samplePosition
      return { count: 1, read: async (_, current) => albumSample(item, sample, current, true) }
    }
    const indexed = provider?.queueRange(item, recent)
    if (indexed && !indexed.unknownCount) return indexed
    return {
      title: item.title,
      count: indexed?.count ?? item.count,
      unknownCount: indexed?.unknownCount ?? (!!provider && !item.count),
      async read(position, current) {
        const valid = () => current() && api === session.api && account === provider?.state.account
        if (!current()) return
        if (!valid()) throw new Error('Library account changed. Select the playlist again.')
        let tracks = collections.get(item.id)
        if (!tracks) {
          tracks = []
          for await (const page of trackPages(item, valid, true)) tracks.push(...page)
          if (!current()) return
          if (!valid()) throw new Error('Library account changed. Select the playlist again.')
          if (collections.size >= RECENT_COLLECTIONS) collections.delete(collections.keys().next().value!)
          collections.set(item.id, tracks)
        }
        const track = tracks[position]
        if (track) return { ...track, playbackOrigin: item, playbackOriginIndex: position }
      },
    }
  })
  // Resolve only the omitted counts before drawing a uniform first slot.
  // Sequential playback can start immediately using the streaming reader.
  for (const [index, range] of ranges.entries()) {
    if (!range.unknownCount) continue
    if (player.order !== 'shuffle') return
    try {
      await range.read(0, currentSelection)
      if (!currentSelection()) return
      range.count = collections.get(items[index].id)?.length ?? 0
    } catch {
      // A failed probe must not silently erase the collection.
      return
    }
  }
  if (ranges.reduce((sum, range) => sum + range.count, 0) > MAX_PLANNED_TRACKS)
    throw new Error('Too many songs to queue at once. Narrow your selection.')
  return new QueuePlan(ranges.filter((range) => range.count))
}

async function startSelection(items: BrowseItem[], view?: BrowseItem[], selected = true) {
  const first = items[0]
  const api = session.api
  const mine = ++pickRequest
  const selection = ++player.requestRevision
  const operation = beginCollectionOperation('play', first.id)
  player.loadingCollectionId = first.id
  player.error = ''
  let version: number | undefined
  const current = () =>
    api === session.api &&
    (version === undefined ? mine === pickRequest && selection === player.requestRevision : version === queueSession())
  try {
    const stream = view || ('kind' in first && first.kind === 'playlist' && first.source !== 'local')
    const plan = stream && player.order !== 'random' ? await selectionPlan(items, current) : undefined
    if (!current()) return
    if (plan) {
      await playPlan(plan, selected, current, operation.id)
      return
    }
    const pages = displayedPages(items, current, !!stream)
    const page = await pages.next()
    if (!current()) return
    if (page.done) throw new Error('This collection contains no music tracks.')
    const random = view && player.order === 'random' ? gridFor(view) : undefined
    version = play(random ? [page.value[0]] : page.value, 0, operation.id)
    if (version < 0) return
    if (random) setOrder('random', () => random)
    else if (stream)
      void continueQueue(
        pages,
        version,
        player.order !== 'shuffle' &&
          items.some((item) => 'kind' in item && item.kind === 'playlist' && item.source !== 'local'),
      )
    else {
      for await (const tracks of pages) {
        if (!current() || !appendToSession(tracks, version)) return
      }
    }
  } catch (error) {
    if (current()) operation.fail(error)
  } finally {
    operation.finish()
    if (mine === pickRequest) player.loadingCollectionId = ''
  }
}

let addTail = Promise.resolve()
export function addCollection(t: Tile, { revealQueue = true } = {}) {
  if (remote.send) {
    remote.send({ type: 'command', name: 'add', collection: t })
    return addTail
  }
  const version = queueSession(),
    api = session.api
  const operation = beginCollectionOperation('add', t.id)
  addTail = addTail.then(async () => {
    let includedTracks = false
    try {
      if (version !== queueSession() || api !== session.api) return
      for await (const tracks of trackPages(t, () => version === queueSession() && api === session.api)) {
        if (version !== queueSession() || api !== session.api) return
        const included = tracks.filter((track) => track.available).map((track) => ({ ...track, playbackOrigin: t }))
        if (!included.length) continue
        if (!includedTracks) enqueue(included, { revealQueue })
        else if (!appendToSession(included, version)) return
        includedTracks = true
      }
      if (!includedTracks) throw new Error('This collection contains no music tracks.')
    } catch (error) {
      if (version === queueSession() && api === session.api) operation.fail(error)
    } finally {
      operation.finish()
    }
  })
  return addTail
}
export function disposeLibrary() {
  req++
  pickRequest++
  library.artistFilter = ''
}

export function canDiscoverMusic() {
  return !player.requesting && !player.randomRequesting && browseItems(library.tiles).some(playable)
}

export function grid(): Grid {
  return gridFor(browseItems(library.tiles))
}
const itemCount = (item: BrowseCollection) => (item.samplePosition === undefined ? Math.max(1, item.count) : 1)
export function gridFor(collections: BrowseItem[]): Grid {
  const tiles = collections.filter(playable)
  const cum = new Float64Array(tiles.length + 1)
  tiles.forEach((t, i) => (cum[i + 1] = cum[i] + ('kind' in t ? itemCount(t) : 1)))
  return {
    collections: tiles,
    count: cum[tiles.length],
    key: JSON.stringify(
      tiles.map((item) => {
        if (item.samplePosition !== undefined)
          return ['sample', 'kind' in item ? item.id : item.playbackOrigin?.id, item.samplePosition]
        return 'kind' in item ? [item.id, item.count] : item.id
      }),
    ),
    find: (albumId) => {
      const id = tileIdOf(albumId),
        i = tiles.findIndex((t) => 'kind' in t && t.kind === 'album' && t.id === id)
      return i < 0 ? -1 : cum[i]
    },
    occurrence(track) {
      const index = tiles.findIndex((item) =>
        'kind' in item
          ? (item.samplePosition !== undefined || track.playbackOriginIndex !== undefined) &&
            item.id === track.playbackOrigin?.id
          : item.id === track.id,
      )
      if (index < 0) return -1
      const item = tiles[index]
      const position = 'kind' in item && item.samplePosition === undefined ? track.playbackOriginIndex : 0
      return position !== undefined && cum[index] + position < cum[index + 1] ? cum[index] + position : -1
    },
    async song(n) {
      let lo = 0,
        hi = tiles.length - 1
      while (lo < hi) {
        const m = (lo + hi) >> 1
        if (cum[m + 1] <= n) lo = m + 1
        else hi = m
      }
      const t = tiles[lo]
      if (!t || !('kind' in t)) return t
      if (t.samplePosition !== undefined) return albumSample(t, t.samplePosition, () => true)
      const songs = await songsOf(t)
      if (!songs?.length) return
      const track = t.kind === 'artist' ? rnd(songs.filter((song) => song.available)) : songs[n - cum[lo]]
      return track?.available ? { ...track, playbackOrigin: t } : undefined
    },
  }
}
