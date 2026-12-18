import { cleanup, render } from 'vitest-browser-svelte'
import { afterEach, expect, it, vi } from 'vitest'
import { login, logout } from './api.svelte'
import { portrait } from './artist-portraits'
import ArtistPortrait from './artist-portrait.svelte'

const artist = {
  id: 'local:artist:fixture',
  rawId: 'artist:Fixture Portrait',
  title: 'Fixture Portrait',
  source: 'local',
  kind: 'artist',
  count: 1,
  available: true,
  cover: '',
  sub: '',
} as const

afterEach(() => {
  cleanup()
  logout()
  localStorage.clear()
  vi.unstubAllGlobals()
})

it('shares a local artist index and only resolves matching names', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        'subsonic-response': {
          status: 'ok',
          version: '1.16.1',
          user: { adminRole: false },
          artists: { index: [{ artist: [{ name: artist.title, coverArt: 'fixture-cover' }] }] },
        },
      }),
    ),
  )
  await login({ url: 'https://fixture.example', username: 'fixture', password: 'fixture' })
  vi.mocked(fetch).mockClear()
  const [found, missing] = await Promise.all([portrait(artist), portrait({ ...artist, title: 'missing' })])
  expect(found).toContain('id=fixture-cover')
  expect(missing).toBe('')
  expect(fetch).toHaveBeenCalledOnce()
})

it('shows initials, saves a custom portrait and restores the fallback on reset', async () => {
  const saveCover = vi.fn(async () => 'kept:' + 'a'.repeat(64))
  vi.stubGlobal('musicCatalog', { saveCover })
  const onartist = vi.fn()
  const view = render(ArtistPortrait, { artist, onartist })
  await view.getByText('FP').click()
  expect(onartist).toHaveBeenCalledOnce()
  await expect.element(view.getByText('FP')).toBeVisible()
  const input = view.container.querySelector('input')!
  const files = new DataTransfer()
  files.items.add(new File(['fixture'], 'fixture.png', { type: 'image/png' }))
  input.files = files.files
  input.dispatchEvent(new Event('change', { bubbles: true }))
  await view.getByRole('button', { name: /Reset picture/ }).click()
  expect(saveCover).toHaveBeenCalledOnce()
  expect(document.activeElement?.getAttribute('aria-label')).toContain('Choose picture')
  await expect.element(view.getByText('FP')).toBeVisible()
})
