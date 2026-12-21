import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import {
  createProviderAdapter,
  type ProviderPlayback,
  type ProviderRemoteState,
  type PlaybackEvent,
  type PlaybackStats,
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

async function fixture(hidden = () => false, deviceAvailable?: (id: string) => Promise<boolean | undefined>) {
  let delay = -1
  let stats: PlaybackStats | undefined
  let now = 0
  let timer: (() => void) | undefined
  let snapshot: ProviderPlayback | Promise<ProviderPlayback>
  const purposes: string[] = []
  let request = 0
  const messages: string[] = []
  const events: (string | number)[] = []
  const trace: PlaybackEvent[] = []
  const adapter = createProviderAdapter({
    name: () => 'Test',
    requestId: () => request,
    ready: () => true,
    resolve: () => ({ kind: 'plugin-track', trackId: 'a' }),
    commands: {
      deviceAvailable,
      command: async (action) => (action === 'play' ? 'device' : undefined),
      playback: async (purpose) => {
        purposes.push(purpose)
        return snapshot
      },
    },
    observer: {
      progress: (_, seconds) => events.push(seconds),
      paused: () => events.push('paused'),
      ended: () => {
        request++
        events.push('ended')
      },
      notice: (message) => messages.push(message),
      resumed: () => events.push('resumed'),
      lost: (message) => {
        messages.push(message)
        events.push('lost')
      },
    },
    trace: (event) => trace.push(event),
    clock: () => now,
    wallTime: () => now,
    hidden,
    report: (value) => {
      stats = value
    },
    setTimer: (run, ms) => {
      delay = ms
      timer = run
      return run
    },
    clearTimer: () => {
      delay = -1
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
  return {
    adapter,
    purposes,
    supersede: () => {
      request++
    },
    messages,
    events,
    poll,
    trace,
    delay: () => delay,
    stats: () => stats,
    advance: (ms: number) => {
      now += ms
    },
  }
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
  assert.deepEqual(events, [1])
  await poll(sample(NEAR_END))
  await poll(undefined)
  assert.deepEqual(events, [1, NEAR_END, 'ended'])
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

test('shared scheduler follows a four-minute track including its last seconds in either visibility state', async () => {
  const duration = 240
  const foregroundChecks = 56
  const backgroundChecks = 33
  const foregroundLimit = 60
  const backgroundLimit = 36
  const watchWindow = 8
  const confirmation = SECOND / 2
  for (const hidden of [false, true]) {
    const f = await fixture(() => hidden)
    let elapsed = 0
    let checks = 0
    assert.equal(f.delay(), confirmation)
    while (elapsed < duration * SECOND) {
      const ms = f.delay()
      assert.ok(ms > 0)
      if (elapsed >= (duration - watchWindow) * SECOND) assert.ok(ms <= SECOND)
      elapsed += ms
      checks++
      const progress = elapsed / SECOND
      await f.poll(progress >= duration ? undefined : sample(progress, { duration }), ms)
      assert.ok(checks <= (hidden ? backgroundLimit : foregroundLimit))
    }
    assert.equal(f.events.at(-1), 'ended')
    assert.equal(f.stats()?.checks, checks)
    assert.equal(checks, hidden ? backgroundChecks : foregroundChecks)
    assert.equal(f.stats()?.mode, 'Idle')
    assert.ok((f.stats()?.boundaries ?? 0) >= watchWindow)
    assert.equal(f.stats()?.latencyMs, confirmation)
    assert.equal(f.stats()?.ends, 1)
  }
})

test('paused background reads slow down and focus refreshes immediately without bypassing a cooldown', async () => {
  let hidden = true
  const f = await fixture(() => hidden)
  const idle = 120 * SECOND
  const long = 900 * SECOND
  const paused = sample(1, { playing: false })
  await f.poll(sample(1))
  await f.adapter.pause()
  await f.poll(paused)
  assert.equal(f.delay(), 3 * SECOND)
  await f.poll(paused, 30 * SECOND)
  assert.equal(f.delay(), 10 * SECOND)
  await f.poll(paused, idle)
  assert.equal(f.delay(), 30 * SECOND)
  await f.poll(paused, long)
  assert.equal(f.delay(), 60 * SECOND)
  hidden = false
  f.advance(SECOND)
  f.adapter.recheck(true)
  assert.equal(f.delay(), 0)
  await f.poll({ retryAfterMs: idle }, 0)
  f.adapter.recheck()
  assert.equal(f.delay(), idle)
  await f.poll(sample(1), idle)
  assert.equal(f.events.at(-2), 'resumed')
  f.adapter.stop()
  f.adapter.recheck()
  assert.equal(f.delay(), -1)
})

test('local display advances without polling, freezes on long gaps and cannot end the queue', async () => {
  const f = await fixture()
  await f.poll(sample(1))
  f.advance(SECOND)
  f.adapter.tick()
  assert.deepEqual(f.events, [1, 2])
  assert.equal(f.stats()?.checks, 1)
  f.advance(DURATION * SECOND)
  f.adapter.tick()
  assert.deepEqual(f.events, [1, 2])
  await f.poll(sample(NEAR_END))
  f.advance(DURATION * SECOND)
  await f.poll(undefined)
  assert.ok(!f.events.includes('ended'))
  f.adapter.stop()
})

test('a resume that restarts at zero follows the device without counting a successful confirmation', async () => {
  const f = await fixture()
  const halfway = DURATION / 2
  await f.poll(sample(1))
  await f.poll(sample(halfway, { playing: false }))
  await f.adapter.resume()
  await f.poll(sample(1))
  assert.equal(f.stats()?.failedConfirmations, 0)
  await f.poll(sample(5), 4 * SECOND)
  assert.equal(f.stats()?.failedConfirmations, 1)
  assert.equal(f.stats()?.confirmedCommands, 1)
  assert.equal(f.events.at(-1), 5)
  assert.match(f.messages[0], /position/)
})

test('temporary silence after a seek recovers without device discovery or advancing the queue', async () => {
  let probes = 0
  const f = await fixture(undefined, async () => {
    probes++
    return true
  })
  await f.poll(sample(1))
  await f.adapter.seek(NEAR_END)
  await f.poll(undefined, 5 * SECOND)
  await f.poll(undefined)
  await f.poll(undefined)
  assert.equal(f.stats()?.mode, 'Recovering after seek')
  await f.poll(sample(NEAR_END), 2 * SECOND)
  assert.equal(probes, 0)
  assert.equal(f.stats()?.recoveries, 1)
  assert.deepEqual(f.events, [1, NEAR_END])
})

test('bounded seek recovery distinguishes unavailable and silent devices and drops obsolete probes', async () => {
  for (const online of [true, false, undefined]) {
    const device = Promise.withResolvers<boolean>()
    const f = await fixture(undefined, async (id) => {
      assert.equal(id, 'device')
      return device.promise
    })
    await f.poll(sample(1))
    await f.adapter.seek(NEAR_END)
    await f.poll(undefined, 15 * SECOND)
    await f.poll(undefined)
    await f.poll(undefined)
    if (online === undefined) await f.adapter.start(track)
    device.resolve(online ?? false)
    await setImmediate()
    if (online === undefined) assert.deepEqual(f.events, [1])
    else {
      assert.deepEqual(f.events, [1, 'lost'])
      assert.match(f.messages[0], online ? /still lists/ : /no longer lists/)
      assert.equal(f.stats()?.unavailable, online ? 0 : 1)
      assert.equal(f.stats()?.failedConfirmations, 1)
    }
  }
})

test('transition estimates exclude progress already played when the successor is confirmed', async () => {
  const f = await fixture()
  await f.poll(sample(1))
  await f.poll(sample(NEAR_END))
  await f.poll(undefined)
  f.advance(SECOND)
  await f.adapter.start(track)
  await f.poll(sample(1))
  assert.equal(f.stats()?.transitions, 1)
  assert.equal(f.stats()?.gapMs, SECOND)
  assert.equal(f.stats()?.endDelayMs, 0)
})

test('terminal reports retain the last playing observation only for the automatic successor', async () => {
  const delay = SECOND / 2
  for (const superseded of [false, true]) {
    const f = await fixture()
    await f.poll(sample(1))
    await f.poll(sample(NEAR_END))
    await f.poll(sample(DURATION, { playing: false }), SECOND + delay)
    assert.equal(f.stats()?.endDelayMs, delay)
    const listened = f.stats()?.listeningMs
    if (superseded) f.supersede()
    f.advance(SECOND)
    await f.adapter.start(track)
    await f.poll(sample(1))
    assert.equal(f.stats()?.transitions, superseded ? 0 : 1)
    assert.equal(f.stats()?.gapMs, superseded ? 0 : SECOND + delay)
    assert.equal(f.stats()?.listeningMs, listened)
  }
})

test('paused polls and command confirmations never inflate active listening rates', async () => {
  const f = await fixture()
  const interval = 5 * SECOND
  const idle = 10 * SECOND
  await f.poll(sample(1))
  await f.poll(sample(1 + interval / SECOND), interval)
  await f.adapter.pause()
  const paused = sample(1 + interval / SECOND, { playing: false })
  await f.poll(paused)
  await f.poll(paused, idle)
  await f.poll(paused, idle)
  await f.adapter.resume()
  await f.poll(sample(2 + interval / SECOND))
  assert.deepEqual(f.purposes, ['control', 'active', 'control', 'idle', 'idle', 'control'])
  assert.equal(f.stats()?.listeningMs, interval)
  assert.equal(f.stats()?.idleMs, 2 * idle)
  assert.equal(f.stats()?.playingChecks, 1)
  assert.equal(f.stats()?.idleChecks, 2)
  assert.equal(f.stats()?.confirmations, 3)
})

test('unavailable catalog entries cannot replace a playing provider session', async () => {
  const { adapter, trace, poll, events } = await fixture()
  const restricted = { ...track, available: false, unavailableReason: 'market' as const }
  assert.throws(() => adapter.available(restricted), /cannot be played/)
  await assert.rejects(async () => adapter.start(restricted), /cannot be played/)
  assert.equal(trace.filter((event) => event === 'play').length, 1)
  await poll(sample(1))
  assert.ok(events.includes(1))
})
