import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render } from 'vitest-browser-svelte'
import { next, player } from './player.svelte'
import Visualizer from './Visualizer.svelte'

const engine = vi.hoisted(() => ({
  connectAudio: vi.fn(),
  disconnectAudio: vi.fn(),
  loadPreset: vi.fn(),
  setRendererSize: vi.fn(),
  render: vi.fn(),
}))
const loader = vi.hoisted(() => vi.fn())
vi.mock('./visualizer-engine', () => ({ loadVisualizerEngine: loader }))
const modules = {
  engine: { createVisualizer: () => engine },
  pack: { getPresets: () => ({ sample: {} }) },
}
vi.mock('./player.svelte', () => ({
  audioGraph: () => ({ ctx: {}, node: {} }),
  player: { visOpen: true },
  next: vi.fn(),
  prev: vi.fn(),
}))

const CYCLE_MS = 15000
const START_MS = 100
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('suspends frames and preset changes while minimized, preserving the audio tap and preset lock', async () => {
  loader.mockResolvedValue(modules)
  let show = (_value: boolean) => {}
  const unsubscribe = vi.fn()
  vi.stubGlobal('desktop', {
    onWindowVisibility(listener: (visible: boolean) => void) {
      show = listener
      listener(false)
      return unsubscribe
    },
  })
  setup()
  const view = render(Visualizer)
  await vi.advanceTimersByTimeAsync(START_MS)
  expect(engine.connectAudio).not.toHaveBeenCalled()
  show(true)
  await vi.advanceTimersByTimeAsync(START_MS)
  expect(engine.render).toHaveBeenCalled()
  expect(engine.loadPreset).toHaveBeenCalledOnce()
  show(false)
  const frames = engine.render.mock.calls.length
  vi.advanceTimersByTime(CYCLE_MS)
  expect(engine.render).toHaveBeenCalledTimes(frames)
  expect(engine.loadPreset).toHaveBeenCalledOnce()
  expect(engine.disconnectAudio).not.toHaveBeenCalled()
  show(true)
  show(true)
  vi.advanceTimersByTime(CYCLE_MS)
  expect(engine.render.mock.calls.length).toBeGreaterThan(frames)
  expect(engine.loadPreset).toHaveBeenCalledTimes(2)
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r' }))
  show(false)
  show(true)
  vi.advanceTimersByTime(CYCLE_MS)
  expect(engine.loadPreset).toHaveBeenCalledTimes(2)
  expect(engine.connectAudio).toHaveBeenCalledOnce()
  await view.unmount()
  expect(unsubscribe).toHaveBeenCalledOnce()
  expect(engine.disconnectAudio).toHaveBeenCalledOnce()
  engine.render.mockClear()
  show(true)
  await vi.advanceTimersByTimeAsync(START_MS)
  expect(engine.render).not.toHaveBeenCalled()
})

function setup() {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as WebGL2RenderingContext)
  vi.spyOn(HTMLElement.prototype, 'requestFullscreen').mockResolvedValue()
  vi.useFakeTimers({
    toFake: [
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'performance',
    ],
  })
}

it('defers a background engine that resolves in a hidden browser tab until the tab returns', async () => {
  setup()
  let resolve!: (value: typeof modules) => void
  loader.mockReturnValue(
    new Promise<typeof modules>((done) => {
      resolve = done
    }),
  )
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const view = render(Visualizer, { background: true })
  await vi.advanceTimersByTimeAsync(START_MS)
  expect(loader).toHaveBeenCalledOnce()
  hidden.mockReturnValue(true)
  document.dispatchEvent(new Event('visibilitychange'))
  resolve(modules)
  await vi.advanceTimersByTimeAsync(START_MS)
  expect(engine.connectAudio).not.toHaveBeenCalled()
  hidden.mockReturnValue(false)
  document.dispatchEvent(new Event('visibilitychange'))
  await vi.advanceTimersByTimeAsync(START_MS)
  expect(engine.render).toHaveBeenCalled()
  await view.unmount()
  expect(engine.disconnectAudio).toHaveBeenCalledOnce()
})

it('keeps track controls and Escape available when WebGL2 is unavailable', () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => null)
  render(Visualizer)
  expect(document.body.textContent).toContain('WebGL2 is not available')
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))
  expect(next).toHaveBeenCalledOnce()
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  expect(player.visOpen).toBe(false)
  player.visOpen = true
})

it('clears a failed engine load when restoring successfully', async () => {
  setup()
  loader.mockRejectedValueOnce(new Error('engine unavailable')).mockResolvedValue(modules)
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  render(Visualizer)
  await vi.advanceTimersByTimeAsync(START_MS)
  expect(document.body.textContent).toContain('engine unavailable')
  hidden.mockReturnValue(true)
  document.dispatchEvent(new Event('visibilitychange'))
  hidden.mockReturnValue(false)
  document.dispatchEvent(new Event('visibilitychange'))
  await vi.advanceTimersByTimeAsync(START_MS)
  expect(engine.render).toHaveBeenCalled()
  expect(document.body.textContent).not.toContain('engine unavailable')
})
