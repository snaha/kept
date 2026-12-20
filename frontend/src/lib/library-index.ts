import type { Song } from '../../../plugins/library-plugin'
import type { Collection } from './music'

const MIN_INTERVAL_MS = 2_000
const MAX_TIMER_MS = 2_147_483_647
const MAX_FAILURES = 3
const MAX_PAGES = 1_000

type Page = { tracks?: Song[]; next?: number; retryAfterMs?: number; quota?: boolean }
type Work = { tile: Collection; songs: Song[]; offset: number; pages: number; started: number }
type Options = {
  interval: number
  retention: number | 'persistent'
  maxTracks: number
  missing: () => Collection[]
  read: (tile: Collection, offset: number) => Promise<Page | undefined>
  save: (tile: Collection, songs: Song[]) => Promise<boolean>
  status: (message: string) => void
}

// One account, one page in flight. A refresh can suspend work without
// destroying a partial list whose revision is still current.
export function libraryIndex(options: Options) {
  const interval = Math.max(MIN_INTERVAL_MS, options.interval)
  let timer: ReturnType<typeof setTimeout> | undefined
  let work: Work | undefined
  let generation = 0
  let suspended = true
  let running = false
  let deadline = 0
  let failures = 0
  let reason = ''
  const skipped = new Set<string>()
  const completed = new Set<string>()

  function suspend() {
    generation++
    suspended = true
    clearTimeout(timer)
    timer = undefined
  }

  function schedule() {
    if (suspended || running || timer !== undefined) return
    if (!options.missing().length) {
      options.status('')
      return
    }
    if (navigator.onLine === false) {
      options.status('Waiting for network.')
      return
    }
    const wait = deadline - Date.now()
    if (failures >= MAX_FAILURES) {
      options.status('Loading stopped after repeated failures. The next sync will check again.')
      return
    }
    if (wait > 0) {
      const time = new Date(deadline).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'medium' })
      options.status(reason + ' Next check after ' + time + '.')
    } else {
      options.status('Loading tracks in the background.')
    }
    timer = setTimeout(
      () => {
        timer = undefined
        void step()
      },
      Math.min(MAX_TIMER_MS, Math.max(interval, wait)),
    )
  }

  function resume(reset = false) {
    if (reset) {
      skipped.clear()
      completed.clear()
      failures = 0
    }
    suspended = false
    schedule()
  }

  async function step() {
    if (suspended || running) return
    if (navigator.onLine === false || Date.now() < deadline) return schedule()
    const mine = generation
    const missing = options.missing()
    const candidates = missing.filter((item) => !skipped.has(item.id) && !completed.has(item.id))
    const tile =
      candidates.find((item) => item.id === work?.tile.id) ?? candidates.find((item) => item.revision) ?? candidates[0]
    if (!tile) {
      work = undefined
      options.status(missing.length ? 'Some collections could not be cached. The next sync will check again.' : '')
      return
    }
    if (
      !work ||
      work.tile.id !== tile.id ||
      work.tile.revision !== tile.revision ||
      (!tile.revision && tile !== work.tile) ||
      (options.retention !== 'persistent' && Date.now() - work.started >= options.retention)
    ) {
      work = { tile, songs: [], offset: 0, pages: 0, started: Date.now() }
    }
    running = true
    try {
      const page = await options.read(tile, work.offset)
      if (mine !== generation) return
      if (page?.retryAfterMs) {
        deadline = Date.now() + page.retryAfterMs
        reason = page.quota ? 'Provider quota reached.' : 'Provider rate limit reached.'
        // A quota reset starts a new window. Short burst retries are bounded.
        if (page.quota) failures = 0
        else failures++
        return
      }
      if (!page?.tracks) throw new Error('Missing tracks')
      failures = 0
      if (++work.pages > MAX_PAGES || work.songs.length + page.tracks.length > options.maxTracks) {
        skipped.add(tile.id)
        work = undefined
        return
      }
      work.songs.push(...page.tracks)
      if (page.next !== undefined) {
        work.offset = page.next
        return
      }
      const songs = work.songs
      work = undefined
      const saved = await options.save(tile, songs)
      if (mine !== generation) return
      if (saved) completed.add(tile.id)
      else skipped.add(tile.id)
    } catch {
      if (mine !== generation) return
      work = undefined
      skipped.add(tile.id)
      failures++
    } finally {
      running = false
      schedule()
    }
  }

  return { suspend, resume }
}
