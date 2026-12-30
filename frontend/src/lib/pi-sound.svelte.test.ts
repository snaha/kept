import { cleanup, render } from 'vitest-browser-svelte'
import { page } from 'vitest/browser'
import { afterEach, expect, test, vi } from 'vitest'
import PiSound from './pi-sound.svelte'
afterEach(() => {
  cleanup()
  delete window.desktop
})
test('pairing uses a one-time code and offers a local disconnect without exposing credentials', async () => {
  const address = 'https://pi.local:4546'
  const idle = { busy: false, message: '' }
  const status = vi.fn().mockResolvedValue(idle)
  const send = vi.fn().mockResolvedValue({ ...idle, paired: true, address, online: true })
  const forget = vi.fn().mockResolvedValue(idle)
  window.desktop = { piSound: { status, send, forget } } as unknown as Window['desktop']
  render(PiSound)
  const input = page.getByLabelText('Pi HTTPS address')
  await expect.element(input).toBeEnabled()
  await input.fill(address)
  const submit = page.getByRole('button', { name: 'Pair Pi' })
  await expect.element(submit).toBeDisabled()
  await page.getByLabelText('One-time pairing code').fill('test-code')
  await submit.click()
  expect(send).toHaveBeenCalledWith(address, 'test-code')
  await page.getByRole('button', { name: 'Disconnect' }).click()
  await expect.element(page.getByLabelText('One-time pairing code')).toHaveValue('')
  expect(forget).toHaveBeenCalledOnce()
})

test('retry opens the saved pairing after the keychain is unlocked', async () => {
  const locked = { busy: false, locked: true, message: 'Unlock the keychain' }
  const status = vi.fn().mockResolvedValue(locked)
  const retry = vi.fn().mockResolvedValue({ busy: false, paired: true, online: true, message: 'Up to date' })
  window.desktop = { piSound: { status, retry } } as unknown as Window['desktop']
  render(PiSound)
  await page.getByRole('button', { name: 'Retry' }).click()
  await expect.element(page.getByText('Up to date')).toBeVisible()
  expect(retry).toHaveBeenCalledOnce()
})

test('returning to Settings follows an unfinished claim without submitting twice', async () => {
  const status = vi
    .fn()
    .mockResolvedValueOnce({ busy: true, message: 'Pairing…' })
    .mockResolvedValue({ busy: false, paired: true, online: true, message: 'Connected to fixture' })
  window.desktop = { piSound: { status } } as unknown as Window['desktop']
  render(PiSound)
  await expect.element(page.getByText('Pairing…')).toBeVisible()
  await expect.element(page.getByLabelText('Pi HTTPS address')).toBeDisabled()
  await expect.element(page.getByText('Connected to fixture'), { timeout: 5000 }).toBeVisible()
})
