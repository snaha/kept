import type { PlaybackAdapter } from './playback-controller'
import type { Track } from './music'
import type { PlaybackRef } from './playback-ref'

// What the main process offers (the installed provider through preload.js). The adapter never sees a token.
export type ProviderRemoteState = {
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
  playback(): Promise<ProviderPlayback>
}
export type ProviderObserver = {
  progress(trackId: string, seconds: number, duration: number): void
  ended(trackId: string, devicePlaying: boolean): void
  // The provider is playing something else, or the device went away: playback is no longer ours to report.
  lost(message: string): void
  // The device paused or resumed this track without Kept: the controls follow.
  paused(trackId: string): void
  resumed(trackId: string): void
}
export type PlaybackEvent =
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
  connected = ready,
  resolve,
  pollMs = PROVIDER_POLL_MS,
  setTimer = (run, ms) => setTimeout(run, ms),
  clearTimer = (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  trace,
  clock = () => performance.now(),
}: ProviderAdapterOptions): PlaybackAdapter & { stop(): void } {
  let owner = 0
  let reconciling = false
  let settlingUntil = 0
  let awaitingPosition = false
  let inconclusive = false
  let competing = false
  let confirmed = false
  const record = (event: PlaybackEvent) => trace?.(event, owner)
  let timer: unknown
  let current: { trackId: string; duration: number; deviceId: string } | undefined
  let last: { progress: number; playing: boolean; at: number } | undefined

  function stopPolling() {
    owner++
    competing = false
    inconclusive = false
    reconciling = false
    clearTimer(timer)
    timer = undefined
    last = undefined
  }
  const stop = () => {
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
    if (playing) schedule(owner)
  }
  const idOf = (track: Track) => {
    const ref = resolve(track)
    return ref?.kind === 'spotify-track' || ref?.kind === 'plugin-track' ? ref.trackId : undefined
  }

  // One poll at a time, owned by a generation: a poll that outlives a pause, a skip or a sign-out is dropped.
  function schedule(mine: number, retryAfterMs = 0) {
    timer = setTimer(
      () => {
        void poll(mine)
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
        schedule(mine)
      }
      return
    }
    if (mine !== owner) return
    if (state && 'retryAfterMs' in state) {
      record('retry')
      schedule(mine, state.retryAfterMs)
      return
    }
    // A prediction can explain a terminal snapshot, never validate stale progress.
    const position = estimate()
    const atEnd =
      !reconciling && last?.playing && expected.duration > 0 && position >= expected.duration - END_JITTER_SECONDS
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
    // Require two observations of other playback on this device, even after a
    // failed pause. The listener may skip between the two observations.
    const takeover = other && competing
    competing = other
    // Give an ambiguous reply one recheck. Failed pauses still reconcile a
    // missing or stopped device immediately, without inferring an ending.
    const ambiguous = !state || (!matches && state.deviceId === expected.deviceId)
    if (ambiguous && !atEnd && (!reconciling || other) && !inconclusive) {
      inconclusive = true
      record(other ? 'stale' : 'missing')
      schedule(mine)
      return
    }
    inconclusive = false
    settlingUntil = 0
    awaitingPosition = false
    if (state && state.deviceId !== expected.deviceId) {
      record('transfer')
      stop()
      observer.lost(`${name()} moved to another device. Press play to take it back.`)
      return
    }
    if (!state || state.trackId !== expected.trackId) {
      const finished = atEnd
      record(finished ? 'ended' : takeover ? 'transfer' : 'missing')
      if (finished && state?.playing) {
        // The provider autoplayed on the same device. Keep control so the queue can pause it.
        stopPolling()
        observer.ended(expected.trackId, true)
      } else {
        const started = confirmed
        stop()
        if (finished) observer.ended(expected.trackId, false)
        else if (takeover) observer.lost(`${name()} is playing something else. Press play to take it back.`)
        else if (started)
          observer.lost(`${name()} stopped reporting this track. Check the device or press play to retry.`)
        else observer.lost(`${name()} could not start this track. Try another track or check the playback device.`)
      }
      return
    }
    if (state.duration > 0) expected.duration = state.duration
    const recovering = reconciling
    reconciling = false
    if (state.playing) {
      confirmed = true
      record('confirmed')
      if (recovering || (last && !last.playing)) observer.resumed(state.trackId)
      observer.progress(state.trackId, state.progress, state.duration || expected.duration)
    } else if (!recovering && last?.playing && terminal) {
      record('ended')
      stop()
      observer.ended(expected.trackId, false)
      return
    } else if (last?.playing) observer.paused(state.trackId)
    last = { progress: state.progress, playing: state.playing, at: clock() }
    schedule(mine)
  }

  return {
    available(track) {
      if (!ready()) throw new Error(`Sign in to ${name()} in Settings to play this track.`)
      if (!idOf(track)) throw new Error(`This ${name()} track cannot be played.`)
    },
    async prepare() {},
    async start(track) {
      if (!ready()) throw new Error(`Sign in to ${name()} in Settings to play this track.`)
      const trackId = idOf(track)
      if (!trackId) throw new Error(`This ${name()} track cannot be played.`)
      stop()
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
        if (mine === owner && previous) last = { progress, at: clock(), playing: false }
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
        await commands.command('resume')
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
