import { tick } from 'svelte'
import { expect, it, vi } from 'vitest'
import { session } from './api.svelte'
import { startControlClient } from './control-client.svelte'
import { startNowPlaying } from './now-playing.svelte'
import { startNativePlayer } from './native-player'
import { player, remote, setVolume, toggle, setAvoidDuplicates } from './player.svelte'

it('attaches to the native queue, sends commands in order and ignores a retired session', async () => {
  const calls: string[] = []
  const initial = {
    volume: 1,
    revision: 1,
    playing: true,
    index: 1,
    time: 2,
    error: '',
    queue: ['first', 'second'].map((entryId) => ({ entryId, id: 'song', title: 'Tone', duration: 2 })),
  }
  let release: ((response: Response) => void) | undefined
  vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
    const { name } = JSON.parse(String(init.body))
    calls.push(name)
    if (name === 'toggle')
      return new Promise<Response>((resolve) => {
        release = resolve
      })
    return Response.json(initial)
  })
  session.api = {} as never
  session.nativeAudio = true
  session.authQs = 'u=admin'
  const stop = startControlClient()
  try {
    await tick()
    await vi.waitFor(() => expect(player.song?.queueEntryId).toBe('second'))
    expect(player.playing).toBe(true)
    toggle()
    await vi.waitFor(() => expect(release).toBeDefined())
    expect(calls).toContain('toggle')
    session.nativeAudio = false
    await tick()
    expect(remote.send).toBeUndefined()
    release?.(Response.json(initial))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(player.queue).toEqual([])
    expect(player.playing).toBe(false)
  } finally {
    stop()
    session.nativeAudio = false
    session.authQs = ''
    vi.unstubAllGlobals()
  }
})

it('keeps Now Playing attached when the Rust queue replaces browser playback', async () => {
  type Bridge = NonNullable<NonNullable<Window['desktop']>['nowPlaying']>
  const update = vi.fn<Bridge['update']>()
  let send: Parameters<Bridge['listen']>[0] = () => {}
  const bridge: Bridge = {
    update,
    listen(callback) {
      send = callback
      return () => (send = () => {})
    },
  }
  const commands: unknown[] = []
  vi.stubGlobal('desktop', { rustEngine: true, nowPlaying: bridge })
  vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
    const command = JSON.parse(String(init.body))
    commands.push(command)
    return Response.json({
      index: 1,
      time: 0,
      volume: 1,
      playing: command.name !== 'pause',
      queue: ['a', 'b'].map((entryId) => ({ entryId, id: 'song', title: 'Tone', duration: 2 })),
    })
  })
  session.api = {} as never
  session.nativeAudio = true
  session.authQs = 'u=admin'
  const stop = startControlClient()
  const dispose = startNowPlaying()
  try {
    await vi.waitFor(() => expect(update).toHaveBeenCalledWith(expect.objectContaining({ playing: true })))
    const entry = update.mock.calls.at(-1)![0]!.entry
    send(entry, 'seek', 1)
    await vi.waitFor(() =>
      expect(commands).toContainEqual(expect.objectContaining({ name: 'seek', entryId: 'b', value: 0.5 })),
    )
    send(entry, 'pause', 0)
    await vi.waitFor(() => expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ playing: false })))
    const sent = commands.length
    for (const action of ['play', 'play', 'pause', 'play'] as const) send(entry, action, 0)
    await vi.waitFor(() =>
      expect(commands.slice(sent)).toEqual(
        ['play-current', 'play-current', 'pause', 'play-current'].map((name) => expect.objectContaining({ name })),
      ),
    )
    send(entry, 'pause', 0)
    await vi.waitFor(() => expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ playing: false })))
    player.queue[1].title = 'Revised tone'
    await tick()
    expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ entry, title: 'Revised tone', playing: false }))
    session.nativeAudio = false
    await tick()
    expect(update).toHaveBeenLastCalledWith()
    expect(remote.setPlaying).toBeUndefined()
  } finally {
    dispose()
    stop()
    session.nativeAudio = false
    session.authQs = ''
    vi.unstubAllGlobals()
  }
})

it('collapses queued slider changes while preserving transport order', async () => {
  const calls: string[] = []
  const initial = { volume: 1, revision: 1, playing: false, index: -1, time: 0, error: '', queue: [] }
  let release: ((response: Response) => void) | undefined
  vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
    const { name, value } = JSON.parse(String(init.body))
    calls.push(name === 'volume' ? String(value) : name)
    if (name === 'state')
      return new Promise<Response>((resolve) => {
        release = resolve
      })
    return Response.json({ ...initial, volume: value ?? initial.volume })
  })
  const original = player.volume
  const stop = startNativePlayer('u=admin')
  try {
    await vi.waitFor(() => expect(release).toBeDefined())
    setVolume(1)
    setVolume(2)
    remote.send?.({ type: 'command', name: 'next' })
    setVolume(2)
    setVolume(1)
    expect(player.volume).toBe(1)
    release?.(Response.json(initial))
    await vi.waitFor(() => expect(calls).toEqual(['state', '2', 'next', '1']))
    expect(player.volume).toBe(1)
  } finally {
    stop()
    player.volume = original
    vi.unstubAllGlobals()
  }
})

it('keeps the session on overload but returns to login when the engine rejects credentials', async () => {
  const OVERLOADED = 503
  const UNAUTHORIZED = 401
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({}, { status: OVERLOADED }))
    .mockResolvedValueOnce(Response.json({}, { status: UNAUTHORIZED }))
  vi.stubGlobal('fetch', request)
  session.api = {} as never
  session.nativeAudio = true
  session.authQs = 'u=admin'
  const stop = startControlClient()
  try {
    await vi.waitFor(() => expect(player.error).toContain('Reconnecting'))
    expect(session.api).toBeTruthy()
    toggle()
    await vi.waitFor(() => expect(session.api).toBeFalsy())
    expect(session.error).toContain('Sign in')
    expect(remote.send).toBeUndefined()
    expect(request).toHaveBeenCalledTimes(2)
  } finally {
    stop()
    session.nativeAudio = false
    session.authQs = ''
    session.error = ''
    vi.unstubAllGlobals()
  }
})

it('ignores a rejected request for credentials that have already changed', async () => {
  const UNAUTHORIZED = 401
  let release: ((response: Response) => void) | undefined
  vi.stubGlobal(
    'fetch',
    () =>
      new Promise<Response>((resolve) => {
        release = resolve
      }),
  )
  const api = {} as never
  session.api = api
  session.nativeAudio = true
  session.authQs = 'u=old'
  const stop = startNativePlayer(session.authQs)
  try {
    await vi.waitFor(() => expect(release).toBeDefined())
    session.authQs = 'u=new'
    release?.(Response.json({}, { status: UNAUTHORIZED }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(session.api).toBeTruthy()
    expect(session.nativeAudio).toBe(true)
  } finally {
    stop()
    session.nativeAudio = false
    session.authQs = ''
    vi.unstubAllGlobals()
  }
})

it('routes desktop native commands to the bundled server and stops polling on teardown', async () => {
  const base = 'http://127.0.0.1:12345'
  const request = vi.fn(async () => Response.json({ playing: false, queue: [], index: -1, time: 0, volume: 1 }))
  vi.stubGlobal('desktop', { rustEngine: true })
  vi.stubGlobal('fetch', request)
  session.base = base
  session.api = {} as never
  session.nativeAudio = true
  session.authQs = 'u=admin'
  const stop = startControlClient()
  try {
    await tick()
    await vi.waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        base + '/player?u=admin',
        expect.objectContaining({ method: 'POST', redirect: 'error' }),
      ),
    )
  } finally {
    stop()
    session.base = ''
    session.nativeAudio = false
    session.authQs = ''
    vi.unstubAllGlobals()
  }
  expect(remote.send).toBeUndefined()
})

it('keeps the native queue order and passes the requested mode and playback scope', async () => {
  const commands: unknown[] = []
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const command = JSON.parse(String(init.body))
    commands.push(command)
    return Response.json({
      playing: false,
      revision: 1,
      queue: [],
      index: -1,
      time: 0,
      volume: 1,
      error: '',
      order: command.order ?? 'normal',
      avoidDuplicates: command.avoidDuplicates,
    })
  })
  const original = player.volume
  const stop = startNativePlayer('fixture')
  try {
    remote.send?.({ type: 'command', name: 'order', order: 'shuffle', collections: [] })
    await vi.waitFor(() => expect(player.order).toBe('shuffle'))
    expect(commands).toContainEqual(expect.objectContaining({ name: 'order', order: 'shuffle' }))
    setAvoidDuplicates(true)
    await vi.waitFor(() => expect(player.avoidDuplicates).toBe(true))
    expect(commands).toContainEqual(expect.objectContaining({ name: 'order', order: 'shuffle', avoidDuplicates: true }))
    remote.send?.({
      type: 'command',
      name: 'random',
      collections: [
        {
          source: 'local',
          id: 'local:track:one',
          rawId: 'one',
          title: 'Tone',
          artist: 'Fixture',
          cover: '',
          duration: 1,
          available: true,
        },
      ],
    })
    await vi.waitFor(() => expect(commands).toContainEqual(expect.objectContaining({ name: 'random', ids: ['one'] })))
  } finally {
    stop()
    player.order = 'normal'
    player.volume = original
    vi.unstubAllGlobals()
  }
})
