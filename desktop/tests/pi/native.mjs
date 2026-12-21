// Serialized into the unmodified browser build. No desktop bridge or fake audio element.
export function startFromWall({ username, password }) {
  location.hash = new URLSearchParams({ u: username, p: password, s: location.origin }).toString()
  const CLICK_MS = 100
  const timer = setInterval(() => {
    const play = document.querySelector('button[aria-label="Play current view"]')
    if (!play || play.disabled || !document.querySelector('.tile')) return
    clearInterval(timer)
    play.click()
  }, CLICK_MS)
}

import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile, rename } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'

const POLL_MS = 50
const SECOND = 1000
const TARGET_SECONDS = 30
const CPU_SCALE = SECOND * SECOND
const FIRST_PROGRESS = 0.2
const MIN_SECOND_PROGRESS = 23
const MAX_DRIFT_SECONDS = 0.5
const HEARTBEAT_MS = 500

export async function nativeSample({ backend, browser, child, options, api, cpu, scenario, readyMs, albums }) {
  const params = new URLSearchParams({ u: options.username, p: options.password })
  const state = async () => {
    const response = await fetch(backend + '/player?' + params, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'state' }),
    })
    assert.ok(response.ok)
    const player = await response.json()
    assert.equal(player.error, '')
    return player
  }
  let first = await state()
  while (!first.playing || first.time < FIRST_PROGRESS) {
    assert.ok(browser.exitCode == undefined && !browser.signalCode)
    await sleep(POLL_MS)
    first = await state()
  }
  assert.equal(first.index, 0)
  assert.equal(first.queue.length, 2)
  const exited = once(browser, 'exit')
  browser.kill()
  await exited
  const closed = await state()
  assert.equal(closed.index, 0)
  assert.ok(closed.playing)
  const before = await cpu()
  const start = performance.now()
  let scanMs
  if (scenario === 'import') {
    await rename('/tmp/incoming', '/tmp/library/incoming')
    await api('startScan')
    while ((await api('getScanStatus')).scanStatus.scanning) await sleep(POLL_MS)
    scanMs = Math.round(performance.now() - start)
  }
  let current = closed
  let maxDrift = 0
  while (performance.now() - start < SECOND * TARGET_SECONDS) {
    await sleep(HEARTBEAT_MS)
    const next = await state()
    assert.ok(next.playing)
    assert.ok(next.index > current.index || (next.index === current.index && next.time >= current.time))
    const progress = (next.index ? first.queue[0].duration : 0) + next.time - closed.time
    maxDrift = Math.max(maxDrift, (performance.now() - start) / SECOND - progress)
    current = next
  }
  const cpuSeconds = ((await cpu()) - before) / CPU_SCALE
  assert.equal(current.index, 1)
  assert.ok(current.time > MIN_SECOND_PROGRESS)
  assert.equal(current.queue[1].entryId, first.queue[1].entryId)
  assert.ok(maxDrift < MAX_DRIFT_SECONDS)
  const status = await readFile('/proc/' + child.pid + '/status', 'utf8')
  const peakRssKiB = Number(status.match(/^VmHWM:\s+(\d+)/m)?.[1])
  const { scanStatus } = await api('getScanStatus')
  assert.equal(scanStatus.count, scenario === 'import' ? albums + 1 : 2)
  const warm = performance.now()
  await api('startScan')
  let result = await api('getScanStatus')
  while (result.scanStatus.scanning) {
    await sleep(POLL_MS)
    result = await api('getScanStatus')
  }
  assert.equal(result.scanStatus.reused, scanStatus.count)
  console.log(
    JSON.stringify({
      engine: 'rust-test-clock',
      scenario,
      readyMs,
      scanMs,
      cpuSeconds,
      peakRssKiB,
      maxDrift,
      closedAt: closed.time,
      secondTrackTime: current.time,
      reused: result.scanStatus.reused,
      warmMs: Math.round(performance.now() - warm),
    }),
  )
}
