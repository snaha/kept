import { afterEach, expect, test, vi } from 'vitest'
import { render, cleanup } from 'vitest-browser-svelte'
import { spotifyProvider } from './providers.svelte'
import PluginManager from './plugin-manager.svelte'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

test('a failed startup offers a confirmed restore and shows when a restart is needed', async () => {
  const previousSha = 'aaaaaaaa'
  const item = { id: 'demo', name: 'Demo', repo: 'example/demo', enabled: true, verified: true }
  const plugin = vi.fn(async (action: string) =>
    action === 'restore'
      ? { restart: true, plugins: [{ ...item, sha: previousSha }] }
      : { restart: false, plugins: [{ ...item, failed: true, previousSha }] },
  )
  vi.stubGlobal('desktop', { plugin })
  const view = render(PluginManager)
  await expect.element(view.getByRole('alert')).toHaveTextContent('failed to start')
  await view.getByRole('button', { name: 'Restore ' + previousSha }).click()
  expect(plugin).toHaveBeenCalledWith('restore', 'demo')
  await expect.element(view.getByRole('button', { name: 'Restart Kept' })).toBeVisible()
  expect(document.querySelector('[role=alert]')).toBeFalsy()
})

test('canceling removal keeps the running provider and its library available', async () => {
  const item = { id: 'spotify', name: 'Spotify', enabled: true, verified: true }
  const plugin = vi.fn(async () => ({ restart: false, plugins: [item] }))
  vi.stubGlobal('desktop', { plugin })
  const remove = vi.spyOn(spotifyProvider, 'removePlugin').mockResolvedValue(undefined)
  try {
    const view = render(PluginManager)
    await view.getByRole('button', { name: 'Remove' }).click()
    expect(plugin).toHaveBeenCalledWith('remove', item.id)
    await expect.element(view.getByRole('button', { name: 'Remove' })).toBeEnabled()
    expect(remove).not.toHaveBeenCalled()
    plugin.mockResolvedValueOnce({ restart: true, plugins: [] })
    await view.getByRole('button', { name: 'Remove' }).click()
    await expect.element(view.getByRole('button', { name: 'Restart Kept' })).toBeVisible()
    expect(remove).toHaveBeenCalledOnce()
  } finally {
    remove.mockRestore()
  }
})
