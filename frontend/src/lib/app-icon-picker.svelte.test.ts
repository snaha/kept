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
