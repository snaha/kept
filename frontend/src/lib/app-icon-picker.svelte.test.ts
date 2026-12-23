import { APP_ICONS, appIconPath } from '../../../shared/contracts'
import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, render } from 'vitest-browser-svelte'
import { tick } from 'svelte'
import AppIconPicker from './app-icon-picker.svelte'

afterEach(cleanup)

test('a late icon failure cannot undo the next selection or report an obsolete error', async () => {
  let rejectFirst!: (error: Error) => void
  const first = new Promise<void>((_, reject) => {
    rejectFirst = reject
  })
  let finish!: () => void
  const next = new Promise<void>((resolve) => {
    finish = resolve
  })
  const choose = vi.fn((id: string) => (id === 'stamp' ? first : next))
  const view = render(AppIconPicker, { selected: 'default', choose })
  await view.getByRole('button', { name: 'Kept Stamp' }).click()
  const sleeve = view.getByRole('button', { name: 'Red Sleeve' })
  await sleeve.click()
  expect(choose).toHaveBeenLastCalledWith('red-sleeve')
  rejectFirst(new Error('disk full'))
  await first.catch(() => {})
  await tick()
  await expect.element(sleeve).toHaveAttribute('aria-pressed', 'true')
  expect(document.querySelector('[role=alert]')).toBeFalsy()
  finish()
  await next
})

test('a failed icon change leaves the saved icon selected and offers a retry', async () => {
  const choose = vi.fn(async () => {
    throw new Error('disk full')
  })
  const view = render(AppIconPicker, { selected: 'stamp', choose })
  await view.getByRole('button', { name: 'Original' }).click()
  await expect.element(view.getByRole('alert')).toHaveTextContent('Try again')
  await expect.element(view.getByRole('button', { name: 'Kept Stamp' })).toHaveAttribute('aria-pressed', 'true')
})

test('picker artwork matches the square sources and visible heights used for Mac Dock sizing', async () => {
  const SIZE = 512
  const HEIGHTS: Record<string, number> = { stamp: 496, geode: 484 }
  const EDGE_TOLERANCE = 3
  const CHANNELS = 4
  const ALPHA = 3
  const HALF_OPACITY = 128
  const canvas = new OffscreenCanvas(SIZE, SIZE)
  const context = canvas.getContext('2d')!
  for (const id of Object.keys(APP_ICONS)) {
    const preview = new Image()
    preview.src = '/app-icons/previews/' + id + '.png'
    await preview.decode()
    const PREVIEW_SIZE = 96
    expect([preview.naturalWidth, preview.naturalHeight], id).toEqual([PREVIEW_SIZE, PREVIEW_SIZE])
    const image = new Image()
    image.src = '/' + appIconPath(id)
    await image.decode()
    expect([image.naturalWidth, image.naturalHeight], id).toEqual([SIZE, SIZE])
    context.clearRect(0, 0, SIZE, SIZE)
    context.drawImage(image, 0, 0)
    const { data } = context.getImageData(0, 0, SIZE, SIZE)
    const visible = (value: number, index: number) => index % CHANNELS === ALPHA && value >= HALF_OPACITY
    const row = (index: number) => Math.floor(index / (SIZE * CHANNELS))
    const height = row(data.findLastIndex(visible)) - row(data.findIndex(visible)) + 1
    expect(Math.abs(height - (HEIGHTS[id] ?? SIZE)), id).toBeLessThanOrEqual(EDGE_TOLERANCE)
  }
})
