import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render } from 'vitest-browser-svelte'
import DiscoverAlbums from './discover-albums.svelte'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('waits for explicit discovery and keeps retry available after failure', async () => {
  const discoverAlbums = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(['Test result'])
  vi.stubGlobal('desktop', { discoverAlbums })
  const screen = render(DiscoverAlbums, { albumId: 'album:fixture' })
  expect(discoverAlbums).not.toHaveBeenCalled()
  await screen.getByRole('button').click()
  expect(discoverAlbums).toHaveBeenCalledWith('album:fixture')
  await screen.getByRole('button', { name: 'Try again' }).click()
  await expect.element(screen.getByText('Test result')).toBeVisible()
})
