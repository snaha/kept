import { NO_VALUE, tagObservations } from '../shared/catalog-projection.js'
import { MAX_OPERATIONS } from '../shared/catalog-ledger.js'
import { albumFolder, folderTitle } from '../shared/folder-albums.js'
import { VARIOUS_ARTISTS, digest, manyActs } from '../shared/reconstruct.js'
import { isVarious, known } from '../shared/reconstruct-match.js'

// Albums for songs without an album tag: one per folder. The music server files such songs by artist, which turns a
// folder of mixed songs into an album per artist and puts strangers from other folders together. Runs on the catalog
// worker, inside CatalogStore, after a scan.
//
// A song is placed once. Where the user takes it afterwards, by undoing this or by hand, it stays. New songs of a folder
// join the album that holds the songs placed from it before, whatever that album is called by now.

export const FOLDER_METHODS = Object.freeze(['groupByFolder'])
export const FOLDER_AUTHOR = Object.freeze({ kind: 'route', id: 'folder-albums' })
// Entry for the MIGRATIONS list of catalog-store.js.
export const FOLDER_MIGRATION = `
  CREATE TABLE folder_placements(asset_id TEXT PRIMARY KEY, source_id TEXT NOT NULL, folder TEXT NOT NULL) STRICT;
  CREATE INDEX folder_placements_folder ON folder_placements(source_id, folder);
`
// One call handles this many folders, so that other catalog requests get their turn in between.
export const FOLDERS_PER_CALL = 25
const LIKE_ESCAPE = '\\'
const escaped = (folder) => folder.replace(/[\\%_]/g, (character) => LIKE_ESCAPE + character)
const isCount = (value) => Number.isSafeInteger(value) && value >= 0

export class FolderStore {
  constructor(store) {
    this.store = store
  }

  // The songs no scan read an album for and that were never placed, by folder.
  waiting() {
    const { store } = this
    const readings = new Map(
      store
        .all(
          `SELECT o.subject_id, o.value FROM observations o LEFT JOIN folder_placements p ON p.asset_id=o.subject_id
      WHERE o.subject_kind='asset' AND o.field='album' AND p.asset_id IS NULL ORDER BY o.observed_at, o.seq`,
        )
        .map((row) => [row.subject_id, row.value]),
    )
    const folders = new Map()
    for (const [assetId, value] of readings) {
      if (known(JSON.parse(value))) continue
      const member = store.memberOf(assetId),
        location = member && store.reconstruct.locate(assetId, member.path)
      if (!location) continue
      const { folder, disc } = albumFolder(location.path),
        key = `${location.source_id}/${folder}`
      if (!folders.has(key)) folders.set(key, { key, sourceId: location.source_id, folder, songs: [] })
      folders.get(key).songs.push({ assetId, albumId: member.albumId, disc, numbered: Boolean(member.disc) })
    }
    return [...folders.values()].sort((a, b) => (a.key < b.key ? -1 : 1))
  }

  // Where the songs placed from this folder before are now.
  destination({ sourceId, folder }) {
    return this.store.get(
      `SELECT t.album_id FROM folder_placements p JOIN album_tracks t ON t.asset_id=p.asset_id JOIN albums a ON a.id=t.album_id
      WHERE p.source_id=? AND p.folder=? GROUP BY t.album_id ORDER BY count(*) DESC, a.seq LIMIT 1`,
      sourceId,
      folder,
    )?.album_id
  }

  // An album that has a name keeps its songs, except one the music server added to another folder's album. The ledger
  // keeps those of an album the user locked.
  settled(albumId, { key }) {
    const { store } = this
    const subject = { kind: 'album', id: albumId }
    if (!known(store.fieldValue(subject, 'title'))) return false
    return !store
      .all(
        'SELECT DISTINCT p.source_id, p.folder FROM folder_placements p JOIN album_tracks t ON t.asset_id=p.asset_id WHERE t.album_id=?',
        albumId,
      )
      .some((row) => `${row.source_id}/${row.folder}` !== key)
  }

  // A new or changed album says what its songs' tags say, without waiting for the next scan.
  readAlbum(albumId, now) {
    const { store } = this
    const files = store.membersOf(albumId).map(({ assetId, path, track }) => {
      const { fields } = store.describe({ kind: 'asset', id: assetId })
      const tags = Object.fromEntries(
        Object.entries(fields)
          .filter(([, field]) => field.value !== NO_VALUE && field.evidenceClass === 'deterministic')
          .map(([name, field]) => [name, field.value]),
      )
      return { assetId, path, track, tags, sourceId: store.reconstruct.locate(assetId, path)?.source_id }
    })
    const source = files.length ? store.findSource(files[0].sourceId) : undefined
    if (!source) return
    const latest =
      store.get(
        'SELECT max(observed_at) AS at FROM observations WHERE subject_kind=? AND subject_id=?',
        'album',
        albumId,
      ).at ?? 0
    store.observeTags(
      source,
      tagObservations(files, () => albumId).filter((item) => item.subject.kind === 'album'),
      Math.max(now, latest + 1),
    )
  }

  placeFolder(place, { batch, now }) {
    const { store } = this
    const evidence = [{ supports: true, sourceId: place.sourceId }]
    let last,
      part = 0
    const commit = (operations, summary) => {
      const outcome = store.commitChangeSet({
        id: `folder-albums:${digest([batch, place.key, part++])}`,
        author: FOLDER_AUTHOR,
        operations,
        evidence,
        batch,
        dependsOn: last === undefined ? [] : [last],
        baseVersion: store.version(),
        committedAt: now,
        summary,
      })
      if (outcome.status !== 'applied') return undefined
      last = outcome.changeSet.id
      return outcome.changeSet
    }
    const settled = new Map()
    const free = place.songs.filter(({ albumId }) => {
      if (!settled.has(albumId)) settled.set(albumId, this.settled(albumId, place))
      return !settled.get(albumId)
    })
    const perAlbum = new Map()
    for (const song of free) perAlbum.set(song.albumId, [...(perAlbum.get(song.albumId) ?? []), song])
    const bySize = [...perAlbum].sort((a, b) => b[1].length - a[1].length)
    const summary = 'Grouped the songs of a folder into an album'
    const moved = new Set()
    let target = this.destination(place)
    // The first time: an album that already holds songs of this folder only, else a new one.
    target ??= bySize.find(([albumId, songs]) => store.membersOf(albumId).length === songs.length)?.[0]
    if (target === undefined && bySize.length) {
      const [albumId, songs] = bySize[0]
      target = commit([{ kind: 'split-album', albumId, assetIds: songs.map((song) => song.assetId) }], summary)
        ?.operations[0].createdAlbumId
      if (target !== undefined)
        for (const song of songs) {
          song.albumId = target
          moved.add(song.assetId)
        }
    }
    if (target !== undefined) {
      const operations = []
      for (const { assetId, albumId, disc, numbered } of free) {
        const setsDisc = disc !== undefined && !numbered
        if (albumId === target && !setsDisc) continue
        if (albumId !== target) moved.add(assetId)
        operations.push({ kind: 'move-track', assetId, albumId: target, ...(setsDisc ? { disc } : {}) })
      }
      for (let at = 0; at < operations.length; at += MAX_OPERATIONS)
        commit(operations.slice(at, at + MAX_OPERATIONS), summary)
    }
    for (const { assetId } of place.songs)
      store.run(
        'INSERT OR REPLACE INTO folder_placements(asset_id, source_id, folder) VALUES(?,?,?)',
        assetId,
        place.sourceId,
        place.folder,
      )
    if (target === undefined) return 0
    this.readAlbum(target, now)
    this.describeAlbum(target, place, commit)
    return moved.size
  }

  // Names the album after its folder when the folder holds nothing else, and says so when it is by many acts.
  describeAlbum(albumId, { sourceId, folder }, commit) {
    const { store } = this
    const subject = { kind: 'album', id: albumId }
    const songs = store.membersOf(albumId).map((member) => store.describe({ kind: 'asset', id: member.assetId }).fields)
    const artists = songs.map((fields) => fields.artist?.value)
    if (manyActs(artists) && !isVarious(store.fieldValue(subject, 'artist'))) {
      commit(
        [
          { kind: 'set-field', subject, field: 'artist', value: VARIOUS_ARTISTS },
          { kind: 'set-field', subject, field: 'compilation', value: true },
        ],
        'Filed an album of many acts under Various Artists',
      )
    }
    const title = folderTitle(folder, artists)
    if (title === undefined || known(store.fieldValue(subject, 'title'))) return
    const inside = store
      .all(
        `SELECT l.path, t.album_id FROM locations l JOIN album_tracks t ON t.asset_id=l.asset_id WHERE l.source_id=? AND l.path LIKE ? ESCAPE '${LIKE_ESCAPE}'`,
        sourceId,
        `${escaped(folder)}/%`,
      )
      .filter((row) => albumFolder(row.path).folder === folder)
    if (inside.every((row) => row.album_id === albumId))
      commit([{ kind: 'set-field', subject, field: 'title', value: title }], 'Named an album after its folder')
  }

  // Places the waiting songs of some folders. songs: how many changed album. Call again while remaining is true. batch:
  // the same for every call of one run, so that the run can be undone as one.
  groupByFolder(request) {
    const { batch, now } = request ?? {}
    if (typeof batch !== 'string' || !isCount(now)) throw new Error('invalid-request: folders')
    const { store } = this
    const places = this.waiting()
    let songs = 0,
      albums = 0
    for (const place of places.slice(0, FOLDERS_PER_CALL)) {
      const moved = store.transaction(() => this.placeFolder(place, { batch, now }))
      songs += moved
      if (moved) albums++
    }
    return { songs, albums, remaining: places.length > FOLDERS_PER_CALL, version: store.flush() }
  }
}
