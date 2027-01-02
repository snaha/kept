import { afterEach, expect, test, vi } from 'vitest'
import { createProviderAdapter, STABLE_MS, PROVIDER_POLL_MS, type ProviderPlayback } from './provider-adapter'
import { spotifyTrack } from './spotify-track'

const TRACK_ID = 'fakeTrackForAdapter1'
const RETRY_AFTER_MS = PROVIDER_POLL_MS * 5
const TRACK_DURATION = 120
const TRACK_PROGRESS = 30
const track = spotifyTrack({ id: TRACK_ID, title: '', artist: '', album: '', duration: TRACK_DURATION })

function setup(rejectPause = false) {
  vi.useFakeTimers()
  let ready = true
  const playback = vi.fn<() => Promise<ProviderPlayback>>()
  const observer = { progress: vi.fn(), ended: vi.fn(), lost: vi.fn(), paused: vi.fn(), resumed: vi.fn() }
  const adapter = createProviderAdapter({
    name: () => 'Spotify',
    commands: {
      command: async (action) => {
        if (rejectPause && action === 'pause') throw new Error('rate limited')
        return action === 'play' ? 'test-device' : undefined
      },
      playback,
    },
    observer,
    ready: () => ready,
    resolve: () => ({ kind: 'spotify-track', trackId: TRACK_ID }),
  })
  return {
    adapter,
    playback,
    observer,
    signOut: () => {
      ready = false
    },
  }
}

afterEach(() => vi.useRealTimers())

test('a rate-limited poll waits for Retry-After and then reports the same track again', async () => {
  const { adapter, playback, observer } = setup()
  playback.mockResolvedValueOnce({ retryAfterMs: RETRY_AFTER_MS })
  playback.mockResolvedValue({
    deviceId: 'test-device',
    playing: true,
    trackId: TRACK_ID,
    progress: TRACK_PROGRESS,
    duration: TRACK_DURATION,
  })

  await adapter.start(track)
  await vi.advanceTimersByTimeAsync(PROVIDER_POLL_MS / 2)
  adapter.recheck()
  await vi.advanceTimersByTimeAsync(RETRY_AFTER_MS - 1)
  expect(playback).toHaveBeenCalledTimes(1)
  expect(observer.lost).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(playback).toHaveBeenCalledTimes(2)
  expect(observer.progress).toHaveBeenCalledWith(TRACK_ID, TRACK_PROGRESS, TRACK_DURATION)
})

test('a rate-limit response that arrives after pause cannot start another poll', async () => {
  const { adapter, playback, observer } = setup()
  let deliver!: (state: ProviderPlayback) => void
  playback.mockReturnValue(
    new Promise((resolve) => {
      deliver = resolve
    }),
  )
  await adapter.start(track)
  await vi.advanceTimersByTimeAsync(PROVIDER_POLL_MS)
  await adapter.pause()
  deliver({ retryAfterMs: RETRY_AFTER_MS })
  playback.mockResolvedValue({
    deviceId: 'test-device',
    playing: false,
    trackId: TRACK_ID,
    progress: 1,
    duration: TRACK_DURATION,
  })
  await vi.advanceTimersByTimeAsync(RETRY_AFTER_MS)
  // The new pause confirmation and one recent-pause check run. The previous generation cannot reschedule itself.
  expect(playback).toHaveBeenCalledTimes(3)
  expect(observer.paused).not.toHaveBeenCalled()
  expect(observer.lost).not.toHaveBeenCalled()
})

test('a revoked sign-in stops polling and reports lost playback', async () => {
  const { adapter, playback, observer, signOut } = setup()
  playback.mockImplementation(async () => {
    signOut()
    throw new Error('Sign in again')
  })
  await adapter.start(track)
  await vi.advanceTimersByTimeAsync(PROVIDER_POLL_MS * 2)
  expect(playback).toHaveBeenCalledTimes(1)
  expect(observer.lost).toHaveBeenCalledTimes(1)
})

test('a rejected pause reconciles with the device and release cancels recovery', async () => {
  const { adapter, playback, observer } = setup(true)
  playback.mockResolvedValue({
    deviceId: 'test-device',
    playing: true,
    trackId: TRACK_ID,
    progress: TRACK_PROGRESS,
    duration: TRACK_DURATION,
  })
  await adapter.start(track)
  await expect(adapter.pause()).rejects.toThrow('rate limited')
  await vi.advanceTimersByTimeAsync(PROVIDER_POLL_MS)
  expect(observer.resumed).toHaveBeenCalledWith(TRACK_ID)
  expect(observer.progress).toHaveBeenCalledOnce()
  await expect(adapter.pause()).rejects.toThrow('rate limited')
  adapter.stop()
  await vi.advanceTimersByTimeAsync(PROVIDER_POLL_MS)
  expect(playback).toHaveBeenCalledOnce()
})

test('a lost pause reply and delayed poll do not infer queue advance', async () => {
  const { adapter, playback, observer } = setup(true)
  playback.mockResolvedValueOnce({ retryAfterMs: TRACK_DURATION * PROVIDER_POLL_MS })
  playback.mockResolvedValue(undefined)
  await adapter.start(track)
  await expect(adapter.pause()).rejects.toThrow()
  await vi.advanceTimersByTimeAsync((TRACK_DURATION + 1) * PROVIDER_POLL_MS)
  expect(observer.ended).not.toHaveBeenCalled()
  expect(observer.lost).not.toHaveBeenCalled()
})

test('elapsed time alone after throttled resume cannot end a track', async () => {
  const { adapter, playback, observer } = setup(true)
  playback.mockResolvedValueOnce({ retryAfterMs: TRACK_DURATION * PROVIDER_POLL_MS })
  playback.mockResolvedValue(undefined)
  await adapter.start(track)
  await expect(adapter.pause()).rejects.toThrow()
  await adapter.resume()
  await vi.advanceTimersByTimeAsync((TRACK_DURATION + 1) * PROVIDER_POLL_MS)
  expect(observer.ended).not.toHaveBeenCalled()
  expect(observer.lost).not.toHaveBeenCalled()
})

test('start tolerates an empty, previous and paused snapshot before Spotify catches up', async () => {
  const { adapter, playback, observer } = setup()
  const state = { deviceId: 'test-device', playing: true, trackId: TRACK_ID, progress: 2, duration: TRACK_DURATION }
  playback
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({ ...state, trackId: 'previous' })
    .mockResolvedValueOnce({ ...state, playing: false })
    .mockResolvedValue(state)
  await adapter.start(track)
  await vi.advanceTimersByTimeAsync(PROVIDER_POLL_MS * 4)
  expect(observer.lost).not.toHaveBeenCalled()
  expect(observer.paused).not.toHaveBeenCalled()
  expect(observer.progress).toHaveBeenCalledWith(TRACK_ID, 2, TRACK_DURATION)
})

test('seek drops old polls and keeps the paused position through resume and a terminal stop', async () => {
  const { adapter, playback, observer } = setup()
  const state = {
    deviceId: 'test-device',
    playing: true,
    trackId: TRACK_ID,
    progress: TRACK_PROGRESS,
    duration: TRACK_DURATION,
  }
  let finish!: (value: ProviderPlayback) => void
  playback
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    .mockResolvedValueOnce(state)
    .mockResolvedValueOnce({ ...state, progress: TRACK_DURATION - 1 })
    .mockResolvedValue({ ...state, playing: false, progress: TRACK_DURATION })
  await adapter.start(track)
  await vi.advanceTimersByTimeAsync(PROVIDER_POLL_MS)
  await adapter.pause()
  await adapter.seek(TRACK_DURATION - 2)
  await adapter.resume()
  finish(undefined)
  await vi.advanceTimersByTimeAsync(PROVIDER_POLL_MS)
  expect(observer.progress).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(PROVIDER_POLL_MS * 2)
  expect(observer.ended).toHaveBeenCalledExactlyOnceWith(TRACK_ID)
  expect(observer.lost).not.toHaveBeenCalled()
})

test('an accepted start without a playable item is not an external takeover', async () => {
  const { adapter, playback, observer } = setup()
  playback.mockResolvedValue(undefined)
  await adapter.start(track)
  const startupPolls = 8
  await vi.advanceTimersByTimeAsync(PROVIDER_POLL_MS * startupPolls)
  expect(observer.lost).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('could not start'))
  expect(observer.ended).not.toHaveBeenCalled()
})

test('a paused previous item is not evidence of competing playback', async () => {
  const { adapter, playback, observer } = setup()
  playback.mockResolvedValue({
    deviceId: 'test-device',
    playing: false,
    trackId: 'previous',
    progress: TRACK_PROGRESS,
    duration: TRACK_DURATION,
  })
  await adapter.start(track)
  const startupPolls = 8
  await vi.advanceTimersByTimeAsync(PROVIDER_POLL_MS * startupPolls)
  expect(observer.lost).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('could not start'))
})

test('a transient mismatch after confirmation recovers, a sustained takeover releases playback', async () => {
  const { adapter, playback, observer } = setup()
  const state = { deviceId: 'test-device', playing: true, trackId: TRACK_ID, progress: 1, duration: TRACK_DURATION }
  const other = { ...state, trackId: 'other' }
  playback
    .mockResolvedValueOnce(state)
    .mockResolvedValueOnce(other)
    .mockResolvedValueOnce(state)
    .mockResolvedValue(other)
  await adapter.start(track)
  const recoveryPolls = 2
  await vi.advanceTimersByTimeAsync(STABLE_MS + PROVIDER_POLL_MS * recoveryPolls)
  expect(observer.lost).not.toHaveBeenCalled()
  expect(observer.progress).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(STABLE_MS + PROVIDER_POLL_MS * recoveryPolls)
  expect(observer.lost).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('playing something else'))
})

test('a device that stops reporting a confirmed track is distinct from a failed start', async () => {
  const { adapter, playback, observer } = setup()
  playback
    .mockResolvedValueOnce({
      deviceId: 'test-device',
      playing: true,
      trackId: TRACK_ID,
      progress: 1,
      duration: TRACK_DURATION,
    })
    .mockResolvedValue(undefined)
  await adapter.start(track)
  const lostAfter = 3
  await vi.advanceTimersByTimeAsync(STABLE_MS + PROVIDER_POLL_MS * lostAfter)
  expect(observer.lost).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('stopped reporting'))
})

test('old playback during startup does not count toward a takeover after settling', async () => {
  const { adapter, playback, observer } = setup()
  const delayedPolls = 5
  const state = {
    deviceId: 'test-device',
    playing: true,
    trackId: TRACK_ID,
    progress: delayedPolls + 1,
    duration: TRACK_DURATION,
  }
  for (let index = 0; index < delayedPolls; index++) {
    playback.mockResolvedValueOnce({ ...state, trackId: 'previous' })
  }
  playback.mockResolvedValue(state)
  await adapter.start(track)
  await vi.advanceTimersByTimeAsync(PROVIDER_POLL_MS * (delayedPolls + 1))
  expect(observer.lost).not.toHaveBeenCalled()
  expect(observer.progress).toHaveBeenCalledOnce()
})

test.each([false, true])(
  'two unrelated mismatches recover without a takeover after failed pause %s',
  async (rejectPause) => {
    const { adapter, playback, observer } = setup(rejectPause)
    const state = { deviceId: 'test-device', playing: true, trackId: TRACK_ID, progress: 1, duration: TRACK_DURATION }
    playback
      .mockResolvedValueOnce(state)
      .mockResolvedValueOnce({ ...state, trackId: 'other' })
      .mockResolvedValueOnce({ ...state, trackId: 'another' })
    await adapter.start(track)
    await vi.advanceTimersByTimeAsync(PROVIDER_POLL_MS)
    if (rejectPause) await expect(adapter.pause()).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(rejectPause ? PROVIDER_POLL_MS : STABLE_MS)
    expect(observer.lost).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(PROVIDER_POLL_MS)
    playback.mockResolvedValue(state)
    await vi.advanceTimersByTimeAsync(PROVIDER_POLL_MS)
    expect(observer.lost).not.toHaveBeenCalled()
    expect(observer.progress).toHaveBeenCalledTimes(2)
    expect(observer.ended).not.toHaveBeenCalled()
  },
)

test('a rejected pause during startup does not promote stale tracks to a takeover', async () => {
  const { adapter, playback, observer } = setup(true)
  const state = { deviceId: 'test-device', playing: true, trackId: TRACK_ID, progress: 2, duration: TRACK_DURATION }
  const previous = { ...state, trackId: 'previous' }
  playback.mockResolvedValueOnce(previous).mockResolvedValueOnce(previous).mockResolvedValue(state)
  await adapter.start(track)
  await expect(adapter.pause()).rejects.toThrow()
  await vi.advanceTimersByTimeAsync(PROVIDER_POLL_MS * 2)
  expect(observer.lost).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(PROVIDER_POLL_MS)
  expect(observer.resumed).toHaveBeenCalledExactlyOnceWith(TRACK_ID)
})

test('pause immediately after a skip keeps checking stale same-device playback', async () => {
  const { adapter, playback, observer } = setup()
  const state = {
    deviceId: 'test-device',
    playing: true,
    trackId: 'previous',
    progress: TRACK_PROGRESS,
    duration: TRACK_DURATION,
  }
  playback.mockResolvedValue(state)
  await adapter.start(track)
  await adapter.pause()
  const stalePolls = 9
  await vi.advanceTimersByTimeAsync(PROVIDER_POLL_MS * stalePolls)
  expect(observer.lost).not.toHaveBeenCalled()
  playback.mockResolvedValue({ ...state, trackId: TRACK_ID })
  const recoveryMs = 2500
  await vi.advanceTimersByTimeAsync(recoveryMs)
  expect(observer.resumed).toHaveBeenCalledWith(TRACK_ID)
})

test('rapid replacements coalesce stale playback reads while pause still checks promptly', async () => {
  const { adapter, playback } = setup()
  playback.mockResolvedValue({
    deviceId: 'test-device',
    playing: false,
    trackId: TRACK_ID,
    progress: 0,
    duration: TRACK_DURATION,
  })
  await adapter.start(track)
  await adapter.start(track)
  await vi.advanceTimersByTimeAsync(PROVIDER_POLL_MS)
  expect(playback).not.toHaveBeenCalled()
  await adapter.pause()
  await vi.advanceTimersByTimeAsync(PROVIDER_POLL_MS)
  expect(playback).toHaveBeenCalledTimes(1)
})
