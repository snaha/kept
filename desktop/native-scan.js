import { execFile } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { musicServerCommand } from './service-lifecycle.js'
import { promisify } from 'node:util'
import { MAX_SERVER_COVER_BYTES } from './cover-store.js'
import { audioFileVersion, hashAudioPayload } from './audio-payload.js'
import { folderSource, songTags, markUnavailableSources } from './catalog-ingest.js'

const CHECKPOINT_SIZE = 64
const UPDATE_MS = 1500
const MAX_INVENTORY_BYTES = 64 * 1024 * 1024
const inventory = promisify(execFile)
const identity = async (directory) => {
  const info = await stat(directory, { bigint: true })
  return [info.dev, info.ino].join(':')
}

// No HTTP endpoints or user-supplied paths. Prepare the complete root before publishing it.
export async function scanNative({ binary, dataDir, folders, catalog, covers, scannedArt, onBatch, signal }) {
  const scratch = await mkdtemp(path.join(dataDir, 'inventory-'))
  let skipped = 0
  try {
    for (const folder of folders) {
      const root = await realpath(folder).catch(() => undefined)
      if (!root) continue
      const before = await identity(root)
      const [command, args] = musicServerCommand(binary)
      const { stdout } = await inventory(command, args, {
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
      // Save only the artwork needed by the next playable batch.
      const pictures = new Map()
      async function savePicture(file) {
        const resolved = await realpath(file).catch(() => undefined)
        if (!resolved) {
          skipped++
          return
        }
        if (!resolved.startsWith(root + path.sep) && !resolved.startsWith((await realpath(scratch)) + path.sep))
          throw new Error('Artwork moved during scan.')
        try {
          if ((await stat(resolved)).size > MAX_SERVER_COVER_BYTES) {
            skipped++
            return
          }
          return await covers.save(await readFile(resolved), { serverOriginal: true })
        } catch {
          skipped++
        }
      }
      const files = [],
        hashes = []
      // Inventory is ordered by album. Publish whole albums, keep each
      // checkpoint non-destructive and prune only after the final pass.
      let published = 0
      let lastUpdate = 0
      let incomplete = result.skipped > (result.unsupported ?? 0)
      async function checkpoint() {
        if (before !== (await identity(folder))) throw new Error('Drive changed during scan.')
        signal.throwIfAborted()
        await catalog.ingestScan({
          sourceId,
          providerSourceId: sourceId,
          rootAvailable: true,
          complete: false,
          observedAt: Date.now(),
          files: files.slice(published),
        })
        await catalog.storeFileHashes({ sourceId, entries: hashes.slice(published), prune: false })
        published = files.length
        signal.throwIfAborted()
        if (!lastUpdate || Date.now() - lastUpdate >= UPDATE_MS) {
          await onBatch()
          lastUpdate = Date.now()
        }
      }
      for (const song of result.songs) {
        signal.throwIfAborted()
        if (
          onBatch &&
          files.length > published &&
          files.at(-1)?.providerAlbumId !== song.albumId &&
          (!published || files.length - published >= CHECKPOINT_SIZE)
        )
          await checkpoint()
        let relative, version, payload
        try {
          const file = await realpath(song.file)
          if (!file.startsWith(root + path.sep) || file !== song.file) throw new Error('File moved')
          version = await audioFileVersion(file)
          if (version.fileVersion !== song.version) throw new Error('File changed')
          relative = path.relative(root, file)
          const cached = known.get(relative)
          payload = cached?.fileVersion === version.fileVersion ? cached : await hashAudioPayload(file, version)
          if (!payload) throw new Error('File changed')
        } catch {
          signal.throwIfAborted()
          incomplete = true
          skipped++
          continue
        }
        const { contentHash, size } = payload
        hashes.push({ path: relative, ...version, contentHash, size })
        const album = albums.get(song.albumId)
        if (!pictures.has(song.albumId) && Object.hasOwn(result.pictures, song.albumId))
          pictures.set(song.albumId, await savePicture(result.pictures[song.albumId]))
        const picture = pictures.get(song.albumId)
        if (picture && scannedArt) {
          const key = `asset:${contentHash}:${size}`
          // A recording may occur on more than one release.
          if (!scannedArt.has(key)) scannedArt.set(key, picture)
          else if (scannedArt.get(key) !== picture) scannedArt.set(key, undefined)
        }
        files.push({
          path: relative,
          contentHash,
          size,
          providerAlbumId: song.albumId,
          titleEvidence: song.titleEvidence ?? undefined,
          track: song.track,
          disc: song.discNumber,
          duration: song.duration,
          tags: songTags({
            ...song,
            displayAlbumArtist: album.artist,
            genre: album.genre,
            year: album.year,
            coverArt: picture,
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
      const complete = !incomplete && (files.length > 0 || preservePaths.length > 0 || replaced)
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
