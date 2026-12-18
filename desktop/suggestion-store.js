import { ACOUSTID_SOURCE_ID, MUSICBRAINZ_SOURCE_ID, isTitleAmong } from '../shared/reconstruct.js'
import { isCatalogId } from '../shared/catalog-rules.js'
import { MAX_TAG_LENGTH } from '../shared/catalog-projection.js'
import { MAX_COPIES, TAGSMITH_SOURCE_ID, byPlace, sourceById, suggestionQuery } from '../shared/suggestion-sources.js'
import { albumKey } from '../shared/release-suggestions.js'
import { isJunk } from '../shared/tag-repair.js'

// What the sources outside the catalog said about a track, kept so a review opens at once and
// offline. A suggestion is not an observation: it lives in a table of its own, is never read by
// the projection or the ledger, and can be fetched again. Runs on the catalog worker, inside CatalogStore.

export const SUGGESTION_METHODS = Object.freeze([
  'suggestionCache',
  'suggestionContext',
  'storeSuggestions',
  'storeSoundMatches',
])

// Entry for the MIGRATIONS list of catalog-store.js.
// One row per track and source: the question it answered (the shown title and artist, see
// suggestionQuery), the reduced candidates as JSON, when they were fetched, and issued, the time
// the refresh that fetched them was asked for. A completion that was asked for earlier than what is
// stored cannot replace it. album (SUGGESTION_ALBUM_MIGRATION): for an answer read by the track's album, the album
// as it was read (albumKey).
export const SUGGESTION_MIGRATION = `
  CREATE TABLE suggestion_cache(asset_id TEXT NOT NULL, source_id TEXT NOT NULL, query TEXT NOT NULL, candidates TEXT NOT NULL,
    fetched_at INTEGER NOT NULL, issued INTEGER NOT NULL, PRIMARY KEY(asset_id, source_id)) STRICT;
`
export const SUGGESTION_ALBUM_MIGRATION = `
  ALTER TABLE suggestion_cache ADD COLUMN album TEXT;
`

// One row per recording: what AcoustID said its sound is, reduced (shared/sound-match.js). The fingerprint is not kept.
export const SOUND_MIGRATION = `
  CREATE TABLE sound_matches(asset_id TEXT PRIMARY KEY, matches TEXT NOT NULL, fetched_at INTEGER NOT NULL) STRICT;
`

const MAX_CANDIDATES = 20
const SOUND_KEEP_MS = sourceById(ACOUSTID_SOURCE_ID).ttlMs
// A source's label or rule name: a short name, not text a source could fill the cache with.
const MAX_NAME_LENGTH = 80
const FIELDS = ['title', 'artist']
const invalid = (detail) => new Error(`invalid-request: ${detail}`)
const isTime = (value) => Number.isSafeInteger(value) && value > 0
const isCandidate = (item) =>
  item !== null &&
  typeof item === 'object' &&
  FIELDS.includes(item.field) &&
  typeof item.value === 'string' &&
  item.value.trim().length > 0 &&
  item.value.length <= MAX_TAG_LENGTH &&
  typeof item.confidence === 'number' &&
  item.confidence >= 0 &&
  item.confidence <= 1 &&
  (item.basis === undefined || typeof item.basis === 'string') &&
  [item.label, item.rule].every(
    (name) => name === undefined || (typeof name === 'string' && name.length <= MAX_NAME_LENGTH),
  ) &&
  [item.bulk, item.blank, item.checked].every((flag) => flag === undefined || typeof flag === 'boolean')
const text = (field) => (typeof field?.value === 'string' ? field.value : undefined)

export class SuggestionStore {
  constructor(store) {
    this.store = store
  }

  assetOf(assetId) {
    if (!isCatalogId(assetId)) throw invalid('asset')
    return this.store.getAsset({ assetId }).asset
  }

  shownOf(asset) {
    return { title: text(asset?.fields.title), artist: text(asset?.fields.artist) }
  }

  // Whether the user allows online lookups, read as every MusicBrainz caller reads it.
  online() {
    return this.store.reconstruct.permissions()[MUSICBRAINZ_SOURCE_ID]?.status === 'permitted'
  }

  // Whether the user allows songs to be recognised by their sound. Whether it is possible is for the main process to say.
  soundAllowed() {
    return this.store.reconstruct.permissions()[ACOUSTID_SOURCE_ID]?.status === 'permitted'
  }

  // What these recordings are known to be by their sound: [{ assetId, matches }]. An old answer is left out, to be asked again.
  soundMatches(assetIds, now = Date.now()) {
    return assetIds.flatMap((assetId) => {
      const row = this.store.get('SELECT matches, fetched_at FROM sound_matches WHERE asset_id=?', assetId)
      return row && now - row.fetched_at < SOUND_KEEP_MS ? [{ assetId, matches: JSON.parse(row.matches) }] : []
    })
  }

  storeSoundMatches({ entries, now }) {
    if (
      !Array.isArray(entries) ||
      !isTime(now) ||
      !entries.every((entry) => isCatalogId(entry?.assetId) && Array.isArray(entry.matches))
    )
      throw invalid('sound-matches')
    for (const { assetId, matches } of entries)
      if (this.assetOf(assetId))
        this.store.run(
          'INSERT OR REPLACE INTO sound_matches(asset_id, matches, fetched_at) VALUES(?,?,?)',
          assetId,
          JSON.stringify(matches),
          now,
        )
    return { stored: entries.length }
  }

  // Every kept answer for a track, and whether the user allows online lookups now. An answer read by the track's
  // album is left out once the album reads otherwise (a track renamed, moved, renumbered), so it is asked again.
  suggestionCache(request) {
    const assetId = request?.assetId
    if (!isCatalogId(assetId)) throw invalid('asset')
    const rows = this.store.all(
      'SELECT source_id, query, candidates, fetched_at, album FROM suggestion_cache WHERE asset_id=?',
      assetId,
    )
    const album = rows.some((row) => typeof row.album === 'string') ? this.albumKeyOf(assetId) : undefined
    const entries = rows
      .filter((row) => typeof row.album !== 'string' || row.album === album)
      .map((row) => ({
        sourceId: row.source_id,
        query: row.query,
        candidates: JSON.parse(row.candidates),
        fetchedAt: row.fetched_at,
      }))
    return { entries, online: this.online(), soundAllowed: this.soundAllowed() }
  }

  albumKeyOf(assetId) {
    const album = this.albumContext(assetId)
    return album && albumKey(album)
  }

  // The files the local source reads for a recording: its available locations in path order, whatever order scans
  // found them in, the first as where the file is and up to MAX_COPIES more. places names them, so an answer read
  // from other files than the recording has now is not kept.
  localFiles(assetId) {
    const rows = this.store
      .all('SELECT source_id, path, availability FROM locations WHERE asset_id=?', assetId)
      .sort((a, b) => byPlace(a.source_id, b.source_id) || byPlace(a.path, b.path))
    const available = rows.filter((row) => row.availability === 'available')
    const where = available[0] ?? rows[0]
    const copies = available.filter((row) => row !== where).slice(0, MAX_COPIES)
    return {
      location: where && { sourceId: where.source_id, path: where.path, available: where.availability === 'available' },
      copies: copies.map((row) => ({ sourceId: row.source_id, path: row.path })),
      places: [where, ...copies]
        .filter(Boolean)
        .map((row) => `${row.source_id}:${row.path}`)
        .join('\n'),
    }
  }

  // A recording whose copies changed (one found, moved or gone) has its local answer forgotten, so the next review
  // reads the folders it has now.
  forgetLocal(assetIds) {
    for (const assetId of assetIds)
      this.store.run('DELETE FROM suggestion_cache WHERE asset_id=? AND source_id=?', assetId, TAGSMITH_SOURCE_ID)
  }

  // The album a track is filed in as the catalog shows it, for MusicBrainz by album: its title and artist, and each
  // track's shown title, length and number. undefined for a track in no album, or in one without a title to ask by.
  albumContext(assetId) {
    const albumId = this.store.albumOf(assetId)
    if (!albumId) return undefined
    const view = this.store.albumView(albumId),
      made = this.store.reconstruct.madeTitle(albumId, view.fields)
    // A name made from a folder stays on this computer.
    if (made.titleMade && !isTitleAmong(text(view.fields.title), made.observedTitles)) return undefined
    const tracks = view.tracks.map(({ assetId: id, track, disc }) => {
      const asset = this.assetOf(id)
      return { id, ...this.shownOf(asset), duration: asset?.duration, track, disc }
    })
    return { title: text(view.fields.title), artist: text(view.fields.artist), tracks }
  }

  // What a job needs when it starts: what is shown now, the track's length, the consent as it is now
  // and where the file is, with where its other available copies are (the same audio, filed elsewhere), so the local
  // source reads every copy's folder for the recording's one review, and its album. Only titles and artists are ever
  // sent to a service: the track's, or its album's.
  suggestionContext(request) {
    const asset = this.assetOf(request?.assetId)
    if (!asset) return { known: false, online: this.online(), soundAllowed: false }
    const shown = this.shownOf(asset)
    const online = this.online(),
      files = this.localFiles(request.assetId)
    // The album is read only for the question that uses it: a whole album per job would be its square of reads.
    const byAlbum = request.sourceId === MUSICBRAINZ_SOURCE_ID && online && isJunk(shown.title)
    return {
      known: true,
      ...shown,
      duration: asset.duration,
      query: suggestionQuery(shown),
      online,
      soundAllowed: this.soundAllowed(),
      soundMatches: request.sourceId === ACOUSTID_SOURCE_ID ? this.soundMatches([request.assetId]) : [],
      ...files,
      album: byAlbum ? this.albumContext(request.assetId) : undefined,
    }
  }

  // Keeps a refresh's answer. It is dropped as stale when the track now shows another title or artist
  // than the one it answered, when it was read by an album that now reads otherwise, or when a refresh asked for
  // later has stored its answer already.
  // changed: whether the candidates differ from what was kept, so a window need only update then.
  storeSuggestions(request) {
    const { assetId, sourceId, query, candidates, fetchedAt, issued, places, album } = request ?? {}
    if (
      !isCatalogId(assetId) ||
      !sourceById(sourceId) ||
      typeof query !== 'string' ||
      !isTime(fetchedAt) ||
      !isTime(issued)
    )
      throw invalid('suggestions')
    if (album !== undefined && typeof album !== 'string') throw invalid('album')
    if (!Array.isArray(candidates) || candidates.length > MAX_CANDIDATES || !candidates.every(isCandidate))
      throw invalid('candidates')
    // Who said it is kept with what was said, so the review names the right source.
    const reduced = candidates.map(({ field, value, confidence, basis, label, rule, bulk, blank, checked }) => ({
      field,
      value,
      confidence,
      ...(basis === undefined ? {} : { basis }),
      ...(label === undefined ? {} : { label }),
      ...(rule === undefined ? {} : { rule }),
      ...(bulk === undefined ? {} : { bulk }),
      ...(blank === undefined ? {} : { blank }),
      ...(checked === undefined ? {} : { checked }),
    }))
    return this.store.transaction(() => {
      const asset = this.assetOf(assetId)
      if (!asset || suggestionQuery(this.shownOf(asset)) !== query) return { status: 'stale' }
      // A local answer read from files the recording no longer has, or before another copy was found, is stale too.
      if (sourceId === TAGSMITH_SOURCE_ID && places !== undefined && places !== this.localFiles(assetId).places)
        return { status: 'stale' }
      if (album !== undefined && album !== this.albumKeyOf(assetId)) return { status: 'stale' }
      const kept = this.store.get(
        'SELECT candidates, issued, album FROM suggestion_cache WHERE asset_id=? AND source_id=?',
        assetId,
        sourceId,
      )
      if (kept && kept.issued > issued) return { status: 'stale' }
      const body = JSON.stringify(reduced)
      this.store.run(
        'INSERT OR REPLACE INTO suggestion_cache(asset_id, source_id, query, candidates, fetched_at, issued, album) VALUES(?,?,?,?,?,?,?)',
        assetId,
        sourceId,
        query,
        body,
        fetchedAt,
        issued,
        album ?? null,
      )
      // An answer kept for an album that read otherwise was not served, so the same words are news.
      return { status: 'stored', changed: kept?.candidates !== body || (kept.album ?? undefined) !== album }
    })
  }
}
