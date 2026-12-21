import type { Song } from '../../../plugins/library-plugin'
import type { Collection } from './music'

const MIN_FAST_MS = 500
const FAST_PAGES = 25
const MEDIUM_PAGES = 50
const RECOVERY_PAGES = 10
const MIN_INTERVAL_MS = 2_000
const MAX_TIMER_MS = 2_147_483_647
const MAX_FAILURES = 3
const MAX_PAGES = 1_000

type Page = { tracks?: Song[]; next?: number; retryAfterMs?: number; quota?: boolean; unavailable?: boolean }
export type Progress = { songs: Song[]; offset: number; pages: number; started: number }
type Work = Progress & { tile: Collection }
type Options = {
  fastInterval?: number
  playing?: () => boolean
  priority?: (tile: Collection) => number
  interval: number
  retention: number | 'persistent'
  maxTracks: number
  missing: () => Collection[]
  read: (tile: Collection, offset: number) => Promise<Page | undefined>
  save: (tile: Collection, songs: Song[], started: number) => Promise<boolean>
  checkpoint?: (tile: Collection, progress: Progress) => void
  restore?: (tile: Collection) => Progress | undefined
  busyUntil?: () => number
  status: (message: string) => void
}
const group = (tile: Collection) => tile.indexGroup ?? tile.kind

// One account and one page in flight. Only the affected endpoint waits for quota.
export function libraryIndex(options: Options) {
  const interval = Math.max(MIN_INTERVAL_MS, options.interval)
  let timer: ReturnType<typeof setTimeout> | undefined
  const work = new Map<string, Work>()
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
  const skipped = new Set<string>()
  const completed = new Set<string>()
  const unavailable = new Map<string, Collection>()
  const failed = (key: string) => failures.set(key, (failures.get(key) ?? 0) + 1)

  function suspend() {
    generation++
    suspended = true
    clearTimeout(timer)
    timer = undefined
  }

  function plan() {
    const missing = options.missing()
    const now = Date.now()
    let blocked: { until: number; quota?: boolean } | undefined
    let tile: Collection | undefined
    let best = Infinity
    for (const item of missing) {
      const key = group(item)
      if (skipped.has(item.id) || completed.has(item.id) || unavailable.get(item.id) === item) continue
      if ((failures.get(key) ?? 0) >= MAX_FAILURES) continue
      const limit = limits.get(key)
      if (limit && limit.until > now) {
        if (!blocked || limit.until < blocked.until) blocked = limit
        continue
      }
      const partial = work.get(key)?.tile.id === item.id || options.restore?.(item)
      // Periodically respect the persisted rotation ahead of priority.
      const rank = partial ? -1 : pages % FAIR_TURN === FAIR_TURN - 1 ? 0 : (options.priority?.(item) ?? 0)
      if (rank < best) {
        best = rank
        tile = item
      }
    }
    return { tile, blocked, missing }
  }

  function schedule() {
    if (suspended || running || timer !== undefined) return
    const { tile, blocked, missing } = plan()
    const denied = missing.filter((item) => unavailable.get(item.id) === item).length
    const messages = []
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
    if (tile) messages.push('Loading tracks in the background.')
    else if (!blocked && missing.length > denied)
      messages.push('Some collections could not be cached. The next sync will check again.')
    options.status(messages.join(' '))
    if (!tile && !blocked) {
      if (!missing.length) pages = 0
      return
    }
    const until = Math.max(options.busyUntil?.() ?? 0, tile ? 0 : (blocked?.until ?? 0))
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
      completed.clear()
      failures.clear()
      const pending = new Set(options.missing())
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
    try {
      const page = await options.read(tile, current.offset)
      if (mine !== generation) return
      if (page?.retryAfterMs) {
        recovery = RECOVERY_PAGES
        limits.set(key, { until: Date.now() + page.retryAfterMs, quota: page.quota })
        if (page.quota) failures.delete(key)
        else failed(key)
        return
      }
      if (page?.unavailable) {
        unavailable.set(tile.id, tile)
        work.delete(key)
        return
      }
      if (!page?.tracks) throw new Error('Missing tracks')
      recovery = Math.max(0, recovery - 1)
      failures.delete(key)
      if (expired(current.started)) return
      if (++current.pages > MAX_PAGES || current.songs.length + page.tracks.length > options.maxTracks) {
        skipped.add(tile.id)
        work.delete(key)
        return
      }
      current.songs.push(...page.tracks)
      if (page.next !== undefined) {
        current.offset = page.next
        options.checkpoint?.(tile, current)
        return
      }
      work.delete(key)
      const saved = await options.save(tile, current.songs, current.started)
      if (mine !== generation) return
      if (saved) completed.add(tile.id)
      else skipped.add(tile.id)
    } catch {
      if (mine !== generation) return
      work.delete(key)
      skipped.add(tile.id)
      failed(key)
    } finally {
      running = false
      schedule()
    }
  }

  return { suspend, resume }
}
