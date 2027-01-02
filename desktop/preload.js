// Credentials and startup state are read after the selected profile is ready.
import { contextBridge, ipcRenderer } from 'electron'
import { featuresFromArgv } from './feature-argument.js'
const features = featuresFromArgv(process.argv)
const rustEngine = features.has('rustEngine')
const desktopCall = async (name, ...args) => {
  const reply = await ipcRenderer.invoke(`desktop:${name}`, ...args)
  if (reply.error) throw new Error(reply.error)
  return reply.value
}
const catalogCall = async (operation, ...args) => {
  const reply = await ipcRenderer.invoke(`catalog:${operation}`, ...args)
  if (reply.error) throw new Error(reply.error)
  return reply.value
}
// The visualizer can mount long after the last show or minimize event.
let windowVisible = false
const visibilityListeners = new Set()
ipcRenderer.on('desktop:visibility', (_event, visible) => {
  windowVisible = visible
  for (const listener of visibilityListeners) listener(visible)
})
contextBridge.exposeInMainWorld('desktop', {
  nowPlaying: features.has('nowPlaying')
    ? {
        update: (item) => ipcRenderer.send('desktop:now-playing', item),
        listen: (callback) => {
          const listener = (_event, entry, action, seconds) => callback(entry, action, seconds)
          ipcRenderer.on('desktop:remote-command', listener)
          return () => ipcRenderer.off('desktop:remote-command', listener)
        },
      }
    : undefined,
  onWindowVisibility: (listener) => {
    visibilityListeners.add(listener)
    listener(windowVisible)
    return () => visibilityListeners.delete(listener)
  },
  limitCoverWarming: features.has('limitCoverWarming'),
  cancelDiscovery: () => desktopCall('cancel-discovery'),
  discoverAlbums: rustEngine ? undefined : (albumId) => desktopCall('discover-albums', albumId),
  status: () => desktopCall('status'),
  start: (options) => desktopCall('start', options),
  chooseFolder: () => desktopCall('choose-folder'),
  finishSetup: () => desktopCall('finish-setup'),
  macComputerName: process.platform === 'darwin' ? () => desktopCall('mac-computer-name') : undefined,
  nativeUpdate: (action, version) => desktopCall('native-update', action, version),
  openRelease: (version, file) => desktopCall('open-release', version, file),
  profiles: () => desktopCall('profiles'),
  switchProfile: (mode, name) => desktopCall('switch-profile', mode, name),
  showData: () => desktopCall('show-data'),
  changeFolder: (mode, folder) => desktopCall('change-folder', mode, folder),
  piSound:
    rustEngine && process.platform === 'darwin'
      ? {
          status: () => desktopCall('pi-status'),
          software: (action, version) => desktopCall('pi-update', action, version),
          send: (address, code) => desktopCall('pi-send', address, code),
          retry: () => desktopCall('pi-retry'),
          forget: () => desktopCall('pi-forget'),
        }
      : undefined,
  resetPhoneAccess: rustEngine ? () => desktopCall('reset-phone-access') : undefined,
  localPlaylists: rustEngine ? (request) => desktopCall('local-playlists', request) : undefined,
  acknowledgeImport: (id) => desktopCall('acknowledge-import', id),
  scanNative: rustEngine ? () => desktopCall('scan-native') : undefined,
  restart: () => desktopCall('restart'),
  rustEngine,
  library: rustEngine
    ? {
        albums: () => catalogCall('albums'),
        setTrait: (request) => catalogCall('set-trait', request),
        setFavorite: (request) => catalogCall('set-favorite', request),
        migrate: (request) => catalogCall('migrate', request),
        catalogAlbums: (request) => catalogCall('catalog-albums', ...(request === undefined ? [] : [request])),
        catalogAlbum: (request) => catalogCall('catalog-album', request),
        catalogSearch: (request) => catalogCall('catalog-search', request),
        playbackLinks: (request) => catalogCall('playback-links', request),
      }
    : undefined,
  switchEngine: (engine) => desktopCall('switch-engine', engine),
  plugin: (action, value) => desktopCall('plugin', action, value),
  lanIp: () => desktopCall('lan-ip'),
  setIcon: (id) => desktopCall('set-icon', id),
  setFrame: (on) => desktopCall('set-frame', on),
  lanShare: rustEngine ? undefined : () => desktopCall('lan-share'),
  onChange: (callback) => {
    const listener = (_event, value) => callback(value)
    ipcRenderer.on('desktop:changed', listener)
    return () => ipcRenderer.removeListener('desktop:changed', listener)
  },
})

exposeCatalog()

function exposeCatalog() {
  contextBridge.exposeInMainWorld('musicHistory', {
    stats: (query) => ipcRenderer.invoke('music-history:stats', query),
    write: (batch) => ipcRenderer.invoke('music-history:write', batch),
    list: (query) => ipcRenderer.invoke('music-history:list', query),
    clear: (scope) => ipcRenderer.invoke('music-history:clear', { scope }),
  })

  // The identity spine: decisions and consent, the catalog the window browses, and the review of its fields.
  contextBridge.exposeInMainWorld('musicCatalog', {
    albums: () => catalogCall('albums'),
    setTrait: (request) => catalogCall('set-trait', request),
    setFavorite: (request) => catalogCall('set-favorite', request),
    migrate: (request) => catalogCall('migrate', request),
    consent: () => catalogCall('consent'),
    setConsent: (request) => catalogCall('set-consent', request),
    activity: (request) => catalogCall('activity', ...(request === undefined ? [] : [request])),
    undo: (request) => catalogCall('undo', request),
    tool: (request) => catalogCall('tool', request),
    estimatedTraits: () => catalogCall('estimated-traits'),
    similarAlbums: (request) => catalogCall('similar-albums', request),
    catalogAlbums: (request) => catalogCall('catalog-albums', ...(request === undefined ? [] : [request])),
    catalogAlbum: (request) => catalogCall('catalog-album', request),
    catalogSearch: (request) => catalogCall('catalog-search', request),
    playbackLinks: (request) => catalogCall('playback-links', request),
    albumReview: (request) => catalogCall('album-review', request),
    setField: (request) => catalogCall('set-field', request),
    lockField: (request) => catalogCall('lock-field', request),
    undoField: (request) => catalogCall('undo-field', request),
    trackReview: (request) => catalogCall('track-review', request),
    applyTrackReview: (request) => catalogCall('apply-track-review', request),
    albumSuggestions: (request) => catalogCall('album-suggestions', request),
    applyAlbumSuggestions: (request) => catalogCall('apply-album-suggestions', request),
    openSongs: (request) => catalogCall('open-songs', request),
    songCounts: (request) => catalogCall('song-counts', request),
    songWindow: (request) => catalogCall('song-window', request),
    songSelection: (request) => catalogCall('song-selection', request),
    editSongs: (request) => catalogCall('edit-songs', request),
    continueSongEdit: (request) => catalogCall('continue-song-edit', request),
    undoSongEdit: (request) => catalogCall('undo-song-edit', request),
    saveCover: async (bytes) => {
      const reply = await ipcRenderer.invoke('covers:save', bytes)
      if (reply.error) throw new Error(reply.error)
      return reply.value
    },
    onChange: (callback) => {
      const listener = () => callback()
      ipcRenderer.on('catalog:changed', listener)
      return () => ipcRenderer.removeListener('catalog:changed', listener)
    },
    // A kept suggestion for one track changed. Nothing else did: only an open review of it needs to look again.
    onSuggestionsChange: (callback) => {
      const listener = (_event, change) => {
        if (typeof change?.assetId === 'string') callback(change.assetId)
      }
      ipcRenderer.on('catalog:suggestions-changed', listener)
      return () => ipcRenderer.removeListener('catalog:suggestions-changed', listener)
    },
  })

  const analysisCall = async (operation, request) => {
    const reply = await ipcRenderer.invoke(`analysis:${operation}`, request)
    if (reply.error) throw new Error(reply.error)
    return reply.value
  }
  // Background jobs: the window tells the library worker what the audio element is doing, so playback
  // is never starved, and shows how far the work has got.
  contextBridge.exposeInMainWorld('musicJobs', {
    reportPlayback: (report) => ipcRenderer.send('jobs:playback', report),
    status: async () => {
      const reply = await ipcRenderer.invoke('jobs:status')
      if (reply.error) throw new Error(reply.error)
      return reply.value
    },
    onChange: (callback) => {
      const listener = (_event, status) => callback(status)
      ipcRenderer.on('jobs:changed', listener)
      return () => ipcRenderer.removeListener('jobs:changed', listener)
    },
    // Sound analysis: how much of the collection has been heard, pause or resume it, or start it over.
    analysisCoverage: () => analysisCall('coverage'),
    pauseAnalysis: (paused) => analysisCall('pause', paused),
    restartAnalysis: () => analysisCall('restart'),
  })

  // The optional assistant. The key is typed once into Settings and kept by the main process: the window can learn that one exists.
  const assistantCall = async (operation, request) => {
    const reply = await ipcRenderer.invoke(`assistant:${operation}`, request)
    if (reply.error) throw new Error(reply.error)
    return reply.value
  }
  contextBridge.exposeInMainWorld('musicAssistant', {
    status: () => assistantCall('status'),
    save: (change) => assistantCall('save', change),
    ask: (request) => assistantCall('ask', request),
    cancel: (id) => assistantCall('cancel', id),
  })
  const momentCall = async (request) => {
    const reply = await ipcRenderer.invoke('moments:request', request)
    if (reply.error) throw new Error('Local sound analysis unavailable.')
    return reply.value
  }
  contextBridge.exposeInMainWorld('musicMoments', {
    status: () => momentCall({ kind: 'status' }),
    timeline: (id) => momentCall({ kind: 'timeline', id }),
    search: (text, id, end, weights, albumIds) => momentCall({ kind: 'search', text, id, end, weights, albumIds }),
    analyze: (id, end) => momentCall({ kind: 'analyze', id, end }),
  })

  // "Tidy up library", the run and what it found (desktop/tidy-up.js).
  const tidyCall = async (operation, request) => {
    const reply = await ipcRenderer.invoke(`tidy:${operation}`, request)
    if (reply.error) throw new Error(reply.error)
    return reply.value
  }
  contextBridge.exposeInMainWorld('musicTidy', {
    updatedAlbums: () => ipcRenderer.invoke('tidy:updated'),
    health: (action) => ipcRenderer.invoke('tidy:health', action),
    onHealth: (callback) => {
      const listener = (_event, state) => callback(state)
      ipcRenderer.on('tidy:health', listener)
      return () => ipcRenderer.removeListener('tidy:health', listener)
    },
    titles: (request) => tidyCall('titles', request),
    status: () => tidyCall('status'),
    start: (request) => tidyCall('start', request),
    stop: () => tidyCall('stop'),
    resume: () => tidyCall('resume'),
    close: () => tidyCall('close'),
    closeGrouping: () => tidyCall('close-grouping'),
    onChange: (callback) => {
      const listener = (_event, status) => callback(status)
      ipcRenderer.on('tidy:changed', listener)
      return () => ipcRenderer.removeListener('tidy:changed', listener)
    },
  })

  // Recognising songs by their sound. The AcoustID key is typed once into Settings and kept by the main process.
  const soundCall = async (operation, request) => {
    const reply = await ipcRenderer.invoke(`sound:${operation}`, request)
    if (reply.error) throw new Error(reply.error)
    return reply.value
  }
  contextBridge.exposeInMainWorld('musicSound', {
    status: () => soundCall('status'),
    save: (key) => soundCall('save', key),
    clear: () => soundCall('clear'),
  })

  function providerBridge(channel) {
    let session
    const call = async (operation, request) => {
      const reply = await ipcRenderer.invoke(`${channel}:${operation}`, request)
      if (reply.error) throw new Error(reply.error)
      return reply.value
    }
    return {
      status: () => call('status'),
      connect: (clientId) => call('connect', clientId),
      disconnect: () => call('disconnect'),
      devices: (refresh) => call('devices', refresh === true),
      setSetting: (key, value) => call('set-setting', { key, value }),
      selectDevice: (id) => call('select-device', id),
      open: (ref) => call('open', ref),
      library: (page) => call('library', page),
      search: (query, offset = 0) => call('search', { query, offset }),
      command: (action, value) => {
        if (action === 'play') session = crypto.randomUUID()
        return call('command', { action, value, session })
      },
      playback: (purpose) => call('playback', { session, purpose }),
      release: () => call('release', session),
      onChange: (callback) => {
        const listener = (_event, status) => callback(status)
        ipcRenderer.on(`${channel}:changed`, listener)
        return () => ipcRenderer.removeListener(`${channel}:changed`, listener)
      },
    }
  }

  const channels = [...features].filter((key) => key.startsWith('provider-'))
  if (channels.length)
    contextBridge.exposeInMainWorld(
      'musicProviders',
      Object.fromEntries(channels.map((channel) => [channel.slice('provider-'.length), providerBridge(channel)])),
    )
}
