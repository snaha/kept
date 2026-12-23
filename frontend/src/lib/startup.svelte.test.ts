import { afterEach, expect, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { cleanup, render } from 'vitest-browser-svelte'
import { desktop } from './desktop.svelte'
import Startup from './Startup.svelte'

const originalStatus = desktop.status
const music = '/fixture/Music'
const other = '/fixture/Other'
const button = (name: string) => page.getByRole('button', { name, exact: true })
function setup(defaultMusicFolderAvailable = true) {
  desktop.status = {
    phase: 'setup',
    engine: 'rust',
    error: '',
    onboarding: true,
    url: '',
    username: '',
    password: '',
    frame: true,
    build: { version: 'test', channel: 'preview', commit: '', branch: '', builtAt: '', runUrl: '' },
    profile: { name: 'example', label: 'Example', directory: '', existing: false, portable: true },
    musicFolder: '',
    musicFolders: [],
    defaultMusicFolder: music,
    defaultMusicFolderAvailable,
    source: '',
    canCopy: true,
  }
  const api = {
    profiles: async () => [],
    chooseFolder: vi.fn().mockResolvedValue(other),
    start: vi.fn().mockResolvedValue(desktop.status),
  }
  vi.stubGlobal('desktop', api)
  render(Startup, { onretry: vi.fn() })
  return api
}
afterEach(() => {
  cleanup()
  desktop.status = originalStatus
  vi.unstubAllGlobals()
})

test('changing the suggested folder replaces it only after a selection', async () => {
  const api = setup()
  api.chooseFolder.mockResolvedValueOnce('')
  await expect.element(button('More options')).toHaveAttribute('aria-expanded', 'false')
  await expect.element(button('Copy existing profile')).not.toBeInTheDocument()
  await button('Change').click()
  await expect.element(page.getByText(music)).toBeVisible()
  await button('Change').click()
  await button('Open my library').click()
  expect(api.start).toHaveBeenCalledWith({ source: 'folder', musicFolders: [other] })
})

test('keyboard disclosure keeps extra folders selected when closed', async () => {
  const api = setup()
  await button('Add another folder').click()
  await expect.element(page.getByText(other)).toBeVisible()
  const toggle = button('More options')
  toggle.element().focus()
  await userEvent.keyboard('{Enter}')
  await expect.element(button('Copy existing profile')).toBeVisible()
  await button('Hide options').click()
  await expect.element(toggle).toHaveAttribute('aria-expanded', 'false')
  await button('Open my library').click()
  expect(api.start).toHaveBeenCalledWith({ source: 'folder', musicFolders: [music, other] })
})

test('without a default folder, setup offers a picker and allows skipping in More options', async () => {
  const api = setup(false)
  await button('Choose music folder').click()
  await expect.element(button('Open my library')).toBeVisible()
  expect(api.start).not.toHaveBeenCalled()
  await button('More options').click()
  await button('Explore without music').click()
  expect(api.start).toHaveBeenCalledWith({ source: 'empty' })
})
