import type { Song } from '../../../plugins/library-plugin'
import type { Collection, ProviderSource, Source, Track } from './music'
import type { ProviderCommands } from './provider-adapter'

export type ProviderStatus = { info?: ProviderInfo; connected: boolean; account: string; clientId: string; deviceId: string; deviceName: string; error: string }
export type ProviderDevice = { id: string; name: string; type: string }
export type ProviderBridge = ProviderCommands & {
  open?(request: { kind: string; id: string }): Promise<void>
  library?(request: LibraryRequest): Promise<LibraryPage>
  status(): Promise<ProviderStatus>
  connect(clientId: string): Promise<ProviderStatus>
  disconnect(): Promise<ProviderStatus>
  devices(): Promise<ProviderDevice[]>
  selectDevice(id: string): Promise<ProviderStatus>
  search(query: string): Promise<Song[]>
  onChange(callback: (status: ProviderStatus) => void): () => void
}

type LibraryRequest = { kind: 'albums' | 'playlists' | 'album' | 'playlist'; id?: string; offset: number }
type ProviderInfo = { name: string; devices: boolean; search: boolean; open: boolean }
const CHECK_OWNER_MS = 1000
type LibraryPage = { retryAfterMs?: number; collections?: Collection[]; tracks?: Song[]; next?: number }

// A separate session owns each provider's library, device list and outstanding operations.
function createProvider(source: ProviderSource, name: string, bridgeFor: () => ProviderBridge | undefined) {
  const state = $state({
    info: { name, devices: source === 'spotify', search: true, open: source === 'spotify' } as ProviderInfo,
    available: false, connected: false, account: '', clientId: '', deviceId: '', deviceName: '', error: '',
    refreshing: false, collectionCount: 0, libraryError: '', devicesError: '',
    devices: [] as ProviderDevice[], results: [] as Track[], busy: false, connecting: false, signingOut: false, findingDevices: false,
  })

  const ready = () => state.connected && (!state.info.devices || !!state.deviceId) && !state.signingOut
  const toTrack = (item: Song): Track => ({
    id: `${source}:track:${item.id}`, source, rawId: item.id, catalogRef: { kind: source, id: item.id },
    title: item.title, artist: item.artist, album: item.album, duration: item.duration, cover: '', available: true,
  })

  let accountGeneration = 0
  let refreshGeneration = 0
  let publish: ((items: Collection[]) => void) | undefined

  const waiting = new Set<() => void>()
  async function readPage(request: LibraryRequest, current: () => boolean, wait = true) {
    const bridge = bridgeFor()
    if (!bridge?.library) return
    while (current()) {
      const page = await bridge.library(request)
      if (!current()) return
      if (!page.retryAfterMs) return page
      if (!wait) throw new Error(`${state.info.name} is rate-limiting requests. Try again later.`)
      const until = Date.now() + Math.max(CHECK_OWNER_MS, page.retryAfterMs)
      while (current() && Date.now() < until) {
        await new Promise<void>(resolve => {
          const wake = () => {
            clearTimeout(timer)
            waiting.delete(wake)
            resolve()
          }
          const timer = setTimeout(wake, Math.min(CHECK_OWNER_MS, until - Date.now()))
          waiting.add(wake)
        })
      }
    }
  }

  function clearLibrary() {
    for (const wake of waiting) wake()
    state.collectionCount = 0
    accountGeneration++
    refreshGeneration++
    state.refreshing = false
    state.libraryError = ''
    publish?.([])
  }

  async function refresh() {
    const bridge = bridgeFor()
    if (!bridge?.library || !state.connected) return
    const firstLoad = !state.collectionCount
    const mine = ++refreshGeneration
    state.refreshing = true
    state.libraryError = ''
    const items = new Map<string, Collection>()
    try {
      for (const kind of ['albums', 'playlists'] as const) {
        let offset = 0
        while (true) {
          const page = await readPage({ kind, offset }, () => mine === refreshGeneration)
          if (!page || mine !== refreshGeneration) return
          for (const tile of page.collections ?? []) items.set(tile.id, tile)
          // On first connection show the first page promptly. A refresh keeps the
          // previous snapshot until both lists finish successfully.
          if (firstLoad && !state.collectionCount && items.size) {
            state.collectionCount = items.size
            publish?.([...items.values()])
          }
          if (page.next === undefined) break
          offset = page.next
        }
      }
      if (!firstLoad || state.collectionCount !== items.size) publish?.([...items.values()])
      state.collectionCount = items.size
    } catch (error) {
      if (mine === refreshGeneration) state.libraryError = errorMessage(error)
    } finally {
      if (mine === refreshGeneration) state.refreshing = false
    }
  }

  async function* pages(tile: Collection, current = () => true, wait = false): AsyncGenerator<Track[]> {
    const bridge = bridgeFor()
    if (tile.source !== source || !bridge?.library || !state.connected || tile.kind === 'artist') throw new Error(`${state.info.name} is disconnected.`)
    const mine = accountGeneration
    let offset = 0
    while (mine === accountGeneration) {
      const page = await readPage({ kind: tile.kind, id: tile.rawId, offset }, () => mine === accountGeneration && current(), wait)
      if (!page || mine !== accountGeneration || !current()) return
      const tracks = (page.tracks ?? []).map(item => {
        const track = toTrack(item)
        return tile.kind === 'album' ? { ...track, album: tile.title, albumId: tile.id } : track
      })
      if (tracks.length) yield tracks
      if (page.next === undefined) return
      offset = page.next
    }
  }

  let deviceSearch = 0
  const apply = (status: ProviderStatus) => {
    if (status.info) state.info = status.info
    const accountChanged = status.account !== state.account || status.connected !== state.connected
    state.connected = status.connected
    state.account = status.account
    state.clientId = status.clientId
    state.deviceId = status.deviceId
    state.deviceName = status.deviceName
    state.error = status.error
    if (!status.connected || accountChanged) {
      clearLibrary()
      if (status.connected) void refresh()
      deviceSearch++
      state.findingDevices = false
      state.devicesError = ''
      state.devices = []
      state.results = []
    }
  }
  const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error)
  const failure = (error: unknown) => { state.error = errorMessage(error) }

  function init(onCollections?: (items: Collection[]) => void) {
    const bridge = bridgeFor()
    state.available = !!bridge
    if (!bridge) return () => {}
    publish = onCollections
    const initialOperation = operation
    let initial = true
    const dispose = bridge.onChange(status => {
      initial = false
      apply(status)
    })
    void bridge.status().then(status => {
      if (initial && operation === initialOperation) apply(status)
    }).catch(error => { if (initial && operation === initialOperation) failure(error) })
    return () => {
      initial = false
      dispose()
      operation++
      state.busy = state.connecting = state.signingOut = false
      apply({ connected: false, account: '', deviceId: '', deviceName: '', clientId: '', error: '' })
      publish = undefined
    }
  }
  let operation = 0
  async function run<T>(task: (bridge: ProviderBridge) => Promise<T>, publish: (value: T) => void, { connecting = false, signingOut = false, supersede = false } = {}) {
    const bridge = bridgeFor()
    if (!bridge || (state.busy && !supersede)) return
    const mine = ++operation
    state.busy = true
    state.connecting = connecting
    state.signingOut = signingOut
    state.error = ''
    try {
      const value = await task(bridge)
      if (mine !== operation) return
      publish(value)
      return true
    } catch (error) {
      if (mine === operation) failure(error)
    } finally {
      if (mine === operation) {
        state.busy = false
        state.connecting = false
        state.signingOut = false
      }
    }
  }
  const connect = async (clientId: string) => {
    const connected = await run(bridge => bridge.connect(clientId.trim()), apply, { connecting: true })
    if (connected) await findDevices()
  }
  // The player gives up playback before the sign-in is dropped: no poll or command outlives the token.
  let release: (() => Promise<void>) | undefined
  const onSignOut = (handler: (() => Promise<void>) | undefined) => { release = handler }
  const disconnect = () => run(async bridge => {
    await release?.()
    return bridge.disconnect()
  }, apply, { signingOut: true })
  const cancel = () => run(bridge => bridge.disconnect(), apply, { supersede: true })
  // Finding devices runs beside other provider work, so it never disables the picker. The latest search lands,
  // and none lands after sign-out.
  async function findDevices() {
    const bridge = bridgeFor()
    if (!bridge || !state.connected || !state.info.devices) return
    const mine = ++deviceSearch
    state.findingDevices = true
    try {
      const devices = await bridge.devices()
      if (mine === deviceSearch) {
        state.devices = devices
        state.devicesError = ''
      }
    } catch (error) {
      if (mine === deviceSearch) state.devicesError = errorMessage(error)
    } finally {
      if (mine === deviceSearch) state.findingDevices = false
    }
  }
  const select = (id: string) => run(bridge => bridge.selectDevice(id), apply)
  const search = (query: string) => {
    const mine = accountGeneration
    return run(bridge => bridge.search(query), results => {
      if (mine === accountGeneration) state.results = results.map(toTrack)
    })
  }

  return { source, state, bridge: bridgeFor, ready, toTrack, init, pages, refresh, connect, disconnect, cancel, findDevices, select, search, onSignOut }
}

export type Provider = ReturnType<typeof createProvider>
export const spotifyProvider = createProvider('spotify', 'Spotify', () => window.musicSpotify)
export const providers: Provider[] = [
  spotifyProvider,
  ...Object.entries(globalThis.window?.musicProviders ?? {}).map(([id, bridge]) => createProvider(`plugin:${id}`, id, () => bridge)),
]
export const providerFor = (source: Source) => providers.find(provider => provider.source === source)
export const providerName = (source: Source) => providerFor(source)?.state.info.name ?? source
export const installedProviders = () => providers.filter(provider => provider.bridge())

export function initProviders(publish: (items: Collection[]) => void) {
  const snapshots = new Map<Source, Collection[]>()
  const disposers = installedProviders().map(provider => provider.init(items => {
    snapshots.set(provider.source, items)
    publish([...snapshots.values()].flat())
  }))
  return () => { for (const dispose of disposers) dispose() }
}
