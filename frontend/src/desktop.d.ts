type PiSoundState = {
  locked?: boolean
  paired?: boolean
  online?: boolean
  busy: boolean
  message: string
  address?: string
  failed?: boolean
}
type DesktopStatus = import('../../shared/contracts').DesktopStatus
type DesktopProfile = import('../../shared/contracts').DesktopProfile
type ProfileEntry = import('../../shared/contracts').ProfileEntry
// injected by the Electron preload (desktop/preload.js)
interface Window {
  musicMoments?: import('./lib/moments').MomentBridge
  musicHistory?: {
    stats?(query: { scope: string }): Promise<Record<string, { plays: number; lastPlayed: number }>>
    write(batch: import('../../shared/contracts').HistoryBatch): Promise<void | { refreshStats: true }>
    list(query: {
      scope: string
      query?: string
      offset?: number
      limit?: number
    }): Promise<import('../../shared/contracts').HistoryPage>
    clear(scope: string): Promise<void>
  }
  // The identity spine (desktop/preload.js). Absent in a browser: device preferences serve instead.
  musicCatalog?: import('../../shared/catalog-bridge').CatalogBridge & {
    onChange: (callback: () => void) => () => void
    onSuggestionsChange?: (callback: (assetId: string) => void) => () => void
    saveCover?: (bytes: Uint8Array) => Promise<string>
  }
  // Background jobs (desktop/preload.js): playback reports go to the library worker, progress comes back.
  musicJobs?: import('./lib/jobs.svelte').JobsBridge
  // "Tidy up library" (desktop/preload.js).
  musicTidy?: import('./lib/tidy.svelte').TidyBridge
  // Recognising songs by their sound (desktop/preload.js). The key stays in the main process.
  musicSound?: {
    status(): Promise<{ available: boolean; hasKey: boolean; canStoreKey: boolean; storeKeyReason?: string }>
    save(key: string): Promise<{ available: boolean; hasKey: boolean; canStoreKey: boolean; storeKeyReason?: string }>
    clear(): Promise<{ available: boolean; hasKey: boolean; canStoreKey: boolean; storeKeyReason?: string }>
  }
  // The optional LLM assistant (desktop/preload.js). The key is kept by the main process; the window only learns that one exists.
  // Spotify, playback only (desktop/preload.js). Tokens stay in the main process.
  musicProviders?: Record<string, import('./lib/providers.svelte').ProviderBridge>
  musicAssistant?: {
    status(): Promise<import('./lib/assistant.svelte').AssistantStatus>
    save(
      change: import('./lib/assistant.svelte').AssistantChange,
    ): Promise<import('./lib/assistant.svelte').AssistantStatus>
    ask(request: { request: string; id: string }): Promise<import('./lib/assistant.svelte').AssistantReply>
    cancel(id?: string): Promise<void>
  }
  desktop?: {
    nowPlaying?: {
      update(item?: {
        entry: number
        title: string
        artist?: string
        album?: string
        position: number
        duration: number
        playing: boolean
        seekable: boolean
        artwork?: string
      }): void
      listen(
        callback: (
          entry: number,
          action: 'previous' | 'next' | 'play' | 'pause' | 'toggle' | 'seek',
          seconds: number,
        ) => void,
      ): () => void
    }
    onWindowVisibility?(listener: (visible: boolean) => void): () => void
    readonly limitCoverWarming?: boolean
    cancelDiscovery?(): Promise<void>
    discoverAlbums?(albumId: string): Promise<string[]>
    status: () => Promise<DesktopStatus>
    start: (options?: {
      engine?: 'rust'
      source?: 'folder' | 'empty'
      musicFolder?: string
      musicFolders?: string[]
    }) => Promise<DesktopStatus>
    chooseFolder: () => Promise<string | null>
    finishSetup: () => Promise<DesktopStatus>
    macComputerName?(): Promise<string | undefined>
    nativeUpdate?(
      action: 'status' | 'pause' | 'download' | 'install' | 'healthy',
      version?: string,
    ): Promise<{
      phase: string
      version?: string
      received?: number
      total?: number
      speed?: number
      patch?: boolean
      file?: string
    }>
    openRelease?(version: string, file?: string): Promise<void>
    profiles: () => Promise<ProfileEntry[]>
    switchProfile: (mode: 'fresh' | 'copy' | 'continue' | 'existing', name?: string) => Promise<void>
    showData: () => Promise<string>
    changeFolder: (mode?: 'replace' | 'add' | 'remove', folder?: string) => Promise<void>
    library?: Pick<
      import('../../shared/catalog-bridge').CatalogBridge,
      | 'catalogAlbums'
      | 'catalogAlbum'
      | 'catalogSearch'
      | 'playbackLinks'
      | 'albums'
      | 'setTrait'
      | 'setFavorite'
      | 'migrate'
      | 'estimatedTraits'
    >
    readonly rustEngine?: boolean
    switchEngine?: (engine: 'rust' | 'navidrome') => Promise<void>
    piSound?: {
      software?(
        action: 'status' | 'prepare' | 'apply',
        version?: string,
      ): Promise<{ phase: string; version?: string; next?: string }>
      status(): Promise<PiSoundState>
      send(address: string, code: string): Promise<PiSoundState>
      retry(): Promise<PiSoundState>
      forget(): Promise<PiSoundState>
    }
    resetPhoneAccess?: () => Promise<void>
    localPlaylists?: (request?: {
      action: 'create' | 'rename' | 'replace' | 'delete'
      id?: string
      revision?: string
      name: string
      ids?: string[]
    }) => Promise<{ lists: { id: string; name: string; revision: string; count: number }[]; warning?: string }>
    acknowledgeImport?: (id: string) => Promise<void>
    scanNative?: () => Promise<void>
    restart: () => Promise<void>
    plugin?: import('./lib/plugin-manager').PluginManager
    onChange: (callback: (status: DesktopStatus) => void) => () => void
    lanIp: () => Promise<string>
    lanShare?: () => Promise<import('./lib/lan-catalog').LanShare | undefined>
    setIcon?(id: string): Promise<void>
    setFrame: (on: boolean) => Promise<void> // reopens the window with or without it
  }
}

// the dev machine's LAN address, from vite.config.ts
declare const __LAN_IP__: string

// AudioWorkletGlobalScope (not included in TypeScript's DOM library).
declare const sampleRate: number
declare class AudioWorkletProcessor {
  readonly port: MessagePort
}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void
