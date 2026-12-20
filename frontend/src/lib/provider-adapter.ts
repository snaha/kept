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
  release?(): Promise<void>
  playback(): Promise<ProviderPlayback>
}
export type ProviderObserver = {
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
export type ProviderAdapterOptions = {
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
}

const PAUSE_TIMEOUT_MS = 1000
export const PROVIDER_POLL_MS = 1000
const CONFIRM_SAMPLES = 3
const PAUSED_POLL_MS = 10_000
const MAX_BACKOFF_MS = 15_000
const MAX_OBSERVATION_GAP_MS = 3500
const SETTLE_MS = 4500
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
  connected = ready,
  resolve,
  pollMs = PROVIDER_POLL_MS,
  setTimer = (run, ms) => setTimeout(run, ms),
  clearTimer = (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  trace,
  clock = () => performance.now(),
}: ProviderAdapterOptions): PlaybackAdapter & { stop(): void; recheck(): void } {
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
  let current: { trackId: string; duration: number; deviceId: string } | undefined
  let last: { progress: number; playing: boolean; at: number } | undefined

  function stopPolling() {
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
    const elapsed = last.playing ? Math.max(0, clock() - last.at) / MS_PER_SECOND : 0
    return Math.min(current?.duration || Infinity, last.progress + elapsed)
  }

  function follow(progress: number, playing: boolean, checkPosition: boolean) {
    stopPolling()
    const at = clock()
    last = { progress, playing, at }
    settlingUntil = at + SETTLE_MS
    awaitingPosition = checkPosition
    schedule(owner, playing ? 0 : PAUSED_POLL_MS)
  }
  const idOf = (track: Track) => {
    const ref = resolve(track)
    return ref?.kind === 'spotify-track' || ref?.kind === 'plugin-track' ? ref.trackId : undefined
  }

  // One poll at a time, owned by a generation: a poll that outlives a pause, a skip or a sign-out is dropped.
  function schedule(mine: number, retryAfterMs = 0) {
    retryAt = clock() + retryAfterMs
    timer = setTimer(
      () => {
        polling = true
        void poll(mine).finally(() => {
          if (mine === owner) polling = false
        })
      },
      Math.min(MAX_TIMER_MS, Math.max(pollMs, retryAfterMs)),
    )
  }
  async function poll(mine: number) {
    if (mine !== owner || !current) return
    const expected = current
    if (!connected()) {
      stop()
      observer.lost(`Sign in to ${name()} in Settings to play this track.`)
      return
    }
    let state: ProviderPlayback
    try {
      state = await commands.playback()
    } catch {
      if (mine === owner) {
        record('error')
        samples = 0
        observer.checking?.(true)
        backoff = Math.min(MAX_BACKOFF_MS, backoff ? backoff * 2 : pollMs)
        schedule(mine, backoff)
        retryAt = 0
      }
      return
    }
    if (mine !== owner) return
    if (state && 'retryAfterMs' in state) {
      samples = 0
      observer.checking?.(true)
      record('retry')
      schedule(mine, state.retryAfterMs)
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
    const plausibleEnd = atEnd && (!matches || terminal)
    const stalePosition = awaitingPosition && state && Math.abs(state.progress - position) > POSITION_TOLERANCE_SECONDS
    if (settling && !plausibleEnd && (!matches || !state?.playing || stalePosition)) {
      record('stale')
      schedule(mine)
      return
    }
    // A successful HTTP command isn't a playback observation. Reconcile
    // uncertainty without pausing, starting or advancing someone else's audio.
    if (!state || !matches) {
      const transfer = state && state.deviceId !== expected.deviceId
      const key = !state || state.uncertain ? 'unknown' : JSON.stringify([state.deviceId, state.trackId, state.playing])
      samples = candidate === key ? samples + 1 : 1
      candidate = key
      record(!state ? 'missing' : state.uncertain ? 'unverified' : 'mismatch')
      observer.checking?.(true)
      if (!state && atEnd) {
        record('ended')
        stop()
        observer.ended(expected.trackId)
        return
      }
      if (samples < CONFIRM_SAMPLES || (state?.uncertain && state.playing)) {
        schedule(mine, samples >= CONFIRM_SAMPLES ? MAX_BACKOFF_MS : 0)
        retryAt = 0
        return
      }
      const started = confirmed
      record(transfer || other ? 'transfer' : 'missing')
      stop()
      if (transfer) observer.lost(name() + ' moved to another device.')
      else if (!started) observer.lost(name() + ' could not start this track. Check the playback device.')
      else if (other) observer.lost(name() + ' is playing something else. Playback was left alone.')
      else observer.lost(name() + ' stopped reporting this track. Check the playback device.')
      return
    }
    candidate = ''
    samples = 0
    settlingUntil = 0
    awaitingPosition = false
    observer.checking?.(false)
    if (state.duration > 0) expected.duration = state.duration
    const recovering = reconciling
    reconciling = false
    if (state.playing) {
      if (!confirmed) observer.confirmed?.(state.trackId)
      confirmed = true
      record('confirmed')
      if (recovering || (last && !last.playing)) observer.resumed(state.trackId)
      observer.progress(state.trackId, state.progress, state.duration || expected.duration)
    } else if (!recovering && last?.playing && terminal) {
      record('ended')
      stop()
      observer.ended(expected.trackId)
      return
    } else if (last?.playing) observer.paused(state.trackId)
    last = { progress: state.progress, playing: state.playing, at: clock() }
    schedule(mine, state.playing ? 0 : PAUSED_POLL_MS)
  }

  return {
    recheck() {
      if (!current || polling || retryAt > clock()) return
      clearTimer(timer)
      schedule(owner)
    },
    canReplace: () => !!current && !!replaceOn?.(current.deviceId),
    available(track) {
      if (!ready()) throw new Error(`Sign in to ${name()} in Settings to play this track.`)
      if (!idOf(track)) throw new Error(`This ${name()} track cannot be played.`)
    },
    async prepare() {},
    async start(track) {
      if (!ready()) throw new Error(`Sign in to ${name()} in Settings to play this track.`)
      const trackId = idOf(track)
      if (!trackId) throw new Error(`This ${name()} track cannot be played.`)
      stopPolling()
      confirmed = false
      current = undefined
      const mine = owner
      record('play')
      const deviceId = await commands.command('play', trackId)
      if (mine !== owner) return
      if (!deviceId) throw new Error(`${name()} did not confirm a playback device.`)
      current = { trackId, duration: track.duration ?? 0, deviceId }
      follow(0, true, true)
    },
    async pause() {
      const previous = last
      const progress = estimate()
      stopPolling()
      const mine = owner
      if (!current) return
      record('pause')
      let deadline: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          commands.command('pause'),
          new Promise<never>((_, reject) => {
            deadline = setTimeout(() => reject(new Error(`${name()} did not confirm the pause.`)), PAUSE_TIMEOUT_MS)
          }),
        ])
        if (mine === owner && previous) follow(progress, false, false)
      } catch (error) {
        if (mine === owner && current && connected()) {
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
      if (!current) return
      const progress = estimate()
      stopPolling()
      const mine = owner
      record('resume')
      try {
        await commands.command('resume', progress)
        if (mine === owner) follow(progress, true, true)
      } catch (error) {
        if (mine === owner) follow(progress, false, false)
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
        record('seek')
        await commands.command('seek', seconds)
        if (mine === owner) follow(seconds, previous?.playing ?? false, true)
      } catch (error) {
        if (mine === owner) follow(progress, previous?.playing ?? false, false)
        throw error
      }
    },
    stop,
  }
}
