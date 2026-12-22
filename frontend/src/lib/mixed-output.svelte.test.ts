import { expect, it, vi } from 'vitest'
import { session } from './api.svelte'
import { mixedOutput } from './mixed-output'
import type { Track } from './music'
import { playbackResolver } from './playback-ref'
import { disposePlayback, moveQueue, pause, play, player } from './player.svelte'

const local: Track = {
  source: 'local',
  rawId: 'tone',
  id: 'local:track:tone',
  title: 'Tone',
  cover: '',
  available: true,
  duration: 2,
  catalogRef: { kind: 'asset', id: 'tone' },
}
const plugin: Track = {
  ...local,
  source: 'spotify',
  rawId: 'fixture',
  id: 'spotify:track:fixture',
  catalogRef: { kind: 'spotify', id: 'fixture' },
}

it('preloads only local occurrences and adopts a gapless transition without restarting', async () => {
  const commands: { name: string; entries?: string[][] }[] = []
  let current = ''
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const command = JSON.parse(String(init.body))
    commands.push(command)
    if (command.name === 'run') current = command.entries[0][1]
    return Response.json({ playing: command.name !== 'pause', entryId: current, time: 1 })
  })
  const original = session.api
  session.api = {} as never
  session.mixedAudio = true
  playbackResolver.register({ kind: 'asset', id: 'tone' }, { kind: 'native-asset', assetId: 'tone' })
  try {
    play([local, local, plugin, local])
    await vi.waitFor(() => expect(player.playing).toBe(true))
    const [first, second] = player.queue.map((t) => t.queueEntryId)
    expect(first).not.toBe(second)
    expect(commands[0].entries).toEqual([
      ['tone', first],
      ['tone', second],
    ])
    moveQueue(2, 1)
    await vi.waitFor(() => expect(commands.some((c) => c.name === 'follow' && c.entries?.length === 1)).toBe(true))
    moveQueue(1, 2)
    await vi.waitFor(() => expect(commands.some((c) => c.name === 'follow' && c.entries?.length === 2)).toBe(true))
    current = second!
    await vi.waitFor(() => expect(player.index).toBe(1))
    expect(player.song?.queueEntryId).toBe(second)
    expect(commands.filter((c) => c.name === 'run')).toHaveLength(1)
    await pause()
    expect(player.playing).toBe(false)
  } finally {
    disposePlayback()
    session.mixedAudio = false
    session.api = original
    player.queue = []
    player.index = -1
    playbackResolver.forget({ kind: 'asset', id: 'tone' })
    vi.unstubAllGlobals()
  }
})

it('retires an in-flight local position before yielding playback to a plugin', async () => {
  let release: (response: Response) => void = () => {}
  const pending = new Promise<Response>((resolve) => {
    release = resolve
  })
  const publish = vi.fn()
  const failed = vi.fn()
  const calls: string[] = []
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const { name } = JSON.parse(String(init.body))
    calls.push(name)
    return name === 'state' ? pending : Response.json({ playing: name === 'run' })
  })
  const output = mixedOutput('/player', publish, failed)
  try {
    await output.start([['tone', 'entry']], 0)
    await vi.waitFor(() => expect(calls).toContain('state'))
    const paused = output.pause()
    release(Response.json({ ended: true, entryId: 'entry' }))
    await paused
    expect(calls).toEqual(['run', 'state', 'pause'])
    expect(publish).not.toHaveBeenCalled()
    expect(failed).not.toHaveBeenCalled()
  } finally {
    output.stop()
    vi.unstubAllGlobals()
  }
})

it('streams local progress, retires pre-seek samples and falls back when WebKit stops receiving events', async () => {
  const sources: Source[] = []
  class Source {
    close = vi.fn()
    onmessage?: (event: MessageEvent) => void
    constructor(readonly url: string) {
      sources.push(this)
    }
    emit(time: number) {
      this.onmessage?.(new MessageEvent('message', { data: JSON.stringify({ entryId: 'entry', time, playing: true }) }))
    }
  }
  const commands: string[] = []
  const publish = vi.fn()
  const failed = vi.fn()
  vi.useFakeTimers()
  vi.stubGlobal('keptLite', { spotify: true })
  vi.stubGlobal('EventSource', Source)
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    commands.push(JSON.parse(String(init.body)).name)
    return Response.json({ playing: true, entryId: 'entry', time: 1 })
  })
  const output = mixedOutput('/player?auth', publish, failed)
  try {
    await output.start([['tone', 'entry']], 0)
    expect(sources[0].url).toBe('/player/positions?auth')
    sources[0].emit(1)
    expect(publish).toHaveBeenCalledOnce()
    await Promise.all([output.seek('entry', 0.1), output.seek('entry', 0.5)])
    expect(sources).toHaveLength(2)
    expect(sources[0].close).toHaveBeenCalledOnce()
    sources[0].emit(2)
    expect(publish).toHaveBeenCalledOnce()
    sources[1].emit(3)
    expect(publish).toHaveBeenCalledTimes(2)
    expect(commands).toEqual(['run', 'seek', 'seek'])
    const STALL_MS = 1000
    await vi.advanceTimersByTimeAsync(STALL_MS)
    expect(sources[1].close).toHaveBeenCalledOnce()
    expect(commands).toContain('state')
    await output.resume()
    await output.pause()
    expect(sources[2].close).toHaveBeenCalledOnce()
    publish.mockClear()
    sources[2].emit(4)
    await vi.advanceTimersByTimeAsync(STALL_MS)
    expect(commands.at(-1)).toBe('pause')
    expect(publish).not.toHaveBeenCalled()
    expect(failed).not.toHaveBeenCalled()
  } finally {
    output.stop()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})
