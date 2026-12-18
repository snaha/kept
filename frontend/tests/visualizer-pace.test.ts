import assert from 'node:assert/strict'
import test from 'node:test'
import {
  FAST_FRAME_MS,
  FULL_SCALE,
  MAX_REST_MS,
  MIN_SCALE,
  SLOW_FRAME_MS,
  START_SCALE,
  VisualizerPace,
} from '../src/lib/visualizer-pace.ts'

const SLOW = SLOW_FRAME_MS * 10
const MANY = 20
const draw = (pace: VisualizerPace, cost: number, frames = MANY) =>
  Array.from({ length: frames }, () => pace.frame(cost))

test('a machine that keeps up is at full resolution within a few frames, and never rests', () => {
  const pace = new VisualizerPace()
  assert.equal(pace.scale, START_SCALE)
  assert.deepEqual(new Set(draw(pace, FAST_FRAME_MS, 4)), new Set([0]))
  assert.equal(pace.scale, FULL_SCALE)
  draw(pace, FAST_FRAME_MS)
  assert.equal(pace.scale, FULL_SCALE)
})

test('slow frames lower the resolution to its floor, and each is followed by a rest as long as it took', () => {
  const pace = new VisualizerPace()
  assert.deepEqual(new Set(draw(pace, SLOW)), new Set([SLOW]))
  assert.equal(pace.scale, MIN_SCALE)
})

test('a screen held to 30 frames a second is at full resolution too', () => {
  const pace = new VisualizerPace()
  draw(pace, 1000 / 30)
  assert.equal(pace.scale, FULL_SCALE)
})

test('a window hidden for an hour draws again at once', () => {
  const pace = new VisualizerPace()
  draw(pace, FAST_FRAME_MS)
  assert.equal(pace.frame(60 * 60 * 1000), MAX_REST_MS)
  assert.equal(pace.scale, FULL_SCALE)
})

test('one slow frame among fast ones changes nothing', () => {
  const pace = new VisualizerPace()
  draw(pace, FAST_FRAME_MS)
  for (let turn = 0; turn < MANY; turn++) {
    pace.frame(SLOW)
    pace.frame(FAST_FRAME_MS)
  }
  assert.equal(pace.scale, FULL_SCALE)
})

test('a preset found too slow is not sharpened again, and the next preset may be', () => {
  const pace = new VisualizerPace()
  draw(pace, FAST_FRAME_MS)
  draw(pace, SLOW, 2)
  const lowered = pace.scale
  assert.ok(lowered < FULL_SCALE)
  draw(pace, FAST_FRAME_MS)
  assert.equal(pace.scale, lowered)
  pace.presetChanged()
  draw(pace, FAST_FRAME_MS)
  assert.equal(pace.scale, FULL_SCALE)
})
