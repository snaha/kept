import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createMusicRoots } from './music-roots.js'

const POLL_MS = 5,
  TIMEOUT_MS = 20,
  DEADLINE_MS = 3000
const until = async (check, message) => {
  for (const end = Date.now() + DEADLINE_MS; Date.now() < end;) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
  }
  assert.fail(message)
}
const watch = (t, lookAt) => {
  const changes = []
  const roots = createMusicRoots({
    lookAt,
    timeoutMs: TIMEOUT_MS,
    presentMs: POLL_MS,
    absentMs: POLL_MS,
    onChange: (folder, state) => changes.push(state),
  })
  t.after(() => roots.stop())
  return { roots, changes }
}

test('a drive is noticed when it goes and when it comes back, and its empty mount point is not it', async (t) => {
  const base = mkdtempSync(path.join(tmpdir(), 'kept-roots-')),
    drive = path.join(base, 'Drive')
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const { roots, changes } = watch(t)
  await roots.follow([drive])
  assert.deepEqual(roots.states(), { [drive]: 'disconnected' })
  mkdirSync(drive)
  writeFileSync(path.join(drive, '.system'), '')
  await until(() => roots.states()[drive] === 'empty', 'the empty mount point was not seen')
  assert.equal(roots.isConnected(drive), false)
  writeFileSync(path.join(drive, 'song.flac'), '')
  await until(() => roots.isConnected(drive), 'the drive was not noticed')
  rmSync(drive, { recursive: true })
  await until(() => !roots.isConnected(drive), 'the drive was not missed')
  assert.deepEqual(changes, ['disconnected', 'empty', 'connected', 'disconnected'])
})

test('a drive that flickers while it mounts is not back yet, and one slow answer is not a loss', async (t) => {
  const answers = [
    'connected',
    'late',
    'connected',
    'disconnected',
    'connected',
    'disconnected',
    'connected',
    'connected',
  ]
  const seen = []
  const { roots, changes } = watch(t, async () => {
    const answer = answers.shift() ?? 'connected'
    seen.push(answer)
    if (answer === 'late') await new Promise((resolve) => setTimeout(resolve, TIMEOUT_MS + POLL_MS))
    return answer === 'late' ? 'connected' : answer
  })
  await roots.follow(['/drive'])
  await until(() => !answers.length && roots.isConnected('/drive'), 'the drive never settled')
  assert.deepEqual(changes, ['connected', 'disconnected', 'connected'])
})

test('a folder that hangs is asked once, holds nothing up and counts as gone', async (t) => {
  let asked = 0
  const { roots } = watch(t, () => {
    asked++
    return new Promise(() => {})
  })
  await roots.follow(['/share'])
  assert.equal(roots.states()['/share'], 'disconnected')
  await new Promise((resolve) => setTimeout(resolve, TIMEOUT_MS * 4))
  assert.equal(asked, 1)
  await roots.follow([])
  assert.deepEqual(roots.states(), {})
})
