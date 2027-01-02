import { QueuePlan } from './queue-plan'
import { useViewport } from './test-viewport'
import { pick, playDisplayed } from './library.svelte'
import { startNowPlaying } from './now-playing.svelte'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { cleanup, render } from 'vitest-browser-svelte'
import { tick } from 'svelte'
import Bar from './Bar.svelte'
import type { SubsonicAPI } from 'subsonic-api'
import { session } from './api.svelte'
import { disposeHistory } from './listening-history.svelte'
import type { Track } from './music'
import {
  continueQueue,
  disposePlayback,
  collectionTrackIsCurrent,
  enqueue,
  loadRemainingQueue,
  moveQueue,
  replayQueue,
  jump,
  next,
  prev,
  setAvoidDuplicates,
  removeQueue,
  jumpRandom,
  pause,
  play,
  player,
  seek,
  setOrder,
  toggle,
} from './player.svelte'
import { PROVIDER_POLL_MS, STABLE_MS } from './provider-adapter'
import { disconnectSpotify, spotify, type SpotifyBridge, type SpotifyStatus } from './spotify.svelte'
import { spotifyTrack } from './spotify-track'

const DURATION = 120
const PROGRESS = 1
const REMOTE = spotifyTrack({
  id: 'keptSpotifyTestTrack01',
  title: 'Fixture remote track',
  artist: '',
  album: '',
  duration: DURATION,
})
const LOCAL: Track = {
  id: 'local:track:fixture',
  rawId: 'fixture',
  title: 'Fixture local track',
  source: 'local',
  cover: '',
  available: true,
}
const SIGNED_OUT: SpotifyStatus = {
  connected: false,
  deviceId: '',
  account: '',
  deviceName: '',
  clientId: '',
  error: '',
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

class TestAudio extends EventTarget {
  src = ''
  paused = true
  async play() {
    this.paused = false
  }
  pause() {
    this.paused = true
  }
  load() {}
  removeAttribute() {
    this.src = ''
  }
}

let command: ReturnType<typeof vi.fn<SpotifyBridge['command']>>
beforeEach(() => {
  if (typeof window === 'undefined') vi.stubGlobal('window', globalThis)
  if (typeof localStorage === 'undefined') {
    vi.stubGlobal('localStorage', { getItem: () => undefined, setItem: () => {} })
  }
  vi.stubGlobal('Audio', TestAudio)
  session.api = { scrobble: async () => ({ status: 'ok' }) } as unknown as SubsonicAPI
  session.base = 'http://fixture.example:4533'
  session.username = 'fixture-user'
  player.queue = []
  player.index = -1
  spotify.connected = true
  spotify.deviceId = 'fixture-device'
  command = vi.fn(async (action) => {
    if (action === 'pause' && !spotify.connected) throw new Error('The Spotify account is gone')
    return action === 'play' ? 'fixture-device' : undefined
  })
  vi.stubGlobal('musicProviders', { spotify: { command, disconnect: async () => SIGNED_OUT } })
})
afterEach(() => {
  cleanup()
  disposePlayback()
  disposeHistory()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('local Play starts after Spotify loses its account without trying to pause the lost device', async () => {
  vi.useFakeTimers()
  play([REMOTE])
  await vi.waitFor(() => expect(player.playing).toBe(true))
  spotify.connected = false
  spotify.deviceId = ''
  await vi.advanceTimersByTimeAsync(PROVIDER_POLL_MS)
  expect(player.suspended).toBe(true)

  play([LOCAL])
  await vi.waitFor(() => expect(player.playing).toBe(true))
  expect(player.song?.id).toBe(LOCAL.id)
  expect(command.mock.calls.map(([action]) => action)).toEqual(['play'])
})

test('local Play waits for the outgoing Spotify pause and survives sign-out', async () => {
  vi.useFakeTimers()
  const pauseStarted = deferred<void>()
  const pauseReply = deferred<undefined>()
  play([REMOTE])
  await vi.waitFor(() => expect(player.playing).toBe(true))
  command.mockImplementationOnce(() => {
    pauseStarted.resolve()
    return pauseReply.promise
  })

  const signingOut = disconnectSpotify()
  await pauseStarted.promise
  play([LOCAL])
  await vi.advanceTimersByTimeAsync(0)
  expect(player.pending).toBe(true)
  expect(player.playing).toBe(false)
  pauseReply.resolve(undefined)
  await signingOut
  await vi.waitFor(() => expect(player.playing).toBe(true))
  expect(player.song?.id).toBe(LOCAL.id)
  expect(player.suspended).toBe(false)
  expect(spotify.connected).toBe(false)
  expect(command.mock.calls.map(([action]) => action)).toEqual(['play', 'pause'])
  const pauseAudio = vi.spyOn(TestAudio.prototype, 'pause')
  await pause()
  expect(pauseAudio).toHaveBeenCalledOnce()
})

test('Spotify progress still follows the playing device after Settings selects another', async () => {
  vi.useFakeTimers()
  const deviceId = spotify.deviceId
  const playback = async () => ({
    deviceId,
    trackId: REMOTE.rawId,
    playing: true,
    progress: PROGRESS,
    duration: DURATION,
  })
  vi.stubGlobal('musicProviders', { spotify: { command, playback } })
  play([REMOTE])
  await vi.waitFor(() => expect(player.playing).toBe(true))

  spotify.deviceId = 'fixture-next-device'
  await vi.advanceTimersByTimeAsync(PROVIDER_POLL_MS)
  expect(player.playing).toBe(true)
  expect(player.time).toBeGreaterThan(PROGRESS)
  expect(player.time).toBeLessThan(PROGRESS + 1)
})

test('unexpected playback near the end is never paused and a matching observation recovers', async () => {
  vi.useFakeTimers()
  const state = {
    deviceId: spotify.deviceId,
    trackId: REMOTE.rawId,
    playing: true,
    progress: PROGRESS,
    duration: DURATION,
  }
  vi.stubGlobal('musicProviders', { spotify: { command, playback: async () => ({ ...state }) } })
  play([REMOTE, LOCAL])
  await vi.waitFor(() => expect(player.playing).toBe(true))
  await vi.advanceTimersByTimeAsync(PROVIDER_POLL_MS)
  state.progress = DURATION - 1
  await vi.advanceTimersByTimeAsync(STABLE_MS)
  state.trackId = 'external'
  await vi.advanceTimersByTimeAsync(PROVIDER_POLL_MS)
  expect(player.checking).toContain('Checking')
  state.trackId = 'different'
  await vi.advanceTimersByTimeAsync(PROVIDER_POLL_MS)
  state.trackId = REMOTE.rawId
  await vi.advanceTimersByTimeAsync(PROVIDER_POLL_MS)
  expect(player.checking).toBe('')
  expect(player.error).toBe('')
  expect(player.song?.id).toBe(REMOTE.id)
  expect(command.mock.calls.map(([action]) => action)).toEqual(['play'])
})

test('rejected seek restores progress and leaves playback running', async () => {
  vi.useFakeTimers()
  const state = {
    deviceId: spotify.deviceId,
    trackId: REMOTE.rawId,
    playing: true,
    progress: PROGRESS,
    duration: DURATION,
  }
  vi.stubGlobal('musicProviders', { spotify: { command, playback: async () => ({ ...state }) } })
  play([REMOTE])
  await vi.waitFor(() => expect(player.playing).toBe(true))
  await vi.advanceTimersByTimeAsync(PROVIDER_POLL_MS)
  const beforeSeek = player.time
  command.mockRejectedValueOnce(new Error('seek rejected'))
  await seek(1 / 2)
  expect(player.time).toBe(beforeSeek)
  state.progress++
  await vi.advanceTimersByTimeAsync(PROVIDER_POLL_MS)
  expect(player.time).toBe(state.progress)
  expect(player.suspended).toBe(false)
  expect(player.playing).toBe(true)
})

test('switching Spotify devices identifies a replacement pause before starting the new device', async () => {
  vi.useFakeTimers()
  play([REMOTE])
  await vi.waitFor(() => expect(player.playing).toBe(true))
  spotify.deviceId = 'fixture-next-device'
  play([REMOTE])
  await vi.advanceTimersByTimeAsync(0)
  expect(command.mock.calls.map(([action]) => action)).toEqual(['play', 'pause', 'play'])
  expect(command).toHaveBeenCalledWith('pause', 'replace')
  expect(player.playing).toBe(true)
})

test('local Play starts when Spotify moves devices before the next poll and the outgoing pause fails', async () => {
  vi.useFakeTimers()
  play([REMOTE])
  await vi.waitFor(() => expect(player.playing).toBe(true))
  command.mockRejectedValueOnce(new Error('No Spotify device is active'))
  play([LOCAL])
  await vi.advanceTimersByTimeAsync(0)
  expect(player.playing).toBe(true)
  expect(player.song?.id).toBe(LOCAL.id)
  expect(player.transportNotice).toContain('may still be playing')
  expect(command.mock.calls.map(([action]) => action)).toEqual(['play', 'pause'])
})

test('rejected pause follows the actual device and abandons recovery on local handoff', async () => {
  vi.useFakeTimers()
  const playback = vi.fn(async () => ({
    deviceId: spotify.deviceId,
    trackId: REMOTE.rawId,
    playing: true,
    progress: PROGRESS,
    duration: DURATION,
  }))
  command.mockImplementation(async (action) => {
    if (action === 'pause') throw new Error('Pause rejected')
    return spotify.deviceId
  })
  vi.stubGlobal('musicProviders', { spotify: { command, playback } })
  play([REMOTE])
  await vi.waitFor(() => expect(player.playing).toBe(true))
  await pause()
  await vi.advanceTimersByTimeAsync(PROVIDER_POLL_MS)
  expect(player.playing).toBe(true)
  expect(player.suspended).toBe(false)
  expect(player.time).toBe(PROGRESS)
  play([LOCAL])
  await vi.waitFor(() => expect(player.playing && player.song?.id === LOCAL.id).toBe(true))
  await vi.advanceTimersByTimeAsync(PROVIDER_POLL_MS)
  expect(playback).toHaveBeenCalledOnce()
})

test('a Pause superseding a local handoff still addresses the outgoing device', async () => {
  vi.useFakeTimers()
  play([REMOTE])
  await vi.waitFor(() => expect(player.playing).toBe(true))
  const pending = deferred<undefined>()
  const started = deferred<void>()
  command.mockImplementationOnce(() => {
    started.resolve()
    return pending.promise
  })
  play([LOCAL])
  await started.promise
  const paused = pause()
  pending.reject(new Error('lost response'))
  await paused
  expect(command.mock.calls.map(([action]) => action)).toEqual(['play', 'pause', 'pause'])
  expect(player.playing).toBe(false)
})

test('a delayed startup snapshot and a stop at full duration advance to the next queue entry once', async () => {
  vi.useFakeTimers()
  const state = {
    deviceId: spotify.deviceId,
    trackId: REMOTE.rawId,
    playing: true,
    progress: DURATION - 1,
    duration: DURATION,
  }
  const playback = vi
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({ ...state, progress: PROGRESS })
    .mockResolvedValueOnce(state)
    .mockResolvedValue({ ...state, progress: DURATION, playing: false })
  vi.stubGlobal('musicProviders', { spotify: { command, playback } })
  const localPlay = vi.spyOn(TestAudio.prototype, 'play')
  play([REMOTE, LOCAL])
  await vi.waitFor(() => expect(player.playing).toBe(true))
  await vi.advanceTimersByTimeAsync(PROVIDER_POLL_MS)
  expect(player.error).toBe('')
  expect(player.song?.id).toBe(REMOTE.id)
  await vi.advanceTimersByTimeAsync(STABLE_MS + PROVIDER_POLL_MS * 2)
  expect(player.song?.id).toBe(LOCAL.id)
  expect(localPlay).toHaveBeenCalledOnce()
})

test('a second seek cannot supersede pause while the first seek is outstanding', async () => {
  vi.useFakeTimers()
  play([REMOTE])
  await vi.waitFor(() => expect(player.playing).toBe(true))
  const reply = deferred<undefined>()
  const started = deferred<void>()
  command.mockImplementationOnce(() => {
    started.resolve()
    return reply.promise
  })
  const seeking = seek(1 / 2)
  await started.promise
  const paused = pause()
  await seek(0)
  reply.resolve(undefined)
  await Promise.all([paused, seeking])
  expect(command.mock.calls.map(([action]) => action)).toEqual(['play', 'seek', 'pause'])
  expect(player.playing).toBe(false)
  expect(player.pending).toBe(false)
})

test('automatic advance and pause show progress on the button without flashing a notice', async () => {
  vi.useFakeTimers()
  const state = {
    deviceId: spotify.deviceId,
    trackId: REMOTE.rawId,
    playing: true,
    progress: PROGRESS,
    duration: DURATION,
  }
  const successor = spotifyTrack({
    id: 'keptSpotifyTestTrack02',
    title: 'Second',
    artist: '',
    album: '',
    duration: DURATION,
  })
  const playback = vi
    .fn()
    .mockResolvedValueOnce(state)
    .mockResolvedValueOnce({ ...state, progress: DURATION, playing: false })
    .mockResolvedValue({ ...state, trackId: successor.rawId })
  vi.stubGlobal('musicProviders', { spotify: { ...window.musicProviders?.spotify, command, playback } })
  play([REMOTE, successor])
  await vi.waitFor(() => expect(player.playing).toBe(true))
  render(Bar, { hidden: false })
  const button = () => document.querySelector('.ctl button.primary')
  const status = () => ({
    notice: document.querySelector('.playback-status')?.textContent,
    busy: button()?.getAttribute('aria-busy'),
  })
  const startReply = deferred<string>()
  command.mockImplementationOnce(() => startReply.promise)
  await vi.advanceTimersByTimeAsync(STABLE_MS + PROVIDER_POLL_MS / 2)
  const starting = status()
  const immediate = document.querySelector('.playback-wait')?.textContent
  const ANNOUNCE_DELAY_MS = 1500
  await vi.advanceTimersByTimeAsync(ANNOUNCE_DELAY_MS)
  const delayed = document.querySelector('.playback-wait')?.textContent
  startReply.resolve(spotify.deviceId)
  await vi.advanceTimersByTimeAsync(0)
  expect(player.song?.id).toBe(successor.id)
  expect(immediate).toBe('')
  expect(delayed).toContain('Waiting for playback')
  expect(document.querySelector('.playback-wait')?.textContent).toBe('')
  expect(starting).toEqual({ notice: undefined, busy: 'true' })
  expect(status()).toEqual({ notice: undefined, busy: 'false' })
  const pauseReply = deferred<undefined>()
  command.mockImplementationOnce(() => pauseReply.promise)
  const pausing = pause()
  await tick()
  const stopping = status()
  pauseReply.resolve(undefined)
  await pausing
  await tick()
  expect(stopping).toEqual({ notice: undefined, busy: 'true' })
  expect(button()?.getAttribute('aria-label')).toBe('Play')
  expect(document.querySelector('.playback-status')).toBeFalsy()
})

test('a rejected resume immediately replaces progress with an actionable playback error', async () => {
  play([REMOTE])
  await vi.waitFor(() => expect(player.playing).toBe(true))
  await pause()
  render(Bar, { hidden: false })
  const reply = deferred<undefined>()
  command.mockImplementationOnce(() => reply.promise)
  const resuming = toggle()
  await tick()
  const busy = document.querySelector('.ctl button.primary')?.getAttribute('aria-busy')
  const notice = document.querySelector('.playback-status')?.textContent
  reply.reject(new Error('Device unavailable'))
  await resuming
  await tick()
  expect(busy).toBe('true')
  expect(notice).toBeUndefined()
  expect(document.querySelector('.playback-status[role="alert"]')?.textContent).toContain('Device unavailable')
  expect(document.querySelector('.ctl button.primary')?.getAttribute('aria-busy')).toBe('false')
  document.querySelector<HTMLButtonElement>('[aria-label="Dismiss playback message"]')!.click()
  await tick()
  expect(document.querySelector('.playback-status')).toBeFalsy()
})

test('same-device replace skips the pause round trip and a paused session follows an external resume', async () => {
  vi.useFakeTimers()
  spotify.info.replace = true
  const state = {
    deviceId: spotify.deviceId,
    trackId: REMOTE.rawId,
    playing: true,
    progress: PROGRESS,
    duration: DURATION,
  }
  vi.stubGlobal('musicProviders', { spotify: { command, playback: async () => ({ ...state }) } })
  try {
    play([REMOTE])
    await vi.waitFor(() => expect(player.playing).toBe(true))
    play([REMOTE])
    await vi.waitFor(() => expect(command).toHaveBeenCalledTimes(2))
    expect(command.mock.calls.map(([action]) => action)).toEqual(['play', 'play'])
    await pause()
    expect(player.playing).toBe(false)
    const pausedInterval = 10_000
    await vi.advanceTimersByTimeAsync(pausedInterval)
    expect(player.playing).toBe(true)
  } finally {
    spotify.info.replace = false
  }
})

function observeNowPlaying() {
  vi.useFakeTimers()
  type Bridge = NonNullable<NonNullable<Window['desktop']>['nowPlaying']>
  const update = vi.fn<Bridge['update']>()
  const stop = vi.fn()
  let send: Parameters<Bridge['listen']>[0] = () => {}
  const bridge: Bridge = {
    update,
    listen(callback) {
      send = callback
      return stop
    },
  }
  vi.stubGlobal('desktop', { nowPlaying: bridge })
  const dispose = startNowPlaying()
  const second = spotifyTrack({
    id: 'keptSpotifyTestTrack02',
    title: 'Second',
    artist: '',
    album: '',
    duration: DURATION,
  })
  const current = () => update.mock.calls.at(-1)?.[0]
  return { current, second, send, dispose, stop }
}

test('Now Playing Pause cancels a late random selection even when already paused', async () => {
  const { current, send, dispose } = observeNowPlaying()
  const lookup = deferred<Track>()
  const source = () => ({ key: 'fixture', count: 1, find: () => -1, song: () => lookup.promise })
  try {
    play([REMOTE])
    await vi.waitFor(() => expect(current()?.playing).toBe(true))
    await pause()
    jumpRandom(source)
    expect(player.randomRequesting).toBe(true)
    send(current()!.entry, 'pause', 0)
    lookup.resolve(LOCAL)
    await lookup.promise
    await tick()
    expect(player.randomRequesting).toBe(false)
    expect(player.queue).toHaveLength(1)
    expect(player.playing).toBe(false)
  } finally {
    setOrder('normal', source)
    dispose()
  }
})

test('Now Playing retries an unconfirmed provider Pause', async () => {
  const { current, send, dispose } = observeNowPlaying()
  try {
    play([REMOTE])
    await vi.waitFor(() => expect(current()?.playing).toBe(true))
    const entry = current()!.entry
    command.mockRejectedValueOnce(new Error('Unconfirmed pause'))
    send(entry, 'pause', 0)
    await vi.waitFor(() => expect(player.suspended).toBe(true))
    send(entry, 'pause', 0)
    await vi.waitFor(() => expect(player.pending).toBe(false))
    expect(command.mock.calls.map(([name]) => name)).toEqual(['play', 'pause', 'pause'])
  } finally {
    dispose()
  }
})

test('Now Playing cannot resume a failed start as if it were playing', async () => {
  const { current, send, dispose } = observeNowPlaying()
  try {
    play([REMOTE])
    await vi.waitFor(() => expect(current()?.playing).toBe(true))
    const pending = deferred<string>()
    const started = deferred<void>()
    command.mockImplementation(async (action) => {
      if (action !== 'play') return undefined
      started.resolve()
      return pending.promise
    })
    play([REMOTE])
    await started.promise
    await tick()
    const entry = current()!.entry
    send(entry, 'pause', 0)
    send(entry, 'play', 0)
    pending.reject(new Error('Start failed'))
    await vi.waitFor(() => expect(player.pending).toBe(false))
    expect(player.playing).toBe(false)
    expect(player.suspended).toBe(true)
  } finally {
    dispose()
  }
})

test('Now Playing starts a duplicate occurrence after an interrupted handoff', async () => {
  const { current, send, dispose } = observeNowPlaying()
  try {
    play([REMOTE, REMOTE])
    await vi.waitFor(() => expect(current()?.playing).toBe(true))
    const pending = deferred<undefined>()
    const started = deferred<void>()
    command.mockImplementationOnce(() => {
      started.resolve()
      return pending.promise
    })
    send(current()!.entry, 'next', 0)
    await started.promise
    await tick()
    const entry = current()!.entry
    send(entry, 'pause', 0)
    send(entry, 'play', 0)
    pending.resolve(undefined)
    await vi.waitFor(() => expect(player.pending).toBe(false))
    expect(player.index).toBe(1)
    expect(command.mock.calls.at(-1)?.[0]).toBe('play')
  } finally {
    dispose()
  }
})

test('Now Playing honors Play and Toggle during an unconfirmed Spotify pause', async () => {
  const { current, send, dispose } = observeNowPlaying()
  try {
    play([REMOTE])
    await vi.waitFor(() => expect(current()?.playing).toBe(true))
    const entry = current()!.entry
    for (const action of ['play', 'toggle'] as const) {
      const pending = deferred<undefined>()
      const started = deferred<void>()
      command.mockClear()
      command.mockImplementationOnce(() => {
        started.resolve()
        return pending.promise
      })
      send(entry, 'pause', 0)
      await started.promise
      send(entry, action, 0)
      pending.resolve(undefined)
      await vi.waitFor(() => expect(player.pending).toBe(false))
      expect(command.mock.calls.map(([name]) => name)).toEqual(['pause', 'resume'])
      expect(current()?.playing).toBe(true)
    }
  } finally {
    dispose()
  }
})

test('Now Playing follows pending and failed starts without losing transport controls', async () => {
  const { current, second, send, dispose } = observeNowPlaying()
  try {
    play([REMOTE, second, REMOTE])
    await vi.waitFor(() => expect(current()?.playing).toBe(true))
    const pending = deferred<string>()
    command.mockImplementationOnce(() => pending.promise)
    send(current()!.entry, 'next', 0)
    await vi.waitFor(() => expect(command).toHaveBeenCalledTimes(2))
    expect(current()).toMatchObject({ title: second.title, seekable: false })
    expect(player.pending).toBe(true)
    const loading = current()!.entry
    send(loading, 'pause', 0)
    pending.resolve('fixture-device')
    await vi.waitFor(() => expect(player.pending).toBe(false))
    expect(current()).toMatchObject({ entry: loading, playing: false })
    command.mockRejectedValueOnce(new Error('Cannot start this track'))
    send(loading, 'play', 0)
    await vi.waitFor(() => expect(player.suspended).toBe(true))
    expect(current()?.seekable).toBe(false)
    send(loading, 'next', 0)
    await vi.waitFor(() => expect(current()?.playing).toBe(true))
    expect(player.index).toBe(2)
  } finally {
    dispose()
  }
})

test('Now Playing routes native commands to the live Spotify occurrence and clears on disconnect', async () => {
  const { current, second, send, dispose, stop } = observeNowPlaying()
  play([REMOTE, second, REMOTE])
  await vi.waitFor(() => expect(current()?.playing).toBe(true))
  const first = current()!.entry
  expect(current()).toMatchObject({ title: REMOTE.title, duration: DURATION, playing: true })
  expect(current()?.artwork).toBeUndefined()
  send(first, 'next', 0)
  await vi.waitFor(() => expect(current()?.title).toBe(second.title))
  send(first, 'next', 0)
  expect(player.index).toBe(1)
  send(current()!.entry, 'previous', 0)
  await vi.waitFor(() => expect(current()?.title).toBe(REMOTE.title))
  expect(current()?.entry).not.toBe(first)
  const id = current()!.entry
  send(id, 'pause', 0)
  await vi.waitFor(() => expect(current()?.playing).toBe(false))
  send(id, 'play', 0)
  await vi.waitFor(() => expect(current()?.playing).toBe(true))
  expect(command.mock.calls.filter(([action]) => action === 'play').map(([, value]) => value)).toEqual([
    REMOTE.rawId,
    second.rawId,
    REMOTE.rawId,
  ])
  expect(command.mock.calls.slice(-2).map(([action]) => action)).toEqual(['pause', 'resume'])
  await disconnectSpotify()
  await tick()
  expect(current()).toBeUndefined()
  command.mockClear()
  send(id, 'next', 0)
  expect(command).not.toHaveBeenCalled()
  dispose()
  expect(stop).toHaveBeenCalledOnce()
})

test('a large Spotify playlist wall loads a bounded prefix, refills on skip and stops on replacement', async () => {
  const TRACKS = 1024
  const LISTS = 40
  const tracks = Array.from({ length: TRACKS }, (_, i) => ({
    id: String(i).padStart(22, '0'),
    title: 'Fixture',
    album: '',
    artist: '',
    duration: DURATION,
  }))
  const library = vi.fn(async () => ({ tracks }))
  vi.stubGlobal('musicProviders', { spotify: { command, library } })
  const items = Array.from({ length: LISTS }, (_, i) => ({
    source: 'spotify' as const,
    kind: 'playlist' as const,
    id: 'spotify:playlist:fixture' + i,
    rawId: 'fixture' + i,
    title: 'Fixture',
    sub: '',
    cover: '',
    available: true,
    count: TRACKS,
  }))
  await playDisplayed(items[0], items)
  await vi.waitFor(() => expect(player.playing).toBe(true))
  const prefix = player.queue.length
  expect(prefix).toBeLessThan(TRACKS)
  expect(player.fillingQueue).toBe(false)
  expect(library).toHaveBeenCalledTimes(1)
  jump(prefix - 1)
  next()
  await vi.waitFor(() => expect(player.song?.rawId).toBe(tracks[prefix].id))
  expect(player.queue.map((entry) => entry.rawId)).toEqual(tracks.slice(0, player.queue.length).map((song) => song.id))
  play([LOCAL])
  await tick()
  expect(player.queue.map((entry) => entry.id)).toEqual([LOCAL.id])
  expect(library).toHaveBeenCalledTimes(1)
})

test('the playback bar switches the next Spotify target without restarting the current song', async () => {
  const device = { name: 'Fixture speaker', type: 'Speaker', id: 'second' }
  const selectDevice = vi.fn(async () => ({
    ...SIGNED_OUT,
    connected: true,
    deviceName: device.name,
    deviceId: device.id,
  }))
  vi.stubGlobal('musicProviders', { spotify: { command, devices: async () => [device], selectDevice } })
  play([REMOTE])
  await vi.waitFor(() => expect(player.playing).toBe(true))
  await useViewport('desktop')
  render(Bar, { hidden: false })
  await tick()
  document.querySelector<HTMLButtonElement>('.spotify-target')!.click()
  const target = () => document.querySelector<HTMLButtonElement>('.spotify-outputs button[aria-pressed]')
  await vi.waitFor(() => expect(target()?.textContent).toContain(device.name))
  target()!.click()
  await vi.waitFor(() => expect(spotify.deviceId).toBe(device.id))
  expect(command).toHaveBeenCalledTimes(1)
  expect(player.song?.id).toBe(REMOTE.id)
})

test('shuffle reaches beyond the loaded prefix, preserves Previous and restores unplayed slots when switched off', async () => {
  const length = 1000
  const tracks = Array.from({ length }, (_, i) => ({ ...LOCAL, rawId: String(i), id: 'local:track:' + i }))
  const grid = () => {
    throw new Error('Shuffle must keep the original selection')
  }
  player.order = 'normal'
  await playDisplayed(tracks[0], tracks)
  await vi.waitFor(() => expect(player.fillingQueue).toBe(false))
  const first = player.song?.queueEntryId
  const removed = player.queue[1].rawId
  removeQueue(1)
  expect(player.queueTotal).toBe(length - 1)
  const random = vi.spyOn(Math, 'random').mockReturnValue(0.75)
  setOrder('shuffle', grid)
  await vi.waitFor(() => expect(player.fillingQueue).toBe(false))
  random.mockRestore()
  expect(player.queue.length).toBeLessThan(32)
  expect(player.queueTotal).toBe(length - 1)
  expect(player.queue.some((track) => Number(track.rawId) > length / 2)).toBe(true)
  expect(player.song?.queueEntryId).toBe(first)
  next()
  const second = player.song?.queueEntryId
  expect(second).not.toBe(first)
  prev()
  expect(player.song?.queueEntryId).toBe(first)
  next()
  expect(player.song?.queueEntryId).toBe(second)
  setOrder('normal', grid)
  await vi.waitFor(() => expect(player.fillingQueue).toBe(false))
  expect(player.queue.some((track) => track.rawId === removed)).toBe(false)
  expect(player.queueTotal).toBe(length - 1)
  expect(player.song?.queueEntryId).toBe(second)
})

test('shuffle collapses repeated provider identities but keeps different recordings with the same title', async () => {
  const copies = 600
  const unique = 60
  const tracks = Array.from({ length: copies }, (_, i) => ({
    ...LOCAL,
    rawId: String(i % unique),
    id: 'local:track:' + i,
  }))
  const grid = () => {
    throw new Error('Unexpected random lookup')
  }
  setOrder('shuffle', grid)
  setAvoidDuplicates(true)
  try {
    await playDisplayed(tracks[0], tracks)
    await vi.waitFor(() => expect(player.fillingQueue).toBe(false))
    expect(player.queueTotal).toBe(unique)
    const current = player.song?.queueEntryId
    setAvoidDuplicates(false)
    await vi.waitFor(() => expect(player.fillingQueue).toBe(false))
    expect(player.queueTotal).toBe(copies)
    expect(player.song?.queueEntryId).toBe(current)
    setAvoidDuplicates(true)
    await vi.waitFor(() => expect(player.fillingQueue).toBe(false))
    expect(player.queueTotal).toBe(unique)
    const seen = new Set<string>()
    for (let i = 0; i < unique; i++) {
      if (i) next()
      await vi.waitFor(() => expect(player.playing).toBe(true), { interval: 1 })
      seen.add(player.song!.rawId)
    }
    expect(seen.size).toBe(unique)
    expect(player.queue.length).toBe(unique)
  } finally {
    setAvoidDuplicates(false)
    setOrder('normal', grid)
  }
})

test('an in-memory shuffle skips duplicates without losing queue entries', async () => {
  const grid = () => {
    throw new Error('Unexpected random lookup')
  }
  const other = { ...LOCAL, rawId: 'other', id: 'local:track:other' }
  setOrder('shuffle', grid)
  setAvoidDuplicates(true)
  try {
    play([LOCAL, LOCAL, other])
    await vi.waitFor(() => expect(player.playing).toBe(true))
    next()
    expect(player.song?.id).toBe(other.id)
    next()
    expect(player.song?.id).toBe(other.id)
    expect(player.queue).toHaveLength(3)
    setAvoidDuplicates(false)
    next()
    expect(player.song?.id).toBe(LOCAL.id)
  } finally {
    setAvoidDuplicates(false)
    setOrder('normal', grid)
  }
})

test('shuffle reads the selected Spotify page and ignores a late page after replacement', async () => {
  const size = 100
  const length = 2000
  const original = spotify.info
  const page = deferred<{ tracks: { id: string; title: string; duration: number }[] }>()
  const library = vi.fn(({ offset }: { offset: number }) =>
    offset === 0
      ? Promise.resolve({
          tracks: Array.from({ length: size }, (_, i) => ({
            id: String(i).padStart(22, '0'),
            title: 'Fixture',
            duration: DURATION,
          })),
        })
      : page.promise,
  )
  vi.stubGlobal('musicProviders', { spotify: { command, library } })
  spotify.info = { ...original, cache: { playlistPageSize: size } }
  const grid = () => {
    throw new Error('Shuffle must keep the original selection')
  }
  const playlist = {
    source: 'spotify' as const,
    kind: 'playlist' as const,
    id: 'spotify:playlist:test',
    rawId: 'test',
    title: 'Fixture',
    sub: '',
    cover: '',
    available: true,
    count: length,
  }
  try {
    setOrder('shuffle', grid)
    vi.spyOn(Math, 'random').mockReturnValue(0.75)
    await playDisplayed(playlist, [playlist])
    await vi.waitFor(() => expect(library.mock.calls.length).toBeGreaterThan(1))
    expect(library.mock.calls[0][0].offset).toBe(0)
    expect(library.mock.calls[1][0].offset).toBeGreaterThan(size)
    expect(player.queueTotal).toBe(length)
    play([LOCAL])
    page.resolve({ tracks: [{ id: REMOTE.rawId, title: 'Late fixture', duration: DURATION }] })
    await tick()
    expect(player.queueTotal).toBe(1)
    expect(player.song?.source).toBe('local')
    expect(library).toHaveBeenCalledTimes(2)
  } finally {
    spotify.info = original
    setOrder('normal', grid)
  }
})

test('a parked shuffle blocks partial saves and explicit additions leave prepared successors intact', async () => {
  const size = 100
  const tracks = Array.from({ length: size }, (_, i) => ({ ...LOCAL, id: 'local:track:' + i, rawId: String(i) }))
  const grid = () => {
    throw new Error('Unexpected random lookup')
  }
  setOrder('shuffle', grid)
  try {
    await playDisplayed(tracks[0], tracks)
    await vi.waitFor(() => expect(player.fillingQueue).toBe(false))
    expect(player.incompleteQueue).toBe(true)
    const ready = player.queue.map((track) => track.queueEntryId)
    enqueue([LOCAL])
    expect(player.queue.slice(0, ready.length).map((track) => track.queueEntryId)).toEqual(ready)
    expect(player.queue.at(-1)?.id).toBe(LOCAL.id)
    expect(player.queueTotal).toBe(size + 1)
    next()
    expect(player.song?.queueEntryId).toBe(ready[1])
    setOrder('normal', grid)
    await vi.waitFor(() => expect(player.incompleteQueue).toBe(false))
    expect(player.queue).toHaveLength(size + 1)
  } finally {
    setOrder('normal', grid)
  }
})

test('a failed playlist is skipped once and an unknown count follows provider pages', async () => {
  const playlist = {
    source: 'spotify' as const,
    kind: 'playlist' as const,
    id: 'spotify:playlist:broken',
    rawId: 'broken',
    title: 'Fixture',
    sub: '',
    cover: '',
    available: true,
    count: 100,
  }
  const library = vi.fn(async ({ id }: { id: string }) => {
    if (id === 'broken') throw new Error('List removed')
    return { tracks: [{ id: REMOTE.rawId, title: 'Fixture', duration: DURATION }] }
  })
  vi.stubGlobal('musicProviders', { spotify: { command, library } })
  const last = { ...LOCAL, id: 'local:track:last', rawId: 'last' }
  await playDisplayed(LOCAL, [LOCAL, playlist, last])
  await vi.waitFor(() => expect(player.queue.at(-1)?.id).toBe(last.id))
  expect(library).toHaveBeenCalledOnce()
  expect(player.error).toContain('List removed')
  expect(player.incompleteQueue).toBe(true)
  const uncatalogued = { ...playlist, id: 'spotify:playlist:unknown', rawId: 'unknown', count: 0 }
  await playDisplayed(uncatalogued, [uncatalogued])
  await vi.waitFor(() => expect(player.song?.rawId).toBe(REMOTE.rawId))
  expect(player.incompleteQueue).toBe(false)
})

test('shuffle after a jump keeps earlier unplayed rows and resumes at the following slot', async () => {
  const length = 600
  const position = 100
  const tracks = Array.from({ length }, (_, i) => ({ ...LOCAL, rawId: String(i), id: 'local:track:' + i }))
  const grid = () => {
    throw new Error('Keep the original selection')
  }
  player.order = 'normal'
  await playDisplayed(tracks[0], tracks)
  await vi.waitFor(() => expect(player.fillingQueue).toBe(false))
  jump(position)
  const current = player.song?.queueEntryId
  setOrder('shuffle', grid)
  await vi.waitFor(() => expect(player.fillingQueue).toBe(false))
  expect(player.index).toBe(0)
  expect(player.song?.queueEntryId).toBe(current)
  expect(player.queueTotal).toBe(length)
  setOrder('normal', grid)
  await vi.waitFor(() => expect(player.fillingQueue).toBe(false))
  expect(player.queue[1].rawId).toBe(String(position + 1))
  expect(player.queueTotal).toBe(length)
})

test('temporary refill failures leave the same occurrence available for Next', async () => {
  const playlist = {
    source: 'spotify' as const,
    kind: 'playlist' as const,
    id: 'spotify:playlist:retry',
    rawId: 'retry',
    title: 'Fixture',
    sub: '',
    cover: '',
    available: true,
    count: 1,
  }
  const library = vi
    .fn()
    .mockRejectedValueOnce(new Error('Network offline'))
    .mockResolvedValue({ tracks: [{ id: REMOTE.rawId, title: 'Fixture', duration: DURATION }] })
  vi.stubGlobal('musicProviders', { spotify: { command, library } })
  player.order = 'normal'
  await playDisplayed(LOCAL, [LOCAL, playlist])
  await vi.waitFor(() => expect(player.error).toContain('Network offline'))
  expect(library).toHaveBeenCalledOnce()
  expect(player.queueTotal).toBe(2)
  next()
  await vi.waitFor(() => expect(player.song?.rawId).toBe(REMOTE.rawId))
  expect(library).toHaveBeenCalledTimes(2)
  expect(player.incompleteQueue).toBe(false)
})

test('known empty playlists do not disable full-view shuffle', async () => {
  const empty = {
    source: 'local' as const,
    kind: 'playlist' as const,
    id: 'local:playlist:empty',
    rawId: 'empty',
    title: 'Fixture',
    sub: '',
    cover: '',
    available: true,
    count: 0,
  }
  const other = { ...LOCAL, id: 'local:track:other', rawId: 'other' }
  const grid = () => {
    throw new Error('Keep the original selection')
  }
  setOrder('shuffle', grid)
  const random = vi.spyOn(Math, 'random').mockReturnValue(0)
  try {
    await playDisplayed(undefined, [LOCAL, empty, other])
    expect(player.song?.id).toBe(other.id)
    expect(player.queueTotal).toBe(2)
  } finally {
    random.mockRestore()
    setOrder('normal', grid)
  }
})

test.each(['normal', 'shuffle'] as const)(
  'a quota limit defers the remote range behind local music in %s order',
  async (order) => {
    const playlist = {
      source: 'spotify' as const,
      kind: 'playlist' as const,
      id: 'spotify:playlist:quota',
      rawId: 'quota',
      title: 'Fixture',
      sub: '',
      cover: '',
      available: true,
      count: 1,
    }
    const library = vi
      .fn()
      .mockResolvedValueOnce({ quota: true, retryAfterMs: 1000 })
      .mockResolvedValue({ tracks: [{ id: REMOTE.rawId, title: 'Fixture', duration: DURATION }] })
    vi.stubGlobal('musicProviders', { spotify: { command, library } })
    const last = { ...LOCAL, id: 'local:track:last', rawId: 'last' }
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.99)
    try {
      player.order = order
      await playDisplayed(LOCAL, [LOCAL, playlist, last])
      await vi.waitFor(() => expect(player.error).toContain('quota'))
      expect(player.queue[1].id).toBe(last.id)
      expect(player.queueTotal).toBe(3)
      expect(library).toHaveBeenCalledOnce()
      next()
      expect(player.song?.id).toBe(last.id)
      await vi.waitFor(() => expect(player.queue[2]?.rawId).toBe(REMOTE.rawId))
      expect(player.incompleteQueue).toBe(false)
    } finally {
      random.mockRestore()
    }
  },
)

test('cold Spotify pages do not mistake provider offsets for compacted detail rows', async () => {
  const size = 2
  const playlist = {
    source: 'spotify' as const,
    kind: 'playlist' as const,
    id: 'spotify:playlist:compact',
    rawId: 'compact',
    title: 'Fixture',
    sub: '',
    cover: '',
    available: true,
    count: size + 1,
  }
  const library = vi.fn(({ offset }: { offset: number }) =>
    Promise.resolve({
      tracks: [{ id: String(offset).padStart(22, '0'), title: 'Fixture', duration: DURATION }],
      next: offset ? undefined : size,
    }),
  )
  const original = spotify.info
  vi.stubGlobal('musicProviders', { spotify: { command, library } })
  spotify.info = { ...original, cache: { playlistPageSize: size } }
  try {
    player.order = 'normal'
    await playDisplayed(playlist, [playlist])
    await vi.waitFor(() => expect(player.queue.length).toBe(2))
    next()
    expect(collectionTrackIsCurrent(playlist, player.queue, 1)).toBe(true)
  } finally {
    spotify.info = original
  }
})

test('uncounted ranges expand in place and never delay a selected local track', async () => {
  const playlist = {
    source: 'spotify' as const,
    kind: 'playlist' as const,
    id: 'spotify:playlist:expand',
    rawId: 'expand',
    title: 'Fixture',
    sub: '',
    cover: '',
    available: true,
    count: 0,
  }
  const page = deferred<{ tracks: { id: string; title: string; duration: number }[] }>()
  vi.stubGlobal('musicProviders', { spotify: { command, library: () => page.promise } })
  const last = { ...LOCAL, id: 'local:track:last', rawId: 'last' }
  player.order = 'shuffle'
  const playRequest = playDisplayed(LOCAL, [LOCAL, playlist, last])
  await vi.waitFor(() => expect(player.song?.id).toBe(LOCAL.id))
  const length = 4
  const tracks = Array.from({ length }, (_, i) => ({
    id: String(i).padStart(22, '0'),
    title: 'Fixture',
    duration: DURATION,
  }))
  page.resolve({ tracks })
  await playRequest
  await vi.waitFor(() => expect(player.queueTotal).toBe(length + 2))
  const grid = () => {
    throw new Error('Keep the original selection')
  }
  setOrder('normal', grid)
  await vi.waitFor(() => expect(player.fillingQueue).toBe(false))
  expect(player.queue.map((t) => t.rawId)).toEqual([LOCAL.rawId, ...tracks.map((t) => t.id), last.rawId])
})

test('playing one Spotify playlist from Random keeps all slots eligible for Shuffle', async () => {
  const length = 1000
  const tracks = Array.from({ length }, (_, i) => ({
    id: String(i).padStart(22, '0'),
    title: 'Fixture',
    duration: DURATION,
  }))
  const playlist = {
    source: 'spotify' as const,
    kind: 'playlist' as const,
    id: 'spotify:playlist:single',
    rawId: 'single',
    title: 'Fixture',
    sub: '',
    cover: '',
    available: true,
    count: length,
  }
  vi.stubGlobal('musicProviders', { spotify: { command, library: async () => ({ tracks }) } })
  player.order = 'random'
  await pick(playlist)
  await vi.waitFor(() => expect(player.fillingQueue).toBe(false))
  expect(player.order).toBe('normal')
  expect(player.queueTotal).toBe(length)
  const grid = () => {
    throw new Error('Keep the original selection')
  }
  const random = vi.spyOn(Math, 'random').mockReturnValue(0.75)
  try {
    setOrder('shuffle', grid)
    await vi.waitFor(() => expect(player.fillingQueue).toBe(false))
    expect(player.queue.some((track) => Number(track.rawId) > length / 2)).toBe(true)
  } finally {
    random.mockRestore()
    setOrder('normal', grid)
  }
})

test('manual moves survive a shuffle cycle and a local queue can finish loading for save', async () => {
  const length = 600
  const tracks = Array.from({ length }, (_, i) => ({ ...LOCAL, rawId: String(i), id: 'local:track:' + i }))
  const grid = () => {
    throw new Error('Keep the original selection')
  }
  player.order = 'normal'
  await playDisplayed(tracks[0], tracks)
  await vi.waitFor(() => expect(player.canLoadRemaining).toBe(true))
  moveQueue(2, 1)
  setOrder('shuffle', grid)
  await vi.waitFor(() => expect(player.canLoadRemaining).toBe(true))
  setOrder('normal', grid)
  await vi.waitFor(() => expect(player.canLoadRemaining).toBe(true))
  expect(player.queue[1].id).toBe(tracks[2].id)
  loadRemainingQueue()
  await vi.waitFor(() => expect(player.incompleteQueue).toBe(false))
  expect(player.queue).toHaveLength(length)
  expect(player.song?.id).toBe(tracks[0].id)
  replayQueue([LOCAL], 0, 'normal', [], true)
  expect(player.partialQueue).toBe(true)
  expect(player.incompleteQueue).toBe(true)
})

test('a stale playlist count grows when the final provider page advertises more songs', async () => {
  const size = 2
  const playlist = {
    source: 'spotify' as const,
    kind: 'playlist' as const,
    id: 'spotify:playlist:growing',
    rawId: 'growing',
    title: 'Fixture',
    sub: '',
    cover: '',
    available: true,
    count: size,
  }
  const tracks = Array.from({ length: size + 1 }, (_, i) => ({
    id: String(i).padStart(22, '0'),
    title: 'Fixture',
    duration: DURATION,
  }))
  const library = vi.fn(({ offset }: { offset: number }) =>
    Promise.resolve({ tracks: tracks.slice(offset, offset + size), next: offset ? undefined : size }),
  )
  const original = spotify.info
  vi.stubGlobal('musicProviders', { spotify: { command, library } })
  spotify.info = { ...original, cache: { playlistPageSize: size } }
  try {
    player.order = 'normal'
    await pick(playlist)
    await vi.waitFor(() => expect(player.queue.length).toBe(tracks.length))
    expect(player.queue.map((t) => t.rawId)).toEqual(tracks.map((t) => t.id))
  } finally {
    spotify.info = original
  }
})

test('draining a shuffled selection reads each remaining collection at most once', async () => {
  const length = 20
  const tracks = Array.from({ length }, (_, i) => ({
    id: String(i).padStart(22, '0'),
    title: 'Fixture',
    duration: DURATION,
  }))
  const library = vi.fn(async () => ({ tracks }))
  vi.stubGlobal('musicProviders', { spotify: { command, library } })
  const items = Array.from({ length }, (_, i) => ({
    source: 'spotify' as const,
    kind: 'playlist' as const,
    id: 'spotify:playlist:drain' + i,
    rawId: 'drain' + i,
    title: 'Fixture',
    sub: '',
    cover: '',
    available: true,
    count: length,
  }))
  player.order = 'shuffle'
  player.avoidDuplicates = false
  await playDisplayed(items[0], items)
  await vi.waitFor(() => expect(player.canLoadRemaining).toBe(true))
  library.mockClear()
  loadRemainingQueue()
  await vi.waitFor(() => expect(player.incompleteQueue).toBe(false))
  expect(player.queue).toHaveLength(length * length)
  expect(library.mock.calls.length).toBeLessThanOrEqual(length)
})

test('moving shuffled rows preserves the original successor and restores additions in album order', async () => {
  const length = 600
  const tracks = Array.from({ length }, (_, i) => ({ ...LOCAL, rawId: String(i), id: 'local:track:' + i }))
  const added = tracks.slice(0, 5).map((t) => ({ ...t, id: t.id + 'extra', rawId: t.rawId + 'extra' }))
  const grid = () => {
    throw new Error('Keep the original selection')
  }
  player.order = 'normal'
  await playDisplayed(tracks[0], tracks)
  await vi.waitFor(() => expect(player.canLoadRemaining).toBe(true))
  enqueue(added)
  setOrder('shuffle', grid)
  await vi.waitFor(() => expect(player.canLoadRemaining).toBe(true))
  moveQueue(1, 0)
  setOrder('normal', grid)
  await vi.waitFor(() => expect(player.canLoadRemaining).toBe(true))
  loadRemainingQueue()
  await vi.waitFor(() => expect(player.incompleteQueue).toBe(false))
  expect(player.queue[1].id).toBe(tracks[1].id)
  expect(player.queue.slice(-added.length).map((t) => t.id)).toEqual(added.map((t) => t.id))
})

test('moving an addition across the prepared boundary keeps both neighbours after shuffle', async () => {
  const length = 600
  const tracks = Array.from({ length }, (_, i) => ({ ...LOCAL, rawId: String(i), id: 'local:track:' + i }))
  const grid = () => {
    throw new Error('Keep the original selection')
  }
  player.order = 'normal'
  await playDisplayed(tracks[0], tracks)
  await vi.waitFor(() => expect(player.canLoadRemaining).toBe(true))
  const boundary = player.queue.length
  enqueue([LOCAL])
  moveQueue(boundary, boundary - 1)
  setOrder('shuffle', grid)
  await vi.waitFor(() => expect(player.canLoadRemaining).toBe(true))
  setOrder('normal', grid)
  await vi.waitFor(() => expect(player.canLoadRemaining).toBe(true))
  loadRemainingQueue()
  await vi.waitFor(() => expect(player.incompleteQueue).toBe(false))
  const expected = tracks.map((t) => t.id)
  expected.splice(boundary - 1, 0, LOCAL.id)
  expect(player.queue.map((t) => t.id)).toEqual(expected)
})

test.each([true, false])(
  'a move after jump and Previous stays on the intended side of its neighbour, up=%s',
  async (up) => {
    const length = 100
    const tracks = Array.from({ length }, (_, i) => ({ ...LOCAL, rawId: String(i), id: 'local:track:' + i }))
    player.order = 'shuffle'
    await playDisplayed(tracks[0], tracks)
    await vi.waitFor(() => expect(player.canLoadRemaining).toBe(true))
    const position = 3
    const target = player.queue[position].id
    const other = player.queue[position - 1].id
    jump(position)
    prev()
    if (up) moveQueue(position, position - 1)
    else moveQueue(position - 1, position)
    const played = []
    for (let i = 0; i < position; i++) {
      next()
      played.push(player.song?.id)
    }
    expect(played).toContain(target)
    expect(played).toContain(other)
    expect(played.indexOf(target)).toBeLessThan(played.indexOf(other))
  },
)

test('editing a wrapped normal queue preserves the unread suffix across repeated shuffle cycles', async () => {
  const length = 800
  const position = 100
  const tracks = Array.from({ length }, (_, i) => ({ ...LOCAL, rawId: String(i), id: 'local:track:' + i }))
  const grid = () => {
    throw new Error('Keep the original selection')
  }
  player.order = 'normal'
  await playDisplayed(tracks[0], tracks)
  await vi.waitFor(() => expect(player.canLoadRemaining).toBe(true))
  jump(position)
  const cycle = async () => {
    setOrder('shuffle', grid)
    await vi.waitFor(() => expect(player.canLoadRemaining).toBe(true))
    setOrder('normal', grid)
    await vi.waitFor(() => expect(player.canLoadRemaining).toBe(true))
  }
  await cycle()
  moveQueue(2, 1)
  await cycle()
  moveQueue(1, 2)
  await cycle()
  loadRemainingQueue()
  await vi.waitFor(() => expect(player.incompleteQueue).toBe(false))
  const expected = [...tracks.slice(position), ...tracks.slice(0, position)]
  expect(player.queue.map((t) => t.id)).toEqual(expected.map((t) => t.id))
})

test('two skips at the loading boundary let the next queue batch run', async () => {
  const length = 600
  const tracks = Array.from({ length }, (_, i) => ({ ...LOCAL, rawId: String(i), id: 'local:track:' + i }))
  player.order = 'normal'
  await playDisplayed(tracks[0], tracks)
  await vi.waitFor(() => expect(player.canLoadRemaining).toBe(true))
  const boundary = player.queue.length
  loadRemainingQueue()
  jump(boundary - 1)
  next()
  const MAX_TURNS = 50
  for (let turn = 0; turn < MAX_TURNS && player.index !== boundary; turn++) await Promise.resolve()
  expect(player.index).toBe(boundary)
  next()
  await vi.waitFor(() => expect(player.index).toBe(boundary + 1))
  expect(player.song?.id).toBe(tracks[boundary + 1].id)
})

test.each([true, false])(
  'undoing an addition releases the original shuffle occurrence, drained=%s',
  async (drained) => {
    const length = 100
    const tracks = Array.from({ length }, (_, i) => ({ ...LOCAL, rawId: String(i), id: 'local:track:' + i }))
    player.order = 'shuffle'
    player.avoidDuplicates = true
    await playDisplayed(tracks[0], tracks)
    await vi.waitFor(() => expect(player.canLoadRemaining).toBe(true))
    const original = tracks.find((t) => !player.queue.some((row) => row.id === t.id))!
    const prepared = player.queue.map((t) => t.queueEntryId)
    enqueue([original])
    const added = player.queue.at(-1)?.queueEntryId
    if (drained) {
      loadRemainingQueue()
      await vi.waitFor(() => expect(player.incompleteQueue).toBe(false))
    }
    removeQueue(player.queue.findIndex((t) => t.queueEntryId === added))
    loadRemainingQueue()
    await vi.waitFor(() => expect(player.incompleteQueue).toBe(false))
    expect(player.queue.slice(0, prepared.length).map((t) => t.queueEntryId)).toEqual(prepared)
    expect(player.queue.filter((t) => t.id === original.id)).toHaveLength(1)
    expect(player.queue.some((t) => t.queueEntryId === added)).toBe(false)
    expect(player.queue).toHaveLength(length)
  },
)

test('undoing an unrelated addition leaves suppressed copies out of a complete shuffle', async () => {
  const length = 100
  const tracks = Array.from({ length }, (_, i) => ({ ...LOCAL, rawId: String(i), id: 'local:track:' + i }))
  player.order = 'shuffle'
  player.avoidDuplicates = true
  await playDisplayed(tracks[0], [...tracks, ...tracks])
  await vi.waitFor(() => expect(player.canLoadRemaining).toBe(true))
  loadRemainingQueue()
  await vi.waitFor(() => expect(player.incompleteQueue).toBe(false))
  removeQueue(1)
  const before = player.queue.map((t) => t.queueEntryId)
  enqueue([LOCAL])
  removeQueue(player.queue.length - 1)
  expect(player.incompleteQueue).toBe(false)
  expect(player.queue.map((t) => t.queueEntryId)).toEqual(before)
})

test('undoing a moved addition after shuffle restores the original occurrence', async () => {
  const length = 600
  const tracks = Array.from({ length }, (_, i) => ({ ...LOCAL, rawId: String(i), id: 'local:track:' + i }))
  player.order = 'normal'
  player.avoidDuplicates = true
  await playDisplayed(tracks[0], tracks)
  await vi.waitFor(() => expect(player.canLoadRemaining).toBe(true))
  const original = tracks[length - 1]
  enqueue([original])
  const position = player.queue.length - 1
  const added = player.queue[position].queueEntryId
  moveQueue(position, position - 1)
  setOrder('shuffle', () => {
    throw new Error('Keep the original selection')
  })
  loadRemainingQueue()
  await vi.waitFor(() => expect(player.incompleteQueue).toBe(false))
  const index = player.queue.findIndex((t) => t.queueEntryId === added)
  expect(index).toBeGreaterThan(0)
  removeQueue(index)
  expect(player.queue.filter((t) => t.id === original.id)).toHaveLength(1)
  expect(player.queue.some((t) => t.queueEntryId === added)).toBe(false)
  expect(player.queue).toHaveLength(length)
  expect(player.incompleteQueue).toBe(false)
})

test.each([true, false])(
  'reshuffle preserves both explicit additions until removed, original=%s',
  async (hasOriginal) => {
    const length = 600
    const tracks = Array.from({ length }, (_, i) => ({ ...LOCAL, rawId: String(i), id: 'local:track:' + i }))
    player.order = 'normal'
    player.avoidDuplicates = true
    await playDisplayed(tracks[0], tracks)
    await vi.waitFor(() => expect(player.canLoadRemaining).toBe(true))
    const song = hasOriginal ? tracks[length - 1] : LOCAL
    enqueue([song, song])
    const [first, second] = player.queue.slice(-2).map((t) => t.queueEntryId)
    setOrder('shuffle', () => {
      throw new Error('Keep the original selection')
    })
    loadRemainingQueue()
    await vi.waitFor(() => expect(player.incompleteQueue).toBe(false))
    const remove = (id?: string) => {
      const index = player.queue.findIndex((t) => t.queueEntryId === id)
      expect(index).toBeGreaterThan(0)
      removeQueue(index)
    }
    remove(first)
    expect(player.queue.filter((t) => t.id === song.id).map((t) => t.queueEntryId)).toEqual([second])
    remove(second)
    expect(player.queue.filter((t) => t.id === song.id)).toHaveLength(hasOriginal ? 1 : 0)
    expect(player.queue).toHaveLength(length)
    expect(player.incompleteQueue).toBe(false)
  },
)

test('a growing collection keeps unread tracks after its previous last song played in shuffle', async () => {
  const length = 3
  let count = length
  const plan = new QueuePlan([
    { count, resolvedCount: () => count, read: async (position) => ({ ...LOCAL, rawId: String(position) }) },
  ])
  const random = vi.spyOn(Math, 'random').mockReturnValueOnce(0).mockReturnValueOnce(0.75)
  try {
    plan.reset(true, false, [], [])
  } finally {
    random.mockRestore()
  }
  let id = 0
  const take = () =>
    plan.take(
      () => true,
      () => String(++id),
    )
  const last = await take()
  expect(last?.rawId).toBe(String(length - 1))
  plan.reset(false, false, [last!], [])
  count++
  const remaining = []
  while (plan.remaining) remaining.push((await take())?.rawId)
  expect(remaining).toEqual(['0', '1', String(length)])
  expect(plan.warning).toBe('')
})

test('loading all songs publishes the remaining pages together', async () => {
  const length = 1200
  const tracks = Array.from({ length }, (_, i) => ({ ...LOCAL, rawId: String(i), id: 'local:track:' + i }))
  player.order = 'normal'
  await playDisplayed(tracks[0], tracks)
  await vi.waitFor(() => expect(player.canLoadRemaining).toBe(true))
  const initial = player.queue.length
  const sizes: number[] = []
  const stop = $effect.root(() => {
    $effect(() => {
      sizes.push(player.queue.length)
    })
  })
  try {
    await tick()
    loadRemainingQueue()
    await vi.waitFor(() => expect(player.incompleteQueue).toBe(false))
    expect(sizes).toEqual([initial, length])
  } finally {
    stop()
  }
})

test('load all makes staged local tracks available before a stalled read finishes', async () => {
  player.order = 'normal'
  const version = play([LOCAL, LOCAL])
  await vi.waitFor(() => expect(player.playing).toBe(true))
  const stalled = deferred<void>()
  const staged = deferred<void>()
  const successor = { ...LOCAL, id: 'local:track:staged', rawId: 'staged' }
  async function* pages() {
    yield [successor]
    staged.resolve()
    await stalled.promise
  }
  const done = continueQueue(pages(), version)
  loadRemainingQueue()
  try {
    await staged.promise
    jump(1)
    await vi.waitFor(() => expect(player.queue[2]?.id).toBe(successor.id))
    expect(player.index).toBe(1)
  } finally {
    stalled.resolve()
    await done
  }
})

test('a deferred duplicate does not hide a playable successor during load all', async () => {
  const previous = player.avoidDuplicates
  player.order = 'shuffle'
  player.avoidDuplicates = true
  const version = play([LOCAL, LOCAL])
  await vi.waitFor(() => expect(player.playing).toBe(true))
  const stalled = deferred<void>()
  const successor = { ...LOCAL, id: 'local:track:unique', rawId: 'unique', title: 'Fixture successor' }
  async function* pages() {
    yield [successor]
    await stalled.promise
  }
  const done = continueQueue(pages(), version)
  loadRemainingQueue()
  try {
    await vi.waitFor(() => expect(player.queue[2]?.id).toBe(successor.id))
    next()
    await vi.waitFor(() => expect(player.song?.id).toBe(successor.id))
  } finally {
    stalled.resolve()
    await done
    player.avoidDuplicates = previous
    player.order = 'normal'
  }
})
