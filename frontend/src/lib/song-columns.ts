// The columns of Manage library and the words for its fields.
import type { EditKind, FieldState, MissingField, MissingGroup, SongField, SongRow, SongSort } from '../../../shared/song-rows'

export type ColumnId = SongField | 'filename' | 'path' | 'missing' | 'status'
export type Column = { id: ColumnId; label: string; width: number; sort?: SongSort; muted?: boolean; number?: boolean }
const COVER = 44, NARROW = 80, SMALL = 96, MEDIUM = 160, WIDE = 200

export const FIELD_LABELS: Record<SongField, string> = {
  cover: 'Cover', album: 'Album title', albumArtist: 'Album artist', compilation: 'Compilation', title: 'Song title', artist: 'Artist', track: 'Track', disc: 'Disc',
  bpm: 'BPM', genre: 'Genre', year: 'Year', composer: 'Composer', comment: 'Comment',
}
export const GROUP_LABELS: Record<MissingGroup, string> = { cover: 'Cover', basic: 'Basic information', optional: 'Optional information' }
export const EDIT_LABELS: Record<EditKind, string> = { suggested: 'Suggested', confirmed: 'Confirmed', unedited: 'Not edited' }
export const STATE_LABELS: Record<FieldState, string> = { file: 'From the file', suggested: 'Suggested by Kept', confirmed: 'Confirmed by you' }

export const COLUMNS: readonly Column[] = [
  { id: 'cover', label: 'Cover', width: COVER },
  { id: 'filename', label: 'Filename', width: WIDE, sort: 'filename', muted: true },
  { id: 'path', label: 'Path', width: WIDE, sort: 'path', muted: true },
  { id: 'album', label: FIELD_LABELS.album, width: WIDE, sort: 'album' },
  { id: 'compilation', label: FIELD_LABELS.compilation, width: 112, sort: 'compilation' },
  { id: 'albumArtist', label: FIELD_LABELS.albumArtist, width: MEDIUM, sort: 'albumArtist' },
  { id: 'title', label: FIELD_LABELS.title, width: WIDE, sort: 'title' },
  { id: 'artist', label: FIELD_LABELS.artist, width: MEDIUM, sort: 'artist' },
  { id: 'track', label: FIELD_LABELS.track, width: NARROW, sort: 'track', number: true },
  { id: 'disc', label: FIELD_LABELS.disc, width: NARROW, sort: 'disc', number: true },
  { id: 'bpm', label: FIELD_LABELS.bpm, width: NARROW, sort: 'bpm', number: true },
  { id: 'genre', label: FIELD_LABELS.genre, width: MEDIUM, sort: 'genre' },
  { id: 'year', label: FIELD_LABELS.year, width: SMALL, sort: 'year', number: true },
  { id: 'composer', label: FIELD_LABELS.composer, width: MEDIUM, sort: 'composer' },
  { id: 'comment', label: FIELD_LABELS.comment, width: WIDE, sort: 'comment' },
  { id: 'missing', label: 'Missing', width: WIDE, sort: 'missing', muted: true },
  { id: 'status', label: 'Data status', width: MEDIUM, muted: true },
]
const COMPACT: readonly ColumnId[] = ['cover', 'filename', 'album', 'title', 'artist', 'status']
// On a window this wide or wider all columns are shown until the user picks some.
export const ALL_COLUMNS_MIN_WIDTH = 1280
export const defaultColumns = (width: number): ColumnId[] => (width >= ALL_COLUMNS_MIN_WIDTH ? COLUMNS.map(column => column.id) : [...COMPACT])
export const isColumnId = (value: unknown): value is ColumnId => COLUMNS.some(column => column.id === value)

export function cellText(row: SongRow, id: ColumnId): string {
  if (id === 'filename' || id === 'path') return row[id]
  if (id === 'missing') return row.missing.map((name: MissingField) => FIELD_LABELS[name]).join(', ')
  if (id === 'status') return row.edits.map(kind => EDIT_LABELS[kind]).join(', ')
  const value = row.values[id]
  return value === undefined ? '' : typeof value === 'boolean' ? (value ? 'Yes' : 'No') : String(value)
}
