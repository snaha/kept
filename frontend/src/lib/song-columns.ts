// The columns of Manage library and the words for its fields.
import type {
  EditKind,
  FieldState,
  MissingField,
  MissingGroup,
  SongField,
  SongRow,
  SongSort,
} from '../../../shared/song-rows'

export type ColumnId = SongField | 'filename' | 'path' | 'missing' | 'status'
export type Column = { id: ColumnId; label: string; width: number; sort?: SongSort; muted?: boolean; number?: boolean }
const COVER = 44,
  NARROW = 80,
  SMALL = 96,
  MEDIUM = 160,
  WIDE = 200

export const FIELD_LABELS: Record<SongField, string> = {
  cover: 'Cover',
  album: 'Album title',
  albumArtist: 'Album artist',
  compilation: 'Compilation',
  title: 'Song title',
  artist: 'Artist',
  track: 'Track',
  disc: 'Disc',
  bpm: 'BPM',
  genre: 'Genre',
  year: 'Year',
  composer: 'Composer',
  comment: 'Comment',
}
export const GROUP_LABELS: Record<MissingGroup, string> = {
  cover: 'Cover',
  basic: 'Basic information',
  optional: 'Optional information',
}
export const EDIT_LABELS: Record<EditKind, string> = {
  suggested: 'Suggested',
  confirmed: 'Confirmed',
  unedited: 'Not edited',
}
export const STATE_LABELS: Record<FieldState, string> = {
  file: 'From the file',
  suggested: 'Suggested by Kept',
  confirmed: 'Confirmed by you',
}

export const COLUMNS: readonly Column[] = [
  { id: 'cover', label: 'Cover', width: COVER },
  { id: 'title', label: FIELD_LABELS.title, width: WIDE, sort: 'title' },
  { id: 'artist', label: FIELD_LABELS.artist, width: MEDIUM, sort: 'artist' },
  { id: 'album', label: FIELD_LABELS.album, width: WIDE, sort: 'album' },
  { id: 'status', label: 'Data status', width: MEDIUM, muted: true },
  { id: 'track', label: FIELD_LABELS.track, width: NARROW, sort: 'track', number: true },
  { id: 'year', label: FIELD_LABELS.year, width: SMALL, sort: 'year', number: true },
  { id: 'genre', label: FIELD_LABELS.genre, width: MEDIUM, sort: 'genre' },
  { id: 'filename', label: 'Filename', width: WIDE, sort: 'filename', muted: true },
  { id: 'path', label: 'Path', width: WIDE, sort: 'path', muted: true },
  { id: 'compilation', label: FIELD_LABELS.compilation, width: 112, sort: 'compilation' },
  { id: 'albumArtist', label: FIELD_LABELS.albumArtist, width: MEDIUM, sort: 'albumArtist' },
  { id: 'disc', label: FIELD_LABELS.disc, width: NARROW, sort: 'disc', number: true },
  { id: 'bpm', label: FIELD_LABELS.bpm, width: NARROW, sort: 'bpm', number: true },
  { id: 'composer', label: FIELD_LABELS.composer, width: MEDIUM, sort: 'composer' },
  { id: 'comment', label: FIELD_LABELS.comment, width: WIDE, sort: 'comment' },
  { id: 'missing', label: 'Missing', width: WIDE, sort: 'missing', muted: true },
]
// Keep the identifying columns even when the panel is too narrow to fit them.
export function defaultColumns(width: number): ColumnId[] {
  const visible: ColumnId[] = []
  for (const column of COLUMNS) {
    if (width < column.width && visible.includes('album')) break
    visible.push(column.id)
    width -= column.width
  }
  return visible
}
export const isColumnId = (value: unknown): value is ColumnId => COLUMNS.some((column) => column.id === value)

// How the user arranged the columns. shown: undefined until they pick some. widths: empty until they resize one, and the
// columns share the width of the window; from then on every column keeps its own.
export type ColumnWidths = Partial<Record<ColumnId, number>>
export type ColumnLayout = { order: ColumnId[]; widths: ColumnWidths; shown?: ColumnId[] }
export type Side = 'before' | 'after'
export const MIN_COLUMN_WIDTH = 56
export const MAX_COLUMN_WIDTH = 900
// The cover stays first: it is what the list keeps in view while it scrolls sideways.
export const isFixed = (id: ColumnId) => id === 'cover'
export const clampWidth = (width: number) => Math.round(Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, width)))
export const defaultLayout = (): ColumnLayout => ({ order: COLUMNS.map((column) => column.id), widths: {} })

// What was stored, without what this version does not know. A column it does not mention goes last.
export function readLayout(stored: unknown): ColumnLayout {
  const { order, widths, shown } = (typeof stored === 'object' && stored ? stored : {}) as Record<string, unknown>
  const ids = (value: unknown) => [...new Set(Array.isArray(value) ? value.filter(isColumnId) : [])]
  const all = COLUMNS.map((column) => column.id),
    picked = ids(shown)
  const sizes = Object.entries(typeof widths === 'object' && widths ? widths : {})
    .filter(([id, width]) => isColumnId(id) && !isFixed(id) && Number.isFinite(width))
    .map(([id, width]) => [id, clampWidth(width)])
  return {
    order: [...new Set([...all.filter(isFixed), ...ids(order), ...all])],
    widths: Object.fromEntries(sizes),
    ...(picked.length ? { shown: picked } : {}),
  }
}
export function placeColumn(order: readonly ColumnId[], id: ColumnId, neighbour: ColumnId, side: Side): ColumnId[] {
  if (id === neighbour || isFixed(id) || !order.includes(neighbour)) return [...order]
  const rest = order.filter((item) => item !== id)
  rest.splice(rest.indexOf(neighbour) + (side === 'after' || isFixed(neighbour) ? 1 : 0), 0, id)
  return rest
}

export function cellText(row: SongRow, id: ColumnId): string {
  if (id === 'filename' || id === 'path') return row[id]
  if (id === 'missing') return row.missing.map((name: MissingField) => FIELD_LABELS[name]).join(', ')
  if (id === 'status') return row.edits.map((kind) => EDIT_LABELS[kind]).join(', ')
  const value = row.values[id]
  return value === undefined ? '' : typeof value === 'boolean' ? (value ? 'Yes' : 'No') : String(value)
}
