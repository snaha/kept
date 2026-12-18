import { createHash } from 'node:crypto'
import {
  accessSync,
  constants,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  statSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs'
import path from 'node:path'

export const MAX_MUSIC_FOLDERS = 32
export const profileMusicFolders = (config) => config.musicFolders ?? (config.musicFolder ? [config.musicFolder] : [])
const contains = (parent, child) => {
  const relative = path.relative(parent, child)
  return !relative || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
}

export function normalizeMusicFolders(folders, dataDirectory) {
  if (!Array.isArray(folders) || !folders.length || folders.length > MAX_MUSIC_FOLDERS)
    throw new Error(`Choose at least one music folder (up to ${MAX_MUSIC_FOLDERS}).`)
  const roots = folders.map((folder) => {
    if (typeof folder !== 'string' || !path.isAbsolute(folder)) throw new Error('Choose an available music folder.')
    try {
      if (!statSync(folder).isDirectory()) throw new Error('Not a folder')
      accessSync(folder, constants.R_OK | constants.X_OK)
      return realpathSync(folder)
    } catch {
      throw new Error(`Cannot read ${folder}. Reconnect its drive or choose another music folder.`)
    }
  })
  const data = realpathSync(dataDirectory)
  if (roots.some((root) => contains(root, data) || contains(data, root)))
    throw new Error('Choose a music folder outside Music’s data folder.')
  // A parent already includes its descendants; aliases and nested selections must not duplicate songs.
  return [...new Set(roots)].filter(
    (root, index, unique) => !unique.some((parent, other) => other !== index && contains(parent, root)),
  )
}

// Adds one folder to the ones there are. Only the new one has to be there: the others may be on a drive that is not.
export function addMusicFolder(folders, folder, dataDirectory) {
  const [added] = normalizeMusicFolders([folder], dataDirectory)
  const all = [...new Set([...folders, added])]
  if (all.length > MAX_MUSIC_FOLDERS) throw new Error(`Choose up to ${MAX_MUSIC_FOLDERS} music folders.`)
  return all.filter((candidate) => !all.some((parent) => parent !== candidate && contains(parent, candidate)))
}

export const musicFolderLinkName = (folder) =>
  `folder-${createHash('sha256').update(folder).digest('hex').slice(0, 16)}`

// The folder the music server reads: one link per music folder. Adding or removing a folder changes a link and needs a
// scan, not a restart. A link may point at a drive that is not there.
export function prepareMusicRoot(directory, folders) {
  const root = path.join(directory, 'music-folders')
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const links = new Map(folders.map((folder) => [musicFolderLinkName(folder), folder]))
  for (const name of readdirSync(root)) {
    const file = path.join(root, name)
    if (!/^folder-[a-f\d]{16}$/.test(name) || !lstatSync(file).isSymbolicLink())
      throw new Error('The music-folder index contains an unexpected file. Start a fresh profile to rebuild it.')
    if (links.get(name) !== readlinkSync(file)) unlinkSync(file)
    else links.delete(name)
  }
  for (const [name, folder] of links) symlinkSync(folder, path.join(root, name), 'dir')
  return root
}
