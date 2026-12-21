import { session } from './api.svelte'
import { library, mountedCollections } from './library.svelte'
import { metadata } from './discovery.svelte'
import { localCatalog } from './local-catalog'
import { catalogSearchFor, type SearchCatalog } from './catalog-source.svelte'
import { player } from './player.svelte'
import { providers, type Provider } from './providers.svelte'
import { type Collection, type Track, type Source } from './music'

export const normalizeSearch = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase()
export const searchWords = (query: string) => normalizeSearch(query).trim().split(/\s+/).filter(Boolean)
export function collectionMatches(tile: Collection, words: string[]) {
  const info = metadata(tile)
  const text = normalizeSearch([tile.title, tile.sub, tile.source, tile.kind, info.year, ...info.genres].join(' '))
  return words.every((word) => text.includes(word))
}
const merge = <T extends { id: string }>(previous: T[], incoming: T[]) => {
  const next = new Map(previous.map((item) => [item.id, item]))
  for (const item of incoming) next.set(item.id, item)
  return [...next.values()]
}
class CatalogSearchState {
  query = $state('')
  source = $state<Source | 'all'>('all')
  collections = $state.raw<Collection[]>([])
  artists = $state.raw<Collection[]>([])
  tracks = $state.raw<Track[]>([])
  loading = $state(false)
  errors = $state<Record<string, string>>({})
  moreLocal = $state(false)
  get providerResults() {
    return searches.filter((search) => this.source === 'all' || this.source === search.provider.source)
  }
  get providerCount() {
    return this.providerResults.reduce((total, result) => total + result.tracks.length, 0)
  }
  get providerLoading() {
    return this.providerResults.some((result) => result.loading)
  }
}
export const catalogSearch = new CatalogSearchState()
type Snapshot = { collections: Collection[]; artists: Collection[]; tracks: Track[]; playlists: Collection[] }
let localReady = false,
  playlistsReady = false
let incoming: Snapshot = { collections: [], artists: [], tracks: [], playlists: [] }
// Keep surviving rows in place, remove absent rows, append newly discovered ones.
const reconcile = <T extends { id: string }>(previous: T[], next: T[]) => {
  const fresh = new Map(next.map((item) => [item.id, item]))
  const retained = previous.filter((item) => fresh.has(item.id)).map((item) => fresh.get(item.id)!)
  const known = new Set(retained.map((item) => item.id))
  return [...retained, ...next.filter((item) => !known.has(item.id))]
}
function publish() {
  const collections = localReady
    ? incoming.collections
    : catalogSearch.collections.filter((item) => item.kind !== 'playlist')
  const playlists = playlistsReady
    ? incoming.playlists
    : catalogSearch.collections.filter((item) => item.kind === 'playlist')
  catalogSearch.collections = reconcile(
    catalogSearch.collections,
    merge(
      merge(collections, playlists),
      catalogSearch.collections.filter((item) => item.source !== 'local'),
    ),
  )
  if (localReady) {
    catalogSearch.artists = reconcile(catalogSearch.artists, incoming.artists)
    catalogSearch.tracks = reconcile(catalogSearch.tracks, incoming.tracks)
  }
}
let generation = 0,
  timer: ReturnType<typeof setTimeout> | undefined
// Provider projections are immutable. Rebuild only when the library changes.
function searchText(track: Track) {
  return normalizeSearch(
    [track.title, track.artist, track.album, ...(track.origins ?? []).map((origin) => origin.title)].join(' '),
  )
}
const matchesWords = (text: string, words: string[]) => words.every((word) => text.includes(word))
const trackMatches = (track: Track, words: string[]) => matchesWords(searchText(track), words)

// Query, retry and cancellation belong to one provider. A local scan or another
// provider's response must never spend this provider's quota again.
const LIMITED_SEARCH = 'Live search was rate limited. You can retry now.'
const SEARCH_DELAY_MS = 400
class ProviderSearch {
  live = $state.raw<Track[]>([])
  loading = $state(false)
  error = $state('')
  skipped = $state('')
  offered = $state(false)
  requestCatalog() {
    if (this.offered && !this.skipped) this.run(catalogSearch.query, searchWords(catalogSearch.query), true)
  }
  private retryAt = $state(0)
  private limitedAccount = ''
  get cooling() {
    return this.retryAt > 0 && this.limitedAccount === this.provider.state.account
  }
  get failure() {
    const name = this.provider.state.info.name
    if (!this.cooling) return name + ' could not be searched: ' + this.error
    const time = new Date(this.retryAt).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'medium' })
    return name + ' live search paused. Showing available results. Retry after ' + time + '.'
  }
  private updateDeadline = () => {
    clearTimeout(this.cooldown)
    const remaining = this.retryAt - Date.now()
    if (remaining > 0) this.cooldown = setTimeout(this.updateDeadline, Math.min(remaining, MAX_TIMER_MS))
    else this.retryAt = 0
  }
  private lifetime = 0
  dispose() {
    this.lifetime++
    this.stop()
    clearTimeout(this.cooldown)
    this.retryAt = 0
  }
  next = $state<number>()
  key = ''
  account = $state('')
  private owner = 0
  private timer?: ReturnType<typeof setTimeout>
  private cooldown?: ReturnType<typeof setTimeout>
  readonly provider: Provider
  constructor(provider: Provider) {
    this.provider = provider
  }

  private searchable = $derived.by(() => this.provider.known.map(searchText))
  known = $derived.by(() => {
    const { state } = this.provider
    if (!state.connected || state.signingOut || !catalogSearch.query || !includes(this.provider.source)) return []
    const words = searchWords(catalogSearch.query)
    const index = this.searchable
    return this.provider.known.filter((_, position) => matchesWords(index[position], words))
  })
  tracks = $derived.by(() => {
    if (!this.provider.state.connected || this.provider.state.signingOut) return []
    if (this.account !== this.provider.state.account) return this.known
    if (!this.live.length) return this.known
    const saved = new Set(this.known.map((track) => track.id))
    // A user-requested live result can carry newer availability than the cached list.
    const live = new Map(this.live.map((track) => [track.id, track]))
    const library = this.known.map((track) => {
      const match = live.get(track.id)
      return match ? { ...track, available: match.available, unavailableReason: match.unavailableReason } : track
    })
    return [...library, ...this.live.filter((track) => !saved.has(track.id))]
  })

  stop() {
    this.owner++
    clearTimeout(this.timer)
    this.key = ''
    this.loading = false
    this.error = ''
    this.skipped = ''
    this.offered = false
    this.live = []
    this.next = undefined
  }

  run(query: string, words: string[], retry = false) {
    const { state, source, bridge } = this.provider
    if (!state.connected || state.signingOut || this.limitedAccount !== state.account) {
      this.dispose()
      this.limitedAccount = state.account
    }
    if (!bridge() || !words.length || !state.connected || state.signingOut) return this.stop()
    const key = JSON.stringify([state.account, query])
    if (!includes(source)) {
      if (this.loading || key !== this.key) this.stop()
      return
    }
    const limit = state.info.queryLimit
    const skip = !state.info.search
      ? 'Only loaded library tracks are searchable.'
      : limit && query.length > limit
        ? 'Use up to ' + limit + ' characters for live search.'
        : navigator.onLine === false
          ? 'Offline. Showing loaded library tracks.'
          : ''
    if (key === this.key && navigator.onLine === false) {
      this.owner++
      clearTimeout(this.timer)
      this.loading = false
      this.skipped = skip
      return
    }
    if (this.skipped && key === this.key) {
      this.skipped = ''
      if (state.info.manualSearch) {
        this.offered = !this.live.length && this.next === undefined
        return
      }
      if (this.live.length || this.next !== undefined) return
      this.key = ''
    }
    if (skip) {
      this.stop()
      this.skipped = skip
      return
    }
    if (key === this.key && !retry) return
    const same = key === this.key
    const next = same ? this.next : undefined
    const previous = same
      ? this.live
      : this.account === state.account
        ? this.live.filter((track) => trackMatches(track, words))
        : []
    this.stop()
    this.live = previous
    this.next = next
    this.key = key
    this.account = state.account
    if (state.info.manualSearch && !retry) this.live = []
    if (this.cooling) {
      this.error = LIMITED_SEARCH
      return
    }
    if (state.info.manualSearch && !retry) {
      this.offered = true
      return
    }
    this.loading = true
    if (state.info.manualSearch) void this.fetchPage(query)
    else this.timer = setTimeout(() => void this.fetchPage(query), SEARCH_DELAY_MS)
  }

  private async fetchPage(query: string, offset?: number) {
    const { state, bridge, toTrack } = this.provider
    const lifetime = this.lifetime
    const account = this.account
    const mine = ++this.owner
    const current = () => mine === this.owner && state.connected && !state.signingOut && state.account === this.account
    this.loading = true
    try {
      const api = bridge()
      if (!api || !current() || this.cooling || navigator.onLine === false) return
      this.error = ''
      const result = await api.search(query, offset)
      if ('retryAfterMs' in result) {
        if (lifetime !== this.lifetime || !state.connected || state.signingOut || account !== state.account) return
        this.retryAt = Math.max(this.retryAt, Date.now() + result.retryAfterMs)
        this.updateDeadline()
        if (this.key && (current() || this.loading || this.offered || this.next !== undefined)) {
          this.error = LIMITED_SEARCH
          this.offered = false
        }
        return
      }
      if (!current()) return
      this.error = ''
      const page = merge([], result.tracks.map(toTrack))
      this.live = offset === undefined ? reconcile(this.live, page) : merge(this.live, page)
      this.next = result.next
    } catch (error) {
      if (current()) this.error = (error as Error).message
    } finally {
      if (mine === this.owner) this.loading = false
    }
  }

  more() {
    if (!this.skipped && this.next !== undefined && !this.loading && !this.cooling)
      void this.fetchPage(catalogSearch.query, this.next)
  }
  retry() {
    if (this.cooling || this.loading || this.skipped) return
    if (this.next !== undefined) return this.more()
    this.run(catalogSearch.query, searchWords(catalogSearch.query), true)
  }
}
const MAX_TIMER_MS = 2_147_483_647
const searches = providers.map((provider) => new ProviderSearch(provider))
function stopProviderSearch() {
  for (const search of searches) search.stop()
}
let localSearch: { api: NonNullable<typeof session.api>; search: SearchCatalog } | undefined
let localOffsets = { album: 0, artist: 0, song: 0 },
  localMore = { album: true, artist: true, song: true }
let playlistApi: NonNullable<typeof session.api> | undefined
let playlistCount = -1,
  playlistRequest: Promise<Collection[]> | undefined,
  knownPlaylists: Collection[] = []
let accountScope = ''
const pageSize = 50
let refreshTargets = { album: pageSize, artist: pageSize, song: pageSize }
const includes = (source: Source) => catalogSearch.source === 'all' || catalogSearch.source === source
function localPlaylists() {
  const api = session.api!
  if (playlistApi !== api || playlistCount !== library.revision) {
    playlistApi = api
    playlistCount = library.revision
    playlistRequest = undefined
    knownPlaylists = []
  }
  const scanCount = playlistCount
  if (!playlistRequest)
    playlistRequest = localCatalog
      .playlists(api)
      .then((tiles) => {
        if (playlistApi === api && playlistCount === scanCount) knownPlaylists = tiles
        return tiles
      })
      .catch((error) => {
        if (playlistApi === api && playlistCount === scanCount) playlistRequest = undefined
        throw error
      })
  return playlistRequest
}
function songAlbum(track: Track, collections: Collection[]): Collection | undefined {
  if (!track.albumId || !track.album) return undefined
  return (
    collections.find((tile) => tile.id === track.albumId) ??
    library.tiles.find((tile) => tile.id === track.albumId) ?? {
      id: track.albumId,
      rawId: track.albumId.slice('local:album:'.length),
      source: 'local',
      kind: 'album',
      title: track.album,
      sub: track.artist ?? '',
      cover: track.cover,
      count: 1,
      available: true,
    }
  )
}
async function localPage(search: SearchCatalog, query: string, isCurrent: () => boolean) {
  const offsets = { ...localOffsets },
    more = { ...localMore }
  const result = await search({
    query,
    albumCount: more.album ? pageSize : 0,
    albumOffset: offsets.album,
    artistCount: more.artist ? pageSize : 0,
    artistOffset: offsets.artist,
    songCount: more.song ? pageSize : 0,
    songOffset: offsets.song,
  })
  if (!isCurrent()) return
  const albums = result.collections,
    tracks = result.tracks,
    owners = [...albums, ...(result.related ?? [])]
  const associated = tracks.map((track) => songAlbum(track, owners)).filter((tile): tile is Collection => !!tile)
  incoming.collections = merge(incoming.collections, [...albums, ...associated])
  incoming.tracks = merge(
    incoming.tracks,
    tracks.map((track) => ({ ...track, playbackOrigin: songAlbum(track, owners) })),
  )
  incoming.artists = merge(incoming.artists, result.artists)
  for (const key of ['album', 'artist', 'song'] as const) {
    if (more[key]) {
      const count = (key === 'album' ? result.collections : key === 'artist' ? result.artists : result.tracks).length
      localOffsets[key] += count
      localMore[key] = count === pageSize
    }
  }
  localReady = true
  catalogSearch.moreLocal = Object.values(localMore).some(Boolean)
}
async function load(mine: number, playlists = false) {
  const api = session.api,
    query = catalogSearch.query
  const isCurrent = () => mine === generation && api === session.api
  const jobs: [string, Promise<void>][] = []
  if (includes('local') && api && (playlists || catalogSearch.moreLocal))
    jobs.push([
      'Local music',
      (async () => {
        const ready = localReady
        try {
          const search = localSearch?.api === api ? localSearch.search : await catalogSearchFor(api)
          if (!isCurrent()) return
          localSearch = { api, search }
          do {
            await localPage(search, query, isCurrent)
            if (!isCurrent()) return
          } while (
            playlists &&
            (['album', 'artist', 'song'] as const).some(
              (key) => localMore[key] && localOffsets[key] < refreshTargets[key],
            )
          )
        } catch (error) {
          if (isCurrent()) localReady = ready
          throw error
        }
      })(),
    ])
  if (playlists && includes('local') && api)
    jobs.push([
      'Local playlists',
      localPlaylists().then((tiles) => {
        if (!isCurrent()) return
        incoming.playlists = tiles.filter((tile) => collectionMatches(tile, searchWords(query)))
        playlistsReady = true
      }),
    ])
  await Promise.all(
    jobs.map(async ([name, job]) => {
      try {
        await job
        if (isCurrent()) delete catalogSearch.errors[name]
      } catch (error) {
        if (isCurrent()) catalogSearch.errors[name] = (error as Error).message
      }
    }),
  )
  if (!isCurrent()) return
  if (localReady || playlistsReady) publish()
  catalogSearch.loading = false
}
export function startCatalogSearch(query: string, source: Source | 'all') {
  const mine = ++generation
  clearTimeout(timer)
  localSearch = undefined
  const words = searchWords(query)
  const scope = JSON.stringify([session.base, session.username])
  const accountChanged = scope !== accountScope
  accountScope = scope
  const changed = accountChanged || query !== catalogSearch.query || source !== catalogSearch.source
  const previous = changed && !accountChanged ? catalogSearch.tracks : []
  if (playlistApi !== session.api) knownPlaylists = []
  catalogSearch.query = query
  catalogSearch.source = source
  catalogSearch.errors = {}
  refreshTargets = changed
    ? { album: pageSize, artist: pageSize, song: pageSize }
    : {
        album: Math.max(pageSize, refreshTargets.album, localOffsets.album),
        artist: Math.max(pageSize, refreshTargets.artist, localOffsets.artist),
        song: Math.max(pageSize, refreshTargets.song, localOffsets.song),
      }
  localOffsets = { album: 0, artist: 0, song: 0 }
  localMore = { album: true, artist: true, song: true }
  catalogSearch.moreLocal = false
  if (accountChanged) stopProviderSearch()
  for (const search of searches) search.run(query, words)
  if (!words.length) {
    catalogSearch.collections = []
    catalogSearch.artists = []
    catalogSearch.tracks = []
    catalogSearch.loading = false
    return
  }
  const allowed = (item: { source: Source }) => source === 'all' || item.source === source
  const mounted = mountedCollections().filter((tile) => allowed(tile) && collectionMatches(tile, words))
  const immediate = library.tiles.filter(
    (tile) => tile.source === 'local' && tile.kind !== 'playlist' && allowed(tile) && collectionMatches(tile, words),
  )
  localReady = false
  playlistsReady = false
  incoming = { collections: immediate, playlists: [], tracks: [], artists: [] }
  catalogSearch.collections = reconcile(
    catalogSearch.collections,
    merge(changed ? immediate : catalogSearch.collections.filter((item) => item.source === 'local'), mounted),
  )
  if (changed) {
    catalogSearch.artists = []
    catalogSearch.tracks = merge(previous, player.queue).filter(
      (track) => track.source === 'local' && allowed(track) && trackMatches(track, words),
    )
  } // Retain the visible snapshot until this refresh successfully responds.
  catalogSearch.loading = true
  timer = setTimeout(() => {
    void load(mine, true)
  }, 150)
  return () => {
    if (mine === generation) {
      generation++
      clearTimeout(timer)
    }
  }
}
export function moreCatalogSearch() {
  if (catalogSearch.loading) return
  catalogSearch.loading = true
  void load(generation)
}

export function disposeCatalogSearch() {
  generation++
  clearTimeout(timer)
  for (const search of searches) search.dispose()
  catalogSearch.loading = false
  localSearch = undefined
  playlistApi = undefined
  playlistRequest = undefined
}

// A deliberate detour can restore its loaded pages immediately, then refresh in place.
export function captureCatalogSearch() {
  return {
    scope: accountScope,
    api: session.api,
    query: catalogSearch.query,
    source: catalogSearch.source,
    collections: catalogSearch.collections,
    artists: catalogSearch.artists,
    tracks: catalogSearch.tracks,
    providers: searches.map((result) => ({
      account: result.provider.state.account,
      live: result.live,
      next: result.next,
      offered: result.offered || (result.loading && !!result.provider.state.info.manualSearch),
      key: result.loading ? '' : result.key,
      error: result.error,
    })),
    offsets: { ...localOffsets },
    targets: { ...refreshTargets },
    localSearch,
  }
}
export function restoreCatalogSearch(saved: ReturnType<typeof captureCatalogSearch>) {
  if (saved.scope !== accountScope || saved.api !== session.api) return
  generation++
  clearTimeout(timer)
  catalogSearch.query = saved.query
  catalogSearch.source = saved.source
  catalogSearch.collections = saved.collections.filter(
    (tile) => tile.source === 'local' || mountedCollections().some((current) => current.id === tile.id),
  )
  catalogSearch.artists = saved.artists
  catalogSearch.tracks = saved.tracks
  stopProviderSearch()
  searches.forEach((result, index) => {
    const snapshot = saved.providers[index]
    const { state } = result.provider
    if (state.connected && state.account === snapshot.account) {
      result.offered = snapshot.offered
      result.live = snapshot.live
      result.next = snapshot.next
      result.key = snapshot.key
      result.account = snapshot.account
      result.error = snapshot.error
    }
  })
  localOffsets = { ...saved.offsets }
  refreshTargets = { ...saved.targets }
  localSearch = saved.localSearch
}
