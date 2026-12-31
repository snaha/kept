import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { render, cleanup } from 'vitest-browser-svelte'
import { tick } from 'svelte'
import SpotifySettings from './provider-settings.svelte'
import { library, mountCollections } from './library.svelte'
import {
  initSpotify,
  disconnectSpotify,
  refreshSpotifyDevices,
  spotify,
  type SpotifyBridge,
  type SpotifyDevice,
  type SpotifyStatus,
} from './spotify.svelte'

const KEPT_CLIENT_ID = 'b'.repeat(32)
const OWN_CLIENT_ID = 'c'.repeat(32)
const SIGNED_OUT: SpotifyStatus = {
  connected: false,
  deviceId: '',
  account: '',
  deviceName: '',
  clientId: '',
  error: '',
}
const SIGNED_IN: SpotifyStatus = {
  ...SIGNED_OUT,
  connected: true,
  account: 'fixture-account',
  clientId: KEPT_CLIENT_ID,
}
const LAPTOP: SpotifyDevice = { id: 'fixture-laptop', name: 'Fixture laptop', type: 'Computer' }
const SPEAKER: SpotifyDevice = { id: 'fixture-speaker', name: 'Fixture speaker', type: 'Speaker' }

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

let connect: ReturnType<typeof vi.fn<SpotifyBridge['connect']>>
beforeEach(() => {
  Object.assign(spotify, {
    ...SIGNED_OUT,
    busy: false,
    connecting: false,
    signingOut: false,
    findingDevices: false,
    info: { name: 'Spotify', devices: true, open: true, search: true },
    suggestedMac: undefined,
    devicesError: '',
    libraryError: '',
    devices: [],
    results: [],
  })
  connect = vi.fn(async (clientId: string) => ({
    ...SIGNED_OUT,
    connected: true,
    account: 'fixture-account',
    clientId,
  }))
  vi.stubGlobal('musicProviders', { spotify: { connect, devices: async () => [] } })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const button = (name: string) =>
  [...document.querySelectorAll('button')].find((item) => item.textContent?.trim() === name)!
const field = () => document.querySelector<HTMLInputElement>('input[placeholder^="32 characters"]')!

test('with a known client ID, signing in is one button and the client ID stays tucked away', async () => {
  spotify.clientId = KEPT_CLIENT_ID
  render(SpotifySettings)
  await tick()
  expect(field().checkVisibility()).toBe(false)
  button('Connect Spotify').click()
  await vi.waitFor(() => expect(connect).toHaveBeenCalledWith(KEPT_CLIENT_ID))
  await vi.waitFor(() => expect(document.querySelector('[role="status"]')?.textContent).toContain('fixture-account'))
})

test('someone can still sign in with their own Spotify app', async () => {
  spotify.clientId = KEPT_CLIENT_ID
  render(SpotifySettings)
  await tick()
  document.querySelector('summary')!.click()
  await tick()
  const input = field()
  expect(input.checkVisibility()).toBe(true)
  input.value = ` ${OWN_CLIENT_ID} `
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await tick()
  button('Connect Spotify').click()
  await vi.waitFor(() => expect(connect).toHaveBeenCalledWith(OWN_CLIENT_ID))
})

test('without a known client ID, the field is shown and Connect waits for it', async () => {
  render(SpotifySettings)
  await tick()
  expect(document.querySelector('details')).toBeNull()
  expect(field().checkVisibility()).toBe(true)
  expect(button('Connect Spotify').disabled).toBe(true)
})

const picker = () => document.querySelector<HTMLSelectElement>('.spotify select')!
const pickerOptions = () => [...picker().options].map((option) => option.value).filter(Boolean)

test('signed in, the device picker is filled before it is opened and stays usable while devices load', async () => {
  Object.assign(spotify, SIGNED_IN)
  const answer = deferred<SpotifyDevice[]>()
  const devices = vi.fn(() => answer.promise)
  const selectDevice = vi.fn(async (id: string) => ({ ...SIGNED_IN, deviceId: id, deviceName: LAPTOP.name }))
  vi.stubGlobal('musicProviders', { spotify: { connect, devices, selectDevice } })
  render(SpotifySettings)
  await tick()
  expect(devices).toHaveBeenCalledTimes(1)
  expect(picker().disabled).toBe(false)
  answer.resolve([LAPTOP, SPEAKER])
  await vi.waitFor(() => expect(pickerOptions()).toEqual([LAPTOP.id, SPEAKER.id]))

  picker().value = LAPTOP.id
  picker().dispatchEvent(new Event('change', { bubbles: true }))
  await vi.waitFor(() => expect(selectDevice).toHaveBeenCalledWith(LAPTOP.id))
  await vi.waitFor(() => expect(picker().value).toBe(LAPTOP.id))
})

test('Find devices picks up a device that started later, and a late answer after sign-out lands nowhere', async () => {
  Object.assign(spotify, SIGNED_IN)
  const answers = [deferred<SpotifyDevice[]>(), deferred<SpotifyDevice[]>(), deferred<SpotifyDevice[]>()]
  let call = 0
  const devices = vi.fn(() => answers[call++].promise)
  vi.stubGlobal('musicProviders', { spotify: { connect, devices, disconnect: async () => SIGNED_OUT } })
  render(SpotifySettings)
  await tick()
  expect(devices).toHaveBeenCalledWith(false)
  answers[0].resolve([LAPTOP])
  await vi.waitFor(() => expect(pickerOptions()).toEqual([LAPTOP.id]))

  button('Find devices').click()
  await vi.waitFor(() => expect(button('Finding devices…').disabled).toBe(true))
  expect(devices).toHaveBeenLastCalledWith(true)
  answers[1].resolve([LAPTOP, SPEAKER])
  await vi.waitFor(() => expect(pickerOptions()).toEqual([LAPTOP.id, SPEAKER.id]))

  void refreshSpotifyDevices()
  await disconnectSpotify()
  answers[2].resolve([SPEAKER])
  await tick()
  expect(spotify.devices).toEqual([])
  expect(spotify.findingDevices).toBe(false)
})

test('Find devices clears its own alert after a successful retry', async () => {
  Object.assign(spotify, SIGNED_IN)
  const devices = vi
    .fn<SpotifyBridge['devices']>()
    .mockResolvedValueOnce([LAPTOP])
    .mockRejectedValueOnce(new Error('Fixture device search failed'))
    .mockResolvedValueOnce([LAPTOP, SPEAKER])
  vi.stubGlobal('musicProviders', { spotify: { devices } })
  const settings = render(SpotifySettings)
  await vi.waitFor(() => expect(pickerOptions()).toEqual([LAPTOP.id]))

  await settings.getByRole('button', { name: 'Find devices' }).click()
  await expect.element(settings.getByRole('alert')).toHaveTextContent('Fixture device search failed')
  await settings.getByRole('button', { name: 'Find devices' }).click()
  await vi.waitFor(() => expect(pickerOptions()).toEqual([LAPTOP.id, SPEAKER.id]))
  await expect.element(settings.getByRole('alert')).not.toBeInTheDocument()
})

test('Connect uses the current default after signing out of an older bundled client ID', async () => {
  const rotatedClientId = 'd'.repeat(KEPT_CLIENT_ID.length)
  Object.assign(spotify, SIGNED_IN)
  vi.stubGlobal('musicProviders', {
    spotify: {
      connect,
      devices: async () => [],
      disconnect: async () => ({ ...SIGNED_OUT, clientId: rotatedClientId }),
    },
  })
  const settings = render(SpotifySettings)
  await settings.getByRole('button', { name: 'Sign out' }).click()
  await settings.getByRole('button', { name: 'Connect Spotify' }).click()
  expect(connect).toHaveBeenCalledWith(rotatedClientId)
})

test('a library refresh failure shows the provider error and keeps retry available', async () => {
  Object.assign(spotify, SIGNED_IN)
  vi.stubGlobal('musicProviders', {
    spotify: {
      devices: async () => [],
      library: async () => {
        throw new Error('Incomplete library page')
      },
    },
  })
  render(SpotifySettings)
  await tick()
  button('Refresh library').click()
  await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toBe('Incomplete library page'))
  expect(button('Refresh library').disabled).toBe(false)
  expect(spotify.connected).toBe(true)
})

test('a plugin toggle restores hidden albums without a request and retains its value on write failure', async () => {
  const setting = { type: 'toggle' as const, key: 'hide', label: 'Hide restricted', value: true }
  const status = {
    ...SIGNED_OUT,
    connected: true,
    account: 'fixture',
    settings: [setting],
    info: { name: 'Spotify', devices: false, search: false, open: false, playlists: false },
  }
  const album = {
    source: 'spotify',
    kind: 'album',
    id: 'spotify:album:a',
    rawId: 'a',
    title: 'Fixture',
    available: true,
    count: 1,
    cover: '',
    sub: '',
  }
  const page = vi.fn(async () => ({
    collections: [album, { ...album, id: 'spotify:album:b', rawId: 'b', hiddenBy: 'hide' }],
  }))
  const setSetting = vi.fn(async (key: string, value: boolean) => ({
    ...status,
    settings: [{ ...setting, key, value }],
  }))
  vi.stubGlobal('musicProviders', {
    spotify: { status: async () => status, onChange: () => () => {}, library: page, setSetting },
  })
  const dispose = initSpotify(mountCollections)
  try {
    render(SpotifySettings)
    await vi.waitFor(() => expect(library.tiles).toEqual([album]))
    const toggle = document.querySelector<HTMLInputElement>('input[role="switch"]')!
    expect(toggle.checked).toBe(true)
    toggle.click()
    await vi.waitFor(() => expect(library.tiles).toHaveLength(2))
    expect(setSetting).toHaveBeenCalledWith('hide', false)
    expect(toggle.checked).toBe(false)
    setSetting.mockRejectedValueOnce(new Error('Write failed'))
    toggle.click()
    await vi.waitFor(() => expect(spotify.error).toBe('Write failed'))
    expect(toggle.checked).toBe(false)
    expect(spotify.collectionCount).toBe(2)
    toggle.click()
    await vi.waitFor(() => expect(library.tiles).toEqual([album]))
    expect(page).toHaveBeenCalledTimes(1)
  } finally {
    dispose()
  }
})

test('offers only a unique matching Mac, leaves the choice explicit and respects a saved device', async () => {
  Object.assign(spotify, SIGNED_IN)
  const mac = { ...LAPTOP, name: 'Fixture’s laptop' }
  const macComputerName = vi.fn(async () => "Fixture's Laptop")
  vi.stubGlobal('desktop', { macComputerName })
  const selectDevice = vi.fn(async (id: string) => ({ ...SIGNED_IN, deviceId: id, deviceName: mac.name }))
  const devices = vi.fn(async () => [mac, SPEAKER])
  vi.stubGlobal('musicProviders', { spotify: { devices, selectDevice } })
  render(SpotifySettings)
  await vi.waitFor(() => expect(button('Use this Mac')).toBeDefined())
  expect(selectDevice).not.toHaveBeenCalled()
  button('Use this Mac').click()
  await vi.waitFor(() => expect(picker().value).toBe(mac.id))
  expect(selectDevice).toHaveBeenCalledWith(mac.id)
  expect(button('Use this Mac')).toBeUndefined()
  await refreshSpotifyDevices(true)
  expect(macComputerName).toHaveBeenCalledTimes(1)
  expect(pickerOptions()).toEqual([mac.id, SPEAKER.id])
})

test('keeps the picker manual for duplicate computer names, speakers and failed name lookup', async () => {
  Object.assign(spotify, SIGNED_IN)
  const macComputerName = vi.fn(async () => LAPTOP.name)
  vi.stubGlobal('desktop', { macComputerName })
  const devices = vi.fn(async () => [LAPTOP, { ...LAPTOP, id: 'duplicate' }])
  vi.stubGlobal('musicProviders', { spotify: { devices } })
  render(SpotifySettings)
  await vi.waitFor(() => expect(pickerOptions()).toHaveLength(2))
  expect(button('Use this Mac')).toBeUndefined()
  devices.mockResolvedValue([{ ...SPEAKER, name: LAPTOP.name }])
  await refreshSpotifyDevices(true)
  expect(button('Use this Mac')).toBeUndefined()
  devices.mockResolvedValue([LAPTOP])
  macComputerName.mockRejectedValue(new Error('Unavailable'))
  await refreshSpotifyDevices(true)
  expect(button('Use this Mac')).toBeUndefined()
  expect(pickerOptions()).toEqual([LAPTOP.id])
})
