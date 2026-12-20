import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import {
  createProviderAdapter,
  type ProviderPlayback,
  type ProviderRemoteState,
  type PlaybackEvent,
} from '../src/lib/provider-adapter.ts'
import type { Track } from '../src/lib/music.ts'

const SECOND = 1000
const DURATION = 100
const NEAR_END = DURATION - 1
const track: Track = {
  id: 'plugin:test:track:a',
  rawId: 'a',
  title: 'Synthetic',
  cover: '',
  available: true,
  source: 'plugin:test',
  duration: DURATION,
}
const sample = (progress: number, changes: Partial<ProviderRemoteState> = {}) => ({
  deviceId: 'device',
  trackId: 'a',
  playing: true,
  progress,
  duration: DURATION,
  ...changes,
})

async function fixture() {
  let now = 0
  let timer: (() => void) | undefined
  let snapshot: ProviderPlayback | Promise<ProviderPlayback>
  const events: (string | number)[] = []
  const trace: PlaybackEvent[] = []
  const adapter = createProviderAdapter({
    name: () => 'Test',
    ready: () => true,
    resolve: () => ({ kind: 'plugin-track', trackId: 'a' }),
    commands: { command: async (action) => (action === 'play' ? 'device' : undefined), playback: async () => snapshot },
    observer: {
      progress: (_, seconds) => events.push(seconds),
      paused: () => events.push('paused'),
      ended: () => events.push('ended'),
      resumed: () => events.push('resumed'),
      lost: () => events.push('lost'),
    },
    trace: (event) => trace.push(event),
    clock: () => now,
    setTimer: (run) => {
      timer = run
    },
    clearTimer: () => {
      timer = undefined
    },
  })
  async function poll(reply: typeof snapshot, elapsed = SECOND) {
    now += elapsed
    snapshot = reply
    const run = timer
    timer = undefined
    run?.()
    await setImmediate()
  }
  await adapter.start(track)
  return { adapter, events, poll, trace }
}

test('one missing reply after confirmation is inconclusive, repeated absence releases playback', async () => {
  const { poll, events, trace } = await fixture()
  await poll(sample(1))
  await poll(undefined)
  await poll(sample(3))
  assert.deepEqual(events, [1, 3])
  assert.ok(trace.includes('missing'))
  await poll(undefined)
  await poll(undefined)
  await poll(undefined)
  assert.deepEqual(events, [1, 3, 'lost'])
})

test('seek near the end ignores stale progress and advances exactly once', async () => {
  const { poll, adapter, events } = await fixture()
  await poll(sample(1))
  await adapter.seek(NEAR_END)
  await poll(sample(2))
  await poll(undefined)
  await poll(undefined)
  assert.deepEqual(events, [1, 'ended'])
})

test('resuming near the end tolerates a stale pause before a reset', async () => {
  const { poll, adapter, events } = await fixture()
  await poll(sample(1))
  await poll(sample(NEAR_END))
  await adapter.pause()
  await adapter.resume()
  await poll(sample(NEAR_END, { playing: false }))
  await poll(sample(0, { playing: false }))
  assert.deepEqual(events, [1, NEAR_END, 'ended'])
})

test('a repeated track rejects its previous occurrence and a late poll cannot publish', async () => {
  const { poll, adapter, events } = await fixture()
  await poll(sample(1))
  const stale = Promise.withResolvers<ProviderPlayback>()
  await poll(stale.promise)
  await adapter.start(track)
  stale.resolve(sample(NEAR_END))
  await poll(sample(NEAR_END))
  await poll(undefined)
  await poll(sample(3))
  assert.deepEqual(events, [1, 3])
})

test('pause during throttling estimates elapsed time and excludes the paused interval', async () => {
  const { poll, adapter, events } = await fixture()
  const delay = 10
  await poll(sample(1))
  await poll({ retryAfterMs: delay * SECOND })
  await poll({ retryAfterMs: delay * SECOND }, delay * SECOND)
  await adapter.pause()
  await poll(undefined, delay * SECOND)
  await adapter.resume()
  await poll(sample(delay + 3))
  assert.deepEqual(events, [1, delay + 3])
})

test('confirmed end reports and genuine device transfers are distinct', async () => {
  for (const ended of [true, false]) {
    const { poll, events } = await fixture()
    await poll(sample(1))
    await poll(ended ? sample(2, { playing: false, ended }) : sample(2, { deviceId: 'other' }))
    await poll(sample(2, { deviceId: 'other' }))
    await poll(sample(2, { deviceId: 'other' }))
    assert.deepEqual(events, [1, ended ? 'ended' : 'lost'])
  }
})
