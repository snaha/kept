import type { Source, Track, Collection, CatalogRef } from './music'
export type PlaybackOrigin = Pick<Collection, 'id' | 'rawId' | 'source' | 'kind' | 'title' | 'cover'>
export type ListeningContext = {
  incomplete?: boolean
  id: string
  queue: Track[]
  origin?: PlaybackOrigin
  order: 'normal' | 'shuffle' | 'random'
  permutation: number[]
}
export type HistoryEntry = { id: string; context: ListeningContext; index: number; cursor: number; playedAt: number }
export type DesktopProfile = { name: string; label: string; directory: string; existing: boolean; portable: boolean }
export const DEFAULT_APP_ICON: 'stamp'
export const APP_ICONS: Readonly<Record<string, string>>
export function appIconPath(id: string): string
export function isAppIcon(id: unknown): id is string
export type DesktopStatus = {
  capabilities?: {
    sharedCatalog: boolean
    nativeAudio: boolean
    mixedQueue?: boolean
    editLibrary: boolean
    lanShare: boolean
    playlists: boolean
  }
  nativeIndexing?: number
  importSummary?: {
    id: string
    songs: number
    albums: number
    skipped: number
    unavailable: number
    offline: number
  }
  canSwitchEngine?: boolean
  engine?: 'rust' | 'navidrome'
  phase: 'setup' | 'starting' | 'ready' | 'error'
  error: string
  warning?: string
  onboarding: boolean
  url: string
  username: string
  password: string
  frame: boolean
  appIcon?: string
  share?: { webPort: number; port: number; password: string; controlSecret?: string }
  build: {
    updateTarget?: string
    official?: boolean
    dirty?: boolean
    version: string
    channel: string
    commit: string
    branch: string
    builtAt: string
    runUrl: string
  }
  profile: DesktopProfile
  musicFolder: string
  musicFolders: string[]
  folderStates?: Record<string, 'checking' | 'connected' | 'empty' | 'disconnected'> // whether each music folder is there now
  defaultMusicFolder: string
  defaultMusicFolderAvailable: boolean
  source: string
  canCopy: boolean
}
export type ProfileEntry = { name: string; label: string; createdAt: number; setupComplete: boolean }
export type HistoryBatch = {
  version?: 1
  scope: string
  contexts: ListeningContext[]
  entries: { id: string; contextId: string; index: number; cursor: number; playedAt: number }[]
  importKey?: string
}
export type HistoryPage = { entries: HistoryEntry[]; total: number; hasMore: boolean }
export const HISTORY_SCHEMA_VERSION: 1
export function isPluginSource(value: unknown): value is `plugin:${string}`
export function isTrackSource(value: unknown): value is Source
export function isCatalogRef(value: unknown): value is CatalogRef
export function isStoredTrack(value: unknown): value is Track
export function restoreListeningContext(value: unknown): ListeningContext | undefined
export function isListeningContext(value: unknown): value is ListeningContext
export function validateHistoryEnvelope(method: string, args: unknown): unknown
export function validateHistoryRequest(method: string, args: unknown): unknown
export function validateDesktopRequest(name: string, args: unknown[]): void
