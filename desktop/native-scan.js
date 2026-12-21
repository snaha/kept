import { execFile } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { MAX_SERVER_COVER_BYTES } from './cover-store.js'
import { audioFileVersion, hashAudioPayload } from './audio-payload.js'
import { folderSource, songTags, markUnavailableSources } from './catalog-ingest.js'

const MAX_INVENTORY_BYTES = 64 * 1024 * 1024
const inventory = promisify(execFile)
const identity = async (directory) => {
  const info = await stat(directory, { bigint: true })
  return [info.dev, info.ino].join(':')
}

// No HTTP endpoints or user-supplied paths. Prepare the complete root before publishing it.
export async function scanNative({ binary, dataDir, folders, catalog, covers, signal }) {
  const scratch = await mkdtemp(path.join(dataDir, 'inventory-'))
  let skipped = 0
  try {
    for (const folder of folders) {
      const root = await realpath(folder).catch(() => undefined)
      if (!root) continue
      const before = await identity(root)
      const { stdout } = await inventory(binary, [], {
        env: {
          ...process.env,
          KEPT_DESKTOP_FOLDERS: JSON.stringify([root]),
          KEPT_INVENTORY: scratch,
          ND_DATAFOLDER: dataDir,
        },
        signal,
        maxBuffer: MAX_INVENTORY_BYTES,
      })
      const result = JSON.parse(stdout)
      skipped += result.skipped
      const source = folderSource(folder)
      const sourceId = source.id
      if (!(await catalog.listSources()).sources.some((item) => item.id === sourceId))
        await catalog.registerSource(source)
      const { entries, locations } = await catalog.fileHashes({ sourceId, includeLocations: true })
      const known = new Map(entries.map((entry) => [entry.path, entry]))
      const albums = new Map(result.albums.map((album) => [album.id, album]))
      const pictures = new Map()
      for (const [id, file] of Object.entries(result.pictures)) {
        const resolved = await realpath(file)
        if (!resolved.startsWith(root + path.sep) && !resolved.startsWith((await realpath(scratch)) + path.sep))
          throw new Error('Artwork moved during scan.')
        try {
          if ((await stat(resolved)).size > MAX_SERVER_COVER_BYTES) {
            skipped++
            continue
          }
          pictures.set(id, await covers.save(await readFile(resolved), { serverOriginal: true }))
        } catch {
          skipped++
        }
      }
      const files = [],
        hashes = []
      for (const song of result.songs) {
        signal.throwIfAborted()
        const file = await realpath(song.file)
        const version = await audioFileVersion(file)
        if (!file.startsWith(root + path.sep) || file !== song.file || version.fileVersion !== song.version)
          throw new Error('Music changed during scan. Try again.')
        const relative = path.relative(root, file)
        const cached = known.get(relative)
        const payload = cached?.fileVersion === version.fileVersion ? cached : await hashAudioPayload(file, version)
        if (!payload) throw new Error('A file changed during indexing. Try again.')
        const { contentHash, size } = payload
        hashes.push({ path: relative, ...version, contentHash, size })
        const album = albums.get(song.albumId)
        files.push({
          path: relative,
          contentHash,
          size,
          providerAlbumId: song.albumId,
          track: song.track,
          disc: song.discNumber,
          duration: song.duration,
          tags: songTags({
            ...song,
            displayAlbumArtist: album.artist,
            genre: album.genre,
            year: album.year,
            coverArt: pictures.get(song.albumId),
          }),
        })
      }
      // Preserve known recordings the Rust tag reader doesn't list, regardless
      // of extension. Only a confirmed absence can retire an old location.
      const listed = new Set(files.map((file) => file.path))
      const preservePaths = []
      let replaced = false
      for (const prior of locations) {
        if (listed.has(prior.path)) continue
        signal.throwIfAborted()
        const file = path.resolve(root, prior.path)
        if (!file.startsWith(root + path.sep)) continue
        try {
          const resolved = await realpath(file)
          if (resolved !== file) {
            // A case-only rename can leave the old spelling resolvable.
            if (!listed.has(path.relative(root, resolved))) preservePaths.push(prior.path)
            continue
          }
          const version = await audioFileVersion(file)
          const cached = known.get(prior.path)
          const payload = cached?.fileVersion === version.fileVersion ? cached : await hashAudioPayload(file, version)
          if (!payload) {
            preservePaths.push(prior.path)
            continue
          }
          // An unrecognized replacement must not inherit the previous identity.
          // Retire only the old location. Kept retains its metadata and edits.
          if (payload.contentHash !== prior.contentHash || payload.size !== prior.size) {
            replaced = true
            continue
          }
          files.push(prior)
          hashes.push({ ...prior, ...version })
        } catch (error) {
          if (error.code !== 'ENOENT') {
            preservePaths.push(prior.path)
            skipped++
          }
        }
      }
      if (before !== (await identity(folder))) throw new Error('Drive changed during scan. Reconnect it and try again.')
      signal.throwIfAborted()
      // A protected directory, unreadable tag or empty mount cannot retire any existing recording.
      const complete = !result.skipped && (files.length > 0 || preservePaths.length > 0 || replaced)
      await catalog.ingestScan({
        sourceId,
        providerSourceId: sourceId,
        rootAvailable: true,
        complete,
        preservePaths,
        observedAt: Date.now(),
        files,
      })
      await catalog.storeFileHashes({ sourceId, entries: hashes, prune: complete })
    }
    signal.throwIfAborted()
    await markUnavailableSources({ catalog, folders })
    return skipped
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}
