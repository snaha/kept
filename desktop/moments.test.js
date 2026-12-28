import test from 'node:test'
import assert from 'node:assert/strict'
import { validateMoment, createMoments } from './moments.js'

test('moment requests retain fractional timestamps and strip unknown properties', () => {
  const end = 20.125
  assert.deepEqual(validateMoment({ kind: 'search', text: '  brass ', id: 'a', end, path: 'ignored' }), {
    kind: 'search',
    text: 'brass',
    id: 'a',
    end,
  })
  for (const request of [
    { kind: 'analyze' },
    { kind: 'search', text: ' ' },
    { kind: 'timeline', id: 1 },
    { kind: 'analyze', id: 'a', end: Infinity },
    { kind: 'search', id: 'a', end: 0 },
    { kind: 'search', text: 'x'.repeat(257) },
  ])
    assert.throws(() => validateMoment(request))
})
test('unstaged desktop has no local moment worker', async () => {
  const worker = createMoments({ directory: import.meta.dirname, folders: () => [] })
  assert.equal(await worker.run({ kind: 'status' }), false)
  await assert.rejects(worker.run({ kind: 'timeline', id: 'a' }))
  worker.close()
})
test('advanced sound ranking accepts only three bounded preferences', () => {
  const kind = 'search'
  const weights = [-1, 0, 1]
  assert.deepEqual(validateMoment({ kind, weights }).weights, weights)
  for (const invalid of [[1], [1, 2, 0], [0, NaN, 0], ['1', 0, 0], [0, 0, 0]])
    assert.throws(() => validateMoment({ kind, weights: invalid }))
})
