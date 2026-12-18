import { cleanup, render } from 'vitest-browser-svelte'
import { page } from 'vitest/browser'
import { afterEach, expect, test, vi } from 'vitest'
import SoundSettings from './sound-settings.svelte'

// The key and the agreement are one step: neither stands without the other, and a refused key changes nothing.
function setup({ available = true, refuse = false } = {}) {
  let hasKey = false
  const consents = { 'online-lookups': 'granted', acoustid: 'not-asked' }
  const status = () => ({ available, hasKey, canStoreKey: true })
  const setConsent = vi.fn(async ({ value }: { value: string }) => {
    consents.acoustid = value
    return consents
  })
  window.musicSound = {
    status: async () => status(),
    save: async () => {
      if (refuse) throw new Error('AcoustID does not accept your key')
      hasKey = true
      return status()
    },
    clear: async () => {
      hasKey = false
      return status()
    },
  }
  window.musicCatalog = { consent: async () => consents, setConsent } as unknown as NonNullable<Window['musicCatalog']>
  render(SoundSettings)
  return { setConsent, consents }
}
afterEach(() => {
  cleanup()
  delete window.musicSound
  delete window.musicCatalog
})
const key = () => page.getByLabelText('Your AcoustID key')
const add = () => page.getByRole('button', { name: 'Add key…' }).click()

test('a key turns it on with the consent, and turning it off takes both back', async () => {
  const { consents } = setup()
  await add()
  await expect.element(key()).toHaveFocus()
  await expect.element(page.getByRole('button', { name: 'Turn on' })).toBeDisabled()
  await key().fill('user-key-1')
  await page.getByRole('button', { name: 'Turn on' }).click()
  await expect.element(page.getByRole('status')).toHaveTextContent('On')
  await expect.element(page.getByRole('button', { name: 'Turn off and remove key' })).toHaveFocus()
  expect(consents.acoustid).toBe('granted')
  await page.getByRole('button', { name: 'Turn off and remove key' }).click()
  await add()
  await expect.element(key()).toHaveValue('')
  expect(consents.acoustid).toBe('denied')
})

test('a refused key says so, stays in the field and grants nothing', async () => {
  const { setConsent } = setup({ refuse: true })
  await add()
  await key().fill('user-key-1')
  await page.getByRole('button', { name: 'Turn on' }).click()
  await expect.element(page.getByRole('alert')).toHaveTextContent('AcoustID does not accept your key')
  await expect.element(key()).toHaveValue('user-key-1')
  expect(setConsent).not.toHaveBeenCalled()
})

test('a build that cannot do it shows nothing', async () => {
  setup({ available: false })
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(document.body.textContent).not.toContain('Recognise songs')
})
