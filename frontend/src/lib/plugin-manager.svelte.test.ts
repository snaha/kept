import { afterEach, expect, test, vi } from 'vitest'
import { render, cleanup } from 'vitest-browser-svelte'
import { spotifyProvider } from './providers.svelte'
import { providerCache } from './provider-cache'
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

test('a plugin update reports its download, review, installation and restart in Settings', async () => {
  const item = { id: 'demo', name: 'Demo', repo: 'example/demo', enabled: true, verified: true }
  let downloaded!: () => void
  let installed!: () => void
  const download = new Promise<void>((resolve) => {
    downloaded = resolve
  })
  const installation = new Promise<void>((resolve) => {
    installed = resolve
  })
  const plugin = vi.fn(async (action: string) => {
    if (action === 'update') {
      await download
      return { ...item, mode: 'Update', token: 'candidate', sha: 'bbbbbbbb' }
    }
    if (action === 'apply') await installation
    return { restart: action === 'apply', plugins: [item] }
  })
  vi.stubGlobal('desktop', { plugin })
  const view = render(PluginManager)
  await view.getByRole('button', { name: 'Check for updates' }).click()
  await expect.element(view.getByRole('heading', { name: 'Checking for plugin updates…' })).toBeVisible()
  downloaded()
  await view.getByRole('button', { name: 'Update Demo' }).click()
  await expect.element(view.getByRole('heading', { name: 'Updating plugin…' })).toBeVisible()
  installed()
  await expect.element(view.getByRole('button', { name: 'Restart Kept' })).toBeVisible()
  expect(plugin).toHaveBeenCalledWith('apply', 'candidate')
})

test.each([true, false])('disabled plugin removal respects clear cache choice %s', async (clearCache) => {
  const item = { id: 'disabled', name: 'Disabled', enabled: false, verified: true }
  const cache = providerCache('plugin:disabled', 'fixture-disabled', { collectionsMs: 'persistent' })
  const pages = { 'playlists/0': { collections: [] } }
  await cache.commit(pages, new Map())
  const plugin = vi
    .fn()
    .mockResolvedValueOnce({ plugins: [item], restart: false })
    .mockResolvedValue({ plugins: [], restart: false, clearCache })
  vi.stubGlobal('desktop', { plugin })
  const view = render(PluginManager)
  await view.getByRole('button', { name: 'Remove' }).click()
  await vi.waitFor(() => expect(plugin).toHaveBeenCalledWith('remove', item.id))
  await vi.waitFor(() => expect(document.body.innerText).not.toContain('Disabled'))
  expect(await cache.restore()).toEqual(clearCache ? undefined : pages)
})
