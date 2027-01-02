// Public contract for a bundled, single-file ESM library plugin.
export type Manifest = { apiVersion: 2; id: string; name: string }
type Result<T> = T | Promise<T>
export type PluginSetting = { type: 'toggle'; key: string; label: string; help?: string; value: boolean }
export type PlaybackPurpose = 'active' | 'idle' | 'control'
export type ApiUsage = Partial<Record<'sessionPlayback' | 'sessionActiveReads' | 'sessionIdleReads' | 'stateReads' | 'commands' | 'deviceHits' | 'sharedPlayback' | 'playbackLimited' | 'playbackQuota', number>> & Record<'inventory' | 'tracks' | 'saved' | 'search' | 'playback' | 'devices' | 'other' | 'shared' | 'reused' | 'limited', number>
export type Status = { usage?: ApiUsage; settings?: PluginSetting[]; connected: boolean; account?: string; error?: string; deviceId?: string; deviceName?: string }
export type Context = {
  supportsSettings?: boolean
  directory: string
  signal: AbortSignal
  onChange(status: Status): void
  openExternal(url: string): Promise<void>
  safeStorage: {
    isEncryptionAvailable(): boolean
    getSelectedStorageBackend?(): string
    encryptString(value: string): Uint8Array
    decryptString(value: Uint8Array): string
  }
}
export type Exclusions = Partial<Record<'local' | 'restricted' | 'unsupported' | 'unavailable' | 'missing', number>>
export type Collection = {
  exclusions?: Exclusions
  tracks?: Song[]; indexGroup?: string; hiddenBy?: string; revision?: string; id: string; title: string; sub?: string; count?: number; available?: boolean
  year?: number; addedAt?: string; cover?: string; genres?: string[]; favorite?: boolean
}
export type Song = { unavailableReason?: 'market' | 'restricted' | 'unavailable'; cover?: string; coverVariants?: string[]; id: string; title: string; artist?: string; album?: string; albumId?: string; track?: number; disc?: number; duration: number }
export type PageRequest =
  | { kind: 'albums' | 'playlists' | 'saved'; offset: number; validator?: string }
  | { kind: 'album' | 'playlist'; revision?: string; id: string; offset: number }
export type Page = { next?: number } & ({ collections: Collection[]; validator?: string } | { unchanged: true } | { tracks: Song[]; exclusions?: Exclusions })
export type Retention = number | 'persistent'
export type CachePolicy = { renewalWindowMs?: number; albumPageSize?: number; savedPageSize?: number; albumSyncMs?: number; savedSyncMs?: number; fastIndexMs?: number; playlistPageSize?: number; collectionsMs?: Retention; legacyListingMaxMs?: number; tracksMs?: Retention; sessionTracksMs?: number; maxSyncIntervalMs?: number; syncIntervalMs?: number; maxSyncPages?: number; indexIntervalMs?: number }
export type Capabilities = { manualSearch?: boolean; cache?: CachePolicy; albums?: boolean; playlists?: boolean; seek?: boolean; queryLimit?: number; replace?: boolean; reportsEnd?: boolean }
export type SearchPage = { tracks: Song[]; next?: number }
export type Playback = { uncertain?: boolean; ended?: boolean; trackId: string; playing: boolean; progress: number; duration: number; deviceId?: string }
export type Command = ['play', string] | ['pause', ('explicit' | 'replace')?] | ['resume', number] | ['seek', number]
export type LibraryPlugin = {
  capabilities?: Capabilities
  init?(): Result<void>
  status(): Result<Status>
  setSetting?(key: string, value: boolean): Result<Status>
  connect(clientId?: string): Result<Status>
  disconnect(): Result<Status>
  library(request: PageRequest): Result<Page>
  command(...args: Command): Result<string | void>
  search?(query: string, offset: number): Result<SearchPage>
  open?(ref: { kind: 'album' | 'playlist' | 'track'; id: string }): Result<void>
  release?(): Result<void>
  dispose?(): Result<void>
} & ({
  playback(purpose: PlaybackPurpose): Result<(Playback & { deviceId: string }) | { retryAfterMs: number } | undefined>
  devices(refresh?: boolean): Result<{ id: string; name: string; type?: string }[]>
  selectDevice(id: string): Result<Status>
} | { playback(purpose: PlaybackPurpose): Result<Playback | { retryAfterMs: number } | undefined>; devices?: never; selectDevice?: never })
export type CreateAdapter = (context: Context) => LibraryPlugin
