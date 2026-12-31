import { RetryableQueueError, type QueueRange } from './queue-plan'
import { untrack } from 'svelte'
import { SvelteMap } from 'svelte/reactivity'
import { libraryIndex, mergeExclusions, renewalAt } from './library-index'
import {
  excludedCount,
  forgetCollections,
  providerCache,
  purgeExpired,
  type CachedList,
  type Listing,
} from './provider-cache'
import type {
  ApiUsage,
  Capabilities,
  Exclusions,
  PluginSetting,
  Song,
  SearchPage,
} from '../../../plugins/library-plugin'
import type { Collection, ProviderSource, Source, Track } from './music'
import type { PlaybackStats, PlaybackEvent, ProviderCommands } from './provider-adapter'

export type ProviderStatus = {
  usage?: ApiUsage
  settings?: PluginSetting[]
  info?: ProviderInfo
  connected: boolean
  account: string
  clientId: string
  deviceId: string
  deviceName: string
  error: string
}
export type ProviderDevice = { id: string; name: string; type: string }
export type ProviderBridge = ProviderCommands & {
  open?(request: { kind: string; id: string }): Promise<void>
  library?(request: LibraryRequest): Promise<LibraryPage>
  status(): Promise<ProviderStatus>
  connect(clientId: string): Promise<ProviderStatus>
  disconnect(): Promise<ProviderStatus>
  devices(refresh?: boolean): Promise<ProviderDevice[]>
  setSetting?(key: string, value: boolean): Promise<ProviderStatus>
  selectDevice(id: string): Promise<ProviderStatus>
  search(query: string, offset?: number): Promise<SearchPage | { retryAfterMs: number }>
  onChange(callback: (status: ProviderStatus) => void): () => void
}

type Inventory = 'albums' | 'playlists' | 'saved'
type LibraryRequest = {
  revision?: string
  background?: boolean
  validator?: string
  kind: Inventory | 'album' | 'playlist'
  id?: string
  offset: number
}
type ProviderInfo = Capabilities & { name: string; devices: boolean; search: boolean; open: boolean }
const RECENT_MS = 86_400_000
const LARGE_LIST_PRIORITY = 3
const MAX_SYNC_PAGES = 10
const MIN_SYNC_MS = 60_000
const MAX_TIMER_MS = 2_147_483_647
const INDEX_PAGE_DELAY_MS = 250
const MAX_INDEX_PAGES = 100
const STORAGE_WAIT_MS = 250
async function bounded<T>(read: Promise<T> | undefined) {
  if (!read) return
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      read,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), STORAGE_WAIT_MS)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

const TRACE_LIMIT = 50
const CHECK_OWNER_MS = 1000
const MAX_LIBRARY_WAIT_MS = 15_000
type Bundle = { id: string; songs: Song[]; exclusions?: Exclusions }
type LibraryPage = {
  exclusions?: Exclusions
  unavailable?: boolean
  unchanged?: boolean
  validator?: string
  retryAfterMs?: number
  quota?: boolean
  included?: Bundle[]
  collections?: Collection[]
  tracks?: Song[]
  next?: number
}

// A separate session owns each provider's library, device list and outstanding operations.
export function createProvider(source: ProviderSource, name: string, bridgeFor: () => ProviderBridge | undefined) {
  const state = $state({
    info: { name, devices: source === 'spotify', search: true, open: source === 'spotify' } as ProviderInfo,
    available: false,
    connected: false,
    account: '',
    clientId: '',
    deviceId: '',
    deviceName: '',
    error: '',
    tracing: false,
    timeline: [] as string[],
    playbackStats: undefined as PlaybackStats | undefined,
    usage: undefined as ApiUsage | undefined,
    cacheHits: 0,
    lastSync: 0,
    nextSync: 0,
    settings: [] as PluginSetting[],
    refreshing: false,
    indexing: false,
    indexPaused: false,
    indexStatus: '',
    collectionCount: 0,
    libraryError: '',
    devicesError: '',
    devices: [] as ProviderDevice[],
    suggestedMac: undefined as ProviderDevice | undefined,
    results: [] as Track[],
    busy: false,
    connecting: false,
    signingOut: false,
    findingDevices: false,
  })

  let origin = 0
  function setTracing(enabled: boolean) {
    state.tracing = enabled
    state.timeline = []
    origin = performance.now()
  }
  const PLAYBACK_GRACE_MS = 5_000
  let busyUntil = 0
  let playing = false
  function trace(event: PlaybackEvent, generation: number) {
    if (event === 'play' || event === 'resume' || event === 'confirmed') playing = true
    if (['stopped', 'transfer', 'pause', 'ended', 'error'].includes(event)) playing = false
    if (['play', 'pause', 'resume', 'seek', 'transfer', 'retry'].includes(event))
      busyUntil = Date.now() + PLAYBACK_GRACE_MS
    if (!state.tracing) return
    state.timeline.push(`${Math.round(performance.now() - origin)} ms · ${generation} · ${event}`)
    if (state.timeline.length > TRACE_LIMIT) state.timeline.shift()
  }
  const ready = () => state.connected && (!state.info.devices || !!state.deviceId) && !state.signingOut
  const toTrack = (item: Song): Track => ({
    id: `${source}:track:${item.id}`,
    source,
    rawId: item.id,
    catalogRef: { kind: source, id: item.id },
    albumId: item.albumId ? `${source}:album:${item.albumId}` : undefined,
    track: item.track,
    disc: item.disc,
    title: item.title,
    artist: item.artist,
    album: item.album,
    duration: item.duration,
    cover: item.cover ?? '',
    coverVariants: item.coverVariants,
    available: !item.unavailableReason,
    unavailableReason: item.unavailableReason,
  })

  // A cache hit can run synchronously inside a view effect. Diagnostics must
  // never turn that effect into a subscriber to the counter it increments.
  function recordCacheHit() {
    state.cacheHits = untrack(() => state.cacheHits) + 1
  }

  let accountGeneration = 0
  let refreshGeneration = 0
  let publish: ((items: Collection[]) => void) | undefined

  const waiting = new Set<() => void>()
  async function readPage(request: LibraryRequest, current: () => boolean, wait = true) {
    const bridge = bridgeFor()
    if (!bridge?.library) return
    const deadline = Date.now() + MAX_LIBRARY_WAIT_MS
    while (current()) {
      const page = await bridge.library(request)
      if (!current()) return
      if (!page.retryAfterMs) return page
      const until = Date.now() + Math.max(CHECK_OWNER_MS, page.retryAfterMs)
      if (page.quota || !wait || until > deadline) {
        const when = new Date(until).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'medium' })
        const issue = page.quota ? 'quota reached for' : 'is rate-limiting'
        if (request.kind !== 'albums' && request.kind !== 'playlists' && request.kind !== 'saved')
          throw new RetryableQueueError(`${state.info.name} ${issue} track loading. Retry after ${when}.`)
        const label = request.kind === 'saved' ? 'saved tracks' : request.kind
        const message = `${state.info.name} ${issue} ${label}. Kept will retry automatically after ${when}.`
        const previous = listingLimits.get(request.kind)
        listingLimits.set(request.kind, {
          until,
          message,
          dismissed: previous?.dismissed ?? false,
          quota: !!page.quota,
        })
        throw new Error(message)
      }
      while (current() && Date.now() < until) {
        await new Promise<void>((resolve) => {
          const wake = () => {
            clearTimeout(timer)
            waiting.delete(wake)
            resolve()
          }
          const timer = setTimeout(wake, Math.min(CHECK_OWNER_MS, until - Date.now()))
          waiting.add(wake)
        })
      }
    }
  }

  let cache: ReturnType<typeof providerCache> | undefined
  let background: ReturnType<typeof libraryIndex> | undefined
  const pauseKey = () => JSON.stringify(['library-index-paused', source, state.account])
  function resumeBackground(reset = false) {
    if (state.connected && !state.signingOut && !state.refreshing && !state.indexPaused && !removed)
      background?.resume(reset)
  }
  function toggleIndex() {
    state.indexPaused = !state.indexPaused
    if (state.indexPaused) {
      background?.suspend()
      state.indexStatus = 'Background loading paused.'
    } else resumeBackground(true)
    try {
      if (state.indexPaused) localStorage.setItem(pauseKey(), '1')
      else localStorage.removeItem(pauseKey())
    } catch {
      /* The current session can still pause. */
    }
  }
  function loaded(tile: Collection) {
    const list = lists.get(tile.id)
    return list && list.revision === tile.revision && list.expires > Date.now()
  }
  // Keep the search projection tied to cache lifetime, never to the live discovery response.
  // Published lists are immutable. Reuse counts while progress updates for other collections.
  const availability = new WeakMap<
    CachedList,
    { playable: number; region: number; restricted: number; unavailable: number }
  >()
  function summarize(list: CachedList) {
    const cached = availability.get(list)
    if (cached) return cached
    const counts = { playable: 0, region: 0, restricted: 0, unavailable: 0 }
    for (const song of list.songs) {
      if (song.unavailableReason === 'market') counts.region++
      else if (song.unavailableReason === 'restricted') counts.restricted++
      else if (song.unavailableReason) counts.unavailable++
      else counts.playable++
    }
    availability.set(list, counts)
    return counts
  }
  const lists = new Map<string, CachedList>()
  let cachedTracks = 0
  function capacity(tile: Collection) {
    const existing = lists.get(tile.id)
    if (!cache || (!existing && lists.size >= cache.maxLists)) return 0
    return cache.maxTracks - cachedTracks + (existing?.songs.length ?? 0)
  }
  let visibleTiles = $state.raw<Collection[]>([])
  let listVersion = $state(0)
  let expiry: ReturnType<typeof setTimeout> | undefined
  const expired = new Set<string>()
  const changedLists = new Set<string>()
  let activityVersion = $state(0)
  function renewTime(list: CachedList) {
    const policy = state.info.cache
    if (
      !list.revision ||
      !policy?.renewalWindowMs ||
      typeof policy.tracksMs !== 'number' ||
      policy.renewalWindowMs >= policy.tracksMs
    )
      return Infinity
    return renewalAt(list.id, list.expires, policy.renewalWindowMs)
  }
  function renewing(tile: Collection) {
    const list = lists.get(tile.id)
    return !!list && !!loaded(tile) && renewTime(list) <= Date.now()
  }
  function prune() {
    clearTimeout(expiry)
    const now = Date.now()
    let next = Infinity
    cachedTracks = 0
    for (const [id, list] of lists) {
      if (list.expires <= now) {
        expired.add(id)
        lists.delete(id)
      } else {
        cachedTracks += list.songs.length
        const due = renewTime(list)
        next = Math.min(next, list.expires, due > now ? due : Infinity)
      }
    }
    listVersion++
    if (next < Infinity)
      expiry = setTimeout(
        () => {
          prune()
          resumeBackground(true)
        },
        Math.min(MAX_TIMER_MS, next - now),
      )
  }
  function mapSong(tile: Collection, item: Song) {
    const track = toTrack(item)
    return tile.kind === 'album'
      ? { ...track, album: tile.title, albumId: tile.id, cover: track.cover || tile.cover }
      : track
  }
  const known = $derived.by(() => {
    listVersion
    const songs = new Map<string, Track>()
    for (const tile of visibleTiles) {
      const list = lists.get(tile.id)
      if (!tile.available || !list || list.expires <= Date.now() || list.revision !== tile.revision) continue
      for (const item of list.songs) {
        const track = mapSong(tile, item)
        const previous = songs.get(track.id)
        const origins = previous?.origins ?? []
        if (origins.at(-1)?.id !== tile.id) origins.push({ id: tile.id, title: tile.title, kind: tile.kind })
        const keep = previous && (previous.available !== track.available ? previous.available : !!previous.albumId)
        songs.set(track.id, { ...(keep ? previous : track), origins })
      }
    }
    return [...songs.values()]
  })
  let listing: Listing = {}
  let restoring: { read: Promise<Listing | undefined>; missing: Set<Inventory> } | undefined
  let index = new Map<string, Collection>()
  let revision = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let removed = $state(false)

  const listingLimits = new SvelteMap<
    Inventory,
    { until: number; message: string; dismissed: boolean; quota: boolean }
  >()
  let syncDelay = 0
  function inventories(): Inventory[] {
    const kinds: Inventory[] = []
    if (state.info.albums !== false) kinds.push('albums')
    if (state.info.playlists !== false) {
      if (state.info.cache?.savedSyncMs) kinds.push('saved')
      kinds.push('playlists')
    }
    return kinds
  }
  function schedule() {
    clearTimeout(timer)
    const interval = state.info.cache?.syncIntervalMs
    if ((!interval && !listingLimits.size) || removed || !state.connected) {
      state.nextSync = 0
      return
    }
    const now = Date.now()
    const waits = [...listingLimits.values()].map(({ until, quota }) =>
      quota && until > now ? until - now : Math.max(MIN_SYNC_MS, until - now),
    )
    const due = inventories()
      .map((kind) => listing[kind + '/0']?.due ?? 0)
      .filter((time) => time > now)
      .map((time) => time - now)
    // A provider deadline can precede both the regular polling floor and a cached page's due date.
    const regular = Math.max(MIN_SYNC_MS, Math.min(syncDelay || interval || Infinity, ...due))
    const delay = Math.max(busyUntil - now, Math.min(regular, ...waits))
    state.nextSync = now + delay
    timer = setTimeout(
      function scheduleAfterPlayback() {
        if (busyUntil > Date.now()) timer = setTimeout(scheduleAfterPlayback, busyUntil - Date.now())
        else if (navigator.onLine === false || (document.hidden && !background) || state.signingOut) schedule()
        else void refresh(false, true)
      },
      Math.min(MAX_TIMER_MS, delay),
    )
  }

  async function removePlugin() {
    removed = true
    operation++
    state.signingOut = true
    // Retire through the transport lane while the bridge still owns the device.
    // Removal keeps credentials, so do not call the service's disconnect method.
    const retiring = release?.()
    clearLibrary()
    // Keep unexpired, account-scoped metadata for reinstall. Sign-out still deletes it.
    await retiring
    state.available = state.connected = false
    state.busy = state.connecting = state.signingOut = false
    setTracing(false)
    deviceSearch++
    state.results = []
    state.devices = []
  }

  let indexingGeneration = 0
  function stopIndexing() {
    background?.suspend()
    indexingGeneration++
    state.indexing = false
  }
  function stopReads() {
    stopIndexing()
    clearTimeout(timer)
    restoring = undefined
    accountGeneration++
    refreshGeneration++
    for (const wake of waiting) wake()
    state.refreshing = false
  }

  // Keep the complete snapshot so visibility changes work offline and never
  // invalidate a queue, a conditional page, or another provider's tiles.
  let presented: Collection[] = []
  function publishVisible(items = presented) {
    stopIndexing()
    presented = items
    const enabled = new Set(state.settings.filter((item) => item.value).map((item) => item.key))
    const visible = items.filter((tile) => !tile.hiddenBy || !enabled.has(tile.hiddenBy))
    visibleTiles = visible
    state.collectionCount = visible.length
    publish?.(visible)
    resumeBackground()
  }

  function clearLibrary() {
    stopReads()
    revision++
    listing = {}
    presented = []
    listingLimits.clear()
    syncDelay = 0
    playing = false
    busyUntil = 0
    state.cacheHits = state.lastSync = state.nextSync = 0
    expired.clear()
    changedLists.clear()
    index.clear()
    clearTimeout(expiry)
    lists.clear()
    cachedTracks = 0
    visibleTiles = []
    cache = undefined
    background = undefined
    state.indexStatus = ''
    state.indexPaused = false
    state.collectionCount = 0
    state.libraryError = ''
    publish?.([])
  }

  async function refresh(restore = false, automatic = false) {
    const bridge = bridgeFor()
    if (!bridge?.library || !state.connected || state.signingOut || removed) return
    clearTimeout(timer)
    stopIndexing()
    const mine = ++refreshGeneration
    state.refreshing = true
    state.libraryError = ''
    const items = new Map<string, Collection>()
    const incoming: Listing = {}
    const included = new Map<string, Bundle>()
    let publishedSize = -1
    const initial = !presented.length
    const policy = state.info.cache
    const separate = !!policy?.fastIndexMs
    const savedIds = new Set<string>()
    const failed = new Set<string>()
    const pending = restoring
    function restoreMissing(saved: Listing | undefined) {
      if (!pending || restoring !== pending || mine !== refreshGeneration) return
      restoring = undefined
      if (!saved) return
      for (const [key, page] of Object.entries(saved)) {
        if (![...pending.missing].some((kind) => key.startsWith(kind + '/'))) continue
        if (page.expires && page.expires <= Date.now()) continue
        listing[key] = page
        for (const tile of page.collections) if (!index.has(tile.id)) index.set(tile.id, tile)
      }
      if (index.size) publishVisible([...index.values()])
    }
    try {
      if (pending) {
        const saved = await bounded(pending.read)
        if (mine !== refreshGeneration) return
        if (saved) restoreMissing(saved)
      }
      let changed = false
      let fetchedAny = false
      for (const kind of inventories()) {
        const keys = Object.keys(listing).filter((key) => key.startsWith(kind + '/'))
        const prior = listing[kind + '/0']
        const previousIds = new Set(items.keys())
        const retain = () => {
          for (const key of keys) {
            const page = listing[key]
            if (page.expires && page.expires <= Date.now()) continue
            const collections =
              kind === 'playlists' && savedIds.size
                ? page.collections.filter((tile) => !savedIds.has(tile.id))
                : page.collections
            incoming[key] = { ...page, collections }
            for (const tile of collections) {
              items.set(tile.id, index.get(tile.id) ?? tile)
              if (kind === 'saved') savedIds.add(tile.id)
            }
          }
        }
        if (
          separate &&
          !listingLimits.has(kind) &&
          (restore || automatic) &&
          prior?.checked &&
          prior.checked <= Date.now() &&
          prior.due &&
          prior.due > Date.now() &&
          keys.every((key) => (listing[key].expires ?? Infinity) > Date.now())
        ) {
          retain()
          recordCacheHit()
          continue
        }
        fetchedAny = true
        let kindChanged = false
        try {
          const limit = listingLimits.get(kind)
          if (limit && limit.until > Date.now()) throw new Error(limit.message)
          let offset = 0
          while (true) {
            const key = kind + '/' + offset
            const cachedPage = listing[key]
            const previous = cachedPage?.expires && cachedPage.expires <= Date.now() ? undefined : cachedPage
            const request = { kind, offset, ...(previous?.validator ? { validator: previous.validator } : {}) }
            const page = await readPage(request, () => mine === refreshGeneration)
            if (!page || mine !== refreshGeneration) return
            if (page.unchanged && !previous?.validator) throw new Error('Unexpected unchanged page')
            if (!page.unchanged && !page.collections) throw new Error('Incomplete library page')
            const result =
              page.unchanged && previous
                ? previous
                : {
                    collections: page.collections ?? [],
                    next: page.next,
                    validator: page.validator,
                  }
            const lifetime = state.info.cache?.collectionsMs
            const fetched = Date.now()
            incoming[key] =
              typeof lifetime === 'number' && background && !page.unchanged
                ? { ...result, fetched, expires: fetched + lifetime }
                : result
            for (const list of page.included ?? []) included.set(list.id, list)
            for (const tile of result.collections) {
              if (kind === 'saved') savedIds.add(tile.id)
              if (kind === 'playlists' && savedIds.has(tile.id)) continue
              const old = index.get(tile.id)
              if (old && (old === tile || JSON.stringify(old) === JSON.stringify(tile))) items.set(tile.id, old)
              else {
                items.set(tile.id, tile)
                kindChanged = changed = true
              }
            }
            if ((separate ? initial && !index.size : !presented.length) && items.size && items.size !== publishedSize) {
              publishedSize = items.size
              publishVisible([...items.values()])
            }
            // Only publish complete bundled songs for already visible versions.
            // No playlist inventory or network wait is needed for saved albums.
            if (separate && background && cache && !state.indexPaused) {
              for (const bundle of page.included ?? []) {
                const tile = items.get(bundle.id)
                if (!tile?.revision || !tile.available || loaded(tile) || !visibleTiles.includes(tile)) continue
                if (bundle.songs.length > capacity(tile)) continue
                await cache.save(tile, bundle.songs, fetched, bundle.exclusions)
                if (mine !== refreshGeneration) return
                included.delete(bundle.id)
                if (state.indexPaused) break
              }
            }
            if (result.next === undefined) break
            offset = result.next
          }
          listingLimits.delete(kind)
          if (separate) {
            const first = incoming[kind + '/0']
            const checked = Date.now()
            const base = policy?.syncIntervalMs ?? MIN_SYNC_MS
            const priorDelay = prior?.due && prior.checked ? prior.due - prior.checked : 0
            const playlistDelay =
              kindChanged ||
              !priorDelay ||
              items.size - previousIds.size !==
                new Set(
                  keys
                    .flatMap((key) => listing[key].collections.map((tile) => tile.id))
                    .filter((id) => !previousIds.has(id)),
                ).size
                ? base
                : Math.min(policy?.maxSyncIntervalMs ?? base, priorDelay * 2)
            const delay =
              kind === 'albums' ? policy?.albumSyncMs : kind === 'saved' ? policy?.savedSyncMs : playlistDelay
            incoming[kind + '/0'] = { ...first, checked, due: checked + (delay ?? base) }
          }
        } catch (error) {
          if (mine !== refreshGeneration) return
          const expiredLimit = listingLimits.get(kind)
          if (expiredLimit && expiredLimit.until <= Date.now()) {
            const label = kind === 'saved' ? 'saved tracks' : kind
            listingLimits.set(kind, {
              ...expiredLimit,
              message: `${state.info.name} could not refresh ${label}. Kept will retry automatically.`,
            })
          }
          if (!background) throw error
          failed.add(kind)
          state.libraryError ||= errorMessage(error)
          // Commit only complete inventories. A blocked endpoint cannot
          // invalidate another kind or renew the age of stale pages.
          for (const key of Object.keys(incoming)) if (key.startsWith(kind + '/')) delete incoming[key]
          for (const id of items.keys())
            if (!previousIds.has(id)) {
              items.delete(id)
              included.delete(id)
            }
          retain()
          changed = true
          publishedSize = -1
        }
      }
      if (separate) {
        state.lastSync = Math.max(0, ...Object.values(incoming).map((page) => page.checked ?? 0))
        if (!fetchedAny) {
          syncDelay = policy?.maxSyncIntervalMs ?? 0
          return
        }
      }
      const base = state.info.cache?.syncIntervalMs ?? 0
      syncDelay =
        changed || items.size !== index.size
          ? base
          : Math.min(state.info.cache?.maxSyncIntervalMs ?? base, (syncDelay || base) * 2)
      if (separate && !failed.size) syncDelay = policy?.maxSyncIntervalMs ?? base
      revision++
      listing = incoming
      // A slow cache must not overwrite live results (including an empty
      // inventory), or lose blocked kinds to a partial network snapshot.
      if (restoring) {
        for (const kind of restoring.missing) if (!failed.has(kind)) restoring.missing.delete(kind)
        if (!restoring.missing.size) restoring = undefined
      }
      const committed = restoring ? undefined : cache?.commit(incoming, items, failed)
      const ids = [...items.keys()]
      if (
        publishedSize !== items.size &&
        (changed || presented.length !== items.size || [...index.keys()].some((id, position) => id !== ids[position]))
      )
        publishVisible([...items.values()])
      index = items
      for (const [id, list] of lists) {
        if (!items.has(id) && failed.size) continue
        if (!items.has(id) || items.get(id)?.revision !== list.revision) {
          if (items.has(id)) changedLists.add(id)
          lists.delete(id)
        }
      }
      prune()
      const budget = Math.min(MAX_SYNC_PAGES, state.info.cache?.maxSyncPages ?? 0)
      if (!background && budget && state.info.cache?.tracksMs && committed) {
        const changedLists = await bounded(committed)
        if (changedLists?.length) await updateChanged(changedLists, budget, mine)
      }
    } catch (error) {
      if (mine === refreshGeneration) state.libraryError = errorMessage(error)
    } finally {
      // A later listing page can be throttled. Keep complete lists from earlier
      // pages only when their revisions match the collections still on screen.
      const owner = cache
      if (owner && background && included.size) {
        for (const tile of visibleTiles) {
          if (mine !== refreshGeneration || owner !== cache || state.indexPaused) break
          const bundle = included.get(tile.id)
          if (
            bundle &&
            bundle.songs.length <= capacity(tile) &&
            tile.available &&
            (tile.revision ? items.get(tile.id)?.revision === tile.revision : items.get(tile.id) === tile) &&
            (!loaded(tile) || (lists.get(tile.id)?.expires ?? 0) <= Date.now() + syncDelay)
          )
            await owner.save(tile, bundle.songs, undefined, bundle.exclusions)
        }
      }
      if (mine === refreshGeneration) {
        if (pending && restoring === pending) {
          void pending.read.then((saved) => {
            if (mine !== refreshGeneration || restoring !== pending) return
            restoreMissing(saved)
            if (failed.size) void owner?.commit(listing, index, failed)
          })
        }
        state.refreshing = false
        schedule()
        resumeBackground(true)
      }
    }
  }

  // Only re-fetch previously opened, versioned lists. Never publish a partial
  // result when interrupted, rate-limited or out of background page budget.
  async function updateChanged(tiles: Collection[], budget: number, mine: number) {
    const owner = cache
    const current = () => mine === refreshGeneration && owner === cache && !state.signingOut && !document.hidden
    if (!owner) return
    let remaining = budget
    for (const tile of tiles) {
      if (!current() || !remaining || tile.kind === 'artist') return
      const started = Date.now()
      let offset = 0
      const songs: Song[] = []
      let exclusions: Exclusions | undefined
      try {
        while (remaining && current()) {
          remaining--
          const page = await readPage({ kind: tile.kind, id: tile.rawId, offset }, current, false)
          if (!page?.tracks || !current()) return
          exclusions = mergeExclusions(exclusions, page.exclusions)
          songs.push(...page.tracks)
          if (page.next === undefined) {
            void owner.save(tile, songs, started, exclusions)
            break
          }
          offset = page.next
        }
      } catch {
        // Foreground reads can retry without affecting the verified listing.
        return
      }
    }
  }

  // Read a single occurrence from the existing index. For cold Spotify lists,
  // request only the page containing it through the normal quota-aware path.
  function queueRange(input: Collection, recent: Map<string, Song[]>, draining: () => boolean): QueueRange | undefined {
    const tile = index.get(input.id) ?? input
    if (tile.kind === 'artist') return
    const kind = tile.kind
    const mine = accountGeneration
    const account = state.account
    const assertAccount = () => {
      if (!state.connected || state.signingOut || account !== state.account || (!account && mine !== accountGeneration))
        throw new Error(`${state.info.name} account changed. Select the playlist again.`)
    }
    // A cold range uses provider offsets throughout. Indexing compacts excluded
    // tracks, so changing to the cached list mid-queue shifts later positions.
    const cached = loaded(tile) ? lists.get(tile.id)?.songs : undefined
    const size =
      kind === 'album'
        ? state.info.cache?.albumPageSize
        : tile.indexGroup
          ? state.info.cache?.savedPageSize
          : state.info.cache?.playlistPageSize
    // Only Spotify guarantees random page offsets. Other plugins can use opaque
    // cursors and return fewer tracks than their page-size hint.
    if (!cached && (!size || source !== 'spotify')) return
    const PAGE_LIMIT = 12
    let discovered = cached?.length ?? tile.count
    return {
      resolvedCount: () => discovered,
      title: tile.title,
      count: cached?.length ?? tile.count,
      unknownCount: !cached && !tile.count,
      identity(position) {
        const song = cached?.[position]
        return song && !song.unavailableReason ? source + ':' + song.id : undefined
      },
      async read(position, current) {
        if (!current()) return
        assertAccount()
        let song = cached?.[position]
        if (!song && size && !cached) {
          const offset = Math.floor(position / size) * size
          const key = JSON.stringify([tile.id, offset])
          let songs = recent.get(key)
          if (!songs) {
            if (state.info.cache?.fastIndexMs) busyUntil = Math.max(busyUntil, Date.now() + PLAYBACK_GRACE_MS)
            const page = await readPage(
              { kind, id: tile.rawId, offset, ...(tile.revision ? { revision: tile.revision } : {}) },
              () => current() && account === state.account && state.connected && !state.signingOut,
            )
            if (!current()) return
            assertAccount()
            if (!page) throw new Error('Playlist disconnected.')
            songs = page.tracks ?? []
            discovered = Math.max(discovered, offset + songs.length, page.next === undefined ? 0 : page.next + 1)
            if (!draining() && recent.size >= PAGE_LIMIT) recent.delete(recent.keys().next().value!)
            recent.set(key, songs)
          }
          song = songs[position - offset]
        }
        if (song)
          return { ...mapSong(tile, song), playbackOrigin: tile, playbackOriginIndex: cached ? position : undefined }
      },
    }
  }

  async function* pages(tile: Collection, current = () => true, wait = false): AsyncGenerator<Track[]> {
    const bridge = bridgeFor()
    if (tile.source !== source || !bridge?.library || !state.connected || state.signingOut || tile.kind === 'artist')
      throw new Error(`${state.info.name} is disconnected.`)
    const mine = accountGeneration
    const version = revision
    const owner = cache
    const selected = index.get(tile.id) ?? tile
    const valid = () =>
      version === revision || (!!selected.revision && selected.revision === index.get(tile.id)?.revision)
    const cached = loaded(selected) ? lists.get(selected.id)?.songs : owner && (await bounded(owner.read(selected)))
    if (mine !== accountGeneration || !current()) return
    if (cached && valid() && owner === cache) {
      recordCacheHit()
      if (cached.length) yield cached.map((song) => mapSong(selected, song))
      return
    }
    const partial = valid() ? owner?.resume(selected) : undefined
    const started = partial?.started ?? Date.now()
    const collected: Song[] = partial?.songs.slice() ?? []
    let exclusions = partial?.exclusions
    let offset = partial?.offset ?? 0
    if (collected.length) {
      recordCacheHit()
      yield collected.map((song) => mapSong(selected, song))
    }
    while (mine === accountGeneration && current()) {
      if (state.info.cache?.fastIndexMs) busyUntil = Math.max(busyUntil, Date.now() + PLAYBACK_GRACE_MS)
      const page = await readPage(
        {
          kind: tile.kind,
          id: tile.rawId,
          offset,
          ...(state.info.cache?.fastIndexMs && selected.revision ? { revision: selected.revision } : {}),
        },
        () => mine === accountGeneration && current(),
        wait,
      )
      if (!page || mine !== accountGeneration || !current()) return
      exclusions = mergeExclusions(exclusions, page.exclusions)
      const songs = page.tracks ?? []
      if (owner && collected.length <= owner.maxTracks) collected.push(...songs)
      if (songs.length) yield songs.map((song) => mapSong(selected, song))
      if (page.next === undefined) break
      offset = page.next
    }
    if (mine === accountGeneration && valid() && owner === cache && current())
      void owner?.save(selected, collected, started, exclusions)
  }

  // A deliberate refresh reads past the cache, preserving the previous list
  // until the replacement has been fully read. Yield between provider pages.
  async function indexLibrary() {
    const owner = cache
    if (!owner || !state.info.cache?.tracksMs || state.refreshing || state.signingOut || !state.connected) return
    const mine = ++indexingGeneration
    const current = () =>
      mine === indexingGeneration &&
      owner === cache &&
      !state.signingOut &&
      !document.hidden &&
      navigator.onLine !== false
    state.indexing = true
    state.libraryError = ''
    const available = visibleTiles.filter((tile) => tile.available && tile.kind !== 'artist')
    const targets = available.filter((tile) => !lists.has(tile.id))
    const candidates = targets.length ? targets : available
    // Durable lists first so a short-lived list cannot monopolize every batch.
    const ordered = [...candidates.filter((tile) => tile.revision), ...candidates.filter((tile) => !tile.revision)]
    let total = 0
    let remaining = MAX_INDEX_PAGES
    try {
      for (const tile of ordered.slice(0, owner.maxLists)) {
        if (remaining <= 0) break
        const started = Date.now()
        const songs: Song[] = []
        let exclusions: Exclusions | undefined
        let offset = 0
        let pages = 0
        do {
          // Finish the last collection in a batch without publishing partial lists.
          if (++pages > MAX_INDEX_PAGES) throw new Error('Open this large collection directly to load its tracks.')
          remaining--
          await new Promise<void>((resolve) => setTimeout(resolve, INDEX_PAGE_DELAY_MS))
          if (!current()) return
          if (tile.kind === 'artist') break
          const page = await readPage({ kind: tile.kind, id: tile.rawId, offset }, current, false)
          if (!page?.tracks || !current()) return
          exclusions = mergeExclusions(exclusions, page.exclusions)
          songs.push(...page.tracks)
          total += page.tracks.length
          if (total > owner.maxTracks)
            throw new Error('Track cache limit reached. Open a collection to load it directly.')
          if (page.next === undefined) {
            await owner.save(tile, songs, started, exclusions)
            break
          }
          offset = page.next
        } while (current())
      }
    } catch (error) {
      if (current()) state.libraryError = errorMessage(error)
    } finally {
      if (mine === indexingGeneration) state.indexing = false
    }
  }

  let deviceSearch = 0
  const apply = (status: ProviderStatus, disposing = false) => {
    if (removed && !disposing) return
    // A cold start without Keychain access is not a logout. Keep the cache
    // private until the provider confirms the same account again.
    if (!disposing && state.connected && (!status.connected || !status.account || state.account !== status.account))
      forgetCollections(source)
    const policyChanged =
      status.info &&
      (JSON.stringify(state.info.cache) !== JSON.stringify(status.info.cache) ||
        state.info.albums !== status.info.albums ||
        state.info.playlists !== status.info.playlists)
    const settings = status.settings ?? []
    const keys = settings.map((item) => item.key)
    const keysChanged = keys.length !== state.settings.length || state.settings.some((item) => !keys.includes(item.key))
    const settingsChanged = JSON.stringify(state.settings) !== JSON.stringify(settings)
    state.settings = settings
    if (status.info) state.info = status.info
    const accountChanged = status.account !== state.account || status.connected !== state.connected
    state.usage = status.usage
    state.connected = status.connected
    state.account = status.account
    state.clientId = status.clientId
    state.deviceId = status.deviceId
    if (status.deviceId) state.suggestedMac = undefined
    state.deviceName = status.deviceName
    state.error = status.error
    const reset = !status.connected || accountChanged || policyChanged
    if (reset) {
      setTracing(false)
      clearLibrary()
      deviceSearch++
      state.findingDevices = false
      state.devicesError = ''
      state.devices = []
      state.suggestedMac = undefined
      state.results = []
    } else if (settingsChanged) publishVisible()
    if (status.connected && (reset || keysChanged)) {
      // A new setting can change the meaning of every cached page. Keep the
      // current view during revalidation, but never reuse its old validators.
      background?.suspend()
      background = undefined
      state.indexStatus = ''
      state.indexPaused = false
      listing = {}
      lists.clear()
      cachedTracks = 0
      prune()
      if (!removed && status.account && state.info.cache) {
        const owner = providerCache(source, status.account, { ...state.info.cache }, keys, (id, list) => {
          if (owner !== cache) return
          if (list) {
            expired.delete(id)
            changedLists.delete(id)
            lists.set(id, list)
          } else lists.delete(id)
          prune()
        })
        cache = owner
        const { indexIntervalMs, tracksMs } = state.info.cache
        if (indexIntervalMs && tracksMs) {
          try {
            state.indexPaused = localStorage.getItem(pauseKey()) === '1'
          } catch {
            /* Storage is optional. */
          }
          if (state.indexPaused) state.indexStatus = 'Background loading paused.'
          background = libraryIndex({
            renewal: renewing,
            activity: () => {
              activityVersion++
            },
            interval: indexIntervalMs,
            fastInterval: state.info.cache.fastIndexMs,
            playing: () => playing,
            priority: (tile) => {
              const policy = state.info.cache
              if (!policy?.fastIndexMs) return 0
              if (tile.indexGroup && listing['saved/0']?.collections.some((item) => item.id === tile.id)) return 0
              if (changedLists.has(tile.id) || (tile.addedAt && Date.parse(tile.addedAt) >= Date.now() - RECENT_MS))
                return 1
              return tile.count && tile.count <= (policy.playlistPageSize ?? 0) ? 2 : LARGE_LIST_PRIORITY
            },
            retention: tracksMs,
            maxTracks: owner.maxTracks,
            capacity,
            busyUntil: () => busyUntil,
            checkpoint: owner.checkpoint,
            restore: owner.resume,
            missing: () => {
              const groups = new Map<string, Collection[]>()
              for (const tile of visibleTiles) {
                if (!tile.available || tile.kind === 'artist') continue
                const key = tile.indexGroup ?? tile.kind
                const group = groups.get(key) ?? []
                group.push(tile)
                groups.set(key, group)
              }
              return [...groups]
                .flatMap(([key, group]) => {
                  const start = (owner.positions.get(key) ?? 0) % group.length
                  return [...group.slice(start), ...group.slice(0, start)]
                })
                .filter((tile) => !loaded(tile) || renewing(tile))
                .sort((a, b) => Number(expired.has(a.id)) - Number(expired.has(b.id)))
            },
            read: async (tile, offset) => {
              if (tile.kind === 'artist' || owner !== cache) return
              return bridgeFor()?.library?.({
                kind: tile.kind,
                id: tile.rawId,
                offset,
                background: true,
                ...(state.info.cache?.fastIndexMs && tile.revision ? { revision: tile.revision } : {}),
              })
            },
            save: async (tile, songs, started, exclusions) => {
              if (owner !== cache || (!lists.has(tile.id) && lists.size >= owner.maxLists)) return false
              const previous = lists.get(tile.id)
              if (previous && loaded(tile) && !songs.length && tile.count && excludedCount(exclusions) !== tile.count)
                return false
              await owner.save(tile, songs, started, exclusions)
              if (owner !== cache || !loaded(tile) || lists.get(tile.id) === previous) return false
              const key = tile.indexGroup ?? tile.kind
              const group = visibleTiles.filter((item) => item.available && (item.indexGroup ?? item.kind) === key)
              const position = group.indexOf(tile)
              if (position >= 0) void owner.advance(key, position + 1)
              return true
            },
            status: (message) => {
              state.indexStatus = message
            },
          })
        }
        // Restore the small inventory before scanning all cached tracks.
        restoring = reset ? { read: owner.restore(), missing: new Set(inventories()) } : undefined
        void owner.hydrate()
      } else {
        restoring = undefined
        cache = undefined
        void forgetCollections(source)
      }
      if (reset && source === 'spotify' && !state.deviceId && !state.connecting && window.desktop?.macComputerName)
        void findDevices()
      void refresh(reset)
    }
  }
  const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error))
  const failure = (error: unknown) => {
    state.error = errorMessage(error)
  }

  function init(onCollections?: (items: Collection[]) => void) {
    const bridge = bridgeFor()
    state.available = !!bridge
    if (!bridge) return () => {}
    const online = () => resumeBackground()
    window.addEventListener('online', online)
    publish = onCollections
    const initialOperation = operation
    let initial = true
    const dispose = bridge.onChange((status) => {
      initial = false
      apply(status)
    })
    void bridge
      .status()
      .then((status) => {
        if (initial && operation === initialOperation) apply(status)
      })
      .catch((error) => {
        if (initial && operation === initialOperation) failure(error)
      })
    return () => {
      initial = false
      window.removeEventListener('online', online)
      dispose()
      operation++
      state.busy = state.connecting = state.signingOut = false
      apply({ connected: false, account: '', deviceId: '', deviceName: '', clientId: '', error: '' }, true)
      publish = undefined
    }
  }
  let operation = 0
  async function run<T>(
    task: (bridge: ProviderBridge) => Promise<T>,
    publish: (value: T) => void,
    { connecting = false, signingOut = false, supersede = false } = {},
  ) {
    const bridge = bridgeFor()
    if (removed || !bridge || (state.busy && !supersede)) return
    const mine = ++operation
    state.busy = true
    state.connecting = connecting
    state.signingOut = signingOut
    state.error = ''
    try {
      const value = await task(bridge)
      if (mine !== operation) return
      publish(value)
      return true
    } catch (error) {
      if (mine === operation) failure(error)
    } finally {
      if (mine === operation) {
        state.busy = false
        state.connecting = false
        state.signingOut = false
        if (signingOut && state.connected) {
          schedule()
          resumeBackground()
        }
      }
    }
  }
  const connect = async (clientId: string) => {
    const connected = await run((bridge) => bridge.connect(clientId.trim()), apply, { connecting: true })
    if (connected) await findDevices()
  }
  // The player gives up playback before the sign-in is dropped: no poll or command outlives the token.
  let release: (() => Promise<void>) | undefined
  const onSignOut = (handler: (() => Promise<void>) | undefined) => {
    release = handler
  }
  const disconnect = () =>
    run(
      async (bridge) => {
        stopReads()
        // Own erasure before the disconnect reply can be superseded by removal.
        const erase = forgetCollections(source)
        await release?.()
        await bounded(erase)
        return bridge.disconnect()
      },
      apply,
      { signingOut: true },
    )
  const cancel = () => run((bridge) => bridge.disconnect(), apply, { supersede: true })
  // Finding devices runs beside other provider work, so it never disables the picker. The latest search lands,
  // and none lands after sign-out.
  async function findDevices(refresh = false) {
    const bridge = bridgeFor()
    if (!bridge || !state.connected || !state.info.devices) return
    const mine = ++deviceSearch
    state.findingDevices = true
    try {
      state.suggestedMac = undefined
      const [devices, computer] = await Promise.all([
        bridge.devices(refresh),
        source === 'spotify' && !state.deviceId
          ? window.desktop?.macComputerName?.().catch(() => undefined)
          : undefined,
      ])
      if (mine === deviceSearch) {
        state.devices = devices
        if (computer?.trim() && !state.deviceId) {
          const normalize = (value: string) => value.normalize('NFKC').trim().toLowerCase().replaceAll('’', "'")
          const matches = devices.filter(
            (device) =>
              device.id && device.type.toLowerCase() === 'computer' && normalize(device.name) === normalize(computer),
          )
          if (matches.length === 1) state.suggestedMac = matches[0]
        }
        state.devicesError = ''
      }
    } catch (error) {
      if (mine === deviceSearch) state.devicesError = errorMessage(error)
    } finally {
      if (mine === deviceSearch) state.findingDevices = false
    }
  }
  const setSetting = (key: string, value: boolean) => {
    const mine = accountGeneration
    return run(
      async (bridge) => {
        if (!bridge.setSetting) throw new Error('Update Kept to change plugin settings.')
        return bridge.setSetting(key, value)
      },
      (status) => {
        if (mine === accountGeneration) apply(status)
      },
    )
  }
  const select = (id: string) => {
    const mine = accountGeneration
    return run(
      (bridge) => bridge.selectDevice(id),
      (status) => {
        if (mine === accountGeneration) apply(status)
      },
    )
  }
  const search = (query: string) => {
    const mine = accountGeneration
    return run(
      (bridge) => bridge.search(query),
      (results) => {
        if ('retryAfterMs' in results) throw new Error('Search is temporarily rate limited.')
        if (mine === accountGeneration) state.results = results.tracks.map(toTrack)
      },
    )
  }

  return {
    source,
    state,
    queueRange,
    indexLibrary,
    stopIndexing,
    toggleIndex,
    get collectionHealth() {
      listVersion
      activityVersion
      const policy = state.info.cache
      return visibleTiles
        .filter((tile) => tile.kind !== 'artist' && tile.available)
        .map((tile) => {
          const list = loaded(tile) ? lists.get(tile.id) : undefined
          const work = background?.inspect(tile)
          const offset = work?.offset ?? 0
          const size =
            tile.kind === 'album'
              ? policy?.albumPageSize
              : tile.indexGroup
                ? policy?.savedPageSize
                : policy?.playlistPageSize
          const due = list && renewTime(list)
          const renewal = !!list && renewing(tile)
          const reason = work?.status ?? 'Pending'
          const remaining =
            (list && !renewal) || reason === 'Unavailable from provider' || reason === 'Cache limit reached'
              ? 0
              : size && tile.count
                ? Math.max(1, Math.ceil((tile.count - offset) / size))
                : undefined
          const counts = list ? list.exclusions : work?.excluded
          const reasons = Object.entries(counts ?? {}).map(
            ([key, n]) =>
              n + ' ' + (key === 'missing' ? 'missing payload' : key === 'unavailable' ? 'unidentified' : key),
          )
          const summary = list && summarize(list)
          if (summary?.region) reasons.push(summary.region + ' region restricted')
          if (summary?.restricted) reasons.push(summary.restricted + ' provider restricted')
          if (summary?.unavailable) reasons.push(summary.unavailable + ' unavailable')
          const received = list ? list.songs.length + excludedCount(counts) : undefined
          const difference = received !== undefined && tile.count ? tile.count - received : 0
          if (difference > 0) reasons.push(difference + ' unexplained')
          if (difference < 0) reasons.push(-difference + ' above inventory count')
          const status = list && !renewal ? 'Indexed' : state.indexPaused ? 'Paused' : reason
          const change = expired.has(tile.id) ? 'Expired' : changedLists.has(tile.id) ? 'Changed' : ''
          return {
            id: tile.id,
            title: tile.title,
            kind: tile.kind,
            remaining,
            due,
            renewal,
            status: change ? change + ' · ' + status : status,
            offset: status === 'Indexed' ? 0 : offset,
            reasons,
            loaded: list?.songs.length,
            received,
            playable: summary?.playable,
            unexplained: Math.max(0, difference),
            count: tile.count,
          }
        })
    },
    get indexDetails() {
      listVersion
      const available = visibleTiles.filter((tile) => tile.available && tile.kind !== 'artist')
      const pending = available.filter((tile) => !loaded(tile))
      const counts = ['album', 'playlist'].flatMap((kind) => {
        const items = available.filter((tile) => tile.kind === kind)
        return items.length ? [items.filter(loaded).length + '/' + items.length + ' ' + kind + 's'] : []
      })
      const stale = pending.filter((tile) => expired.has(tile.id)).length
      const revised = pending.filter((tile) => !expired.has(tile.id) && changedLists.has(tile.id)).length
      if (pending.length)
        counts.push(pending.length - stale - revised + ' missing', revised + ' changed', stale + ' expired')
      return counts.join(' · ')
    },
    get coverage() {
      listVersion
      const available = visibleTiles.filter((tile) => tile.available && tile.kind !== 'artist')
      return { loaded: available.filter(loaded).length, total: available.length }
    },
    get known() {
      return known
    },
    get libraryNotice() {
      return (
        [...listingLimits.values()]
          .filter((limit) => !limit.dismissed)
          .map((limit) => limit.message)
          .join(' ') || undefined
      )
    },
    dismissLibraryNotice() {
      for (const [kind, limit] of listingLimits) listingLimits.set(kind, { ...limit, dismissed: true })
    },
    get removed() {
      return removed
    },
    removePlugin,
    trace,
    setTracing,
    bridge: bridgeFor,
    ready,
    toTrack,
    init,
    pages,
    refresh: () => refresh(),
    connect,
    disconnect,
    cancel,
    findDevices,
    select,
    setSetting,
    search,
    onSignOut,
  }
}

export type Provider = ReturnType<typeof createProvider>
export const spotifyProvider = createProvider('spotify', 'Spotify', () => window.musicProviders?.spotify)
export const providers: Provider[] = [
  spotifyProvider,
  ...Object.entries(globalThis.window?.musicProviders ?? {})
    .filter(([id]) => id !== 'spotify')
    .map(([id, bridge]) => createProvider(`plugin:${id}`, id, () => bridge)),
]
export const providerFor = (source: Source) => providers.find((provider) => provider.source === source)
export const providerName = (source: Source) => providerFor(source)?.state.info.name ?? source
export const installedProviders = () => providers.filter((provider) => !provider.removed && provider.bridge())

export function initProviders(publish: (items: Collection[]) => void) {
  const installed = installedProviders()
  const maintainCache = installed.length || window.desktop
  if (maintainCache) void purgeExpired()
  const cleanup = maintainCache ? setInterval(() => void purgeExpired(), MIN_SYNC_MS) : undefined
  const snapshots = new Map<Source, Collection[]>()
  const disposers = installed.map((provider) =>
    provider.init((items) => {
      snapshots.set(provider.source, items)
      publish([...snapshots.values()].flat())
    }),
  )
  return () => {
    clearInterval(cleanup)
    for (const dispose of disposers) dispose()
  }
}
