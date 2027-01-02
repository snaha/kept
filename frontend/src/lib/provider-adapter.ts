import type { PlaybackPurpose } from '../../../plugins/library-plugin'
import type { PlaybackAdapter } from './playback-controller'
import type { Track } from './music'
import type { PlaybackRef } from './playback-ref'

// What the main process offers (the installed provider through preload.js). The adapter never sees a token.
export type ProviderRemoteState = {
  uncertain?: boolean
  ended?: boolean
  deviceId: string
  playing: boolean
  progress: number
  trackId: string
  duration: number
}
export type ProviderPlayback = ProviderRemoteState | { retryAfterMs: number } | undefined
export type ProviderCommands = {
  command(action: 'play' | 'pause' | 'resume' | 'seek', value?: string | number): Promise<string | undefined>
  deviceAvailable?(id: string): Promise<boolean | undefined>
  release?(): Promise<void>
  playback(purpose: PlaybackPurpose): Promise<ProviderPlayback>
}
export type ProviderObserver = {
  notice?(message: string): void
  checking?(value: boolean): void
  confirmed?(trackId: string): void
  progress(trackId: string, seconds: number, duration: number): void
  ended(trackId: string): void
  // The provider is playing something else, or the device went away: playback is no longer ours to report.
  lost(message: string): void
  // The device paused or resumed this track without Kept: the controls follow.
  paused(trackId: string): void
  resumed(trackId: string): void
}
export type PlaybackEvent =
  | 'unconfirmed'
  | 'recovered'
  | 'unavailable'
  | 'unverified'
  | 'mismatch'
  | 'play'
  | 'pause'
  | 'resume'
  | 'seek'
  | 'retry'
  | 'missing'
  | 'stale'
  | 'confirmed'
  | 'transfer'
  | 'ended'
  | 'stopped'
  | 'error'
export type PlaybackStats = {
  mode: string
  interval: number
  observedAt: number
  listeningMs: number
  idleMs: number
  idleChecks: number
  playingChecks: number
  checks: number
  confirmations: number
  boundaries: number
  mismatches: number
  transfers: number
  corrections: number
  confirmedCommands: number
  failedConfirmations: number
  missing: number
  recoveries: number
  unavailable: number
  transitions: number
  gapMs: number
  latencyMs: number
  ends: number
  endDelayMs: number
  blockedMs: number
  blockedUntil: number
}
export type ProviderAdapterOptions = {
  requestId?(): number
  hidden?(): boolean
  report?(stats: PlaybackStats): void
  trace?(event: PlaybackEvent, generation: number): void
  name(): string
  commands: ProviderCommands
  observer: ProviderObserver
  ready(): boolean
  replaceOn?(device: string): boolean
  connected?(): boolean
  // Synchronous: play and skip never wait on a lookup.
  resolve(track: Track): PlaybackRef | undefined
  pollMs?: number
  setTimer?: (run: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
  clock?: () => number
  wallTime?: () => number
}

const PAUSE_TIMEOUT_MS = 1000
export const PROVIDER_POLL_MS = 1000
const CONFIRM_SAMPLES = 3
export const STABLE_MS = 5000
const BACKGROUND_MS = 10_000
const END_WATCH_MS = 8000
const PAUSE_IDLE_MS = 120_000
const PAUSE_LONG_MS = 900_000
const IDLE_INTERVAL_MS = 30_000
const LONG_INTERVAL_MS = 60_000
const MAX_ESTIMATE_MS = 15_000
const DRIFT_SECONDS = 1
const SMOOTH_MS = 2000
const RECENT_PAUSE_MS = 30_000
const RECENT_PAUSE_POLL_MS = 3000
const RECOVERY_WINDOW_MS = 15_000
const RECOVERY_POLL_MS = 2000
const PAUSED_POLL_MS = 10_000
const MAX_BACKOFF_MS = 15_000
const MAX_OBSERVATION_GAP_MS = 3500
const SETTLE_MS = 4500
const SKIP_CONFIRM_MS = 2000
const POSITION_TOLERANCE_SECONDS = 3
const END_WINDOW_SECONDS = 2
const END_JITTER_SECONDS = 0.5
const MS_PER_SECOND = 1000
const MAX_TIMER_MS = 2_147_483_647
// Plugins own their playback device. Kept only sends commands and watches the position; the
// audio never passes through the app, so nothing here can analyse, cache or capture it.
export function createProviderAdapter({
  name,
  commands,
  observer,
  ready,
  replaceOn,
  requestId,
  hidden = () => false,
  report,
  connected = ready,
  resolve,
  pollMs = PROVIDER_POLL_MS,
  setTimer = (run, ms) => setTimeout(run, ms),
  clearTimer = (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  trace,
  clock = () => performance.now(),
  wallTime = () => Date.now(),
}: ProviderAdapterOptions): PlaybackAdapter & { stop(): void; recheck(automatic?: boolean): void; tick(): void } {
  const stats: PlaybackStats = {
    mode: 'Idle',
    interval: 0,
    observedAt: 0,
    listeningMs: 0,
    idleMs: 0,
    idleChecks: 0,
    playingChecks: 0,
    checks: 0,
    confirmations: 0,
    boundaries: 0,
    mismatches: 0,
    transfers: 0,
    corrections: 0,
    confirmedCommands: 0,
    failedConfirmations: 0,
    missing: 0,
    recoveries: 0,
    unavailable: 0,
    transitions: 0,
    gapMs: 0,
    latencyMs: 0,
    ends: 0,
    endDelayMs: 0,
    blockedMs: 0,
    blockedUntil: 0,
  }
  let transition: { request: number; end: number } | undefined
  let recoveryUntil = 0
  let missing = false
  function failedConfirmation() {
    stats.failedConfirmations++
    record('unconfirmed')
    pendingSince = undefined
  }
  let pendingSince: number | undefined
  let pausedAt = 0
  let drift = 0
  let observed = false
  let owner = 0
  let reconciling = false
  let settlingUntil = 0
  let awaitingPosition = false
  let candidate = ''
  let samples = 0
  let backoff = 0
  let confirmed = false
  const record = (event: PlaybackEvent) => trace?.(event, owner)
  let timer: unknown
  let retryAt = 0
  let polling = false
  let lastStart = -Infinity
  let current: { trackId: string; duration: number; deviceId: string } | undefined
  let last: { progress: number; playing: boolean; at: number } | undefined

  function accountTime() {
    if (observed && last && !last.playing) {
      stats.idleMs += Math.max(0, Math.min(LONG_INTERVAL_MS + MAX_OBSERVATION_GAP_MS, clock() - last.at))
    }
    if (observed && last?.playing) {
      const remaining = current?.duration ? (current.duration - last.progress) * MS_PER_SECOND : Infinity
      stats.listeningMs += Math.max(0, Math.min(MAX_ESTIMATE_MS, remaining, clock() - last.at))
    }
    observed = false
  }
  function finish(hadObservation = observed) {
    if (!current) return
    if (last && current.duration > 0) {
      stats.ends++
      stats.endDelayMs += Math.max(0, clock() - last.at - (current.duration - last.progress) * MS_PER_SECOND)
    }
    const end =
      last?.playing && current.duration > 0 && hadObservation && clock() - last.at <= MAX_OBSERVATION_GAP_MS
        ? Math.min(clock(), last.at + (current.duration - last.progress) * MS_PER_SECOND)
        : undefined
    const request = requestId?.()
    const id = current.trackId
    record('ended')
    stop()
    observer.ended(id)
    // Only the immediate automatic successor owns this measurement.
    const successor = requestId?.()
    if (end !== undefined && successor !== undefined && successor !== request) transition = { request: successor, end }
  }
  function stopPolling() {
    accountTime()
    missing = false
    recoveryUntil = 0
    drift = 0
    pendingSince = undefined
    stats.mode = 'Idle'
    stats.interval = 0
    stats.observedAt = 0
    report?.({ ...stats })
    owner++
    candidate = ''
    samples = 0
    backoff = 0
    polling = false
    reconciling = false
    clearTimer(timer)
    timer = undefined
    last = undefined
  }
  const stop = () => {
    if (current) void commands.release?.().catch(() => {})
    observer.checking?.(false)
    stopPolling()
    current = undefined
    confirmed = false
    settlingUntil = 0
    awaitingPosition = false
    record('stopped')
  }

  function estimate() {
    if (!last) return 0
    const elapsed = last.playing ? Math.min(MAX_ESTIMATE_MS, Math.max(0, clock() - last.at)) / MS_PER_SECOND : 0
    return Math.min(current?.duration || Infinity, last.progress + elapsed)
  }

  function follow(progress: number, playing: boolean, checkPosition: boolean, started?: number, replacing = false) {
    stopPolling()
    const at = clock()
    last = { progress, playing, at }
    settlingUntil = at + SETTLE_MS
    awaitingPosition = checkPosition
    pendingSince = started
    if (!playing) pausedAt = at
    // Spotify can still report the preceding song during a burst of skips.
    // Coalesce those reads, never the Play or Pause commands themselves.
    const delay = started !== undefined ? pollMs / 2 : pollMs
    schedule(owner, replacing ? Math.max(delay, SKIP_CONFIRM_MS) : delay, 'Confirming')
  }
  const idOf = (track: Track) => {
    if (track.available === false || track.unavailableReason) return
    const ref = resolve(track)
    return ref?.kind === 'spotify-track' || ref?.kind === 'plugin-track' ? ref.trackId : undefined
  }

  // One poll at a time, owned by a generation: a poll that outlives a pause, a skip or a sign-out is dropped.
  function stable(mine: number, state: ProviderRemoteState) {
    if (!state.playing) {
      const idle = hidden() ? clock() - pausedAt : 0
      const delay =
        clock() - pausedAt < RECENT_PAUSE_MS
          ? RECENT_PAUSE_POLL_MS
          : idle >= PAUSE_LONG_MS
            ? LONG_INTERVAL_MS
            : idle >= PAUSE_IDLE_MS
              ? IDLE_INTERVAL_MS
              : PAUSED_POLL_MS
      schedule(mine, delay, 'Paused')
      return
    }
    const remaining = ((current?.duration ?? 0) - state.progress) * MS_PER_SECOND
    if (remaining <= END_WATCH_MS) {
      schedule(mine, pollMs, current?.duration ? 'Track ending' : 'Unknown duration')
      return
    }
    const delay = hidden() ? BACKGROUND_MS : STABLE_MS
    schedule(mine, Math.max(pollMs, Math.min(delay, remaining - END_WATCH_MS)), 'Playing')
  }
  function schedule(mine: number, delay = pollMs, mode = 'Checking') {
    const blocked = retryAt - wallTime()
    stats.interval = Math.min(MAX_TIMER_MS, Math.max(delay, blocked))
    stats.mode = blocked > 0 ? 'Waiting to retry' : mode
    report?.({ ...stats })
    timer = setTimer(() => {
      if (mine !== owner) return
      timer = undefined
      if (retryAt > wallTime()) return schedule(mine, 0)
      polling = true
      stats.checks++
      const purpose: PlaybackPurpose =
        pendingSince !== undefined || reconciling ? 'control' : last?.playing ? 'active' : 'idle'
      if (purpose === 'control') stats.confirmations++
      else if (purpose === 'active') stats.playingChecks++
      else stats.idleChecks++
      if (mode === 'Track ending') stats.boundaries++
      void poll(mine, purpose).finally(() => {
        if (mine === owner) polling = false
      })
    }, stats.interval)
  }
  async function poll(mine: number, purpose: PlaybackPurpose) {
    if (mine !== owner || !current) return
    const expected = current
    if (!connected()) {
      stop()
      observer.lost(`Sign in to ${name()} in Settings to play this track.`)
      return
    }
    let state: ProviderPlayback
    try {
      state = await commands.playback(purpose)
    } catch {
      if (mine === owner) {
        record('error')
        samples = 0
        observer.checking?.(true)
        backoff = Math.min(MAX_BACKOFF_MS, backoff ? backoff * 2 : pollMs)
        schedule(mine, backoff)
      }
      return
    }
    if (mine !== owner) return
    if (state && 'retryAfterMs' in state) {
      samples = 0
      observer.checking?.(true)
      record('retry')
      retryAt = wallTime() + Math.max(pollMs, state.retryAfterMs)
      stats.blockedUntil = retryAt
      stats.blockedMs += Math.max(pollMs, state.retryAfterMs)
      schedule(mine)
      return
    }
    backoff = 0
    // A prediction can explain a terminal snapshot, never validate stale progress.
    const position = estimate()
    const atEnd =
      !reconciling &&
      confirmed &&
      last?.playing &&
      expected.duration > 0 &&
      last.progress >= expected.duration - END_WINDOW_SECONDS &&
      clock() - last.at <= MAX_OBSERVATION_GAP_MS &&
      (!observed || wallTime() - stats.observedAt <= MAX_OBSERVATION_GAP_MS) &&
      position >= expected.duration - END_JITTER_SECONDS
    const matches = state && state.deviceId === expected.deviceId && state.trackId === expected.trackId
    const duration = matches && state?.duration ? state.duration : expected.duration
    const terminal =
      state &&
      matches &&
      !state.playing &&
      (state.ended ||
        (duration > 0 &&
          (state.progress >= duration - END_JITTER_SECONDS ||
            (state.progress < END_JITTER_SECONDS && position >= duration - END_WINDOW_SECONDS))))
    const other = !!state?.playing && state.deviceId === expected.deviceId && !matches
    // Reconcile the requested track immediately after a failed pause, but
    // the previous song can still be stale until the original start settles.
    const settling = clock() < settlingUntil && (!reconciling || other)
    const plausibleEnd = atEnd && ((!state && observed) || terminal)
    if (!state && !plausibleEnd) {
      stats.missing++
      missing = true
    }
    const stalePosition = awaitingPosition && state && Math.abs(state.progress - position) > POSITION_TOLERANCE_SECONDS
    if (settling && !plausibleEnd && (!matches || state?.playing !== last?.playing || stalePosition)) {
      record('stale')
      schedule(mine)
      return
    }
    // A successful HTTP command isn't a playback observation. Reconcile
    // uncertainty without pausing, starting or advancing someone else's audio.
    if (!state && plausibleEnd) {
      finish()
      return
    }
    if (!state || !matches) {
      const transfer = state && state.deviceId !== expected.deviceId
      const key = !state || state.uncertain ? 'unknown' : JSON.stringify([state.deviceId, state.trackId, state.playing])
      samples = candidate === key ? samples + 1 : 1
      candidate = key
      stats.mismatches++
      record(!state ? 'missing' : state.uncertain ? 'unverified' : 'mismatch')
      observer.checking?.(true)
      if (samples < CONFIRM_SAMPLES || (state?.uncertain && state.playing)) {
        schedule(mine, samples >= CONFIRM_SAMPLES ? MAX_BACKOFF_MS : pollMs)
        return
      }
      // A pause can arrive before the first matching poll after a skip.
      // Give stale same-device replies time to catch up without sending
      // another transport command or masking a device transfer.
      if (clock() < recoveryUntil && (!state || (!transfer && !confirmed && !last?.playing))) {
        schedule(mine, RECOVERY_POLL_MS, confirmed ? 'Recovering after seek' : 'Checking playback')
        return
      }
      const available = !state ? await commands.deviceAvailable?.(expected.deviceId).catch(() => undefined) : undefined
      if (mine !== owner) return
      if (pendingSince !== undefined) failedConfirmation()
      if (available === false) {
        stats.unavailable++
        record('unavailable')
      }
      const pendingPause = last?.playing === false
      const started = confirmed
      if (transfer) stats.transfers++
      record(transfer || other ? 'transfer' : 'missing')
      stop()
      if (available === false)
        observer.lost(name() + ' no longer lists this device. Wake it or choose another device in Settings.')
      else if (available)
        observer.lost(name() + ' still lists this device but stopped reporting playback. Check the device.')
      else if (transfer) observer.lost(name() + ' moved to another device.')
      else if (!started && pendingPause)
        observer.lost(name() + ' did not confirm the pause. Check the playback device.')
      else if (!started) observer.lost(name() + ' could not start this track. Check the playback device.')
      else if (other) observer.lost(name() + ' is playing something else. Playback was left alone.')
      else observer.lost(name() + ' stopped reporting this track. Check the playback device.')
      return
    }
    if (missing) {
      missing = false
      stats.recoveries++
      record('recovered')
    }
    // accountTime consumes the last observation before a matching terminal reply reaches finish.
    const hadObservation = observed
    const smoothing = observed && !samples && pendingSince === undefined
    candidate = ''
    samples = 0
    settlingUntil = 0
    awaitingPosition = false
    observer.checking?.(false)
    if (state.duration > 0) expected.duration = state.duration
    accountTime()
    if (pendingSince !== undefined && state.playing === last?.playing && !stalePosition) {
      stats.latencyMs += clock() - pendingSince
      stats.confirmedCommands++
    } else if (pendingSince !== undefined && !terminal) {
      failedConfirmation()
      if (stalePosition) observer.notice?.(name() + ' reported a different position. Showing the device position.')
    }
    pendingSince = undefined
    stats.observedAt = wallTime()
    const offset = position - state.progress
    drift = 0
    if (smoothing && state.playing && last?.playing && confirmed && !reconciling) {
      if (Math.abs(offset) > DRIFT_SECONDS) stats.corrections++
      else drift = offset
    }
    const recovering = reconciling
    reconciling = false
    if (state.playing) {
      if (!confirmed && transition && transition.request === requestId?.() && !stalePosition) {
        stats.transitions++
        stats.gapMs += Math.max(0, clock() - transition.end - state.progress * MS_PER_SECOND)
      }
      transition = undefined
      if (!confirmed) observer.confirmed?.(state.trackId)
      confirmed = true
      record('confirmed')
      if (recovering || (last && !last.playing)) observer.resumed(state.trackId)
      observer.progress(state.trackId, state.progress + drift, state.duration || expected.duration)
    } else if (!recovering && last?.playing && terminal) {
      finish(hadObservation)
      return
    } else {
      if (last?.playing) {
        pausedAt = clock()
        observer.paused(state.trackId)
      }
    }
    observed = true
    last = { progress: state.progress, playing: state.playing, at: clock() }
    stable(mine, state)
  }

  function ensureReady() {
    if (ready()) return
    if (connected()) throw new Error(`Choose a playback device under Play on in ${name()} settings.`)
    throw new Error(`Sign in to ${name()} in Settings to play this track.`)
  }
  return {
    tick() {
      if (!observed || !last?.playing || !current || hidden()) return
      const age = clock() - last.at
      if (age >= MAX_ESTIMATE_MS || wallTime() - stats.observedAt >= MAX_ESTIMATE_MS) return
      const display = estimate() + drift * Math.max(0, 1 - age / SMOOTH_MS)
      observer.progress(current.trackId, Math.max(0, Math.min(current.duration || Infinity, display)), current.duration)
    },
    recheck(automatic = false) {
      if (!current || timer === undefined || polling || retryAt > wallTime()) return
      if (automatic && (hidden() || (last && clock() - last.at < pollMs))) return
      clearTimer(timer)
      schedule(owner, 0)
    },
    canReplace: () => !!current && !!replaceOn?.(current.deviceId),
    available(track) {
      ensureReady()
      if (!idOf(track)) throw new Error(`This ${name()} track cannot be played.`)
    },
    async prepare() {},
    async start(track) {
      ensureReady()
      const trackId = idOf(track)
      if (!trackId) throw new Error(`This ${name()} track cannot be played.`)
      const previousDevice = current?.deviceId
      stopPolling()
      confirmed = false
      current = undefined
      const mine = owner
      const started = clock()
      record('play')
      let deviceId
      try {
        deviceId = await commands.command('play', trackId)
        if (!deviceId) throw new Error(`${name()} did not confirm a playback device.`)
      } catch (error) {
        if (mine === owner) {
          failedConfirmation()
          report?.({ ...stats })
        }
        throw error
      }
      if (mine !== owner) return
      current = { trackId, duration: track.duration ?? 0, deviceId }
      const replacing =
        previousDevice === deviceId && started - lastStart < SETTLE_MS && current.duration > END_WINDOW_SECONDS
      lastStart = clock()
      follow(0, true, true, started, replacing)
    },
    async pause(intent) {
      const previous = last
      const progress = estimate()
      stopPolling()
      const mine = owner
      if (!current) return
      const started = clock()
      record('pause')
      let deadline: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          commands.command('pause', intent ?? 'explicit'),
          new Promise<never>((_, reject) => {
            deadline = setTimeout(() => reject(new Error(`${name()} did not confirm the pause.`)), PAUSE_TIMEOUT_MS)
          }),
        ])
        if (mine === owner && previous) {
          follow(progress, false, false, started)
          if (!confirmed) recoveryUntil = clock() + RECOVERY_WINDOW_MS
        }
      } catch (error) {
        if (mine === owner && current && connected()) {
          failedConfirmation()
          last = previous
          reconciling = true
          schedule(mine)
        }
        throw error
      } finally {
        clearTimeout(deadline)
      }
    },
    async resume() {
      if (!current) throw new Error(`${name()} has no active track. Press Play to retry.`)
      const progress = estimate()
      stopPolling()
      const mine = owner
      const started = clock()
      record('resume')
      try {
        await commands.command('resume', progress)
        if (mine === owner) follow(progress, true, true, started)
      } catch (error) {
        if (mine === owner) {
          failedConfirmation()
          follow(progress, false, false)
        }
        throw error
      }
    },
    async seek(seconds) {
      if (!current) return
      const previous = last
      const progress = estimate()
      stopPolling()
      const mine = owner
      try {
        const started = clock()
        record('seek')
        await commands.command('seek', seconds)
        if (mine === owner) {
          follow(seconds, previous?.playing ?? false, true, started)
          recoveryUntil = clock() + RECOVERY_WINDOW_MS
        }
      } catch (error) {
        if (mine === owner) {
          failedConfirmation()
          follow(progress, previous?.playing ?? false, false)
        }
        throw error
      }
    },
    stop,
  }
}
