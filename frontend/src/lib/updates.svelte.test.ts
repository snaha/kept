import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render } from 'vitest-browser-svelte'
import { tick } from 'svelte'
import { useViewport } from './test-viewport'
import Grid from './Grid.svelte'
import { createUpdates, updates } from './updates.svelte'
import { DAY, WEEK, parseRelease, summary, shouldNotify, compare } from './update-policy'
import UpdateSettings from './update-settings.svelte'

const mac = { version: '0.11.0', target: 'mac', automatic: true }
const START = 30_000
const key = 'kept.updates.v1.mac'
const clients: ReturnType<typeof createUpdates>[] = []
function start() {
  const client = createUpdates(mac)
  clients.push(client)
  return client
}
function latest(version = '0.12.0', history: unknown[] = []) {
  return {
    tag_name: 'v' + version,
    draft: false,
    prerelease: false,
    published_at: new Date().toISOString(),
    body: '<!-- kept-updates-v1 ' + JSON.stringify(history) + ' -->',
    assets: [
      { state: 'uploaded', name: `Kept-${version}-arm64.dmg`, size: 1 },
      { state: 'uploaded', name: `Kept-${version}-pi-arm64.tar.gz`, size: 1 },
    ],
  }
}
afterEach(() => {
  cleanup()
  updates.current = undefined
  clients.splice(0).forEach((client) => client.stop())
  localStorage.removeItem(key)
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
it('filters history by installed version and host and rejects ambiguous packages', () => {
  const entry = { category: 'Sound', version: '0.11.1', text: 'First' }
  const raw = latest('0.12.0', [
    entry,
    { ...entry, version: '0.12.0', text: 'Latest' },
    { ...entry, version: mac.version },
    { ...entry, version: '0.13.0' },
    { ...entry, platform: 'pi', category: 'Pairing' },
  ])
  expect(compare('0.10.0', '0.9.9')).toBeGreaterThan(0)
  const release = parseRelease(raw, mac)
  expect(release.highlights).toHaveLength(2)
  expect(summary(release.highlights).map((item) => item.text)).toEqual(['Latest'])
  expect(parseRelease(raw, { ...mac, target: 'pi-arm64' }).file).toBe('Kept-0.12.0-pi-arm64.tar.gz')
  expect(parseRelease(raw, { ...mac, target: 'web' }).file).toBeUndefined()
  expect(() => parseRelease({ ...raw, prerelease: true }, mac)).toThrow()
  raw.assets.push(raw.assets[0])
  expect(parseRelease(raw, mac).file).toBeUndefined()
  const urgent = parseRelease(latest('0.11.1', [{ ...entry, critical: true }]), mac)
  expect(shouldNotify(mac, urgent, 'recommended', {}, Date.now())).toBe(true)
  expect(shouldNotify(mac, urgent, 'manual', {}, Date.now())).toBe(false)
})
it('groups patches from the first release, snoozes across launches and skips only one version', async () => {
  vi.useFakeTimers()
  let version = '0.11.1'
  const fetcher = vi.fn(async () => Response.json(latest(version)))
  vi.stubGlobal('fetch', fetcher)
  const first = start()
  expect(fetcher).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(START)
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(first.notify).toBe(false)
  version = '0.11.2'
  await vi.advanceTimersByTimeAsync(WEEK)
  expect(first.notify).toBe(true)
  first.remember('later')
  first.stop()
  const second = start()
  expect(second.notify).toBe(false)
  await vi.advanceTimersByTimeAsync(WEEK)
  expect(second.notify).toBe(true)
  second.remember('skip')
  second.setMode('every')
  expect(second.notify).toBe(false)
  version = '0.11.3'
  await vi.advanceTimersByTimeAsync(DAY)
  expect(second.notify).toBe(true)
})
it('retains cached downloads offline and discards requests after cancellation', async () => {
  vi.useFakeTimers()
  const client = start()
  const fetcher = vi.fn(async () => Response.json(latest()))
  vi.stubGlobal('fetch', fetcher)
  await client.check()
  fetcher.mockRejectedValueOnce(new Error('offline'))
  await client.check()
  expect(client.error).toBeTruthy()
  expect(client.available?.version).toBe('0.12.0')
  fetcher.mockResolvedValueOnce(Response.json(latest('0.13.0')))
  const pending = client.check()
  client.setMode('manual')
  await pending
  await vi.advanceTimersByTimeAsync(WEEK)
  expect(client.checking).toBe(false)
  expect(client.notify).toBe(false)
  expect(client.available?.version).toBe('0.12.0')
  const restarted = start()
  expect(restarted.mode).toBe('manual')
  expect(restarted.available?.version).toBe('0.12.0')
  fetcher.mockClear()
  await vi.advanceTimersByTimeAsync(WEEK)
  expect(fetcher).not.toHaveBeenCalled()
})
it('shows manual actions in About and opens only the selected download', async () => {
  const openRelease = vi.fn()
  vi.stubGlobal('desktop', { openRelease })
  vi.stubGlobal('fetch', async () => Response.json(latest('0.11.1')))
  const client = start()
  await client.check()
  const view = render(UpdateSettings, { client })
  await tick()
  client.setMode('every')
  expect(client.notify).toBe(false)
  expect(openRelease).not.toHaveBeenCalled()
  await view.getByRole('button', { name: 'Download for Mac' }).click()
  expect(openRelease).toHaveBeenCalledWith('0.11.1', 'Kept-0.11.1-arm64.dmg')
  await view.getByRole('button', { name: 'Skip this version' }).click()
  const check = document.getElementById('check-kept-updates')
  expect(document.activeElement).toBe(check)
  expect(client.skipped).toBe(true)
  await view.getByRole('button', { name: 'Show Kept 0.11.1' }).click()
  expect(client.skipped).toBe(false)
  expect(document.activeElement).toBe(check)
  await view.getByRole('button', { name: 'Remind me in a week' }).click()
  expect(document.activeElement).toBe(check)
  check?.click()
  await tick()
  expect(document.activeElement).toBe(check)
})

it('honours a second tab opting out while this tab waits for GitHub', async () => {
  vi.useFakeTimers()
  const first = start()
  const other = start()
  const fetcher = vi.fn(async () => Response.json(latest()))
  vi.stubGlobal('fetch', fetcher)
  const pending = first.check()
  other.setMode('manual')
  await pending
  expect(first.mode).toBe('manual')
  expect(first.available).toBeUndefined()
  fetcher.mockClear()
  await vi.advanceTimersByTimeAsync(WEEK)
  expect(fetcher).not.toHaveBeenCalled()
  other.setMode('every')
  window.dispatchEvent(new StorageEvent('storage', { key }))
  expect(first.mode).toBe('every')
})

it('restores phone focus to Display when the reminder is visible', async () => {
  await useViewport('phone')
  vi.stubGlobal('fetch', async () => Response.json(latest()))
  const client = start()
  await client.check()
  updates.current = client
  render(Grid, { tiles: [], onpick: () => {}, hidden: false })
  await tick()
  const trigger = document.querySelector<HTMLButtonElement>('[aria-controls="toolbar-mode-options"]')!
  expect(trigger.classList.contains('update-ready')).toBe(true)
  trigger.click()
  await tick()
  const item = document.querySelector<HTMLButtonElement>('#toolbar-mode-options button')!
  item.focus()
  expect(document.activeElement).toBe(item)
  item.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await tick()
  expect(document.activeElement === trigger).toBe(true)
})

it('downloads only on request, preserves separate installation consent and offers a Spotify review', async () => {
  const nativeUpdate = vi.fn(async (action: string) => ({
    phase: action === 'status' ? 'idle' : 'ready',
    version: '0.12.0',
  }))
  const plugin = vi.fn(async (action: string) =>
    action === 'list' || action === 'apply'
      ? { plugins: [{ id: 'spotify', repo: 'fixture/adapter', verified: false, sha: 'abcd1234' }] }
      : { mode: 'Update', repo: 'fixture/adapter', sha: 'abcd1234', token: 'reviewed' },
  )
  vi.stubGlobal('desktop', { nativeUpdate, plugin })
  vi.stubGlobal('fetch', async () => Response.json(latest()))
  const client = start()
  await client.check()
  const view = render(UpdateSettings, { client })
  await tick()
  expect(nativeUpdate).toHaveBeenCalledWith('status', '0.12.0')
  await view.getByRole('button', { name: 'Download in Kept' }).click()
  expect(nativeUpdate).toHaveBeenLastCalledWith('download', '0.12.0')
  await view.getByRole('button', { name: 'Check Spotify' }).click()
  expect(plugin).toHaveBeenLastCalledWith('update', 'spotify')
  await view.getByRole('button', { name: 'Review update' }).click()
  expect(plugin).toHaveBeenLastCalledWith('apply', 'reviewed')
  await expect.element(view.getByText('Update cancelled.')).toBeVisible()
  await view.getByRole('button', { name: 'Restart & Update' }).click()
  expect(nativeUpdate).toHaveBeenLastCalledWith('install', '0.12.0')
})

it('requires a separate action after a paired Pi prepares a release', async () => {
  const software = vi.fn(async (action: string) =>
    action === 'status'
      ? { phase: 'idle' }
      : action === 'prepare'
        ? { phase: 'ready', next: '0.12.1' }
        : { phase: 'installed', version: '0.12.1' },
  )
  vi.stubGlobal('desktop', { piSound: { status: async () => ({ paired: true }), software } })
  vi.stubGlobal('fetch', async () => Response.json(latest()))
  const client = start()
  await client.check()
  const view = render(UpdateSettings, { client })
  await tick()
  expect(software).not.toHaveBeenCalled()
  await view.getByRole('button', { name: 'Check & download' }).click()
  expect(software).toHaveBeenCalledTimes(2)
  expect(software).toHaveBeenLastCalledWith('prepare', undefined)
  cleanup()
  software.mockResolvedValueOnce({ phase: 'ready', next: '0.12.1' })
  const reopened = render(UpdateSettings, { client })
  await reopened.getByRole('button', { name: 'Check & download' }).click()
  expect(software).toHaveBeenLastCalledWith('status', undefined)
  await reopened.getByRole('button', { name: 'Update Pi' }).click()
  expect(software).toHaveBeenLastCalledWith('apply', '0.12.1')
})

it('points to a fresh update check when a cached release is superseded', async () => {
  vi.stubGlobal('desktop', { nativeUpdate: async () => ({ phase: 'changed' }) })
  vi.stubGlobal('fetch', async () => Response.json(latest()))
  const client = start()
  await client.check()
  const view = render(UpdateSettings, { client })
  await expect.element(view.getByText(/The release changed/)).toBeVisible()
  expect(view.getByRole('button', { name: 'Retry download' }).query()).toBeFalsy()
})
