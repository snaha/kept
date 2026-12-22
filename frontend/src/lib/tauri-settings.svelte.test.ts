import { cleanup, render } from 'vitest-browser-svelte'
import { page } from 'vitest/browser'
import { afterEach, expect, test, vi } from 'vitest'
import TauriSettings from './tauri-settings.svelte'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

test('Spotify import handles cancellation and invalid plugins before confirming a saved import', async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce(false)
    .mockRejectedValueOnce('Checksum mismatch')
    .mockResolvedValueOnce(true)
  vi.stubGlobal('__TAURI__', { core: { invoke } })
  render(TauriSettings, { spotify: true })
  const choose = page.getByRole('button', { name: 'Import plugin' })
  await choose.click()
  expect(invoke).toHaveBeenCalledWith('import_spotify', {})
  await expect.element(page.getByRole('status')).not.toBeInTheDocument()
  await choose.click()
  await expect.element(page.getByRole('alert')).toHaveTextContent('Checksum mismatch')
  await choose.click()
  await expect.element(page.getByRole('status')).toHaveTextContent('reopen Kept')
  await expect.element(page.getByRole('alert')).not.toBeInTheDocument()
})

test('folder choice takes effect after restart and leaves the current folder visible', async () => {
  const invoke = vi.fn().mockResolvedValue(true)
  vi.stubGlobal('__TAURI__', { core: { invoke } })
  vi.stubGlobal('keptLite', { folder: 'Current fixture' })
  render(TauriSettings)
  await page.getByRole('button', { name: 'Change folder' }).click()
  expect(invoke).toHaveBeenCalledWith('choose_library', {})
  await expect.element(page.getByText(/reopen Kept to use the new folder/)).toBeVisible()
  await expect.element(page.getByText('Current fixture')).toBeVisible()
})
