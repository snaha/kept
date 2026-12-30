import type { PairState } from './pi-link'
import { readJsonPreference, readPreference, writePreference } from './preferences'
import { SubsonicAPI } from 'subsonic-api'
import { serverUrl } from './connection-security'
import { randomId } from './random-id'
import { rememberLanShare, type LanShare } from './lan-catalog'
import { playbackResolver } from './playback-ref'
import { desktop } from './desktop.svelte'
import { isUploadedCover, uploadedCoverPath } from '../../../shared/covers.js'
import { rememberShareMode } from './control-mode.svelte'

type Creds = { url: string; username: string; password: string; controlSecret?: string }
let loginRevision = 0

export const session = $state<{
  api: SubsonicAPI | null
  base: string
  authQs: string
  username: string
  pairable?: boolean
  pairState?: PairState
  sound?: boolean
  sharedRust?: boolean
  nativeAudio: boolean
  mixedAudio?: boolean
  admin: boolean
  error: string
  controlSecret?: string
}>({
  api: null,
  base: '',
  authQs: '',
  username: '',
  nativeAudio: false,
  admin: false,
  error: '',
})

// subsonic-api resolves failed responses instead of throwing
export function ok<T extends { status: string }>(r: T): T {
  if (r.status === 'failed') throw new Error((r as { error?: { message: string } }).error?.message ?? 'request failed')
  return r
}

export function login(c: Creds) {
  return signIn(c)
}

const RETRY_DELAYS_MS = [200, 500]
const LOGIN_TIMEOUT_MS = 20000

async function startupFetch(input: RequestInfo | URL, init: RequestInit, signal: AbortSignal) {
  for (const delay of RETRY_DELAYS_MS) {
    signal.throwIfAborted()
    try {
      return await fetch(input, { ...init, signal })
    } catch (error) {
      if (!(error instanceof TypeError) || signal.aborted) throw error
      await new Promise<void>((resolve) => {
        const timer = setTimeout(finish, delay)
        function finish() {
          clearTimeout(timer)
          signal.removeEventListener('abort', finish)
          resolve()
        }
        signal.addEventListener('abort', finish, { once: true })
      })
    }
  }
  signal.throwIfAborted()
  return fetch(input, { ...init, signal })
}

export async function connectLocalServer(credentials: Creds, signal: AbortSignal) {
  const deadline = AbortSignal.timeout(LOGIN_TIMEOUT_MS)
  const attempt = signIn(credentials, undefined, AbortSignal.any([signal, deadline]))
  const mine = loginRevision
  try {
    await attempt
  } catch (error) {
    if (!signal.aborted && mine === loginRevision) logout()
    if (deadline.aborted) throw new Error('The local music server took too long to respond.')
    throw error
  }
}

async function signIn(c: Creds, share?: Partial<LanShare>, startup?: AbortSignal) {
  const mine = ++loginRevision
  session.error = ''
  const base = serverUrl(c.url)
  // ponytail: one salt per install keeps cover and stream URLs identical across runs, so the browser cache serves them
  const salt = readPreference('auth.salt') || randomId()
  writePreference('auth.salt', salt)
  const api = new SubsonicAPI({
    url: base,
    auth: { username: c.username, password: c.password },
    salt,
    reuseSalt: true,
    fetch: (input, init) =>
      startup
        ? startupFetch(input, { ...init, redirect: 'error' }, startup)
        : fetch(input, { ...init, redirect: 'error' }),
  })
  const r = await api.ping() // the library resolves failures, so check status ourselves
  if (r.status === 'failed') throw new Error(r.error.message)
  // ponytail: capture the token/salt query once so cover and stream URLs can be built synchronously
  const u = new URL(await api.getCoverArtURL({ id: '-' }))
  u.searchParams.delete('id')
  if (mine !== loginRevision) return
  const nativeAudio =
    (window.desktop ? Boolean(startup && window.desktop.rustEngine) : base === location.origin) &&
    'keptNative' in r &&
    r.keptNative === true
  const mixedAudio = Boolean(
    startup && window.desktop?.rustEngine && window.musicProviders && 'keptMixed' in r && r.keptMixed === true,
  )
  if (window.desktop?.rustEngine && !nativeAudio && !mixedAudio) throw new Error('Native playback is unavailable.')
  const desktopUser = startup ? ok(await api.getUser({ username: c.username })).user : undefined
  startup?.throwIfAborted()
  startup = undefined
  if (mine !== loginRevision) return
  const lan =
    share !== undefined &&
    !window.desktop &&
    c.username === 'share' &&
    share.origin === location.origin &&
    share.server === base &&
    typeof share.key === 'string' &&
    share.key
      ? { origin: share.origin, server: share.server, key: share.key }
      : undefined
  if (!window.desktop) playbackResolver.clear()
  rememberLanShare(lan)
  session.base = base
  session.authQs = u.searchParams.toString()
  session.username = c.username
  session.admin = false
  session.controlSecret = c.controlSecret
  session.pairState = undefined
  session.pairable =
    !window.desktop &&
    location.protocol === 'https:' &&
    base === location.origin &&
    'keptPair' in r &&
    r.keptPair === true
  session.sound = Boolean(
    (window.desktop ? nativeAudio || mixedAudio : base === location.origin) && 'keptSound' in r && r.keptSound === true,
  )
  session.sharedRust = 'keptShared' in r && r.keptShared === true
  session.nativeAudio = nativeAudio
  session.mixedAudio = mixedAudio
  session.api = api
  const admin = (desktopUser ?? ok(await api.getUser({ username: c.username })).user).adminRole
  if (mine !== loginRevision) return
  session.admin = admin
  writePreference(
    'creds',
    JSON.stringify({ url: c.url, username: c.username, password: c.password, controlSecret: c.controlSecret, lan }),
  )
}

export function logout() {
  loginRevision++
  rememberLanShare(undefined)
  if (!window.desktop) playbackResolver.clear()
  writePreference('creds', null)
  session.controlSecret = undefined
  session.pairable = false
  session.pairState = undefined
  session.sound = false
  session.sharedRust = false
  session.nativeAudio = false
  session.mixedAudio = false
  session.api = null
}

export async function restore() {
  session.error = ''
  const failed = (error: unknown) => {
    logout()
    session.error = error instanceof Error ? error.message : 'Login failed'
  }
  const restoreAccount = async (c: Creds, share?: Partial<LanShare>) => {
    const attempt = signIn(c, share)
    const mine = loginRevision
    await attempt.catch((error) => {
      if (mine === loginRevision) failed(error)
    })
  }
  // HTTP links are supported for the user's trusted home network or Tailscale.
  const h = new URLSearchParams(location.hash.slice(1))
  if (h.get('u') && h.get('p') && h.get('s')) {
    history.replaceState(undefined, '', location.pathname)
    const server = h.get('s')!
    const controlSecret = h.get('m') === 'control' ? h.get('c') || undefined : undefined
    await restoreAccount(
      { url: server, username: h.get('u')!, password: h.get('p')!, controlSecret },
      { origin: h.get('origin') ?? undefined, key: h.get('catalog') ?? undefined, server },
    )
    // Only the sign-in this link made switches the phone to Control: a failed or overtaken one leaves it alone.
    if (controlSecret && session.api && session.controlSecret === controlSecret) rememberShareMode('control')
    return
  }
  // the desktop app injects its local server and account; otherwise use what the user typed last time
  if (window.desktop) {
    const status = await window.desktop.status()
    if (status.phase === 'ready') await connectLocalServer(status, new AbortController().signal)
    return
  }
  const saved = readJsonPreference<Partial<Creds> & { lan?: Partial<LanShare> }>('creds', {})
  if (
    saved &&
    typeof saved.url === 'string' &&
    typeof saved.username === 'string' &&
    typeof saved.password === 'string'
  ) {
    const controlSecret = typeof saved.controlSecret === 'string' ? saved.controlSecret : undefined
    await restoreAccount(
      { url: saved.url, username: saved.username, password: saved.password, controlSecret },
      saved.lan,
    )
  }
}

export const coverUrl = (id: string | undefined, size = 300) =>
  isUploadedCover(id) && (window.desktop || !session.sharedRust)
    ? uploadedCoverPath(id)
    : id
      ? window.desktop?.rustEngine && desktop.status?.capabilities?.sharedCatalog
        ? '/shared-cover?id=' + encodeURIComponent(id)
        : `${session.base}/rest/getCoverArt?id=${encodeURIComponent(id)}&size=${size}&${session.authQs}`
      : ''

export const streamUrl = (id: string) => `${session.base}/rest/stream?id=${encodeURIComponent(id)}&${session.authQs}`
