import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

const ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
const MAX_ID_LENGTH = 48
export const validAdapterId = id => typeof id === 'string' && ID.test(id) && id.length <= MAX_ID_LENGTH && id !== 'local'
const REQUIRED = ['status', 'connect', 'disconnect', 'library', 'command', 'playback']

// Trusted ESM extensions run in the main process. Import exactly the bytes verified here.
// The digest detects a torn install, not a malicious author.
export function installedAdapters(directory) {
  const root = path.join(directory, 'adapters')
  const adapters = new Map()
  let entries
  try { entries = readdirSync(root, { withFileTypes: true }) }
  catch (error) {
    if (error.code !== 'ENOENT') console.error('Kept: cannot read adapters', error.message)
    return adapters
  }
  for (const entry of entries) {
    const id = entry.name
    if (!entry.isDirectory() || !validAdapterId(id)) continue
    try {
      const folder = path.join(root, id)
      const digest = readFileSync(path.join(folder, 'enabled.sha256'), 'utf8').trim()
      const bytes = readFileSync(path.join(folder, 'adapter.mjs'))
      if (createHash('sha256').update(bytes).digest('hex') !== digest) throw new Error('Adapter checksum mismatch')
      const load = () => import(`data:text/javascript;base64,${bytes.toString('base64')}#${id}`)
      load.hash = digest
      adapters.set(id, load)
    } catch (error) {
      if (error.code !== 'ENOENT') console.error(`Kept: disabled ${id}`, error.message)
    }
  }
  return adapters
}

const text = value => typeof value === 'string' ? value : ''
function required(value) {
  if (!text(value).trim()) throw new Error('Missing plugin item ID or title')
  return value
}
function track(row) {
  return {
    id: required(row.id), title: required(row.title), artist: text(row.artist), album: text(row.album),
    duration: Number.isFinite(row.duration) && row.duration >= 0 ? row.duration : 0,
  }
}

function collection(source, kind, row) {
  const rawId = required(source === 'spotify' ? row.rawId : row.id)
  return {
    source, kind, rawId, id: `${source}:${kind}:${rawId}`, title: required(row.title),
    sub: text(row.sub), cover: /^https:\/\//.test(text(row.cover)) ? row.cover : '',
    count: Number.isSafeInteger(row.count) && row.count >= 0 ? row.count : 0,
    available: row.available !== false, addedAt: text(row.addedAt) || undefined,
    year: Number.isInteger(row.year) ? row.year : undefined,
  }
}

// Each service owns its initialization, subscription and teardown. A broken plugin
// cannot block the window or the registration of another provider.
export function startAdapter(id, load, context) {
  const legacy = id === 'spotify'
  const source = legacy ? id : `plugin:${id}`
  const abort = new AbortController()
  let instance
  let info
  const status = value => ({
    connected: value.connected === true, account: text(value.account), error: text(value.error),
    clientId: text(value.clientId), deviceId: text(value.deviceId), deviceName: text(value.deviceName), info,
  })
  const ready = Promise.resolve().then(load).then(async ({ manifest, createAdapter }) => {
    abort.signal.throwIfAborted()
    if (!legacy && (manifest?.apiVersion !== 1 || manifest.id !== id || !text(manifest.name).trim())) {
      throw new Error('Invalid library plugin manifest or unsupported API version')
    }
    const provider = createAdapter({
      ...context, signal: abort.signal,
      onChange: value => { if (!abort.signal.aborted && info) context.onChange(status(value)) },
    })
    instance = provider
    if (!legacy && (!REQUIRED.every(method => typeof provider[method] === 'function') || !!provider.devices !== !!provider.selectDevice)) throw new Error('Incomplete library plugin')
    info = {
      name: legacy ? 'Spotify' : manifest.name,
      devices: !!provider.devices && !!provider.selectDevice, search: !!provider.search, open: !!provider.open,
    }
    await provider.init?.()
    load.started = true
    return provider
  })
  const operations = {
    status: async provider => status(await provider.status()),
    connect: async (provider, clientId) => status(await (legacy ? provider.connect(clientId) : provider.connect())),
    disconnect: async provider => status(await provider.disconnect()),
    devices: async provider => (await provider.devices()).map(device => ({
      id: required(device.id), name: required(device.name), type: text(device.type),
    })),
    'select-device': async (provider, device) => status(await provider.selectDevice(device)),
    search: async (provider, query) => (await provider.search(query)).map(track),
    open: async (provider, ref) => { await provider.open(ref) },
    library: async (provider, request) => {
      const { kind, offset } = request
      if (!['albums', 'playlists', 'album', 'playlist'].includes(kind) || !Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid library request')
      let page
      try {
        page = await provider.library(request)
      } catch (error) {
        // Electron strips custom Error fields. Preserve the retry deadline as a plain result.
        if (Number.isFinite(error?.retryAfterMs) && error.retryAfterMs > 0) return { retryAfterMs: error.retryAfterMs }
        throw error
      }
      const next = page.next
      if (next !== undefined && (!Number.isSafeInteger(next) || next <= offset)) throw new Error('Invalid next library offset')
      if (kind === 'albums' || kind === 'playlists') {
        return { next, collections: page.collections.map(row => collection(source, kind.slice(0, -1), row)) }
      }
      return { next, tracks: page.tracks.map(track) }
    },
    command: async (provider, { action, value }) => {
      if (!['play', 'pause', 'resume', 'seek'].includes(action)) throw new Error('Invalid playback action')
      if (action === 'play') required(value)
      if (action === 'seek' && (!Number.isFinite(value) || value < 0)) throw new Error('Invalid seek time')
      const device = await provider.command(action, value)
      if (action === 'play') return info.devices ? required(device) : source
    },
    playback: async provider => {
      const state = await provider.playback()
      if (!state) return undefined
      if (Number.isFinite(state.retryAfterMs)) return { retryAfterMs: state.retryAfterMs }
      return {
        deviceId: info.devices ? text(state.deviceId) : source, playing: state.playing === true,
        progress: Number(state.progress) || 0, duration: Number(state.duration) || 0, trackId: text(state.trackId),
      }
    },
  }
  const dispose = async () => {
    if (abort.signal.aborted) return
    abort.abort()
    await instance?.dispose?.()
  }
  void ready.catch(error => {
    load.failed = true
    console.error(`Kept: ${id} initialization failed`, error.message)
    void dispose().catch(() => {})
  })
  return { ready, operations, dispose }
}
