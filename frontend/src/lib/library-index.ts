import type { Exclusions, Song } from '../../../plugins/library-plugin'
import type { Collection } from './music'

const MIN_FAST_MS = 500
const FAST_PAGES = 25
const MEDIUM_PAGES = 50
const RECOVERY_PAGES = 10
const MIN_INTERVAL_MS = 2_000
const MAX_TIMER_MS = 2_147_483_647
const MAX_FAILURES = 3
const MAX_PAGES = 1_000

type Page = {
  exclusions?: Exclusions
  tracks?: Song[]
  next?: number
  retryAfterMs?: number
  quota?: boolean
  unavailable?: boolean
}
export type Progress = { exclusions?: Exclusions; songs: Song[]; offset: number; pages: number; started: number }
type Work = Progress & { tile: Collection }
type Options = {
  renewal?: (tile: Collection) => boolean
  activity?: () => void
  fastInterval?: number
  playing?: () => boolean
  priority?: (tile: Collection) => number
  interval: number
  retention: number | 'persistent'
  capacity?: (tile: Collection) => number
  maxTracks: number
  missing: () => Collection[]
  read: (tile: Collection, offset: number) => Promise<Page | undefined>
  save: (tile: Collection, songs: Song[], started: number, exclusions?: Exclusions) => Promise<boolean>
  checkpoint?: (tile: Collection, progress: Progress) => void
  restore?: (tile: Collection) => Progress | undefined
  busyUntil?: () => number
  status: (message: string) => void
}
const RENEWAL_PAGE_INTERVAL = 60_000
const HASH_MULTIPLIER = 31
const HASH_MIX = 0x9e3779b1
const HASH_RANGE = 4_294_967_296
const WINDOW_SHARE = 0.8
// Spread simultaneous expirations deterministically, leaving the final fifth for retries.
export function renewalAt(id: string, expires: number, windowMs: number) {
  let hash = 0
  for (const char of id) hash = (Math.imul(hash, HASH_MULTIPLIER) + char.charCodeAt(0)) >>> 0
  hash = Math.imul(hash, HASH_MIX) >>> 0
  return expires - windowMs + Math.floor(windowMs * WINDOW_SHARE * (hash / HASH_RANGE))
}

export function mergeExclusions(current?: Exclusions, page?: Exclusions) {
  if (!page) return current
  const result = { ...current }
  for (const key of Object.keys(page) as (keyof Exclusions)[]) result[key] = (result[key] ?? 0) + (page[key] ?? 0)
  return result
}

const group = (tile: Collection) => tile.indexGroup ?? tile.kind

// One account and one page in flight. Only the affected endpoint waits for quota.
export function libraryIndex(options: Options) {
  const interval = Math.max(MIN_INTERVAL_MS, options.interval)
  let timer: ReturnType<typeof setTimeout> | undefined
  const work = new Map<string, Work>()
  let renewalAfter = 0
  let active: Collection | undefined
  let pages = 0
  let recovery = 0
  const FAIR_TURN = 5
  function spacing() {
    if (!options.fastInterval || options.playing?.() || recovery || pages >= MEDIUM_PAGES) return interval
    if (!pages) return 0
    const fast = Math.max(MIN_FAST_MS, options.fastInterval)
    return Math.min(interval, pages < FAST_PAGES ? fast : fast * 2)
  }
  let generation = 0
  let suspended = true
  let running = false
  const limits = new Map<string, { until: number; quota?: boolean }>()
  const failures = new Map<string, number>()
  const skipped = new Map<string, string>()
  const filtered = new Map<string, Exclusions>()
  const completed = new Set<string>()
  const unavailable = new Map<string, Collection>()
  const failed = (key: string) => failures.set(key, (failures.get(key) ?? 0) + 1)

  function suspend() {
    generation++
    suspended = true
    clearTimeout(timer)
    timer = undefined
  }

  // Inventory counts can be missing or stale. Remember observed lower bounds
  // across syncs, but never apply them to another revision or account.
  const minimum = new Map<string, { revision: Collection['revision']; count: number }>()
  function fits(item: Collection, observed = 0) {
    const room = options.capacity?.(item) ?? options.maxTracks
    const prior = minimum.get(item.id)
    const floor = prior && prior.revision === item.revision ? prior.count : 0
    return room > 0 && Math.max(item.count ?? 0, floor, observed) <= room
  }
  function inspect(item: Collection) {
    const key = group(item)
    const limit = limits.get(key)
    const partial = work.get(key)?.tile === item ? work.get(key) : options.restore?.(item)
    const status =
      (!fits(item) ? 'Cache limit reached' : skipped.get(item.id)) ??
      (unavailable.get(item.id) === item
        ? 'Unavailable from provider'
        : active === item
          ? 'Loading'
          : limit && limit.until > Date.now()
            ? limit.quota
              ? 'Waiting for quota'
              : 'Rate limited'
            : (failures.get(key) ?? 0) >= MAX_FAILURES
              ? 'Retry at next sync'
              : partial?.offset
                ? 'Partially loaded'
                : 'Pending')
    return { status, offset: partial?.offset ?? 0, excluded: partial?.exclusions ?? filtered.get(item.id) }
  }

  function plan() {
    const missing = options.missing()
    const now = Date.now()
    let blocked: { until: number; quota?: boolean } | undefined
    let tile: Collection | undefined
    let full = 0
    let best = Infinity
    let wake = Infinity
    for (const item of missing) {
      const key = group(item)
      if (skipped.has(item.id) || completed.has(item.id) || unavailable.get(item.id) === item) continue
      if (!fits(item)) {
        full++
        continue
      }
      if ((failures.get(key) ?? 0) >= MAX_FAILURES) continue
      const limit = limits.get(key)
      if (limit && limit.until > now) {
        if (!blocked || limit.until < blocked.until) blocked = limit
        continue
      }
      const renewal = options.renewal?.(item)
      if (renewal && renewalAfter > now) {
        wake = renewalAfter
        continue
      }
      const partial = work.get(key)?.tile.id === item.id || options.restore?.(item)
      // Periodically respect the persisted rotation ahead of priority.
      const rank = renewal
        ? partial
          ? Number.MAX_SAFE_INTEGER - 1
          : Number.MAX_SAFE_INTEGER
        : partial
          ? -1
          : pages % FAIR_TURN === FAIR_TURN - 1
            ? 0
            : (options.priority?.(item) ?? 0)
      if (rank < best) {
        best = rank
        tile = item
      }
    }
    return { tile, blocked, missing, wake, full }
  }

  function schedule() {
    if (suspended || running || timer !== undefined) return
    const { tile, blocked, missing, wake, full } = plan()
    options.activity?.()
    const denied = missing.filter((item) => unavailable.get(item.id) === item).length
    const messages = []
    if (full)
      messages.push(
        'Cache limit reached. Waiting for space on ' + full + (full === 1 ? ' collection.' : ' collections.'),
      )
    if (denied) messages.push(denied + ' unavailable from provider.')
    if (blocked) {
      const time = new Date(blocked.until).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'medium' })
      messages.push(
        (blocked.quota ? 'Provider quota reached.' : 'Provider rate limit reached.') +
          ' Next check after ' +
          time +
          '.',
      )
    }
    if (navigator.onLine === false && missing.length) return options.status('Waiting for network.')
    if (tile && options.renewal?.(tile)) messages.push('Refreshing cached tracks in the background.')
    else if (tile) messages.push('Loading tracks in the background.')
    else if (Number.isFinite(wake)) messages.push('Spacing out cache renewals.')
    else if (!blocked && missing.length > denied + full)
      messages.push('Some collections could not be cached. The next sync will check again.')
    options.status(messages.join(' '))
    if (!tile && !blocked && !Number.isFinite(wake)) {
      if (!missing.length) pages = 0
      return
    }
    const until = Math.max(options.busyUntil?.() ?? 0, tile ? 0 : Math.min(wake, blocked?.until ?? Infinity))
    timer = setTimeout(
      () => {
        timer = undefined
        void step()
      },
      Math.min(MAX_TIMER_MS, Math.max(spacing(), until - Date.now())),
    )
  }

  function resume(reset = false) {
    if (reset) {
      skipped.clear()
      filtered.clear()
      completed.clear()
      failures.clear()
      const pending = new Set(options.missing())
      const ids = new Set([...pending].map((item) => item.id))
      for (const id of minimum.keys()) if (!ids.has(id)) minimum.delete(id)
      for (const [id, item] of unavailable) if (!pending.has(item)) unavailable.delete(id)
      for (const [key, entry] of work) if (!pending.has(entry.tile)) work.delete(key)
      clearTimeout(timer)
      timer = undefined
    }
    suspended = false
    schedule()
  }

  async function step() {
    if (suspended || running) return
    if (navigator.onLine === false || Date.now() < (options.busyUntil?.() ?? 0)) return schedule()
    const { tile } = plan()
    if (!tile) return schedule()
    const mine = generation
    const key = group(tile)
    let current = work.get(key)
    if (current?.tile !== tile) {
      const restored = options.restore?.(tile)
      current = {
        tile,
        ...(restored
          ? { ...restored, songs: restored.songs.slice() }
          : { songs: [], offset: 0, pages: 0, started: Date.now() }),
      }
    }
    const expired = (started: number) => options.retention !== 'persistent' && Date.now() - started >= options.retention
    if (expired(current.started)) current = { tile, songs: [], offset: 0, pages: 0, started: Date.now() }
    work.set(key, current)
    pages++
    running = true
    active = tile
    const renewal = options.renewal?.(tile)
    options.activity?.()
    try {
      const page = await options.read(tile, current.offset)
      // Endpoint limits outlive this attempt. A stale page cannot mutate work.
      if (page?.retryAfterMs) {
        const until = Date.now() + page.retryAfterMs
        if (until > (limits.get(key)?.until ?? 0)) limits.set(key, { until, quota: page.quota })
        if (mine !== generation) return
        recovery = RECOVERY_PAGES
        if (!current.pages) work.delete(key)
        if (page.quota) failures.delete(key)
        else failed(key)
        return
      }
      if (mine !== generation) return
      if (page?.unavailable) {
        unavailable.set(tile.id, tile)
        work.delete(key)
        return
      }
      if (!page?.tracks) throw new Error('Missing tracks')
      if (renewal) renewalAfter = Date.now() + RENEWAL_PAGE_INTERVAL
      recovery = Math.max(0, recovery - 1)
      failures.delete(key)
      if (expired(current.started)) return
      const observed = current.songs.length + page.tracks.length
      if (!fits(tile, observed)) {
        minimum.set(tile.id, { revision: tile.revision, count: observed })
        work.delete(key)
        return
      }
      if (++current.pages > MAX_PAGES) {
        skipped.set(tile.id, 'Cache limit reached')
        work.delete(key)
        return
      }
      current.exclusions = mergeExclusions(current.exclusions, page.exclusions)
      current.songs.push(...page.tracks)
      if (page.next !== undefined) {
        current.offset = page.next
        options.checkpoint?.(tile, current)
        return
      }
      work.delete(key)
      const saved = await options.save(tile, current.songs, current.started, current.exclusions)
      if (mine !== generation) return
      if (saved) completed.add(tile.id)
      else if (!current.songs.length && current.exclusions) {
        filtered.set(tile.id, current.exclusions)
        skipped.set(tile.id, 'No searchable tracks')
      } else skipped.set(tile.id, 'Cache write failed')
    } catch {
      if (mine !== generation) return
      work.delete(key)
      skipped.set(tile.id, 'Failed · retry at next sync')
      failed(key)
    } finally {
      active = undefined
      running = false
      schedule()
    }
  }

  return { suspend, resume, inspect }
}
