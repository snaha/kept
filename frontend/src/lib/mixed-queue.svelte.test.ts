import { tick } from 'svelte'
import { afterEach, expect, it, vi } from 'vitest'
import { disposeHistory, listeningHistory, loadHistory, recordHistory } from './listening-history.svelte'
import { session } from './api.svelte'
import { watchMixedQueue } from './mixed-queue.svelte'
import { player, queuePermutation, restorePausedQueue } from './player.svelte'
import { spotifyTrack } from './spotify-track'
import { localTrack } from './local-catalog'

const originalApi = session.api
const key = 'music.mixed.v1:fixture'
const url = 'http://127.0.0.1:7777'
let stop: (() => void) | undefined
function open(library = 'fixture', base = url) {
  vi.stubGlobal('keptLite', { library, spotify: true, url: base })
  session.base = base
  session.authQs = 't=secret'
  session.api = {} as never
  session.mixedAudio = true
  stop = watchMixedQueue()
}
function close() {
  stop?.()
  player.queue = []
  player.index = -1
  player.order = 'normal'
  player.suspended = false
  session.api = originalApi
  session.mixedAudio = false
  session.authQs = ''
  session.base = ''
  vi.unstubAllGlobals()
}
afterEach(() => {
  close()
  for (const prefix of [key, 'music.mixed.v1:other']) {
    localStorage.removeItem(prefix)
    localStorage.removeItem(prefix + '.cursor')
  }
})

it('restores a paused duplicate occurrence and shuffle across ports without saving signed covers', async () => {
  open()
  await tick()
  const local = localTrack({ id: 'song', title: 'Tone', coverArt: 'cover', isDir: false })
  const remote = spotifyTrack({ id: 'fixture', title: 'Remote', artist: '', album: '', duration: 120 })
  const permutation = [0, 2, 1]
  restorePausedQueue({ id: 'context', queue: [local, remote, local], order: 'shuffle', permutation }, 0)
  await tick()
  const stored = localStorage.getItem(key)
  expect(stored).not.toContain('secret')
  player.index = 2
  await tick()
  expect(localStorage.getItem(key)).toBe(stored)
  close()
  open('other')
  await tick()
  expect(player.queue).toHaveLength(0)
  close()
  open('fixture', 'http://127.0.0.1:8888')
  session.authQs = 't=fresh'
  await tick()
  expect(player.index).toBe(2)
  expect(player.queue[1].source).toBe('spotify')
  expect(player.queue[0].queueEntryId).not.toBe(player.song?.queueEntryId)
  expect(player.song?.cover).toContain('fresh')
  expect(queuePermutation()).toEqual(permutation)
  expect(player.playing).toBe(false)
  expect(player.pending).toBe(false)
  player.queue = []
  player.index = -1
  await tick()
  close()
  open()
  await tick()
  expect(player.queue).toHaveLength(0)
})

it('ignores malformed data and leaves the standalone queue alone', async () => {
  localStorage.setItem(key, '{"queue":[false]}')
  open()
  session.mixedAudio = false
  await tick()
  expect(localStorage.getItem(key)).toBe('{"queue":[false]}')
  session.mixedAudio = true
  await tick()
  expect(player.queue).toEqual([])
})

it('rejects a cursor from a different queue revision', async () => {
  const song = localTrack({ id: 'song', title: 'Tone', isDir: false })
  localStorage.setItem(
    key,
    JSON.stringify({ id: 'current', queue: [song, song], order: 'normal', permutation: [], index: 1 }),
  )
  localStorage.setItem(key + '.cursor', JSON.stringify({ id: 'previous', index: 0 }))
  open()
  await tick()
  expect(player.index).toBe(1)
})

it('keeps listening history with the folder when the loopback port changes', () => {
  open()
  try {
    const song = localTrack({ id: 'song', title: 'Tone', isDir: false })
    recordHistory({ id: 'context', queue: [song], order: 'normal', permutation: [] }, 0, 0)
    close()
    open('other')
    loadHistory()
    expect(listeningHistory.entries).toHaveLength(0)
    close()
    open('fixture', 'http://127.0.0.1:8888')
    loadHistory()
    expect(listeningHistory.entries.map((entry) => entry.context.queue[0].title)).toEqual(['Tone'])
  } finally {
    disposeHistory()
    for (const folder of ['fixture', 'other'])
      localStorage.removeItem(`music.history.v1:tauri:${folder}:${session.username}`)
  }
})
