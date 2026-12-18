// The editor's view of the library: one row per song, with what is missing and who said what. Pure, so that the store
// and the tests agree. Types: song-rows.d.ts.
import { isConnected, searchTerms, sortKey } from './catalog-projection.js'
import { baseOf, dirOf } from './folder-albums.js'
import { isPlaceholder, parseFileName } from './reconstruct-match.js'
import { isJunk } from './tag-repair.js'

// The editor's fields. An album's field is shared by all its songs. field: its name in the catalog.
export const EDIT_FIELDS = Object.freeze({
  cover: { scope: 'album', field: 'cover' },
  album: { scope: 'album', field: 'title' },
  albumArtist: { scope: 'album', field: 'artist' },
  compilation: { scope: 'album', field: 'compilation' },
  title: { scope: 'song', field: 'title' },
  artist: { scope: 'song', field: 'artist' },
  track: { scope: 'song', field: 'track' },
  disc: { scope: 'song', field: 'disc' },
  bpm: { scope: 'song', field: 'bpm' },
  genre: { scope: 'song', field: 'genre' },
  year: { scope: 'song', field: 'year' },
  composer: { scope: 'song', field: 'composer' },
  comment: { scope: 'song', field: 'comment' },
})
export const FIELD_NAMES = Object.freeze(Object.keys(EDIT_FIELDS))
export const ALBUM_FIELD_NAMES = Object.freeze(FIELD_NAMES.filter((name) => EDIT_FIELDS[name].scope === 'album'))
export const SONG_FIELD_NAMES = Object.freeze(FIELD_NAMES.filter((name) => EDIT_FIELDS[name].scope === 'song'))
export const NUMBER_RANGES = Object.freeze({ track: [1, 9999], disc: [1, 999], bpm: [1, 999], year: [1, 9999] })
// What the Missing filter can ask for. Compilation is a yes or no, so it is never missing.
export const MISSING_FIELDS = Object.freeze({
  cover: ['cover'],
  basic: ['album', 'albumArtist', 'title', 'artist', 'track', 'genre', 'year'],
  optional: ['disc', 'bpm', 'composer', 'comment'],
})
// What Kept can find out by itself: a song's own name, and what its album is.
export const LOOKUP_FIELDS = Object.freeze({
  song: ['title', 'artist'],
  album: ['album', 'albumArtist', 'track', 'year'],
})
const MISSING_ORDER = Object.values(MISSING_FIELDS).flat()
export const EDIT_KINDS = Object.freeze(['suggested', 'confirmed', 'unedited'])
export const FIELD_STATES = Object.freeze({ file: 'file', suggested: 'suggested', confirmed: 'confirmed' })
export const SORT_COLUMNS = Object.freeze([...FIELD_NAMES, 'filename', 'path', 'missing'])
// Keeps a search column from growing with a long comment.
const MAX_SEARCH_TEXT = 1000

export const missingMask = (names) => names.reduce((mask, name) => mask | (1 << MISSING_ORDER.indexOf(name)), 0)
export const editMask = (kinds) => kinds.reduce((mask, kind) => mask | (1 << EDIT_KINDS.indexOf(kind)), 0)

const filled = (value) => value !== undefined && value !== '' && value !== 0
// The same test decides what counts as missing and where a suggestion may be applied.
export const isMissing = (name, value, filename) => {
  if (!filled(value)) return true
  if (typeof value !== 'string') return false
  if (name === 'comment') return false
  if (isJunk(value) || isPlaceholder(value)) return true
  // The music server calls a song without a title by its file name. A numbered file name is no title.
  return (
    name === 'title' &&
    filename !== undefined &&
    parseFileName(filename).track !== undefined &&
    filename.startsWith(`${value}.`)
  )
}

const stateOf = (field, locked) => {
  if (locked || (field?.changeSetId !== undefined && field.evidenceClass === 'user')) return FIELD_STATES.confirmed
  return field?.changeSetId === undefined ? FIELD_STATES.file : FIELD_STATES.suggested
}

// song: { assetId, number: { disc, track }, scanned: { disc, track }, fields, locks, availability, path, source }.
// album: { id, fields, locks, projected, cover }. cover: the ID of the picture shown for it.
export function songRow(song, album) {
  const values = {},
    states = {}
  const put = (name, value, state) => {
    // The music server's own words for a name the file does not have are no name.
    if (filled(value) && !(name !== 'comment' && typeof value === 'string' && isPlaceholder(value)))
      values[name] = value
    if (state !== FIELD_STATES.file) states[name] = state
  }
  const { projected } = album
  for (const name of ALBUM_FIELD_NAMES) {
    const { field } = EDIT_FIELDS[name],
      entry = album.fields[field]
    const value = name === 'cover' ? album.cover : name === 'compilation' ? entry?.value === true : projected[field]
    put(name, value, stateOf(entry, album.locks.has(field)))
  }
  for (const name of SONG_FIELD_NAMES) {
    const own = song.fields[name],
      locked = song.locks.has(name)
    if (name === 'track' || name === 'disc') {
      // A number a repair gave the song is a suggestion like any other.
      const repaired = own?.changeSetId === undefined && song.number[name] !== song.scanned[name]
      put(name, song.number[name], repaired && !locked ? FIELD_STATES.suggested : stateOf(own, locked))
    } else if ((name === 'genre' || name === 'year') && own?.changeSetId === undefined && !filled(own?.value)) {
      // A song that says nothing takes what its album says by an edit or its tags, as the album shows it now. Where the
      // tags say nothing, a value given to one song is not the others'.
      put(
        name,
        filled(album.fields[name]?.value) ? projected[name] : undefined,
        stateOf(album.fields[name], locked || album.locks.has(name)),
      )
    } else put(name, own?.value, stateOf(own, locked))
  }
  const filename = baseOf(song.path),
    folder = [song.source, dirOf(song.path)].filter(Boolean).join('/')
  const hasCover = projected.artless !== true
  const missing = MISSING_ORDER.filter((name) =>
    name === 'cover' ? !hasCover : isMissing(name, values[name], filename),
  )
  const said = Object.values(states)
  const edits = EDIT_KINDS.filter((kind) => (kind === 'unedited' ? !said.length : said.includes(FIELD_STATES[kind])))
  return {
    assetId: song.assetId,
    albumId: album.id,
    filename,
    path: folder,
    values,
    states,
    missing,
    edits,
    available: isConnected(song),
    hasCover,
    folder: values.album === undefined ? projected.folder : undefined,
  }
}

// What a row is found and sorted by.
export const rowSearch = (row) =>
  searchTerms(
    [row.filename, row.path, ...Object.values(row.values).filter((value) => typeof value !== 'boolean')].join(' '),
  )
    .join(' ')
    .slice(0, MAX_SEARCH_TEXT)
export const rowKeys = (row) => {
  const keys = {
    filename: sortKey(row.filename),
    path: `${sortKey(row.path)}/${sortKey(row.filename)}`,
    missing: row.missing.length,
    cover: Number(row.hasCover),
  }
  for (const name of FIELD_NAMES) {
    const value = row.values[name]
    if (name === 'cover' || value === undefined) continue
    keys[name] = typeof value === 'string' ? sortKey(value) : Number(value)
  }
  return keys
}

const sameText = (a, b) => typeof a === 'string' && typeof b === 'string' && sortKey(a) === sortKey(b)
export const isSameArtist = (row) => sameText(row.values.artist, row.values.albumArtist)

// The panel's view of some rows: per field one value or that there are several, and how far it is confirmed.
// albumSizes: album ID -> how many songs the album has, selected or not.
export function summarise(rows, albumSizes) {
  const fields = {},
    perAlbum = new Map()
  for (const row of rows) perAlbum.set(row.albumId, (perAlbum.get(row.albumId) ?? 0) + 1)
  for (const name of FIELD_NAMES) {
    const values = new Set(rows.map((row) => JSON.stringify([row.values[name]]))),
      states = new Set(rows.map((row) => row.states[name] ?? FIELD_STATES.file))
    const mixed = values.size > 1
    fields[name] = {
      value: mixed ? undefined : rows[0]?.values[name],
      mixed,
      state: states.size === 1 ? [...states][0] : FIELD_STATES.file,
      missing: rows.filter((row) => row.missing.includes(name)).length,
    }
  }
  const same = rows.filter(isSameArtist).length
  return {
    songs: rows.length,
    fields,
    sameArtist: same === rows.length && rows.length > 0 ? 'yes' : same ? 'mixed' : 'no',
    albums: [...perAlbum].map(([albumId, selected]) => {
      const row = rows.find((item) => item.albumId === albumId)
      return {
        albumId,
        title: row.values.album ?? row.folder,
        artist: row.values.albumArtist,
        selected,
        total: albumSizes.get(albumId) ?? selected,
      }
    }),
    confirmable: rows.some((row) =>
      FIELD_NAMES.some((name) => row.values[name] !== undefined && row.states[name] !== FIELD_STATES.confirmed),
    ),
    edited: rows.some((row) => Object.keys(row.states).length > 0),
  }
}

// The value an edit stores, or undefined when the input is not one. An emptied field is an explicit empty value, which
// stands in front of what the file says.
export function editValue(name, input, maxLength) {
  if (name === 'compilation') return typeof input === 'boolean' ? input : undefined
  if (typeof input !== 'string') return undefined
  const text = input.trim()
  if (text === '') return ''
  const range = NUMBER_RANGES[name]
  if (!range) return text.length <= maxLength ? text : undefined
  const number = /^\d+$/.test(text) ? Number(text) : undefined
  return number !== undefined && number >= range[0] && number <= range[1] ? number : undefined
}
