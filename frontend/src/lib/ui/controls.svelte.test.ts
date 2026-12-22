import { afterEach, expect, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { cleanup, render } from 'vitest-browser-svelte'
import '../../components.css'
import Button from './button.svelte'
import Slider from './slider.svelte'
import Icon from './icon.svelte'

afterEach(cleanup)

test('button size and variant follow updates without losing caller classes or keyboard focus', async () => {
  const onclick = vi.fn()
  const view = render(Button, { 'aria-label': 'Apply', class: ['apply', { pending: true }], onclick })
  const button = page.getByRole('button', { name: 'Apply' })
  await expect.element(button).toHaveClass('apply', 'pending', 'cn-button-variant-default', 'cn-button-size-default')
  button.element().focus()
  await expect.element(button).toHaveFocus()
  await view.rerender({ variant: 'outline', size: 'sm', class: { apply: true, pending: false } })
  await expect.element(button).toHaveClass('apply', 'cn-button-variant-outline', 'cn-button-size-sm')
  await expect.element(button).not.toHaveClass('pending')
  await expect.element(button).toHaveFocus()
  await userEvent.keyboard('{Enter}')
  expect(onclick).toHaveBeenCalledTimes(1)
  await view.rerender({ disabled: true })
  await expect.element(button).toBeDisabled()
})

test('a disabled link keeps its appearance but loses its destination and tab stop', async () => {
  const href = '#details'
  const view = render(Button, { href, variant: 'link', class: 'details', disabled: true })
  const link = page.getByRole('link')
  await expect.element(link).toHaveClass('details', 'cn-button-variant-link')
  await expect.element(link).not.toHaveAttribute('href')
  await expect.element(link).toHaveAttribute('tabindex', '-1')
  await expect.element(link).toHaveAttribute('aria-disabled', 'true')
  await view.rerender({ disabled: false })
  await expect.element(link).toHaveAttribute('href', href)
  await expect.element(link).not.toHaveAttribute('tabindex')
})

test('slider forwards caller classes and keyboard changes to the owning control', async () => {
  const onValueChange = vi.fn()
  render(Slider, { type: 'single', class: ['spacing', { compact: true }], value: 1, onValueChange })
  const thumb = page.getByRole('slider')
  const root = thumb.element().closest('[data-slot="slider"]')
  expect(root).toHaveClass('cn-slider', 'spacing', 'compact')
  thumb.element().focus()
  await expect.element(thumb).toHaveFocus()
  await userEvent.keyboard('{ArrowRight}')
  expect(onValueChange).toHaveBeenCalledWith(2)
})

test('the listening meter keeps the play icon footprint and releases its animations on pause', async () => {
  const size = 20
  const lines = 4
  const view = render(Icon, { name: 'play', size })
  const bounds = () => view.container.firstElementChild!.getBoundingClientRect()
  const original = bounds()
  await view.rerender({ name: 'listening', size })
  expect(bounds().width).toBe(original.width)
  expect(bounds().height).toBe(original.height)
  expect(view.container.firstElementChild).toHaveAttribute('aria-hidden', 'true')
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
  expect(view.container.getAnimations({ subtree: true })).toHaveLength(reduced ? 0 : lines)
  await view.rerender({ name: 'pause', size })
  expect(view.container.getAnimations({ subtree: true })).toHaveLength(0)
})
