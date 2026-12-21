import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

const ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
const MAX_ID_LENGTH = 48
const validKey = (key) => typeof key === 'string' && key.length <= MAX_ID_LENGTH && ID.test(key)
export const validAdapterId = (id) => validKey(id) && id !== 'local'
const REQUIRED = ['status', 'connect', 'disconnect', 'library', 'command', 'playback']

// Trusted ESM extensions run in the main process. Import exactly the bytes verified here.
// The digest detects a torn install, not a malicious author.
export function installedAdapters(directory) {
  const root = path.join(directory, 'adapters')
  const adapters = new Map()
  let entries
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch (error) {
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

const text = (value) => (typeof value === 'string' ? value : '')
function required(value) {
  if (!text(value).trim()) throw new Error('Missing plugin item ID or title')
  return value
}
const secureCover = (url) => typeof url === 'string' && /^https:\/\//.test(url)
function track(row) {
  return {
    id: required(row.id),
    ...(row.unavailableReason === undefined
      ? {}
      : {
          unavailableReason: ['market', 'restricted'].includes(row.unavailableReason)
            ? row.unavailableReason
            : 'unavailable',
        }),
    title: required(row.title),
    artist: text(row.artist),
    album: text(row.album),
    ...(secureCover(row.cover)
      ? {
          cover: row.cover,
          coverVariants: Array.isArray(row.coverVariants) ? row.coverVariants.filter(secureCover) : [],
        }
      : {}),
    ...(text(row.albumId).trim() ? { albumId: row.albumId } : {}),
    ...(Number.isSafeInteger(row.track) && row.track > 0 ? { track: row.track } : {}),
    ...(Number.isSafeInteger(row.disc) && row.disc > 0 ? { disc: row.disc } : {}),
    duration: Number.isFinite(row.duration) && row.duration >= 0 ? row.duration : 0,
  }
}

function collection(source, kind, row) {
  const rawId = required(row.id)
  return {
    ...(validKey(row.hiddenBy) ? { hiddenBy: row.hiddenBy } : {}),
    ...(text(row.indexGroup) ? { indexGroup: row.indexGroup } : {}),
    ...(text(row.revision) ? { revision: row.revision } : {}),
    source,
    kind,
    rawId,
    id: `${source}:${kind}:${rawId}`,
    title: required(row.title),
    sub: text(row.sub),
    cover: secureCover(row.cover) ? row.cover : '',
    count: Number.isSafeInteger(row.count) && row.count >= 0 ? row.count : 0,
    available: row.available !== false,
    addedAt: text(row.addedAt) || undefined,
    genres: Array.isArray(row.genres)
      ? [...new Set(row.genres.map((value) => text(value).trim()).filter(Boolean))]
      : undefined,
    favorite: row.favorite === true,
    year: Number.isInteger(row.year) ? row.year : undefined,
  }
}

const MAX_SETTINGS = 24
const MAX_LABEL = 100
const MAX_HELP = 400
function settingsOf(provider, settings) {
  if (settings === undefined) return []
  if (
    !Array.isArray(settings) ||
    settings.length > MAX_SETTINGS ||
    (settings.length && typeof provider.setSetting !== 'function')
  ) {
    throw new Error('Invalid plugin settings')
  }
  const keys = new Set()
  return settings.map((row) => {
    const key = text(row?.key)
    const label = text(row?.label).trim()
    const help = text(row?.help).trim()
    if (
      !validKey(key) ||
      keys.has(key) ||
      row.type !== 'toggle' ||
      typeof row.value !== 'boolean' ||
      !label ||
      label.length > MAX_LABEL ||
      help.length > MAX_HELP
    ) {
      throw new Error('Invalid plugin setting')
    }
    keys.add(key)
    return { type: 'toggle', key, label, help, value: row.value }
  })
}

function exclusionCounts(page) {
  const counts = {}
  for (const key of ['local', 'restricted', 'unsupported', 'unavailable', 'missing']) {
    const n = page.exclusions?.[key]
    if (Number.isSafeInteger(n) && n > 0) counts[key] = n
  }
  return Object.keys(counts).length ? { exclusions: counts } : {}
}

function cachePolicy(policy) {
  if (policy === undefined) return
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) throw new Error('Invalid cache policy')
  const result = {}
  for (const key of [
    'collectionsMs',
    'legacyListingMaxMs',
    'tracksMs',
    'sessionTracksMs',
    'maxSyncIntervalMs',
    'syncIntervalMs',
    'albumSyncMs',
    'savedSyncMs',
    'fastIndexMs',
    'playlistPageSize',
    'albumPageSize',
    'savedPageSize',
    'renewalWindowMs',
    'maxSyncPages',
    'indexIntervalMs',
  ]) {
    const value = policy[key]
    if (value === undefined) continue
    if (
      ((key === 'tracksMs' || key === 'collectionsMs') && value === 'persistent') ||
      (Number.isSafeInteger(value) && value >= 0)
    )
      result[key] = value
    else throw new Error('Invalid cache policy ' + key)
  }
  return result
}

// Each service owns its initialization, subscription and teardown. A broken plugin
// cannot block the window or the registration of another provider.
export function startAdapter(id, load, context) {
  let session
  let account
  const source = id === 'spotify' ? id : `plugin:${id}`
  const abort = new AbortController()
  let instance
  let info
  function status(value) {
    if (!value.connected || account !== value.account) session = undefined
    account = value.account
    // Optional controls must never prevent a session change reaching Kept.
    let settings = []
    let error = text(value.error)
    try {
      settings = settingsOf(instance, value.settings)
    } catch {
      error ||= 'Invalid plugin settings. Update the plugin to restore its controls.'
    }
    return {
      ...(value.usage
        ? {
            usage: Object.fromEntries(
              [
                'inventory',
                'tracks',
                'saved',
                'search',
                'playback',
                'devices',
                'other',
                'reused',
                'shared',
                'limited',
                ...(value.usage.sessionPlayback === undefined ? [] : ['sessionPlayback']),
                ...(value.usage.sessionActiveReads === undefined || value.usage.sessionIdleReads === undefined
                  ? []
                  : ['sessionActiveReads', 'sessionIdleReads']),
                ...(value.usage.stateReads === undefined
                  ? []
                  : ['stateReads', 'commands', 'deviceHits', 'sharedPlayback', 'playbackLimited', 'playbackQuota']),
              ].map((key) => [
                key,
                Number.isSafeInteger(value.usage[key]) && value.usage[key] >= 0 ? value.usage[key] : 0,
              ]),
            ),
          }
        : {}),
      settings,
      connected: value.connected === true,
      account: text(value.account),
      error,
      clientId: text(value.clientId),
      deviceId: text(value.deviceId),
      deviceName: text(value.deviceName),
      info,
    }
  }
  const ready = Promise.resolve()
    .then(load)
    .then(async ({ manifest, createAdapter }) => {
      abort.signal.throwIfAborted()
      if (manifest?.apiVersion !== 2 || manifest.id !== id || !text(manifest.name).trim()) {
        throw new Error('Invalid library plugin manifest or unsupported API version')
      }
      const provider = createAdapter({
        ...context,
        supportsSettings: true,
        signal: abort.signal,
        onChange: (value) => {
          if (!abort.signal.aborted && info) context.onChange(status(value))
        },
      })
      instance = provider
      if (
        !REQUIRED.every((method) => typeof provider[method] === 'function') ||
        !!provider.devices !== !!provider.selectDevice
      )
        throw new Error('Incomplete library plugin')
      const capabilities = { albums: true, playlists: true, seek: true, reportsEnd: false, replace: false }
      for (const key of Object.keys(capabilities)) {
        const value = provider.capabilities?.[key]
        if (value === undefined) continue
        if (typeof value !== 'boolean') throw new Error('Invalid plugin capability ' + key)
        capabilities[key] = value
      }
      if (!capabilities.albums && !capabilities.playlists) throw new Error('Plugin needs albums or playlists')
      const cache = cachePolicy(provider.capabilities?.cache)
      info = {
        ...capabilities,
        ...(cache ? { cache } : {}),
        name: manifest.name,
        devices: !!provider.devices && !!provider.selectDevice,
        search: !!provider.search,
        ...(provider.capabilities?.manualSearch === true ? { manualSearch: true } : {}),
        ...(Number.isSafeInteger(provider.capabilities?.queryLimit) && provider.capabilities.queryLimit > 0
          ? { queryLimit: provider.capabilities.queryLimit }
          : {}),
        open: !!provider.open,
      }
      await provider.init?.()
      abort.signal.throwIfAborted()
      load.started = true
      return provider
    })
  const operations = {
    status: async (provider) => status(await provider.status()),
    connect: async (provider, clientId) => status(await provider.connect(clientId)),
    disconnect: async (provider) => {
      session = undefined
      return status(await provider.disconnect())
    },
    devices: async (provider, refresh) =>
      (await provider.devices(refresh === true)).map((device) => ({
        id: required(device.id),
        name: required(device.name),
        type: text(device.type),
      })),
    'set-setting': async (provider, { key, value }) => {
      const { settings } = status(await provider.status())
      if (typeof value !== 'boolean' || !settings.some((setting) => setting.key === key))
        throw new Error('Unknown plugin setting or invalid value')
      return status(await provider.setSetting(key, value))
    },
    'select-device': async (provider, device) => status(await provider.selectDevice(device)),
    search: async (provider, { query, offset }) => {
      if (
        !info.search ||
        !text(query).trim() ||
        (info.queryLimit && query.length > info.queryLimit) ||
        !Number.isSafeInteger(offset) ||
        offset < 0
      )
        throw new Error('Invalid search request')
      try {
        const { tracks, next } = await provider.search(query, offset)
        if (next !== undefined && (!Number.isSafeInteger(next) || next <= offset))
          throw new Error('Invalid search offset')
        return { tracks: tracks.map(track), next }
      } catch (error) {
        if (Number.isFinite(error?.retryAfterMs) && error.retryAfterMs > 0) return { retryAfterMs: error.retryAfterMs }
        throw error
      }
    },
    open: async (provider, ref) => {
      await provider.open(ref)
    },
    library: async (provider, request) => {
      const { kind, offset } = request
      if (
        !['albums', 'playlists', 'saved', 'album', 'playlist'].includes(kind) ||
        !Number.isSafeInteger(offset) ||
        offset < 0
      )
        throw new Error('Invalid library request')
      if (kind === 'saved' ? !info.cache?.savedSyncMs : !info[kind.endsWith('s') ? kind : kind + 's'])
        throw new Error('Unsupported collection type')
      let page
      try {
        page = await provider.library(request)
      } catch (error) {
        if (request.background === true && (error?.code === 'unavailable' || error?.code === 'playlist'))
          return { unavailable: true }
        // Electron strips custom Error fields. Preserve the retry deadline as a plain result.
        if (Number.isFinite(error?.retryAfterMs) && error.retryAfterMs > 0)
          return { retryAfterMs: error.retryAfterMs, ...(error.code === 'quota' ? { quota: true } : {}) }
        throw error
      }
      const next = page.next
      if (next !== undefined && (!Number.isSafeInteger(next) || next <= offset))
        throw new Error('Invalid next library offset')
      if (kind === 'albums' || kind === 'playlists' || kind === 'saved') {
        if (page.unchanged === true) {
          if (!text(request.validator)) throw new Error('Missing library validator')
          return { unchanged: true }
        }
        const collections = page.collections.map((row) =>
          collection(source, kind === 'saved' ? 'playlist' : kind.slice(0, -1), row),
        )
        // Keep complete track lists out of the collection snapshot and its longer retention policy.
        const included = page.collections.flatMap((row, i) =>
          Array.isArray(row.tracks) && (row.tracks.length || exclusionCounts(row).exclusions)
            ? [{ id: collections[i].id, songs: row.tracks.map(track), ...exclusionCounts(row) }]
            : [],
        )
        return {
          next,
          ...(included.length ? { included } : {}),
          ...(text(page.validator) ? { validator: page.validator } : {}),
          collections,
        }
      }
      return { next, tracks: page.tracks.map(track), ...exclusionCounts(page) }
    },
    command: async (provider, { action, value, session: token }) => {
      if (!['play', 'pause', 'resume', 'seek'].includes(action)) throw new Error('Invalid playback action')
      if (action === 'seek' && !info.seek) throw new Error('This plugin cannot seek')
      if (action === 'play') required(value)
      if ((action === 'seek' || action === 'resume') && (!Number.isFinite(value) || value < 0))
        throw new Error('Invalid playback position')
      required(token)
      if (action === 'play') session = token
      if (session !== token) throw new Error('Playback session changed')
      const device = await provider.command(action, value)
      if (session !== token) throw new Error('Playback session changed')
      if (action === 'play') return info.devices ? required(device) : source
    },
    release: async (provider, token) => {
      if (!session || token !== session) return
      session = undefined
      await provider.release?.()
    },
    playback: async (provider, { session: token, purpose }) => {
      if (!session || token !== session) return
      if (!['active', 'idle', 'control'].includes(purpose)) throw new Error('Invalid playback purpose')
      const state = await provider.playback(purpose)
      if (token !== session) return
      if (!state) return undefined
      if (Number.isFinite(state.retryAfterMs)) return { retryAfterMs: state.retryAfterMs }
      if (info.devices && !text(state.deviceId).trim()) return undefined
      if (
        !text(state.trackId).trim() ||
        typeof state.playing !== 'boolean' ||
        !Number.isFinite(state.progress) ||
        state.progress < 0 ||
        !Number.isFinite(state.duration) ||
        state.duration < 0
      )
        return undefined
      return {
        uncertain: state.uncertain === true,
        ended: info.reportsEnd && state.ended === true && !state.playing,
        deviceId: info.devices ? state.deviceId : source,
        playing: state.playing === true,
        progress: state.progress,
        duration: state.duration,
        trackId: state.trackId,
      }
    },
  }
  const dispose = async () => {
    if (abort.signal.aborted) return
    abort.abort()
    await instance?.dispose?.()
  }
  void ready.catch((error) => {
    if (abort.signal.aborted) return
    load.failed = true
    console.error(`Kept: ${id} initialization failed`, error.message)
    void dispose().catch(() => {})
  })
  return { ready, operations, dispose }
}
