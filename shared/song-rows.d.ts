export type SongField =
  | 'cover'
  | 'album'
  | 'albumArtist'
  | 'compilation'
  | 'title'
  | 'artist'
  | 'track'
  | 'disc'
  | 'bpm'
  | 'genre'
  | 'year'
  | 'composer'
  | 'comment'
export type MissingField = Exclude<SongField, 'compilation'>
export type MissingGroup = 'cover' | 'basic' | 'optional'
export type EditKind = 'suggested' | 'confirmed' | 'unedited'
// file: what the tags say. suggested: applied by Kept. confirmed: the user's, and nothing automatic changes it.
export type FieldState = 'file' | 'suggested' | 'confirmed'
export type SongSort = SongField | 'filename' | 'path' | 'missing'
export type FieldValue = string | number | boolean
export type SongRow = {
  assetId: string
  albumId: string
  filename: string
  path: string
  values: Partial<Record<SongField, FieldValue>>
  states: Partial<Record<SongField, FieldState>> // left out where the file's own value is shown
  missing: MissingField[]
  edits: EditKind[]
  available: boolean
  hasCover: boolean
  folder?: string // what an album without a title is called after
}
export type SongQuery = {
  health?: '' | 'complete' | 'missing' | 'recommended' | 'review'
  text?: string
  missing?: MissingField[]
  edits?: EditKind[]
  sort?: SongSort
  descending?: boolean
}
// Positions in an open list as [from, to] pairs, both included.
export type SongRanges = [number, number][]
export type SongChoice = { listId: string; ranges: SongRanges }
export type SongCounts = {
  songs: number
  incomplete: number // in the whole library. incomplete: without a cover or a part of the basic information
  missing: Record<MissingField, number>
  missingGroups: Record<MissingGroup, number>
  edits: Record<EditKind, number>
}
export type SongList = { listId: string; total: number; ranges: SongRanges; counts: SongCounts }
export type SongWindow = { offset: number; rows: SongRow[] }
export type FieldSummary = { value?: FieldValue; mixed: boolean; state: FieldState; missing: number }
export type SelectedAlbum = { albumId: string; title?: string; artist?: string; selected: number; total: number }
export type SongReview = { fields: SongField[]; token: string }
export type SongSelection = {
  suggestions?: SongReview
  songs: number
  away: number
  fields: Record<SongField, FieldSummary>
  sameArtist: 'yes' | 'mixed' | 'no'
  albums: SelectedAlbum[]
  confirmable: boolean
  edited: boolean
  song?: SongRow
}
// What an edit of an album's field reaches when it needs a choice. own: the chosen songs get one album of their own.
export type SongScope = { kind: 'album' | 'own' | 'songs' } | { kind: 'into'; albumId: string }
export type SongEdit = SongChoice & {
  batch: string
  action: 'edit' | 'confirm' | 'revert'
  review?: SongReview
  scope?: SongScope
  token?: string
  values?: Partial<Record<SongField, string | boolean>>
  sameArtist?: boolean
}
export type SongEditChoice = {
  status: 'choose'
  token: string
  songs: number
  albums: SelectedAlbum[]
  albumCount: number
  albumSongs: number
  kinds: SongScope['kind'][]
  existing: { albumId: string; title?: string; artist?: string; total: number }[]
}
export type SongEditProgress = {
  status: 'running' | 'done'
  batch: string
  done: number
  total: number
  songs: number
  albums: number
  changed: number
  version: number
  applied: boolean
}
export type SongUndo = {
  undone: number
  skipped: number
  remaining: boolean
  before?: number
  version: number
  applied: boolean
}

export const EDIT_FIELDS: Readonly<Record<SongField, { scope: 'album' | 'song'; field: string }>>
export const FIELD_NAMES: readonly SongField[]
export const ALBUM_FIELD_NAMES: readonly SongField[]
export const SONG_FIELD_NAMES: readonly SongField[]
export const NUMBER_RANGES: Readonly<Record<'track' | 'disc' | 'bpm' | 'year', readonly [number, number]>>
export const MISSING_FIELDS: Readonly<Record<MissingGroup, readonly MissingField[]>>
export const EDIT_KINDS: readonly EditKind[]
export const SORT_COLUMNS: readonly SongSort[]
export function editValue(name: SongField, input: string | boolean, maxLength: number): FieldValue | undefined
export function isSameArtist(row: SongRow): boolean
export function summarise(rows: SongRow[], albumSizes: Map<string, number>): Omit<SongSelection, 'away' | 'song'>
export const LOOKUP_FIELDS: {
  song: readonly ('title' | 'artist')[]
  album: readonly ('album' | 'albumArtist' | 'track' | 'year')[]
}
