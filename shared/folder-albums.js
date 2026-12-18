// Songs without an album tag, grouped by the folder they are in. Pure: what a folder is called and which of its names
// can stand as an album title. The store decides who moves (desktop/folder-store.js).
import { discOfFolder, known, sameArtist } from './reconstruct-match.js'

const GENERIC = new Set([
  'album',
  'albums',
  'audio',
  'desktop',
  'documents',
  'download',
  'downloads',
  'incoming',
  'itunes',
  'itunes media',
  'media',
  'misc',
  'miscellaneous',
  'mp3',
  'mp3s',
  'music',
  'my music',
  'new folder',
  'other',
  'others',
  'playlist',
  'playlists',
  'singles',
  'songs',
  'sorted',
  'temp',
  'tmp',
  'tracks',
  'unsorted',
  'untitled folder',
  'various',
  'various artists',
  'compilation',
  'compilations',
  'flac',
  'm4a',
  'wav',
  'ripped',
  'rips',
  'backup',
  'usb',
  'phone',
  'shared',
])
// 'New folder (2)', 'music 3': the number a computer adds does not make it a name.
const COPY_NUMBER = /\s*(?:\(\d+\)|\s\d{1,2})$/
const LEADING_YEAR = /^[([]?(?:19|20)\d{2}[)\]]?\s*[-–.]?\s+(?=\S)/
const TRAILING_NOTE = /\s*[([](?:(?:19|20)\d{2}|flac|mp3|m4a|wav|lossless|\d{3}\s?kbps|v0|v2|cd|web)[)\]]\s*$/i
const ARTIST_ALBUM = /^(.+?)\s+[-–]\s+(.+)$/

export const dirOf = (path) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')
export const baseOf = (path) => path.slice(path.lastIndexOf('/') + 1)

// The folder a song's album is named after, and the disc when the song lies in a disc folder of it.
export function albumFolder(path) {
  const dir = dirOf(path),
    disc = discOfFolder(baseOf(dir))
  return disc === undefined ? { folder: dir } : { folder: dirOf(dir), disc }
}

// The one folder all the paths belong to, as a label. Undefined when they are spread or lie in the music folder itself.
export function folderLabel(paths) {
  const folders = new Set(paths.map((path) => albumFolder(path).folder))
  return folders.size === 1 ? baseOf([...folders][0]) || undefined : undefined
}

// The album title a folder name holds, or undefined when the name says nothing about an album: 'Downloads', or the
// artist the songs are by. artists: the songs' artists.
export function folderTitle(folder, artists) {
  let name = baseOf(folder).replace(/_/g, ' ').trim()
  for (let before; before !== name;) {
    before = name
    name = name.replace(TRAILING_NOTE, '').trim()
  }
  name = name.replace(LEADING_YEAR, '').trim()
  const acts = artists.filter(known),
    parts = ARTIST_ALBUM.exec(name)
  if (parts && acts.some((act) => sameArtist(act, parts[1]))) name = parts[2].trim()
  const plain = name.toLowerCase()
  if (!known(name) || !/\p{L}/u.test(name) || GENERIC.has(plain) || GENERIC.has(plain.replace(COPY_NUMBER, '')))
    return undefined
  return acts.some((act) => sameArtist(act, name)) ? undefined : name
}
