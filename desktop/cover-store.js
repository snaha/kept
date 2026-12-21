import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { COVER_PATH, coverHash, uploadedCover } from '../shared/covers.js'

// Covers the user chose, kept in the profile under the hash of their bytes. Nothing is deleted: an undo brings an
// earlier cover back, and the same picture is kept once. Music files are never touched.

export const MAX_COVER_BYTES = 6 * 1024 * 1024
// Only the bundled server can supply originals larger than the upload limit.
export const MAX_SERVER_COVER_BYTES = 16 * 1024 * 1024
const HTTP_OK = 200,
  HTTP_NOT_FOUND = 404
const TYPES = [
  { type: 'image/jpeg', matches: (bytes) => bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff },
  {
    type: 'image/png',
    matches: (bytes) => bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  },
  {
    type: 'image/webp',
    matches: (bytes) => bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP',
  },
]
const typeOf = (bytes) => TYPES.find(({ matches }) => matches(bytes))?.type

export function createCoverStore(directory) {
  const fileOf = (hash) => path.join(directory, hash)
  // The picture behind /covers/<hash>, or undefined. The hash is checked before it becomes a path.
  const read = async (pathname) => {
    const hash = coverHash(pathname)
    if (hash === undefined) return undefined
    try {
      const bytes = await readFile(fileOf(hash)),
        type = typeOf(bytes)
      // The address names the bytes, so a picture can be cached for good.
      return (
        type && {
          bytes,
          headers: {
            'Content-Type': type,
            'Cache-Control': 'public, max-age=31536000, immutable',
            'X-Content-Type-Options': 'nosniff',
          },
        }
      )
    } catch {
      return undefined
    }
  }
  return {
    // Returns the cover ID to store in the catalog.
    async save(input, { serverOriginal = false } = {}) {
      const limit = serverOriginal ? MAX_SERVER_COVER_BYTES : MAX_COVER_BYTES
      if (!(input instanceof Uint8Array) || !input.byteLength || input.byteLength > limit)
        throw new Error('Choose a smaller picture.')
      const bytes = Buffer.from(input)
      if (!typeOf(bytes)) throw new Error('Choose a JPEG, PNG or WebP picture.')
      const hash = createHash('sha256').update(bytes).digest('hex'),
        file = fileOf(hash)
      if (!(await stat(file).catch(() => undefined))) {
        await mkdir(directory, { recursive: true, mode: 0o700 })
        const partial = `${file}.${randomUUID()}.part`
        await writeFile(partial, bytes, { mode: 0o600 })
        await rename(partial, file)
      }
      return uploadedCover(hash)
    },
    // For the window's own scheme.
    async respond(pathname) {
      const found = await read(pathname)
      return found
        ? new Response(found.bytes, { headers: found.headers })
        : new Response('Not found', { status: HTTP_NOT_FOUND })
    },
    // For phones, on Kept's web server. Returns whether the request was for a cover.
    handle(request, response, pathname) {
      if (!pathname.startsWith(COVER_PATH)) return false
      void read(pathname).then((found) => {
        if (response.destroyed) return
        response.writeHead(found ? HTTP_OK : HTTP_NOT_FOUND, found?.headers ?? { 'Content-Type': 'text/plain' })
        response.end(request.method === 'HEAD' ? undefined : (found?.bytes ?? 'Not found'))
      })
      return true
    },
  }
}
