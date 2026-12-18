import { MAX_TAG_LENGTH, searchTerms, sortKey } from '../shared/catalog-projection.js'
import { NAVIDROME_SOURCE_ID } from '../shared/catalog-bridge.js'
import { NUMBER_FIELDS } from '../shared/catalog-ledger.js'
import { MEMBERSHIP_LOCK_FIELD, isCatalogId } from '../shared/catalog-rules.js'
import { isUploadedCover } from '../shared/covers.js'
import { digest } from '../shared/reconstruct.js'
import {
  ALBUM_FIELD_NAMES,
  EDIT_FIELDS,
  EDIT_KINDS,
  FIELD_STATES,
  LOOKUP_FIELDS,
  MISSING_FIELDS,
  SONG_FIELD_NAMES,
  SORT_COLUMNS,
  editMask,
  editValue,
  isSameArtist,
  missingMask,
  rowKeys,
  rowSearch,
  songRow,
  summarise,
} from '../shared/song-rows.js'

// The songs of the library as the editor lists them, and the changes it makes to them. Runs on the catalog worker,
// inside CatalogStore. A row is written with the projection of its album, in the same transaction.
//
// A query keeps the order it found, so a list scrolls by position and an edited song stays where it is until the query
// runs again. The editor names songs by their positions in that list.

export const SONG_METHODS = Object.freeze([
  'openSongs',
  'songCounts',
  'songWindow',
  'songSelection',
  'editSongs',
  'continueSongEdit',
  'tidyTargets',
  'songValues',
  'fillSongs',
])
// Entry for the MIGRATIONS list of catalog-store.js.
export const SONG_MIGRATION = `
  CREATE TABLE song_rows(asset_id TEXT PRIMARY KEY, album_id TEXT NOT NULL, available INTEGER NOT NULL, missing INTEGER NOT NULL, edits INTEGER NOT NULL,
    search TEXT NOT NULL, keys TEXT NOT NULL, body TEXT NOT NULL) STRICT;
  CREATE INDEX song_rows_album ON song_rows(album_id);
`
export const MAX_SONG_WINDOW = 300
const MAX_OPEN_LISTS = 4
const MAX_RANGES = 20_000
const MAX_SEARCH_LENGTH = 200
// The size of one change set, and how long one call may keep the other catalog requests waiting.
const OPERATIONS_PER_SET = 250
const CALL_BUDGET_MS = 80
const MAX_EXISTING = 3
const ACTIONS = ['edit', 'confirm', 'revert']
export const TIDY_AUTHOR = Object.freeze({ kind: 'job', id: 'tidy-up' })
const SCOPES = ['album', 'own', 'into', 'songs']
// An album sorts its songs by number, and an artist their albums.
const TIE_BREAKERS = {
  path: [],
  filename: ['path'],
  album: ['albumArtist', 'disc', 'track', 'path'],
  disc: ['albumArtist', 'album', 'track', 'path'],
}
const DEFAULT_TIE_BREAKERS = ['albumArtist', 'album', 'disc', 'track', 'path']
const ALBUM_REVERT_FIELDS = [...ALBUM_FIELD_NAMES.map((name) => EDIT_FIELDS[name].field), 'genre', 'year']

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const isCount = (value) => Number.isSafeInteger(value) && value >= 0
const invalid = (detail) => new Error(`invalid-request: ${detail}`)
const subjectOf = (kind, id) => ({ kind, id })
const chunked = (items, size) =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, at) => items.slice(at * size, (at + 1) * size))

const normalQuery = (query) => {
  const { text = '', missing = [], edits = [], sort = 'path', descending = false } = isObject(query) ? query : {}
  const valid =
    typeof text === 'string' &&
    text.length <= MAX_SEARCH_LENGTH &&
    Array.isArray(missing) &&
    missing.every((name) => Object.values(MISSING_FIELDS).flat().includes(name)) &&
    Array.isArray(edits) &&
    edits.every((kind) => EDIT_KINDS.includes(kind)) &&
    SORT_COLUMNS.includes(sort) &&
    typeof descending === 'boolean'
  if (!valid) throw invalid('songs query')
  return { terms: searchTerms(text), missing, edits, sort, descending }
}
// Positions as [from, to] pairs, both included.
const toRanges = (positions) => {
  const ranges = []
  for (const position of positions) {
    const last = ranges.at(-1)
    if (last && last[1] === position - 1) last[1] = position
    else ranges.push([position, position])
  }
  return ranges
}

export class SongStore {
  constructor(store) {
    this.store = store
    this.lists = new Map()
    this.listCount = 0
    this.running = new Map()
  }

  // projected: the album as projectAlbum made it. described: asset ID -> what the catalog says of it.
  refresh(albumId, projected, described) {
    const { store } = this
    store.run('DELETE FROM song_rows WHERE album_id=?', albumId)
    const locksOf = (subject) =>
      new Set(
        store
          .all('SELECT field FROM field_locks WHERE subject_kind=? AND subject_id=?', subject.kind, subject.id)
          .map((row) => row.field),
      )
    const link = projected.links.find((item) => item.sourceId === NAVIDROME_SOURCE_ID)
    const album = {
      id: albumId,
      fields: store.describe(subjectOf('album', albumId)).fields,
      locks: locksOf(subjectOf('album', albumId)),
      projected,
      cover: projected.cover ?? (projected.artless || !link ? undefined : `al-${link.externalId}`),
    }
    for (const occurrence of projected.tracks) {
      const { assetId } = occurrence,
        member = store.memberOf(assetId),
        location = store.reconstruct.locate(assetId, member.path)
      const row = songRow(
        {
          assetId,
          number: { disc: occurrence.disc, track: occurrence.track },
          scanned: { disc: member.disc, track: member.track },
          fields: described.get(assetId),
          locks: locksOf(subjectOf('asset', assetId)),
          availability: occurrence.availability,
          path: member.path,
          source: location && store.findSource(location.source_id)?.label,
        },
        album,
      )
      store.run(
        `INSERT INTO song_rows(asset_id, album_id, available, missing, edits, search, keys, body) VALUES(?,?,?,?,?,?,?,?)
        ON CONFLICT(asset_id) DO UPDATE SET album_id=excluded.album_id, available=excluded.available, missing=excluded.missing, edits=excluded.edits,
        search=excluded.search, keys=excluded.keys, body=excluded.body`,
        assetId,
        albumId,
        Number(row.available),
        missingMask(row.missing),
        editMask(row.edits),
        ` ${rowSearch(row)}`,
        JSON.stringify(rowKeys(row)),
        JSON.stringify(row),
      )
    }
  }

  matching({ terms, missing, edits }) {
    const where = ['available=1', ...terms.map(() => 'instr(search, ?)>0')],
      values = terms.map((term) => ` ${term}`)
    if (missing.length) {
      where.push('missing & ?')
      values.push(missingMask(missing))
    }
    if (edits.length) {
      where.push('edits & ?')
      values.push(editMask(edits))
    }
    return { where: where.join(' AND '), values }
  }
  // Each filter's number is the number of songs it would list with the search and the other filter as they are.
  counts(query) {
    const tally = (column, masks, narrowed) => {
      const { where, values } = this.matching(narrowed)
      const sums = Object.entries(masks).map(([, mask], at) => `coalesce(sum((${column} & ${mask})<>0), 0) AS c${at}`)
      const row = this.store.get(`SELECT ${sums.join(', ')} FROM song_rows WHERE ${where}`, ...values)
      return Object.fromEntries(Object.keys(masks).map((name, at) => [name, row[`c${at}`]]))
    }
    const fields = Object.values(MISSING_FIELDS).flat(),
      all = { terms: [], missing: [], edits: [] }
    const { songs } = this.store.get('SELECT count(*) AS songs FROM song_rows WHERE available=1')
    return {
      songs,
      incomplete: tally('missing', { any: missingMask([...MISSING_FIELDS.cover, ...MISSING_FIELDS.basic]) }, all).any,
      missing: tally('missing', Object.fromEntries(fields.map((name) => [name, missingMask([name])])), {
        ...query,
        missing: [],
      }),
      missingGroups: tally(
        'missing',
        Object.fromEntries(Object.entries(MISSING_FIELDS).map(([group, names]) => [group, missingMask(names)])),
        { ...query, missing: [] },
      ),
      edits: tally('edits', Object.fromEntries(EDIT_KINDS.map((kind) => [kind, editMask([kind])])), {
        ...query,
        edits: [],
      }),
    }
  }

  // Runs a query and keeps its order. keep: { listId, ranges } of the list before, whose songs are found again in the
  // new one. ranges: where they are now.
  openSongs(request) {
    const query = normalQuery(request?.query),
      { where, values } = this.matching(query)
    const order = [
      query.sort,
      ...(TIE_BREAKERS[query.sort] ?? DEFAULT_TIE_BREAKERS.filter((name) => name !== query.sort)),
    ].flatMap((name, at) => {
      const key = `json_extract(keys, '$.${name}')`
      return [`${key} IS NULL`, `${key}${at === 0 && query.descending ? ' DESC' : ''}`]
    })
    const ids = this.store
      .all(`SELECT asset_id AS id FROM song_rows WHERE ${where} ORDER BY ${order.join(', ')}, asset_id`, ...values)
      .map((row) => row.id)
    const kept =
      request?.keep === undefined || !this.lists.has(request.keep.listId)
        ? new Set()
        : new Set(this.idsAt(request.keep))
    const listId = `songs:${++this.listCount}`
    this.lists.set(listId, ids)
    for (const old of [...this.lists.keys()].slice(0, -MAX_OPEN_LISTS)) this.lists.delete(old)
    return {
      listId,
      total: ids.length,
      ranges: kept.size ? toRanges(ids.flatMap((id, position) => (kept.has(id) ? [position] : []))) : [],
      counts: this.counts(query),
    }
  }
  // What a query would list now, for an open list that keeps the songs it found.
  songCounts(request) {
    const query = normalQuery(request?.query),
      { where, values } = this.matching(query)
    return {
      total: this.store.get(`SELECT count(*) AS songs FROM song_rows WHERE ${where}`, ...values).songs,
      counts: this.counts(query),
    }
  }
  listOf(listId) {
    const ids = this.lists.get(listId)
    // The worker started again since: the editor opens its query once more.
    if (!ids) throw new Error('songs-list-expired')
    return ids
  }
  idsAt({ listId, ranges }) {
    const ids = this.listOf(listId)
    const valid =
      Array.isArray(ranges) &&
      ranges.length <= MAX_RANGES &&
      ranges.every(
        (range) =>
          Array.isArray(range) &&
          range.length === 2 &&
          range.every(isCount) &&
          range[0] <= range[1] &&
          range[1] < ids.length,
      )
    if (!valid) throw invalid('songs ranges')
    return [...new Set(ranges.flatMap(([from, to]) => ids.slice(from, to + 1)))]
  }
  rowsOf(ids) {
    const rows = new Map(
      this.store
        .all('SELECT body FROM song_rows WHERE asset_id IN (SELECT value FROM json_each(?))', JSON.stringify(ids))
        .map(({ body }) => {
          const row = JSON.parse(body)
          return [row.assetId, row]
        }),
    )
    return ids.map((id) => rows.get(id))
  }
  // The songs at some positions as they are now. One whose drive left stays listed, as not available.
  songWindow({ listId, offset, limit }) {
    if (!isCount(offset) || !Number.isSafeInteger(limit) || limit < 1 || limit > MAX_SONG_WINDOW)
      throw invalid('songs window')
    return { offset, rows: this.rowsOf(this.listOf(listId).slice(offset, offset + limit)) }
  }

  albumSizes(albumIds) {
    return new Map(
      this.store
        .all(
          'SELECT album_id AS id, count(*) AS songs FROM album_tracks WHERE album_id IN (SELECT value FROM json_each(?)) GROUP BY album_id',
          JSON.stringify(albumIds),
        )
        .map((row) => [row.id, row.songs]),
    )
  }
  chosen(request) {
    const rows = this.rowsOf(this.idsAt(request)).filter(Boolean),
      songs = rows.filter((row) => row.available)
    return {
      songs,
      away: rows.length - songs.length,
      sizes: this.albumSizes([...new Set(songs.map((row) => row.albumId))]),
    }
  }
  songSelection(request) {
    const { songs, away, sizes } = this.chosen(request)
    return { ...summarise(songs, sizes), away, song: songs.length === 1 ? songs[0] : undefined }
  }

  // Albums outside the selection that are already called what the selected songs' album is to be called.
  namesakes(title, artist, albumIds) {
    if (!title) return []
    return this.store
      .all(
        `SELECT body FROM album_projection WHERE sort_title=? AND sort_artist=? AND playable>0 AND album_id NOT IN (SELECT value FROM json_each(?)) ORDER BY track_count DESC LIMIT ${MAX_EXISTING}`,
        sortKey(title),
        sortKey(artist),
        JSON.stringify(albumIds),
      )
      .map(({ body }) => {
        const album = JSON.parse(body)
        return { albumId: album.id, title: album.title, artist: album.artist, total: album.trackCount }
      })
  }

  // Starts one change to the songs at some positions. action: 'edit' with values, 'confirm' or 'revert'. Changing what
  // belongs to an album when only some of its songs are chosen, or naming several albums alike, returns the choice there
  // is: the caller repeats the request with a scope and the token. Long work is continued with continueSongEdit.
  editSongs(request) {
    const { action, values = {}, sameArtist = false, scope, token, batch, now } = request ?? {}
    if (
      !ACTIONS.includes(action) ||
      !isObject(values) ||
      typeof sameArtist !== 'boolean' ||
      !isCatalogId(batch) ||
      !isCount(now)
    )
      throw invalid('songs edit')
    if (
      scope !== undefined &&
      !(isObject(scope) && SCOPES.includes(scope.kind) && (scope.kind === 'into') === isCatalogId(scope.albumId))
    )
      throw invalid('songs scope')
    const wanted = Object.fromEntries(
      Object.entries(values).map(([name, input]) => {
        const value =
          name === 'cover'
            ? isUploadedCover(input)
              ? input
              : undefined
            : EDIT_FIELDS[name] && editValue(name, input, MAX_TAG_LENGTH)
        if (value === undefined) throw invalid(`songs value ${name}`)
        return [name, value]
      }),
    )
    const { songs, sizes } = this.chosen(request)
    const albums = new Map()
    for (const song of songs) albums.set(song.albumId, [...(albums.get(song.albumId) ?? []), song])
    const partial = [...albums].filter(([id, held]) => held.length < sizes.get(id)),
      seen = digest([...albums].map(([id, held]) => [id, held.length, sizes.get(id)]))
    const choice = this.choiceFor({ action, wanted, albums, partial, songs })
    if (choice && (scope === undefined || token !== seen)) {
      return {
        status: 'choose',
        token: seen,
        songs: songs.length,
        albums: summarise(songs, sizes).albums.slice(0, MAX_EXISTING),
        albumCount: albums.size,
        albumSongs: [...sizes.values()].reduce((sum, size) => sum + size, 0),
        ...choice,
      }
    }
    const plan =
      action === 'edit'
        ? this.planEdit({ wanted, sameArtist, scope, albums, partial, songs, now })
        : action === 'confirm'
          ? this.planConfirm(albums, partial, scope)
          : this.planRevert(albums, partial, scope)
    const job = {
      batch,
      now,
      steps: plan,
      parts: 0,
      total: plan.length,
      songs: songs.length,
      albums: albums.size,
      changed: 0,
    }
    this.running.set(batch, job)
    return this.advance(job)
  }
  choiceFor({ action, wanted, albums, partial, songs }) {
    if (action === 'confirm') {
      const open = partial.filter(([, [song]]) =>
        ALBUM_FIELD_NAMES.some(
          (name) => song.values[name] !== undefined && song.states[name] !== FIELD_STATES.confirmed,
        ),
      )
      return open.length ? { kinds: ['songs', 'album'], existing: [] } : undefined
    }
    if (action === 'revert') {
      const touched = partial.filter(([, [song]]) => ALBUM_FIELD_NAMES.some((name) => song.states[name]))
      return touched.length ? { kinds: ['songs', 'album'], existing: [] } : undefined
    }
    if (!ALBUM_FIELD_NAMES.some((name) => wanted[name] !== undefined)) return undefined
    const artists = new Set(songs.map((song) => sortKey(wanted.albumArtist ?? song.values.albumArtist)))
    const existing =
      artists.size === 1
        ? this.namesakes(wanted.album, wanted.albumArtist ?? songs[0].values.albumArtist, [...albums.keys()])
        : []
    return partial.length || existing.length || (wanted.album && albums.size > 1)
      ? { kinds: ['own', 'album'], existing }
      : undefined
  }

  // The plans: lists of steps, each a function that returns the operations of one change set. after: what to do with it.
  planEdit({ wanted, sameArtist, scope, albums, partial, songs, now }) {
    const { store } = this
    const albumValues = Object.entries(wanted).filter(([name]) => EDIT_FIELDS[name].scope === 'album'),
      songValues = Object.entries(wanted).filter(([name]) => EDIT_FIELDS[name].scope === 'song')
    const set = (kind, id, field, value) => ({
      kind: 'set-field',
      subject: subjectOf(kind, id),
      field,
      value,
      lock: true,
    })
    const setAlbum = (albumId, entries = albumValues) =>
      entries.map(([name, value]) => set('album', albumId, EDIT_FIELDS[name].field, value))
    const steps = [],
      group = (operations) => {
        for (const part of chunked(operations, OPERATIONS_PER_SET)) steps.push({ operations: () => part })
      }
    const whole = !albumValues.length || scope === undefined || scope.kind === 'album' || scope.kind === 'songs'
    if (!whole) {
      // One album for all the songs when it gets a name, otherwise one for the chosen songs of each album.
      const named = scope.kind === 'into' || wanted.album !== undefined
      const gather = (held, target) => {
        const state = { target }
        const split = held.find(([id]) => partial.some(([other]) => other === id))
        state.target ??= held
          .filter(([id]) => !partial.some(([other]) => other === id))
          .sort((a, b) => b[1].length - a[1].length)[0]?.[0]
        const home = state.target ?? split[0]
        if (state.target === undefined) {
          const [albumId, chosen] = split,
            { fields } = store.describe(subjectOf('album', albumId))
          const kept = Object.fromEntries(
            ['title', 'artist', 'compilation']
              .filter((field) => fields[field] !== undefined)
              .map((field) => [field, fields[field].value]),
          )
          steps.push({
            operations: () => [
              { kind: 'split-album', albumId, assetIds: chosen.map((song) => song.assetId), fields: kept },
            ],
            after: (changeSet) => {
              state.target = changeSet.operations[0].createdAlbumId
              store.folders.readAlbum(state.target, now)
            },
          })
        }
        const rest = held.filter(([id]) => id !== home)
        const merged = rest.filter(([id]) => !partial.some(([other]) => other === id)).map(([id]) => id)
        if (merged.length)
          steps.push({ operations: () => [{ kind: 'merge-albums', into: state.target, from: merged }] })
        const moved = rest.filter(([id]) => !merged.includes(id)).flatMap(([, chosen]) => chosen)
        for (const part of chunked(moved, OPERATIONS_PER_SET))
          steps.push({
            operations: () =>
              part.map((song) => ({ kind: 'move-track', assetId: song.assetId, albumId: state.target })),
          })
        const entries =
          scope.kind === 'into'
            ? albumValues.filter(([name]) => name !== 'album' && name !== 'albumArtist')
            : albumValues
        // The songs the user took apart stay apart: the repairs may not join them with the rest again.
        const parted = () =>
          split === undefined
            ? []
            : [
                {
                  kind: 'lock-field',
                  subject: subjectOf('album', state.target),
                  field: MEMBERSHIP_LOCK_FIELD,
                  locked: true,
                },
              ]
        steps.push({ operations: () => [...parted(), ...setAlbum(state.target, entries)] })
      }
      if (named) gather([...albums], scope.albumId)
      else for (const entry of albums) gather([entry])
    } else if (albumValues.length) group([...albums.keys()].flatMap((id) => setAlbum(id)))

    // The artist follows the album artist where they were the same.
    const { albumArtist } = wanted,
      carries = albumArtist && wanted.artist === undefined
    const reached =
      carries && whole
        ? this.rowsOf(
            store
              .all(
                'SELECT asset_id AS id FROM song_rows WHERE album_id IN (SELECT value FROM json_each(?)) ORDER BY album_id',
                JSON.stringify([...albums.keys()]),
              )
              .map((row) => row.id),
          ).filter((song) => song?.available)
        : songs
    const follows = new Map(carries ? reached.filter(isSameArtist).map((song) => [song.assetId, albumArtist]) : [])
    if (sameArtist)
      for (const song of songs) {
        const artist = albumArtist ?? song.values.albumArtist
        if (artist) follows.set(song.assetId, artist)
      }
    const ordered = [...songs].sort((a, b) => (a.albumId < b.albumId ? -1 : a.albumId > b.albumId ? 1 : 0))
    group([
      ...ordered.flatMap((song) =>
        songValues
          .filter(([name]) => !(name === 'artist' && follows.has(song.assetId)))
          .map(([name, value]) => set('asset', song.assetId, EDIT_FIELDS[name].field, value)),
      ),
      ...[...follows].map(([assetId, artist]) => set('asset', assetId, 'artist', artist)),
    ])
    return steps
  }
  // Keeps what is shown: the value is stored as the user's, with its lock.
  planConfirm(albums, partial, scope) {
    const operations = []
    for (const [albumId, songs] of albums) {
      const confirm = (kind, id, song, names) => {
        for (const name of names) {
          const value = song.values[name]
          if (value === undefined || song.states[name] === FIELD_STATES.confirmed) continue
          const subject = subjectOf(kind, id),
            { field } = EDIT_FIELDS[name]
          operations.push(
            name === 'cover' && !isUploadedCover(value)
              ? { kind: 'lock-field', subject, field, locked: true }
              : { kind: 'set-field', subject, field, value, lock: true },
          )
        }
      }
      if (scope?.kind === 'album' || !partial.some(([id]) => id === albumId))
        confirm('album', albumId, songs[0], ALBUM_FIELD_NAMES)
      for (const song of songs) confirm('asset', song.assetId, song, SONG_FIELD_NAMES)
    }
    return chunked(operations, OPERATIONS_PER_SET).map((part) => ({ operations: () => part }))
  }
  planRevert(albums, partial, scope) {
    const operations = []
    for (const [albumId, songs] of albums) {
      const whole = scope?.kind === 'album' || !partial.some(([id]) => id === albumId)
      const edited = ALBUM_REVERT_FIELDS.filter(
        (field) =>
          this.store.override(subjectOf('album', albumId), field) !== undefined ||
          this.store.lock(subjectOf('album', albumId), field) !== undefined,
      )
      if (whole && edited.length)
        operations.push({ kind: 'revert-fields', subject: subjectOf('album', albumId), fields: edited })
      for (const song of songs) {
        const subject = subjectOf('asset', song.assetId)
        const fields = SONG_FIELD_NAMES.filter(
          (name) =>
            song.states[name] &&
            (NUMBER_FIELDS.includes(name) ||
              this.store.override(subject, name) !== undefined ||
              this.store.lock(subject, name) !== undefined),
        )
        if (fields.length) operations.push({ kind: 'revert-fields', subject, fields })
      }
    }
    return chunked(operations, OPERATIONS_PER_SET).map((part) => ({ operations: () => part }))
  }

  // The songs with missing information, of a list or of the library: [{ assetId, albumId, asks, albumAsks }]. asks: its own
  // title or artist is missing. albumAsks: something its album would tell. Of a list, only albums that are in it with all
  // their songs are asked about: what is found for an album changes all of it. only: the songs of those albums, by album.
  tidyTargets({ listId, ranges } = {}) {
    const asks = missingMask(LOOKUP_FIELDS.song),
      albumAsks = missingMask(LOOKUP_FIELDS.album),
      where = 'available=1 AND missing & ?'
    const shaped = (rows, only) => ({
      songs: rows
        .map((row) => ({
          assetId: row.asset_id,
          albumId: row.album_id,
          asks: Boolean(row.missing & asks),
          albumAsks: Boolean(row.missing & albumAsks) && (!only || row.album_id in only),
        }))
        .filter((song) => song.asks || song.albumAsks),
      only,
    })
    if (listId === undefined)
      return shaped(
        this.store.all(
          `SELECT asset_id, album_id, missing FROM song_rows WHERE ${where} ORDER BY rowid`,
          asks | albumAsks,
        ),
      )
    const { songs, sizes } = this.chosen({ listId, ranges }),
      held = new Map()
    for (const song of songs) held.set(song.albumId, [...(held.get(song.albumId) ?? []), song.assetId])
    const rows = this.store.all(
      `SELECT asset_id, album_id, missing FROM song_rows WHERE ${where} AND asset_id IN (SELECT value FROM json_each(?)) ORDER BY rowid`,
      asks | albumAsks,
      JSON.stringify(songs.map((song) => song.assetId)),
    )
    return shaped(rows, Object.fromEntries([...held].filter(([id, assetIds]) => assetIds.length === sizes.get(id))))
  }
  // What some songs say, as one text each, to tell whether they changed.
  songValues({ assetIds }) {
    return { values: this.rowsOf(assetIds).map((row) => row && JSON.stringify(row.values)) }
  }

  // Fills fields that are still empty with what the sources agree on: items [{ assetId, field, value, sourceIds }].
  // The ledger refuses what the user confirmed or took back before.
  fillSongs({ items, batch, now }) {
    const valid =
      Array.isArray(items) &&
      isCatalogId(batch) &&
      isCount(now) &&
      items.every(
        (item) =>
          isCatalogId(item?.assetId) &&
          LOOKUP_FIELDS.song.includes(item.field) &&
          typeof item.value === 'string' &&
          Array.isArray(item.sourceIds),
      )
    if (!valid) throw invalid('songs to fill')
    const { store } = this
    const rows = new Map(
      this.rowsOf([...new Set(items.map((item) => item.assetId))])
        .filter(Boolean)
        .map((row) => [row.assetId, row]),
    )
    let filled = 0
    const commit = (part) => {
      const evidence = [...new Set(part.flatMap((item) => this.evidenceOf(item)))].map((sourceId) => ({
        supports: true,
        sourceId,
      }))
      const outcome = store.commitChangeSet({
        id: `${batch}:${digest(part.map((item) => [item.assetId, item.field, item.value]))}`,
        author: TIDY_AUTHOR,
        evidence,
        dependsOn: [],
        batch,
        baseVersion: store.version(),
        committedAt: now,
        summary: 'Filled in missing information',
        operations: part.map(({ assetId, field, value }) => ({
          kind: 'set-field',
          subject: subjectOf('asset', assetId),
          field,
          value: value.trim().slice(0, MAX_TAG_LENGTH),
        })),
      })
      if (outcome.status === 'applied') filled += part.length
      return outcome.status === 'applied'
    }
    const open = items.filter(
      ({ assetId, field, value }) =>
        value.trim() && rows.get(assetId)?.available && rows.get(assetId).missing.includes(field),
    )
    for (const part of chunked(open, OPERATIONS_PER_SET))
      if (!commit(part) && part.length > 1) for (const item of part) commit([item])
    return { filled, version: store.flush() }
  }
  // The registered sources behind a value. What Kept read off the file itself stands on the folder it is in.
  evidenceOf({ assetId, sourceIds }) {
    return sourceIds.flatMap((id) => {
      const sourceId = this.store.findSource(id)
        ? id
        : this.store.get("SELECT source_id FROM locations WHERE asset_id=? AND availability='available'", assetId)
            ?.source_id
      return sourceId === undefined ? [] : [sourceId]
    })
  }

  continueSongEdit(request) {
    const job = this.running.get(request?.batch)
    if (!job) throw new Error('songs-edit-unknown')
    return this.advance(job)
  }
  // The operations without the songs whose drive was taken out since they were planned.
  reachable(operations) {
    const assetsOf = (operation) =>
      operation.assetIds ??
      [operation.assetId ?? (operation.subject?.kind === 'asset' ? operation.subject.id : undefined)].filter(
        (id) => id !== undefined,
      )
    const away = new Set(
      this.store
        .all(
          'SELECT asset_id AS id FROM song_rows WHERE available=0 AND asset_id IN (SELECT value FROM json_each(?))',
          JSON.stringify(operations.flatMap(assetsOf)),
        )
        .map((row) => row.id),
    )
    if (!away.size) return operations
    return operations.flatMap((operation) => {
      if (!operation.assetIds) return assetsOf(operation).some((id) => away.has(id)) ? [] : [operation]
      const assetIds = operation.assetIds.filter((id) => !away.has(id))
      return assetIds.length ? [{ ...operation, assetIds }] : []
    })
  }
  // Commits steps for as long as one call may take. What is committed stays when a later step fails, and is undone with
  // the batch.
  advance(job) {
    const deadline = performance.now() + CALL_BUDGET_MS
    try {
      do {
        const step = job.steps.shift()
        const outcome = this.store.transaction(() => {
          const operations = this.reachable(step?.operations() ?? [])
          if (!operations.length) return undefined
          job.changed += operations.length
          const committed = this.store.commitChangeSet({
            id: `${job.batch}:${job.parts++}`,
            author: { kind: 'user' },
            operations,
            batch: job.batch,
            committedAt: job.now,
            summary: job.songs === 1 ? undefined : `Edited ${job.songs} songs`,
          })
          if (committed.status === 'applied') step.after?.(committed.changeSet)
          return committed
        })
        if (outcome && outcome.status !== 'applied') throw new Error(`songs-edit-${outcome.reason}`)
      } while (job.steps.length && performance.now() < deadline)
    } catch (error) {
      this.running.delete(job.batch)
      throw error
    }
    if (!job.steps.length) this.running.delete(job.batch)
    return {
      status: job.steps.length ? 'running' : 'done',
      batch: job.batch,
      done: job.total - job.steps.length,
      total: job.total,
      songs: job.songs,
      albums: job.albums,
      changed: job.changed,
      version: this.store.version(),
    }
  }
}
