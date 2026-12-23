import type {
  SongChoice,
  SongEdit,
  SongEditChoice,
  SongEditProgress,
  SongList,
  SongQuery,
  SongSelection,
  SongUndo,
  SongWindow,
} from './song-rows.js'
import type { ToolRun, ToolRunRequest } from './tools'
import type { ToolRunner } from './tool-runner'
import type { FieldCandidate } from './field-comparison'
import type {
  AlbumView,
  CatalogAlbum,
  CatalogAlbumDetail,
  CatalogArtist,
  CatalogLink,
  CatalogService,
  CatalogTrack,
  CommitRejection,
  ConsentKey,
  ConsentRecord,
  TraitName,
  TraitValues,
  UndoResult,
} from './catalog'

// An album as the frontend needs it: its anchor, the user's favourite and its traits with provenance.
export type AlbumState = {
  albumId: string
  favorite: boolean
  availability: AlbumView['availability']
  traits: TraitValues
}
export type MigrationAlbum = {
  providerAlbumId: string
  favorite?: boolean
  traits?: Partial<Record<TraitName, number>>
}
// applied is false while the provider album has no anchor yet (it has not been scanned).
export type DecisionReceipt = { applied: boolean }
// One operation of a change set, compared: what it changed, with the value before and after.
// of: the song it is about, if it is about one. beforeUnknown: there was a value before, but it was not recorded.
export type OperationReceipt = {
  index: number
  label: string
  of?: string
  beforeUnknown?: boolean
  before?: string
  after?: string
  undone: boolean
}
// One change set as the Activity list shows it. undone entries stay listed as a receipt.
// route: the route that proposed an automated change.
export type ActivityReceipt = {
  id: string
  at: number
  batch?: string
  step?: string
  actor: 'you' | 'kept'
  route?: string
  summary: string
  detail?: string
  undone: boolean
  undoable: boolean
  operations: OperationReceipt[]
}
// An album named by the provider's ID, or by its anchor once the window browses the catalog.
export type AlbumTarget =
  { providerAlbumId: string; albumId?: undefined } | { albumId: string; providerAlbumId?: undefined }
export type SearchPage = { offset: number; limit: number }
// A kind with no page is not searched.
export type CatalogSearchQuery = { query: string; albums?: SearchPage; artists?: SearchPage; tracks?: SearchPage }
// trackAlbums: the albums of the tracks found that are not among the albums found.
export type CatalogSearchResult = {
  albums: CatalogAlbum[]
  artists: CatalogArtist[]
  tracks: CatalogTrack[]
  trackAlbums: CatalogAlbum[]
  version: number
}
export type ReviewField = 'title' | 'artist' | 'year' | 'genre'
// Who the value comes from: the user, the file tags, or a route (by names it).
export type FieldOrigin = 'user' | 'tags' | 'route'
export type FieldReview = {
  field: ReviewField
  value?: string | number
  origin?: FieldOrigin
  by?: string
  locked: boolean
  undoable: boolean
}
export type FieldReceipt = { applied: true } | { applied: false; reason: CommitRejection }
type TraitEstimate = { value: number; confidence?: number }
type EstimatedAlbums = Record<string, Partial<Record<TraitName, TraitEstimate>>>
type SimilarAlbums = { analysed: boolean; albumIds: string[] }
export type TrackReviewField = 'title' | 'artist'
// One field of a track: what the catalog shows, and what each source says. The comparison
// (options, agreement, suggestion) is compareField over candidates.
export type TrackFieldReview = {
  field: TrackReviewField
  value?: string
  origin?: FieldOrigin
  by?: string
  undoable: boolean
  candidates: FieldCandidate[]
}
// complete is false when a service that offers suggestions could not be asked.
export type TrackReview = {
  assetId: string
  albumId?: string
  fields: TrackFieldReview[]
  complete: boolean
  refreshing?: boolean
}
export type TrackSuggestion = FieldCandidate & { field: TrackReviewField }
export type TrackSuggestions = TrackSuggestion[] | { candidates: TrackSuggestion[]; refreshing?: boolean }
export type TrackSuggestionRequest = {
  assetId: string
  albumId?: string
  duration?: number
  fields: Partial<Record<TrackReviewField, string>>
}
export type TrackReviewReceipt =
  | { applied: true; changeId: string; fields: TrackReviewField[] }
  | { applied: false; reason: CommitRejection | 'unchanged' | 'unknown-track' | 'conflict' }
// What taking a track's suggestions would change: the value shown, the suggested one and who suggests it.
export type SuggestedChange = { field: TrackReviewField; from?: string; to: string; by: string[] }
export type SuggestedTrack = { assetId: string; title?: string; changes: SuggestedChange[] }
// complete is false when a service that offers suggestions could not be asked for some track.
export type AlbumSuggestions = { albumId: string; tracks: SuggestedTrack[]; complete: boolean; refreshing?: boolean }
// from: the value the review showed. It is changed only while it is still the one shown.
export type AlbumSuggestionItem = { assetId: string; field: TrackReviewField; value: string; from?: string }
export type AlbumSuggestionsReceipt =
  | { applied: true; changeId: string; changes: number; tracks: number; skipped: number }
  | { applied: false; reason: CommitRejection | 'unchanged' | 'unknown-album' | 'conflict' }
export type UndoReceipt =
  | { status: 'undone' }
  | { status: 'blocked'; reason: Extract<UndoResult, { status: 'blocked' }>['reason']; blockedBy: string[] }
export type CatalogBridge = {
  albums(): Promise<{ albums: Record<string, AlbumState> }>
  setTrait(request: AlbumTarget & { trait: TraitName; value?: number; changeId?: string }): Promise<DecisionReceipt>
  setFavorite(request: AlbumTarget & { value: boolean; changeId?: string }): Promise<DecisionReceipt>
  migrate(request: { decidedAt: number; albums: MigrationAlbum[] }): Promise<{ migrated: string[]; pending: string[] }>
  activity(request?: { offset?: number; limit?: number }): Promise<{ entries: ActivityReceipt[]; total: number }>
  undo(request: { id: string; operations?: number[] }): Promise<UndoReceipt>
  // The deterministic tools of the catalog, called directly with no LLM configured.
  tool(request: ToolRunRequest): Promise<ToolRun>
  // Traits Kept computed from how each analysed album sounds, by anchor ID. Never a decision: a hand-set value always wins.
  estimatedTraits(): Promise<{ albums: EstimatedAlbums }>
  similarAlbums(request: { albumId: string }): Promise<SimilarAlbums>
  catalogAlbums(
    request?: Parameters<CatalogService['listCatalogAlbums']>[0],
  ): Promise<{ albums: CatalogAlbum[]; total: number; version: number }>
  catalogAlbum(request: { albumId: string }): Promise<{ album?: CatalogAlbumDetail; version: number }>
  catalogSearch(request: CatalogSearchQuery): Promise<CatalogSearchResult>
  playbackLinks: CatalogService['getPlaybackLinks']
  albumReview(request: { albumId: string }): Promise<{ fields: FieldReview[]; version: number }>
  setField(request: {
    albumId: string
    field: ReviewField
    value: string | number
    changeId?: string
  }): Promise<FieldReceipt>
  lockField(request: { albumId: string; field: ReviewField; locked: boolean; changeId?: string }): Promise<FieldReceipt>
  undoField(
    request: { albumId: string; field: ReviewField } | { assetId: string; field: TrackReviewField },
  ): Promise<UndoReceipt>
  trackReview(request: { assetId: string }): Promise<TrackReview>
  // One change set for every field that changes, named by changeId so a resend applies nothing twice.
  applyTrackReview(request: {
    assetId: string
    values: Partial<Record<TrackReviewField, string>>
    changeId?: string
  }): Promise<TrackReviewReceipt>
  // Every track of the album whose sources suggest another value, never over a value set by hand.
  albumSuggestions(request: { albumId: string }): Promise<AlbumSuggestions>
  // The reviewed changes as one change set, named by changeId so a resend applies nothing twice.
  applyAlbumSuggestions(request: {
    albumId: string
    items: AlbumSuggestionItem[]
    changeId?: string
  }): Promise<AlbumSuggestionsReceipt>
  // The editor's songs: a query keeps its order as a list, and songs are named by their positions in it. An edit that is
  // still 'running' is continued with its batch, and one Undo takes the whole batch back.
  openSongs(request: { query: SongQuery; keep?: SongChoice }): Promise<SongList>
  songCounts(request: { query: SongQuery }): Promise<Pick<SongList, 'total' | 'counts'>>
  songWindow(request: { listId: string; offset: number; limit: number }): Promise<SongWindow>
  songSelection(request: SongChoice): Promise<SongSelection>
  editSongs(request: SongEdit): Promise<SongEditProgress | SongEditChoice>
  continueSongEdit(request: { batch: string }): Promise<SongEditProgress>
  undoSongEdit(request: { batch: string; before?: number }): Promise<SongUndo>
  consent(): Promise<ConsentRecord>
  setConsent(request: { consent: ConsentKey; value: 'granted' | 'denied' }): Promise<ConsentRecord>
}
// The catalog store's side of the editor (desktop/song-store.js).
export type SongEditor = Pick<CatalogBridge, 'openSongs' | 'songCounts' | 'songWindow' | 'songSelection'> & {
  editSongs(request: SongEdit & { now: number }): Promise<Omit<SongEditProgress, 'applied'> | SongEditChoice>
  continueSongEdit(request: { batch: string }): Promise<Omit<SongEditProgress, 'applied'>>
}
export type CatalogBridgeOperation =
  | 'albums'
  | 'set-trait'
  | 'set-favorite'
  | 'migrate'
  | 'consent'
  | 'set-consent'
  | 'activity'
  | 'undo'
  | 'tool'
  | 'estimated-traits'
  | 'similar-albums'
  | 'catalog-albums'
  | 'catalog-album'
  | 'catalog-search'
  | 'playback-links'
  | 'album-review'
  | 'set-field'
  | 'lock-field'
  | 'undo-field'
  | 'track-review'
  | 'apply-track-review'
  | 'album-suggestions'
  | 'apply-album-suggestions'
  | 'open-songs'
  | 'song-counts'
  | 'song-window'
  | 'song-selection'
  | 'edit-songs'
  | 'continue-song-edit'
  | 'undo-song-edit'

export const NAVIDROME_SOURCE_ID: string
export const CATALOG_BRIDGE_METHODS: Readonly<Record<CatalogBridgeOperation, keyof CatalogBridge>>
export const MAX_MIGRATION_ALBUMS: number
export const ACTIVITY_PAGE: number
export const MAX_ACTIVITY_PAGE: number
export const TRAIT_COALESCE_MS: number
export const CATALOG_CHANGING_OPERATIONS: readonly CatalogBridgeOperation[]
export const REVIEW_FIELDS: readonly ReviewField[]
export const TRACK_REVIEW_FIELDS: readonly TrackReviewField[]
export const FILE_TAGS_BASIS: string
export const DEFAULT_CONFIDENCE: Readonly<{ user: number; tags: number; deterministic: number; model: number }>
export const MAX_ALBUM_PAGE: number
export const SUGGESTION_CONCURRENCY: number
export const MAX_ALBUM_SUGGESTIONS: number
export const MAX_PLAYBACK_LINKS: number
export const MAX_YEAR: number
export function validateCatalogBridgeRequest(method: string, args: unknown[]): unknown
export function createCatalogBridge(
  service: CatalogService,
  options?: {
    now?: () => number
    providerSourceId?: string
    newId?: () => string
    songs?: SongEditor
    tools?: ToolRunner
    estimates?: { estimate(): Promise<EstimatedAlbums> }
    soundSimilarity?: (albumId: string) => Promise<SimilarAlbums>
    // What services outside the catalog say a track's fields should be.
    suggestions?: (request: TrackSuggestionRequest) => Promise<TrackSuggestions>
  },
): CatalogBridge
