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
