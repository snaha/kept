// The catalog read model as pure functions, shared by the fake and the SQLite service so
// both project and search alike. Types: catalog-projection.d.ts.

import { catalogError } from './catalog-rules.js'
import { isJunk } from './tag-repair.js'
import { isPlaceholder } from './reconstruct-match.js'
import { trackNumber } from './suggestion-sources.js'

// Bump when the shape of a projected album changes: stored projections are then rebuilt on open.
export const PROJECTION_FORMAT = 7
export const DEFAULT_SEARCH_LIMIT = 20
export const MAX_SEARCH_LIMIT = 100
export const CATALOG_SORTS = ['artist', 'title', 'added']
export const SEARCH_KINDS = ['album', 'artist', 'track']
export const MAX_REPORTED_DIFFERENCES = 20
// How the music server's cover IDs for a song's own picture begin.
const SONG_COVER = 'mf-'

const MARKS = /\p{M}+/gu
const WORD_BREAK = /[^\p{L}\p{N}]+/u
const fold = (text) => text.normalize('NFD').replace(MARKS, '').toLowerCase()
const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

// Case and accents are ignored in sorting and in search.
export const sortKey = (text) => (typeof text === 'string' ? fold(text).trim() : '')
export const searchTerms = (text) => (typeof text === 'string' ? fold(text).split(WORD_BREAK).filter(Boolean) : [])
// Every term starts a word. Terms hold letters and digits only, so they need no escaping.
export const ftsQuery = (terms) => terms.map((term) => `"${term}"*`).join(' ')
export const matchesTerms = (terms, ...texts) => {
  const words = texts.flatMap(searchTerms)
  return terms.length > 0 && terms.every((term) => words.some((word) => word.startsWith(term)))
}

const text = (field) => (typeof field?.value === 'string' && field.value.trim() ? field.value : undefined)
// The music server's own words for a name the file does not have are no name.
const name = (field) => (isPlaceholder(text(field)) ? undefined : text(field))
const year = (field) => (Number.isSafeInteger(field?.value) && field.value > 0 ? field.value : undefined)
// Album aliases are newest first so the window can find covers and recognize earlier IDs.
const providerLinks = (links, kind) =>
  links
    .filter((link) => link.kind === kind)
    .sort(
      (a, b) =>
        b.linkedAt - a.linkedAt || compareText(a.sourceId, b.sourceId) || compareText(a.externalId, b.externalId),
    )
    .map((link) => ({ sourceId: link.sourceId, externalId: link.externalId }))

// Whether a song's file is there to be played. Songs on a drive that is not connected are left out of browsing and
// search, and come back with it.
export const isConnected = (track) => track.availability === 'available'

// The picture of an album: the one the user chose, else the album's own on the music server, which the window finds
// through the album's link. An album the music server does not have, or knows only as the heap of songs without an
// album, takes the picture inside one of its songs. artless: there is none, and the music server is not to be asked,
// because it would answer with a picture of its own.
function coverOf(view, songs, linked) {
  const chosen = text(view.fields.cover)
  if (chosen) return { cover: chosen }
  const heap = songs.length > 0 && songs.every((fields) => isPlaceholder(fields.album?.value))
  if (linked && !heap) return view.fields.artwork?.value === false ? { artless: true } : {}
  const covers = songs.map((fields) => text(fields.cover)).filter(Boolean)
  const cover =
    covers.find((id) => id.startsWith(SONG_COVER) || id.startsWith('kept:')) ?? (heap ? undefined : covers[0])
  return cover ? { cover } : { artless: true }
}

// What the user says of an album, else what most of its songs say once one of them was corrected, else what their tags said.
function agreed(view, songs, field) {
  const own = view.fields[field]
  if (own?.changeSetId !== undefined || !songs.some((fields) => fields[field]?.changeSetId !== undefined)) return own
  return { value: mostCommon(songs.map((fields) => fields[field]?.value)) }
}

// view: an AlbumView. assetOf: asset ID -> { duration, fields, availability, playbackLinks }. locks: locked
// field names. addedAt: when the anchor was created.
export function projectAlbum(view, assetOf, locks, addedAt) {
  const songs = [],
    links = providerLinks(view.links, 'album').filter((link) => !link.sourceId.startsWith('folder-'))
  const tracks = view.tracks.map((occurrence) => {
    const asset = assetOf(occurrence.assetId)
    songs.push(asset.fields)
    return {
      id: occurrence.id,
      albumId: occurrence.albumId,
      assetId: occurrence.assetId,
      position: occurrence.position,
      disc: occurrence.disc,
      track: occurrence.track,
      title: text(asset.fields.title),
      artist: name(asset.fields.artist),
      duration: asset.duration,
      availability: asset.availability,
      links: asset.playbackLinks,
    }
  })
  return {
    id: view.id,
    title: name(view.fields.title),
    folder: name(view.fields.title) === undefined ? view.folder : undefined,
    artist: name(view.fields.artist),
    year: year(agreed(view, songs, 'year')),
    genre: text(agreed(view, songs, 'genre')),
    favorite: view.favorite,
    availability: view.availability,
    traits: view.traits,
    locks: [...locks].sort(),
    links,
    ...coverOf(view, songs, links.length > 0),
    addedAt,
    trackCount: tracks.length,
    playableCount: tracks.filter(isConnected).length,
    awayCount: tracks.filter((track) => track.availability === 'unavailable').length,
    tracks,
  }
}

export const albumSummary = ({ tracks, ...album }, version) => ({ ...album, version })
export const albumDetail = (album, version) => ({ ...album, version })

// What search indexes for one album: itself and each of its tracks. A track with no artist
// of its own is found by its album's.
export function searchRows(album) {
  if (!album.playableCount) return []
  return [
    {
      kind: 'album',
      id: album.id,
      albumId: album.id,
      title: album.title ?? album.folder ?? '',
      artist: album.artist ?? '',
    },
    ...album.tracks.filter(isConnected).map((track) => ({
      kind: 'track',
      id: track.id,
      albumId: album.id,
      title: track.title ?? '',
      artist: track.artist ?? album.artist ?? '',
    })),
  ]
}

const SORT_KEYS = {
  artist: (album) => [sortKey(album.artist), album.year ?? 0, sortKey(album.title ?? album.folder), album.id],
  title: (album) => [sortKey(album.title ?? album.folder), sortKey(album.artist), album.id],
}
export function compareAlbums(sort) {
  const keys = SORT_KEYS[sort]
  return (a, b) => {
    const left = keys(a),
      right = keys(b)
    for (const [index, value] of left.entries()) {
      const order = typeof value === 'number' ? value - right[index] : compareText(value, right[index])
      if (order) return order
    }
    return 0
  }
}
export const compareTracks = (a, b) => compareText(sortKey(a.title), sortKey(b.title)) || compareText(a.id, b.id)
export const compareArtists = (a, b) => compareText(sortKey(a.name), sortKey(b.name)) || compareText(a.name, b.name)

export const MAX_CATALOG_QUERY_LENGTH = 200
export const MAX_TAG_LENGTH = 1000
const TAG_TEXTS = ['title', 'artist', 'album', 'albumArtist', 'genre', 'composer', 'comment', 'cover'],
  TAG_NUMBERS = ['year', 'bpm'],
  TAG_FLAGS = ['compilation', 'artwork']
const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const isTagText = (value) => value === undefined || (typeof value === 'string' && value.length <= MAX_TAG_LENGTH)
export const isScanTags = (tags) =>
  isObject(tags) &&
  TAG_TEXTS.every((name) => isTagText(tags[name])) &&
  TAG_NUMBERS.every((name) => tags[name] === undefined || (Number.isSafeInteger(tags[name]) && tags[name] >= 0)) &&
  TAG_FLAGS.every((name) => tags[name] === undefined || typeof tags[name] === 'boolean')

const isFilled = (value) => value !== undefined && value !== '' && value !== 0
const mostCommon = (values) => {
  const counts = new Map()
  for (const value of values) if (isFilled(value)) counts.set(value, (counts.get(value) ?? 0) + 1)
  let best
  for (const [value, count] of counts) if (best === undefined || count > counts.get(best)) best = value
  return best
}
// Several files can hold one asset: the same audio, copied and tagged apart. Each of its title and artist is the
// cleanest reading any copy gives, so one poorly tagged copy does not rename a well tagged one and every scan names
// the asset alike whatever order it lists the files in. Ranked: a value written clean; then a title written after a
// track number ('03 - Kite') that another copy's track tag confirms, read without it; then a value with a number,
// an extension or an address stuck to it; then junk. The number is never read from the copy it is stripped from, so
// a reading always rests on two files. Among equals, the copy whose tags say the most (DESCRIBING), then its path.
const DESCRIBING = ['title', 'artist', 'album', 'albumArtist', 'year']
const says = (value) => isFilled(value) && !isJunk(String(value))
const completeness = (tags) => DESCRIBING.filter((field) => says(tags[field])).length
const byPath = (a, b) =>
  String(a.path ?? '') < String(b.path ?? '') ? -1 : String(a.path ?? '') > String(b.path ?? '') ? 1 : 0
const ADORNED = /^\s*\(?\d{1,3}\)?\s*[-–._)]\s*\S|\.(?:mp3|flac|m4a|ogg|opus|wav|aac)\s*$|(?:https?:\/\/|www\.)\S/i
const NUMBERED_TITLE = /^\s*(\d{1,3})\s*(?:[-–.]|\))\s+(\S.*)$/
const WRITTEN = 3,
  CONFIRMED = 2,
  ADORNED_RANK = 1,
  JUNK_RANK = 0
// The readings one copy gives a field, each with its rank. others: the asset's other copies.
function readings(copy, field, others) {
  const value = copy.tags[field]
  if (!says(value)) return [{ value, rank: JUNK_RANK }]
  if (!ADORNED.test(String(value))) return [{ value, rank: WRITTEN }]
  const numbered = field === 'title' ? NUMBERED_TITLE.exec(String(value)) : undefined
  // A copy that numbers itself otherwise is another edition: its title's number is not the other copy's track.
  const own = trackNumber(copy.track),
    number = Number(numbered?.[1])
  const confirmed =
    numbered && (own === undefined || own === number) && others.some((other) => trackNumber(other.track) === number)
  return [
    ...(confirmed && says(numbered[2]) && !ADORNED.test(numbered[2]) ? [{ value: numbered[2], rank: CONFIRMED }] : []),
    { value, rank: ADORNED_RANK },
  ]
}
const rankedCopies = (copies) =>
  copies.filter((copy) => copy.tags).sort((a, b) => completeness(b.tags) - completeness(a.tags) || byPath(a, b))
// copies: [{ tags, track?, path? }] of one asset. Returns { title, artist }.
export function bestCopyTags(copies) {
  const ranked = rankedCopies(copies)
  const pick = (field) => {
    const all = ranked.flatMap((copy) =>
      readings(
        copy,
        field,
        ranked.filter((other) => other !== copy),
      ),
    )
    return all.reduce((best, reading) => (reading.rank > best.rank ? reading : best), all[0] ?? { rank: JUNK_RANK })
      .value
  }
  return { title: pick('title'), artist: pick('artist') }
}

// What a song says about itself besides its title and artist.
export const SONG_TAGS = Object.freeze(['year', 'genre', 'bpm', 'composer', 'comment'])
// And what it says of its album, kept per file: it tells the songs that have no album tag of their own.
const FILE_TAGS = [...SONG_TAGS, 'album', 'albumArtist', 'cover']
// The value of a tag the file does not have. It is worth recording only over a value an earlier scan read, so that a
// tag taken out of a file does not live on (see isNewReading).
export const NO_VALUE = ''
// latest: what the source last said of the field, undefined when it never spoke.
export const isNewReading = (latest, value) => (latest === undefined ? value !== NO_VALUE : latest !== value)

// What the tags of one scan say: per asset a title and an artist (from its best-tagged file) and its other tags, and
// per anchor the album title, artist, year, genre and flags that most of its scanned files agree on.
// files: [{ assetId, tags, path? }]. albumOf: asset ID -> its anchor, if any.
export function tagObservations(files, albumOf) {
  const found = [],
    groups = new Map(),
    copies = new Map()
  const add = (subject, field, value) => {
    if (isFilled(value)) found.push({ subject, field, value })
  }
  for (const file of files) {
    if (!file.tags) continue
    copies.set(file.assetId, [...(copies.get(file.assetId) ?? []), file])
    const albumId = albumOf(file.assetId)
    if (albumId !== undefined) groups.set(albumId, [...(groups.get(albumId) ?? []), file.tags])
  }
  for (const [assetId, held] of copies) {
    const subject = { kind: 'asset', id: assetId },
      { title, artist } = bestCopyTags(held)
    add(subject, 'title', title)
    add(subject, 'artist', artist)
    const ranked = rankedCopies(held)
    for (const field of FILE_TAGS)
      found.push({ subject, field, value: ranked.find((copy) => isFilled(copy.tags[field]))?.tags[field] ?? NO_VALUE })
  }
  for (const [id, tags] of groups) {
    const subject = { kind: 'album', id }
    add(subject, 'title', mostCommon(tags.map((item) => item.album)))
    add(subject, 'artist', mostCommon(tags.map((item) => item.albumArtist || item.artist)))
    add(subject, 'year', mostCommon(tags.map((item) => item.year)))
    add(subject, 'genre', mostCommon(tags.map((item) => item.genre)))
    for (const flag of TAG_FLAGS) add(subject, flag, mostCommon(tags.map((item) => item[flag])))
  }
  return found
}

export function normalSearch(request) {
  const { query, kinds = SEARCH_KINDS, limit = DEFAULT_SEARCH_LIMIT, offset = 0 } = isObject(request) ? request : {}
  const valid =
    typeof query === 'string' &&
    query.length <= MAX_CATALOG_QUERY_LENGTH &&
    Array.isArray(kinds) &&
    kinds.every((kind) => SEARCH_KINDS.includes(kind)) &&
    Number.isSafeInteger(limit) &&
    limit >= 1 &&
    limit <= MAX_SEARCH_LIMIT &&
    Number.isSafeInteger(offset) &&
    offset >= 0
  if (!valid) throw catalogError('invalid-request', 'search')
  return { terms: searchTerms(query), kinds, limit, offset }
}
