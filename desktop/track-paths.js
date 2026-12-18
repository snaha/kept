import { readdir, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { musicFolderLinkName } from './music-folders.js'

// Maps a Navidrome song to its real file. With ND_SUBSONIC_DEFAULTREPORTREALPATH=true the
// API reports the scanned path: absolute, under the root of folder links that
// prepareMusicRoot builds (or directly under the folder, for a server started on one).
// Without the flag it reports a tag-derived "Artist/Album/File" path that is not on disk,
// so only the normalised relative join can use it, and only when the layouts agree.

export const RESOLVED_BY = Object.freeze({ reported: 'reported', relative: 'relative', unresolved: 'unresolved' })

const LINK_NAME = /^folder-[a-f\d]{16}$/
const isInside = (parent, child) => {
  const relative = path.relative(parent, child)
  return Boolean(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}
const toKey = (relative) =>
  relative
    .split(/[\\/]+/)
    .filter(Boolean)
    .join('/')
    .normalize('NFC')
    .toLowerCase()
// Music can be on a drive that takes its time, so nothing here holds up the caller's thread.
const isFile = async (file) => {
  try {
    return (await stat(file)).isFile()
  } catch {
    return false
  }
}
const real = async (file) => {
  try {
    return await realpath(file)
  } catch {
    return undefined
  }
}

async function walk(directory, relative, visit, seen) {
  const key = await real(directory)
  if (!key || seen.has(key)) return
  seen.add(key)
  let entries
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const file = path.join(directory, entry.name)
    const next = relative ? `${relative}/${entry.name}` : entry.name
    if (entry.isDirectory()) await walk(file, next, visit, seen)
    else if (entry.isFile()) visit(file, next)
    else if (entry.isSymbolicLink()) {
      let target
      try {
        target = await stat(file)
      } catch {
        continue
      }
      if (target.isDirectory()) await walk(file, next, visit, seen)
      else if (target.isFile()) visit(file, next)
    }
  }
}

// root: the directory Navidrome scans (ND_MUSICFOLDER). folders: the real music folders.
// isOnline: folder -> whether its drive answers. A folder whose drive does not is never looked into.
export function createTrackPathResolver({ root, folders, combined = true, isOnline = () => true }) {
  const links = new Map(folders.map((folder) => [musicFolderLinkName(folder), folder]))
  let index,
    indexed = '',
    knownRoots
  const rootsOf = () => (knownRoots ??= real(root).then((target) => [root, target].filter(Boolean)))

  // Lazily indexes every file by its normalised path relative to a folder, and without the
  // folder name. A key with two files is ambiguous and never resolves.
  const buildIndex = async () => {
    const online = []
    for (const folder of folders) if (await isOnline(folder)) online.push(folder)
    const key = online.join('\n')
    if (!index || key !== indexed) {
      indexed = key
      index = readIndex(online)
    }
    return index
  }
  const readIndex = async (online) => {
    const index = new Map()
    for (const folder of online) {
      await walk(
        folder,
        '',
        (file, relative) => {
          for (const key of [toKey(relative), toKey(`${path.basename(folder)}/${relative}`)]) {
            const known = index.get(key)
            if (known === undefined) index.set(key, file)
            else if (known !== file) index.set(key, '')
          }
        },
        new Set(),
      )
    }
    return index
  }

  const fromReported = async (reported) => {
    if (!path.isAbsolute(reported)) return undefined
    for (const base of await rootsOf()) {
      if (!isInside(base, reported)) continue
      const [first, ...rest] = path.relative(base, reported).split(path.sep)
      const folder = combined ? links.get(first) : folders[0]
      if (!folder || !(await isOnline(folder))) continue
      const file = path.join(folder, ...(combined ? rest : [first, ...rest]))
      if (await isFile(file)) return real(file)
    }
    // A direct path into a music folder (a single, uncombined root).
    const direct = folders.find((folder) => isInside(folder, reported))
    if (direct && (await isOnline(direct)) && (await isFile(reported))) return real(reported)
    return undefined
  }

  // Only where the song can not be another folder's: the one its link names, or any while all of them answer. A link of a
  // folder that was removed names none.
  const fromRelative = async (reported) => {
    let relative = reported,
      named
    if (path.isAbsolute(reported)) {
      const base = (await rootsOf()).find((candidate) => isInside(candidate, reported))
      if (!base) return undefined
      relative = path.relative(base, reported)
      const [first, ...rest] = relative.split(path.sep)
      if (LINK_NAME.test(first)) {
        relative = rest.join('/')
        named = links.get(first)
        if (!named) return undefined
      }
    }
    for (const folder of named === undefined ? folders : [named]) if (!(await isOnline(folder))) return undefined
    const file = (await buildIndex()).get(toKey(relative))
    return file && (named === undefined || isInside(named, file)) ? real(file) : undefined
  }

  return {
    // song: { id, path } as returned by getSong, getAlbum or search3.
    async resolve(song) {
      const reported = typeof song.path === 'string' ? song.path : ''
      if (reported) {
        const exact = await fromReported(reported)
        if (exact) return { id: song.id, file: exact, by: RESOLVED_BY.reported }
        const joined = await fromRelative(reported)
        if (joined) return { id: song.id, file: joined, by: RESOLVED_BY.relative }
      }
      return { id: song.id, file: undefined, by: RESOLVED_BY.unresolved }
    },
    // Player and history records made before the flag hold only a song ID. The server
    // now reports the real path for that ID, so one getSong call resolves it.
    async resolveId(id, getSong) {
      const song = await getSong(id)
      return this.resolve({ id, path: song?.path })
    },
  }
}
