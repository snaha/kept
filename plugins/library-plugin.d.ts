// Public contract for a bundled, single-file ESM library plugin.
export type Manifest = { apiVersion: 1; id: string; name: string }
type Result<T> = T | Promise<T>
export type Status = { connected: boolean; account?: string; error?: string; deviceId?: string; deviceName?: string }
export type Context = {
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
export type Collection = {
  id: string; title: string; sub?: string; count?: number; available?: boolean
  year?: number; addedAt?: string; cover?: string
}
export type Song = { id: string; title: string; artist?: string; album?: string; duration: number }
export type PageRequest =
  | { kind: 'albums' | 'playlists'; offset: number }
  | { kind: 'album' | 'playlist'; id: string; offset: number }
export type Page = { next?: number } & ({ collections: Collection[] } | { tracks: Song[] })
export type Playback = { trackId: string; playing: boolean; progress: number; duration: number; deviceId?: string }
export type Command = ['play', string] | ['pause' | 'resume'] | ['seek', number]
export type LibraryPlugin = {
  init?(): Result<void>
  status(): Result<Status>
  connect(): Result<Status>
  disconnect(): Result<Status>
  library(request: PageRequest): Result<Page>
  command(...args: Command): Result<string | void>
  playback(): Result<Playback | { retryAfterMs: number } | undefined>
  search?(query: string): Result<Song[]>
  open?(ref: { kind: 'album' | 'playlist' | 'track'; id: string }): Result<void>
  dispose?(): Result<void>
} & ({
  devices(): Result<{ id: string; name: string; type?: string }[]>
  selectDevice(id: string): Result<Status>
} | { devices?: never; selectDevice?: never })
export type CreateAdapter = (context: Context) => LibraryPlugin
