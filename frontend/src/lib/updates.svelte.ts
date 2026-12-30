import { untrack } from 'svelte'
import { feed, stable } from '../../../shared/updates'
import { desktop } from './desktop.svelte'
import {
  compare,
  DAY,
  WEEK,
  parseRelease,
  shouldNotify,
  type Install,
  type Preference,
  type Release,
  type Reminders,
} from './update-policy'

const START_DELAY = 30_000
const TIMEOUT = 12_000
const KEY = 'kept.updates.v1'
const HISTORY_LIMIT = 64_000
type Saved = Reminders & { mode?: Preference; checked?: number; attempted?: number; raw?: unknown; installed?: string }
const timestamp = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined

function load(serialized: string): Saved {
  try {
    const data = JSON.parse(serialized || '{}')
    return {
      mode: data.mode === 'manual' || data.mode === 'every' ? data.mode : 'recommended',
      checked: timestamp(data.checked),
      attempted: timestamp(data.attempted),
      raw: data.raw,
      installed: data.installed,
      seen: stable(data.seen) ? data.seen : undefined,
      skipped: stable(data.skipped) ? data.skipped : undefined,
      later: timestamp(data.later),
      since: timestamp(data.since),
    }
  } catch {
    return {}
  }
}

export function createUpdates(install: Install) {
  const key = KEY + '.' + install.target
  let saved: Saved = {}
  let snapshot = ''
  let mode = $state<Preference>(install.automatic ? 'recommended' : 'manual')
  let now = $state(Date.now())
  let release = $state.raw<Release>()
  let checking = $state(false)
  let error = $state('')
  let savedError = $state(false)
  let checked = $state<number>()
  let reminders = $state<Reminders>({})
  let request: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let disposed = false

  // A second Pi tab may opt out while this tab sleeps or waits for GitHub.
  // Read the current value, never a delayed storage event's older payload.
  function sync() {
    let value: string
    try {
      value = localStorage.getItem(key) ?? ''
    } catch {
      savedError = true
      return false
    }
    if (snapshot === value) return false
    cancel()
    snapshot = value
    saved = load(value)
    now = Date.now()
    error = ''
    mode = install.automatic ? (saved.mode ?? 'recommended') : 'manual'
    checked = saved.checked
    reminders =
      saved.installed === install.version
        ? { seen: saved.seen, skipped: saved.skipped, later: saved.later, since: saved.since }
        : {}
    release = undefined
    if (saved.raw) {
      try {
        release = parseRelease(saved.raw, install)
      } catch {
        saved.raw = undefined
        saved.attempted = undefined
        checked = undefined
      }
    }
    return true
  }
  function onStorage(event: StorageEvent) {
    if ((!event.key || event.key === key) && sync()) schedule(true)
  }
  function persist() {
    try {
      const value = JSON.stringify({
        ...reminders,
        installed: install.version,
        mode: install.automatic ? mode : saved.mode,
        checked,
        attempted: saved.attempted,
        raw: saved.raw,
      })
      localStorage.setItem(key, value)
      snapshot = value
      savedError = false
    } catch {
      savedError = true
    }
  }
  function schedule(starting = false) {
    clearTimeout(timer)
    if (disposed || mode === 'manual' || checking) return
    const time = Date.now()
    const due = saved.attempted && saved.attempted <= time ? saved.attempted + DAY : time
    const wake = [reminders.later, reminders.since && reminders.since + WEEK].filter(
      (at): at is number => !!at && at > time,
    )
    const next = Math.min(due, ...wake)
    timer = setTimeout(
      () => {
        if (sync()) return schedule(true)
        now = Date.now()
        if (now >= due || now < time) void check()
        else schedule()
      },
      Math.max(starting ? START_DELAY : 0, next - time),
    )
  }
  async function check() {
    if (disposed || request) return
    sync()
    const owner = new AbortController()
    request = owner
    clearTimeout(timer)
    checking = true
    error = ''
    saved.attempted = Date.now()
    const timeout = setTimeout(() => owner.abort(), TIMEOUT)
    try {
      const response = await fetch(feed, {
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        redirect: 'error',
        cache: 'no-store',
        signal: owner.signal,
      })
      if (!response.ok) throw new Error('Unavailable')
      const data = await response.json()
      if (disposed || request !== owner) return
      if (owner.signal.aborted) throw new Error('Timed out')
      // Only persist public release fields used by the UI. Revalidate on read.
      const raw = {
        tag_name: data.tag_name,
        published_at: data.published_at,
        draft: data.draft,
        prerelease: data.prerelease,
        body: typeof data.body === 'string' ? data.body.slice(0, HISTORY_LIMIT) : '',
        assets: data.assets.map(({ name, size, state }: { name: string; size: number; state: string }) => ({
          name,
          size,
          state,
        })),
      }
      const result = parseRelease(raw, install)
      now = Date.now()
      if (compare(result.version, install.version) > 0 && result.version !== reminders.seen) {
        // A newer patch must not start another seven-day wait.
        reminders.since ??= Math.min(result.published, now)
      }
      saved.raw = raw
      release = result
      checked = now
    } catch {
      if (request === owner) error = 'Couldn’t check GitHub. Try again later.'
    } finally {
      clearTimeout(timeout)
      if (request === owner) {
        request = undefined
        checking = false
        if (!sync()) persist()
        schedule()
      }
    }
  }
  function cancel() {
    clearTimeout(timer)
    request?.abort()
    request = undefined
    checking = false
  }
  function remember(action: 'seen' | 'skip' | 'later') {
    if (disposed) return
    if (sync()) return schedule(true)
    if (!release || compare(release.version, install.version) <= 0) return
    if (
      action === 'seen' &&
      !reminders.skipped &&
      reminders.seen === release.version &&
      (!reminders.later || reminders.later > Date.now())
    )
      return
    now = Date.now()
    reminders = {
      seen: release.version,
      skipped: action === 'skip' ? release.version : undefined,
      later: action === 'later' ? now + WEEK : undefined,
    }
    persist()
    schedule()
  }

  sync()
  window.addEventListener('storage', onStorage)
  schedule(true)
  return {
    install,
    check,
    remember,
    get mode() {
      return mode
    },
    get checking() {
      return checking
    },
    get checked() {
      return checked
    },
    get error() {
      return error
    },
    get savedError() {
      return savedError
    },
    get available() {
      return release && compare(release.version, install.version) > 0 ? release : undefined
    },
    get notify() {
      return !!release && shouldNotify(install, release, mode, reminders, now)
    },
    get skipped() {
      return !!release && reminders.skipped === release.version
    },
    get later() {
      return reminders.later && reminders.later > now ? reminders.later : undefined
    },
    setMode(value: Preference) {
      if (disposed || !install.automatic) return
      sync()
      if (mode === value) return schedule(true)
      if (value === 'manual') cancel()
      mode = value
      persist()
      schedule()
    },
    stop() {
      disposed = true
      window.removeEventListener('storage', onStorage)
      cancel()
    },
  }
}

export const updates = $state<{ current?: ReturnType<typeof createUpdates> }>({})

export function startUpdates() {
  const pi = import.meta.env.VITE_KEPT_PI === '1'
  const arch = import.meta.env.VITE_KEPT_PI_ARCH
  return $effect.root(() => {
    // Desktop snapshots refresh during scans. Only recreate the timer if
    // installation identity changes, never on a progress event.
    const identity = $derived.by(() => {
      const build = desktop.status?.build
      if (window.desktop && !build) return ''
      const version = build?.version ?? import.meta.env.VITE_KEPT_VERSION
      if (!stable(version) || (build && build.channel !== 'stable')) return ''
      const target = build?.updateTarget ?? (pi && ['arm64', 'armv6'].includes(arch) ? 'pi-' + arch : 'web')
      return JSON.stringify({ version, target, automatic: build ? !!build.official : pi })
    })
    $effect(() => {
      if (!identity) return
      const current = untrack(() => createUpdates(JSON.parse(identity)))
      updates.current = current
      return () => {
        current.stop()
        updates.current = undefined
      }
    })
  })
}
