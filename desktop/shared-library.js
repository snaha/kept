import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import path from 'node:path'
import { MAX_SERVER_COVER_BYTES } from './cover-store.js'
import { audioFileVersion, hashAudioPayload } from './audio-payload.js'
import { musicFolderLinkName } from './music-folders.js'
import { isUploadedCover, uploadedCoverPath } from '../shared/covers.js'
import { NAVIDROME_SOURCE_ID } from '../shared/catalog-bridge.js'

const COVER_TIMEOUT_MS = 10000
const MAX_COVER_SIZE = 2048
const WORKERS = 3
const HASH_BATCH = 32

export function albumCover(album) {
  const link = album.links.find((link) => link.sourceId === NAVIDROME_SOURCE_ID)
  return album.cover ?? (album.artless || !link ? undefined : 'al-' + link.externalId)
}

// A multi-disc album can have a folder original above the individual disc folders.
// Rebase the old server path onto a configured root, even after moving a profile.
async function folderPicture({ root, picture }, folders, linked, roots) {
  if (!path.isAbsolute(root) || !path.isAbsolute(picture)) return
  const parts = path.relative(root, picture).split(path.sep)
  if (parts[0] === '..') return
  const folder = folders.includes(root)
    ? root
    : path.basename(root) === 'music-folders'
      ? linked.get(parts.shift())
      : undefined
  if (!folder || !parts.length) return
  // The configured folder may itself be a link. Resolve only that boundary,
  // keeping the configured name for matching old database rows.
  if (!roots.has(folder)) roots.set(folder, await realpath(folder).catch(() => undefined))
  const resolved = roots.get(folder)
  if (resolved) return path.join(resolved, ...parts)
}

async function saveOriginal(file, covers, signal) {
  // A stale path or a symlink must never import files outside the selected library.
  if ((await realpath(file)) !== file) return
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size > MAX_SERVER_COVER_BYTES) return
    return await covers.save(await handle.readFile({ signal }), { serverOriginal: true })
  } finally {
    await handle.close()
  }
}

export async function recoverArtwork(albums, scannedArt, previous, { file, folders, store, covers, signal } = {}) {
  signal?.throwIfAborted()
  const recovered = { ...previous }
  const missing = new Set(albums.map(albumCover).filter((key) => key && !isUploadedCover(key) && !previous[key]))
  if (file && missing.size) {
    const roots = new Map()
    const linked = new Map(folders.map((folder) => [musicFolderLinkName(folder), folder]))
    // Older servers can lack artwork metadata. A missing original must not block playlist recovery.
    let rows
    try {
      rows = await store.legacyFolderArtwork({ file })
    } catch {
      rows = []
    }
    for (const row of rows) {
      signal.throwIfAborted()
      const key = 'al-' + row.id
      if (!missing.has(key)) continue
      try {
        const source = await folderPicture(row, folders, linked, roots)
        const saved = source && (await saveOriginal(source, covers, signal))
        if (saved) recovered[key] = saved
      } catch {
        signal.throwIfAborted()
      }
    }
  }
  signal?.throwIfAborted()
  for (const album of albums) {
    const key = albumCover(album)
    if (!missing.has(key) || recovered[key]) continue
    const pictures = new Set(album.tracks.map((track) => scannedArt.get(track.assetId)).filter(Boolean))
    if (pictures.size === 1) recovered[key] = pictures.values().next().value
  }
  return recovered
}

export async function collectArtwork(albums, covers, connection, read = fetch) {
  const ids = [...new Set(albums.map(albumCover).filter(Boolean))]
  const saved = new Map()
  const pending = ids.values()
  async function copy() {
    for (const id of pending) {
      if (isUploadedCover(id)) {
        if (!(await covers.respond(uploadedCoverPath(id))).ok) throw new Error('A custom cover is missing.')
        continue
      }
      const salt = randomBytes(8).toString('hex')
      const token = createHash('md5')
        .update(connection.password + salt)
        .digest('hex')
      const query = new URLSearchParams({ u: connection.username, t: token, s: salt, c: 'kept', v: '1.16.1', id })
      for (const size of [0, MAX_COVER_SIZE]) {
        if (size) query.set('size', String(size))
        try {
          const response = await read(connection.url + '/rest/getCoverArt?' + query, {
            redirect: 'error',
            signal: AbortSignal.timeout(COVER_TIMEOUT_MS),
          })
          if (response.ok && response.headers.get('content-type')?.startsWith('image/')) {
            saved.set(id, await covers.save(new Uint8Array(await response.arrayBuffer()), { serverOriginal: true }))
            break
          }
          await response.body?.cancel()
        } catch {
          // A full-size original can exceed the cover limit. Try a display copy.
        }
      }
      if (!saved.has(id)) throw new Error('Could not preserve an album cover. Rescan your library and try again.')
    }
  }
  // Finish all in-flight saves before allowing another switch.
  const results = await Promise.allSettled(Array.from({ length: WORKERS }, copy))
  const failure = results.find((result) => result.status === 'rejected')
  if (failure) throw failure.reason
  return Object.fromEntries(saved)
}

// Reuse the catalog's payload identity only for the same file version. A replaced
// file must never inherit the old track's saved queue entries or corrections.
export async function playbackSnapshot({ albums, locations }, folders, catalog, { defer, signal } = {}) {
  const roots = new Map()
  for (const folder of folders) {
    const root = await realpath(folder).catch(() => undefined)
    if (root) roots.set(musicFolderLinkName(folder), root)
  }
  const verified = new Map()
  const files = []
  const found = new Set()
  for (const row of locations) {
    signal?.throwIfAborted()
    const root = roots.get(row.source_id)
    if (!root || found.has(row.asset_id)) continue
    const file = path.resolve(root, row.path)
    if (!file.startsWith(root + path.sep)) continue
    try {
      if ((await realpath(file)) !== file) continue
      const version = await audioFileVersion(file)
      const { fileVersion } = version
      if (fileVersion !== row.file_version) {
        if (defer) {
          defer()
          continue
        }
        const payload = await hashAudioPayload(file, { ...version, rest: () => signal?.throwIfAborted() })
        if (!payload || 'asset:' + payload.contentHash + ':' + payload.size !== row.asset_id) continue
        if (!verified.has(row.source_id)) verified.set(row.source_id, [])
        verified
          .get(row.source_id)
          .push({ path: row.path, ...version, contentHash: payload.contentHash, size: payload.size })
      }
      files.push({ asset: row.asset_id, path: file, version: fileVersion })
      found.add(row.asset_id)
    } catch {
      // A detached drive or unreadable copy cannot invalidate the other copies.
    }
    const batch = verified.get(row.source_id)
    if (batch?.length >= HASH_BATCH) {
      await catalog?.storeFileHashes({ sourceId: row.source_id, entries: batch, prune: false })
      verified.delete(row.source_id)
    }
  }
  for (const [sourceId, entries] of verified) await catalog?.storeFileHashes({ sourceId, entries, prune: false })
  const records = albums.map((album) => ({
    id: album.id,
    name: album.title ?? album.folder ?? 'Unknown album',
    artist: album.artist ?? '',
    year: album.year,
    genre: album.genre,
    addedAt: album.addedAt,
    starred: album.favorite ? new Date(album.addedAt || 0).toISOString() : undefined,
    coverArt: albumCover(album),
    tracks: album.tracks
      .filter((track) => track.availability === 'available')
      .map(({ id, assetId, title, artist, disc, track, duration }) => ({
        id,
        assetId,
        title,
        artist,
        disc,
        track,
        duration,
      })),
  }))
  return { albums: records, files, roots: [...roots.values()] }
}

// Translate only the returned history page. The saved queue remains usable by either engine.
export async function nativeHistory(page, store) {
  const contexts = new Set(page.entries.map((entry) => entry.context))
  const legacy = []
  for (const context of contexts)
    for (const track of context.queue) {
      if (track.source !== 'local' || (track.catalogRef && track.catalogRef.kind !== 'navidrome')) continue
      if (track.rawId.startsWith('asset:')) track.catalogRef = { kind: 'asset', id: track.rawId }
      else legacy.push(track)
    }
  if (!legacy.length) return page
  const assets = new Map(await store.legacyAssets({ ids: [...new Set(legacy.map((track) => track.rawId))] }))
  for (const track of legacy) {
    const id = assets.get(track.rawId)
    if (!id) track.available = false
    else {
      track.rawId = id
      track.catalogRef = { kind: 'asset', id }
    }
  }
  return page
}

// Import only complete lists. An unresolved song must never shift the remaining positions.
// Keep the provider ID for subsequent imports, including repeated occurrences of one asset.
export async function collectPlaylists(store, connection, previous = [], read = fetch) {
  const imported = []
  async function get(method, params = {}) {
    const s = randomBytes(8).toString('hex')
    const t = createHash('md5')
      .update(connection.password + s)
      .digest('hex')
    const query = new URLSearchParams({ u: connection.username, s, t, c: 'kept', v: '1.16.1', f: 'json', ...params })
    const response = await read(connection.url + '/rest/' + method + '?' + query, {
      redirect: 'error',
      signal: AbortSignal.timeout(COVER_TIMEOUT_MS),
    })
    if (!response.ok) throw new Error('Could not read playlists.')
    const result = (await response.json())['subsonic-response']
    if (result?.status !== 'ok') throw new Error('Could not read playlists.')
    return result
  }
  for (const item of (await get('getPlaylists')).playlists?.playlist ?? []) {
    const { playlist } = await get('getPlaylist', { id: item.id })
    if (!playlist) throw new Error('Could not read playlist.')
    imported.push({ ...playlist, id: item.id, entries: playlist.entry?.map((song) => song.id) ?? [] })
  }
  const assets = await store.legacyAssets({ ids: imported.flatMap((list) => list.entries) })
  return mergePlaylists(assets, imported, previous)
}

export function mergePlaylists(entries, imported, previous) {
  const assets = new Map(entries)
  const lists = new Map(previous.map((list) => [list.id, list]))
  let incomplete = false
  for (const playlist of imported) {
    if (!playlist.songCount && !playlist.entries.length) continue
    const ids = playlist.entries.map((song) => assets.get(song))
    if (!ids.length || ids.some((id) => !id) || ids.length !== playlist.songCount) {
      incomplete = true
      continue
    }
    const id = 'playlist:' + playlist.id
    lists.set(id, { id, name: playlist.name, ids, changed: playlist.changed })
  }
  return { lists: [...lists.values()], incomplete }
}

// Only Kept-owned lists are editable. A later server import cannot replace these.
const MAX_PLAYLIST_TRACKS = 50000
const MAX_PLAYLIST_NAME = 120
export function changePlaylists(lists, request, assets) {
  const { action, name, ids, id, revision } = request
  const current = lists.find((list) => list.id === id)
  if (action !== 'create' && (!current || current.revision !== revision))
    throw new Error('This playlist changed. Reopen Settings and try again.')
  if (action === 'delete') return lists.filter((list) => list !== current)
  if (!['create', 'rename', 'replace'].includes(action)) throw new Error('Unknown playlist action.')
  if (typeof name !== 'string' || !name.trim() || name.length > MAX_PLAYLIST_NAME)
    throw new Error('Enter a playlist name.')
  if (
    action !== 'rename' &&
    (!Array.isArray(ids) || !ids.length || ids.length > MAX_PLAYLIST_TRACKS || !ids.every((asset) => assets.has(asset)))
  )
    throw new Error('Use a queue of up to 50,000 available local songs.')
  const list = {
    id: action === 'create' ? 'kept-list:' + randomUUID() : id,
    name: name.trim(),
    ids: action === 'rename' ? current.ids : ids,
    revision: randomUUID(),
  }
  return action === 'create' ? [...lists, list] : lists.map((item) => (item === current ? list : item))
}
