import { afterEach, expect, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { cleanup, render } from 'vitest-browser-svelte'
import { tick } from 'svelte'
import { createUpdates, updates } from './updates.svelte'
import Settings from './Settings.svelte'
import { player } from './player.svelte'
import { desktop } from './desktop.svelte'
import { bg, clearBackground, importBackground } from './background.svelte'
import { loadCustom } from './background'

const WIDTH = 360
const HEIGHT = 560
const ORIGINAL_WIDTH = 1024
const ORIGINAL_HEIGHT = 768
const originalStatus = desktop.status
const ready: DesktopStatus = {
  phase: 'ready',
  engine: 'rust',
  error: '',
  onboarding: false,
  url: '',
  username: '',
  password: '',
  frame: true,
  build: { version: 'test', channel: 'test', commit: '', branch: '', builtAt: '', runUrl: '' },
  profile: { name: 'example', label: 'Example', directory: '', existing: false, portable: false },
  musicFolder: '',
  musicFolders: [],
  defaultMusicFolder: '',
  defaultMusicFolderAvailable: false,
  source: '',
  canCopy: false,
}
const open = (initialTab = 'library', onpair = vi.fn()) =>
  render(Settings, { initialTab, coversOnly: false, motion: true, onclose: vi.fn(), onpair })

afterEach(async () => {
  cleanup()
  desktop.status = originalStatus
  vi.unstubAllGlobals()
  await page.viewport(ORIGINAL_WIDTH, ORIGINAL_HEIGHT)
})

test('all six categories fit and reverse tab scrolls the focused control into the panel', async () => {
  await page.viewport(WIDTH, HEIGHT)
  vi.stubGlobal('desktop', { plugin: vi.fn(), profiles: async () => [] })
  vi.stubGlobal('musicCatalog', { onChange: () => () => {} })
  open('about')
  await tick()
  const tabs = document.querySelectorAll('[role=tab]')
  const frame = document.querySelector('.settings-dialog')!.getBoundingClientRect()
  expect(tabs).toHaveLength(6)
  for (const tab of tabs) {
    expect(tab.getBoundingClientRect().right).toBeLessThanOrEqual(frame.right)
    expect(tab.scrollWidth).toBeLessThanOrEqual(tab.clientWidth)
  }
  await userEvent.keyboard('{Shift>}{Tab}{/Shift}')
  const focus = document.activeElement!
  const panel = document.querySelector('#settings-panel')!.getBoundingClientRect()
  expect(focus.textContent).toContain('Third-party licences')
  expect(focus.getBoundingClientRect().bottom).toBeLessThanOrEqual(panel.bottom)
  expect(focus.getBoundingClientRect().top).toBeGreaterThanOrEqual(panel.top)
})

test('pairing is distinct from reset and disconnect defaults to cancel with a recoverable failure', async () => {
  const resetPhoneAccess = vi.fn(async () => {
    await new Promise(requestAnimationFrame)
    throw new Error('Restart unavailable')
  })
  vi.stubGlobal('desktop', { resetPhoneAccess, rustEngine: true, localPlaylists: async () => ({ lists: [] }) })
  desktop.status = ready
  const pair = vi.fn()
  const view = open('library', pair)
  const button = (name: string) => view.getByRole('button', { name })
  await button('Pair a phone').click()
  expect(pair).toHaveBeenCalledOnce()
  expect(document.querySelector('[aria-label="Playlist name"]')).toBeFalsy()
  const opener = button('Disconnect all phones…')
  await opener.click()
  await expect.element(button('Cancel')).toHaveFocus()
  await userEvent.keyboard('{Escape}')
  await expect.element(opener).toHaveFocus()
  expect(resetPhoneAccess).not.toHaveBeenCalled()
  await opener.click()
  await button('Disconnect and restart').click()
  await expect.element(view.getByRole('alert')).toHaveTextContent('Restart unavailable')
  expect(resetPhoneAccess).toHaveBeenCalledOnce()
  await expect.element(opener).toBeEnabled()
  await expect.element(opener).toHaveFocus()
})

test('the installed provider link focuses its Online section without starting sign-in', async () => {
  const plugin = async () => ({
    restart: false,
    plugins: [{ id: 'spotify', name: 'Spotify', enabled: true, verified: true }],
  })
  const connect = vi.fn()
  vi.stubGlobal('desktop', { plugin })
  vi.stubGlobal('musicProviders', { spotify: { connect } })
  const view = open('plugins')
  await view.getByRole('button', { name: 'Connect Spotify' }).click()
  await expect.element(view.getByRole('heading', { name: 'Spotify', exact: true })).toHaveFocus()
  expect(document.querySelector('#settings-tab-online')?.getAttribute('aria-selected')).toBe('true')
  expect(connect).not.toHaveBeenCalled()
})

test('invalid SVG or image data leaves the saved background intact and explains the paste error', async () => {
  const original = bg.material
  try {
    expect(await importBackground('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>')).toBe(true)
    const previous = bg.custom
    const saved = await (await loadCustom())?.text()
    const view = open('appearance')
    const field = view.getByRole('textbox', { name: 'Paste SVG or CSS background' })
    for (const invalid of ['<svg broken', 'data:image/png;base64,%%%']) {
      await field.fill(invalid)
      await userEvent.keyboard('{Tab}')
      await expect.element(field).toHaveAttribute('aria-invalid', 'true')
      await expect.element(view.getByRole('alert')).toHaveTextContent('Paste SVG')
      expect(bg.custom).toBe(previous)
      expect(await (await loadCustom())?.text()).toEqual(saved)
    }
  } finally {
    await clearBackground()
    bg.material = original
  }
})

test('cancel returns focus to the selected playlist action without mutating the playlist', async () => {
  const localPlaylists = vi.fn(async () => ({ lists: [{ id: 'one', name: 'Test list', count: 1 }] }))
  vi.stubGlobal('desktop', { localPlaylists, rustEngine: true })
  desktop.status = ready
  const view = open()
  await view.getByRole('combobox', { name: 'Local playlist' }).selectOptions('one')
  const remove = view.getByRole('button', { name: 'Delete', exact: true })
  await remove.click()
  const cancel = view.getByRole('button', { name: 'Cancel' })
  await expect.element(cancel).toHaveFocus()
  await cancel.click()
  await expect.element(remove).toHaveFocus()
  expect(localPlaylists).toHaveBeenCalledOnce()
  localPlaylists.mockResolvedValueOnce({ lists: [] })
  await remove.click()
  await view.getByRole('button', { name: 'Confirm delete' }).click()
  await expect.element(view.getByText('Playlist deleted.')).toHaveFocus()
})

test('an earlier image decode cannot replace a newer saved background', async () => {
  const original = bg.material
  const svg = (size: number) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"></svg>`
  let release!: () => void
  const delayed = new Promise<void>((resolve) => {
    release = resolve
  })
  const decode = vi.spyOn(HTMLImageElement.prototype, 'decode').mockReturnValueOnce(delayed)
  try {
    const old = importBackground(new Blob([svg(1)], { type: 'image/svg+xml' }))
    expect(await importBackground(svg(2))).toBe(true)
    release()
    expect(await old).toBeUndefined()
    expect(await (await loadCustom())?.text()).toEqual(svg(2))
  } finally {
    decode.mockRestore()
    release()
    await clearBackground()
    bg.material = original
  }
})

test('failed background deletion keeps the image and offers a retry', async () => {
  const original = bg.material
  const deletion = vi.spyOn(IDBObjectStore.prototype, 'delete')
  try {
    await importBackground('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>')
    const image = bg.custom
    const view = open('appearance')
    deletion.mockImplementationOnce(() => {
      throw new Error('storage offline')
    })
    const clear = view.getByRole('button', { name: 'Clear', exact: true })
    await clear.click()
    await expect.element(view.getByRole('alert')).toHaveTextContent('Couldn’t remove the background')
    expect(bg.custom).toBe(image)
    expect(await loadCustom()).toBeTruthy()
    await clear.click()
    await vi.waitFor(() => expect(bg.custom).toBe(''))
    expect(await loadCustom()).toBeUndefined()
  } finally {
    deletion.mockRestore()
    await clearBackground()
    bg.material = original
  }
})

test('an invalid drop does not interrupt a valid background write', async () => {
  const original = bg.material
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>'
  const put = IDBObjectStore.prototype.put
  const write = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(function (
    this: IDBObjectStore,
    value,
    key,
  ) {
    void importBackground(new Blob(['invalid'], { type: 'text/plain' }))
    return put.call(this, value, key)
  })
  try {
    expect(await importBackground(svg)).toBe(true)
    expect(write).toHaveBeenCalledOnce()
    expect(await (await loadCustom())?.text()).toEqual(svg)
    expect(await (await fetch(bg.custom)).text()).toEqual(svg)
  } finally {
    write.mockRestore()
    await clearBackground()
    bg.material = original
  }
})

test('Enter retries an unchanged paste after storage failure and clearing restores keyboard focus', async () => {
  const original = bg.material
  const write = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(() => {
    throw new Error('storage offline')
  })
  try {
    const view = open('appearance')
    const field = view.getByRole('textbox', { name: 'Paste SVG or CSS background' })
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>'
    await field.fill(svg)
    await userEvent.keyboard('{Tab}')
    await expect.element(view.getByRole('alert')).toHaveTextContent('Couldn’t save')
    await field.click()
    await userEvent.keyboard('{Enter}')
    await expect.element(field).toHaveValue('')
    expect(await (await loadCustom())?.text()).toEqual(svg)
    await view.getByRole('button', { name: 'Clear', exact: true }).click()
    await expect.element(view.getByRole('button', { name: 'Choose file' })).toHaveFocus()
  } finally {
    write.mockRestore()
    await clearBackground()
    bg.material = original
  }
})

test('emptying the queue while naming a playlist keeps the editor focused', async () => {
  const queue = player.queue
  try {
    vi.stubGlobal('desktop', { rustEngine: true, localPlaylists: async () => ({ lists: [] }) })
    desktop.status = ready
    player.queue = [
      {
        id: 'local:track:one',
        rawId: 'one',
        source: 'local',
        title: 'First',
        albumId: 'local:album:one',
        cover: '',
        available: true,
      },
    ]
    const view = open()
    const field = view.getByRole('textbox', { name: 'Playlist name' })
    await field.click()
    player.queue = []
    await tick()
    await expect.element(field).toHaveFocus()
    await expect.element(view.getByRole('button', { name: 'Save queue' })).toBeDisabled()
  } finally {
    player.queue = queue
  }
})

test('opening About directly mounts the reminder picker inside the Settings dialog', async () => {
  desktop.status = ready
  vi.stubGlobal('desktop', { plugin: async () => ({ plugins: [] }), profiles: async () => [] })
  const client = createUpdates({ version: '0.12.0', target: 'mac', automatic: true })
  updates.current = client
  try {
    open('about')
    await tick()
    expect(document.querySelector('dialog[open] [role=combobox][aria-label="Update reminders"]')).toBeTruthy()
  } finally {
    client.stop()
    updates.current = undefined
  }
})
