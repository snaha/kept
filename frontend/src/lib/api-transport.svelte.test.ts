import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from 'vitest-browser-svelte'
import { tick } from 'svelte'
import { connectLocalServer, login, logout, restore, session } from './api.svelte'
import { setShareMode, startControlClient } from './control-client.svelte'
import ControlSwitch from './ControlSwitch.svelte'
import Login from './Login.svelte'

const SERVER = 'https://library.example/music'
const LAN_SERVER = 'http://192.168.1.10:4533'
const CREDS = { url: SERVER, username: 'share', password: 'synthetic-password' }
const requests: { url: string; init?: RequestInit }[] = []
let originalUrl = ''

beforeEach(() => {
  originalUrl = location.href
  localStorage.clear()
  logout()
  session.error = ''
  session.admin = false
  vi.stubGlobal('desktop', undefined)
  requests.length = 0
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      requests.push({ url, init })
      if (url.endsWith('/auth/login')) return Response.json({ token: 'native-token' })
      return Response.json({
        'subsonic-response': {
          status: 'ok',
          version: '1.16.1',
          user: { username: 'share', adminRole: false },
        },
      })
    }),
  )
})
afterEach(() => {
  cleanup()
  logout()
  session.error = ''
  history.replaceState(undefined, '', originalUrl)
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function fragment(url: string, extra: Record<string, string> = {}) {
  const hash = new URLSearchParams({ u: CREDS.username, p: CREDS.password, s: url, ...extra })
  history.replaceState(undefined, '', `${location.pathname}${location.search}#${hash}`)
}

describe('credential destinations', () => {
  for (const server of [
    'ftp://library.example',
    'javascript:alert(1)',
    'https://user:password@library.example',
    `${SERVER}?token=secret`,
    `${SERVER}#fragment`,
  ]) {
    it(`rejects invalid server URL ${server} before sending credentials`, async () => {
      await expect(login({ ...CREDS, url: server })).rejects.toThrow('server URL')
      expect(requests).toHaveLength(0)
      expect(localStorage.length).toBe(0)
    })
  }
  for (const server of [SERVER, LAN_SERVER, 'http://100.64.1.10:4533']) {
    it(`logs in to ${server} and rejects redirects for REST and native authentication`, async () => {
      await login({ ...CREDS, url: server })
      expect(session.username).toBe('share')
      expect(session.base).toBe(server)
      expect(session.admin).toBe(false)
      await expect(session.api!.navidromeSession()).resolves.toEqual({ token: 'native-token' })
      expect(requests.some((request) => request.url === `${server}/auth/login`)).toBe(true)
      expect(requests.every((request) => request.url.startsWith(`${server}/`))).toBe(true)
      expect(requests.every((request) => request.init?.redirect === 'error')).toBe(true)
      expect(JSON.parse(localStorage.getItem('creds')!)).toEqual({ ...CREDS, url: server })
    })
  }
  it('logs in on an HTTP phone with getRandomValues but no randomUUID', async () => {
    vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) })
    await login({ ...CREDS, url: LAN_SERVER })
    expect(session.base).toBe(LAN_SERVER)
    expect(localStorage.getItem('auth.salt')).toMatch(/^[a-f0-9]{32}$/)
    expect(new URLSearchParams(session.authQs).get('s')).toBe(localStorage.getItem('auth.salt'))
  })
  it('preserves desktop restore from its local status endpoint', async () => {
    vi.stubGlobal('desktop', { status: async () => ({ ...CREDS, phase: 'ready', url: 'http://127.0.0.1:4533' }) })
    await restore()
    expect(session.base).toBe('http://127.0.0.1:4533')
    expect(session.error).toBe('')
    expect(requests.length).toBeGreaterThan(0)
  })
})

describe('shared and saved credential restoration', () => {
  it('allows computer control only after opening a Control link with its own secret', async () => {
    const controlSecret = 'fixture-control'
    localStorage.setItem('share.phone', JSON.stringify({ mode: 'control', password: CREDS.password }))
    fragment(LAN_SERVER, { m: 'library' })
    await restore()
    const socket = vi.fn(() => ({ close() {} }) as WebSocket)
    const stop = startControlClient(socket)
    const { container } = render(ControlSwitch)
    try {
      setShareMode('control')
      await tick()
      expect(container.querySelector('[role=radio]')).toBeNull()
      expect(socket).not.toHaveBeenCalled()

      fragment(LAN_SERVER, { m: 'control', c: controlSecret })
      await restore()
      await tick()
      expect(container.textContent).toContain('Computer')
      expect(socket).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(`/control?c=${controlSecret}`))
      expect(requests.every((request) => !request.url.includes(controlSecret))).toBe(true)

      fragment(LAN_SERVER)
      await restore()
      await tick()
      expect(container.querySelector('[role=radio]')).toBeNull()
      expect(session.controlSecret).toBeUndefined()
      expect(socket).toHaveBeenCalledOnce()
    } finally {
      stop()
    }
  })
  for (const server of [LAN_SERVER, SERVER]) {
    for (const source of ['fragment', 'saved']) {
      it(`restores ${source} credentials for ${server}`, async () => {
        if (source === 'fragment') fragment(server)
        else localStorage.setItem('creds', JSON.stringify({ ...CREDS, url: server }))
        await restore()
        expect(session.username).toBe('share')
        expect(session.base).toBe(server)
        expect(session.api).toBeTruthy()
        expect(session.error).toBe('')
        expect(location.hash).toBe('')
      })
    }
  }
  it('clears a rejected sharing fragment and shows its error on Login', async () => {
    fragment('ftp://library.example')
    await restore()
    expect(requests).toHaveLength(0)
    expect(location.hash).toBe('')
    expect(session.api).toBeFalsy()
    const view = render(Login)
    await expect.element(view.getByRole('alert')).toHaveTextContent('Use a server URL')
  })
})

describe('local startup', () => {
  it('recovers a dropped ping and releases the startup signal before browsing', async () => {
    const owner = new AbortController()
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError('offline'))
    await connectLocalServer(CREDS, owner.signal)
    owner.abort()
    expect(session.api).toBeTruthy()
    await session.api!.ping()
    expect(requests.at(-1)?.init?.signal).toBeFalsy()
  })

  it('bounds retries and lets a manual attempt succeed', async () => {
    const owner = new AbortController()
    const network = vi.mocked(fetch)
    const transport = network.getMockImplementation()!
    network.mockRejectedValue(new TypeError('offline'))
    await expect(connectLocalServer(CREDS, owner.signal)).rejects.toThrow()
    expect(network).toHaveBeenCalledTimes(3)
    expect(session.api).toBeFalsy()
    network.mockImplementation(transport)
    await connectLocalServer(CREDS, owner.signal)
    expect(session.api).toBeTruthy()
  })

  it('clears a previous connection on timeout', async () => {
    await login(CREDS)
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort())
    await expect(connectLocalServer(CREDS, new AbortController().signal)).rejects.toThrow('took too long')
    expect(session.api).toBeFalsy()
  })

  it('cancels backoff when the profile changes', async () => {
    const owner = new AbortController()
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError('offline'))
    const attempt = connectLocalServer(CREDS, owner.signal)
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce())
    owner.abort()
    await expect(attempt).rejects.toThrow()
    expect(fetch).toHaveBeenCalledOnce()
    expect(session.api).toBeFalsy()
  })
})
