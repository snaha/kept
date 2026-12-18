import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { loadTagsmith } from './embedded-tags.js'
import { TAGSMITH_BASIS, tagsmithCandidates } from '../shared/suggestion-sources.js'
import { parseFileName } from '../shared/reconstruct-match.js'
import { albumCandidates } from '../shared/album-inference.js'
import { folderTemplateCandidates } from '../shared/file-template.js'
import { REPAIR_LABEL, dashAmbiguous, isJunk, repairCandidates } from '../shared/tag-repair.js'

// The local source of a track review: Tagsmith's no-network rules over the folder a file is in
// (filename repair, the folder's album and artist, credits in a title), asked what it would change
// in this one file. Tagsmith's MusicBrainz step is not run: it needs the network and a whole library.
// The folder is read once, and only the tags of the files in it (no walk below it), so the cost is
// one album, not the library. Files are only read.

// A folder this large is a dump, not an album: the rules have nothing to say about one file in it.
export const MAX_FOLDER_FILES = 200
// Tagsmith's own threshold for a folder that is already identified (inventory.ts).
const IDENTIFIED_SHARE = 0.6
const AUDIO_EXTENSIONS = new Set(['mp3', 'flac', 'm4a', 'ogg', 'opus', 'wma', 'wav', 'aac', 'aiff', 'ape', 'wv'])
const isAudio = (name) => !name.startsWith('.') && AUDIO_EXTENSIONS.has(path.extname(name).slice(1).toLowerCase())

// tagsmith: the read-only entry (read.ts), injectable for tests. Resolves to the local candidates for
// the file (folderCandidates), or [] when there is nothing to say, and to undefined when Tagsmith is not
// available or the file is not in a readable folder.
export async function candidatesForFile(file, { rest = async () => {}, tagsmith, signal } = {}) {
  const library = tagsmith ?? (await loadTagsmith())
  if (!library) return undefined
  const dir = path.dirname(file)
  let names
  try {
    names = (await readdir(dir)).filter(isAudio).sort()
  } catch {
    return undefined
  }
  if (!names.includes(path.basename(file)) || names.length > MAX_FOLDER_FILES) return []
  const stamp = await folderStamp(dir, names)
  const folders = keptFolders(library)
  // Kept from the start, so two jobs on one folder fill the same entry and neither replaces what the other read.
  const kept =
    folders.get(dir)?.stamp === stamp ? folders.get(dir) : { stamp, read: new Map(), answered: 0, answers: new Map() }
  keep(folders, dir, kept)
  for (const name of names) {
    // Only what is not read yet: all of a folder the first time, then the files that could not be read before.
    if (kept.read.has(name)) continue
    if (signal?.aborted) throw new Error('Aborted')
    // Between files, so playback is never starved by an album being read.
    await rest()
    try {
      kept.read.set(name, await library.readTags(path.join(dir, name)))
    } catch {
      /* an unreadable file counts as absent */
    }
  }
  if (kept.answered !== kept.read.size) {
    kept.answers = folderCandidates(
      library,
      dir,
      names.filter((name) => kept.read.has(name)).map((name) => kept.read.get(name)),
    )
    kept.answered = kept.read.size
  }
  return kept.answers.get(file) ?? []
}

// What was read of the last few folders ({ stamp, read: name -> FileInfo, answers, and answered: how many
// files they were worked out from }), so an album whose tracks are asked
// about one after another is read once and not once per track. A folder is read again when any of its files changed
// (folderStamp).
const KEPT_FOLDERS = 4
const foldersByLibrary = new WeakMap()
const keptFolders = (library) => {
  if (!foldersByLibrary.has(library)) foldersByLibrary.set(library, new Map())
  return foldersByLibrary.get(library)
}
function keep(folders, dir, entry) {
  folders.delete(dir)
  folders.set(dir, entry)
  if (folders.size > KEPT_FOLDERS) folders.delete(folders.keys().next().value)
}
// Every file's name, size and time of change: a tag written, a file added or gone gives another.
async function folderStamp(dir, names) {
  const stats = await Promise.all(names.map((name) => stat(path.join(dir, name)).catch(() => undefined)))
  return JSON.stringify(
    names.map((name, index) => [name, stats[index]?.size, stats[index]?.mtimeMs, stats[index]?.ctimeMs]),
  )
}

// The files of a folder as the local source reads them: in name order, none at all for a dump this large.
// Shared with the tagging lab, so it sees what the app sees.
export const eligibleFiles = (files, count = files.length) =>
  count > MAX_FOLDER_FILES ? [] : [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))

// The pure half, shared with the tagging lab: Tagsmith's no-network proposal for every file of one folder
// whose tags were already read. files: Tagsmith's FileInfo, paths inside dir. Resolves nothing and reads
// nothing: Map of absolute path -> changes [{ field, from, to, source }].
export function proposeForFolder(library, dir, files) {
  if (!files.length) return new Map()
  const { class: kind, stats } = library.classify(dir, files)
  const folder = {
    dir,
    class: kind,
    files,
    images: [],
    stats,
    identified: stats.identified / files.length >= IDENTIFIED_SHARE,
    findings: [],
  }
  const inventory = { roots: [dir], scanned: '', folders: [folder], unreadable: [] }
  const { decisions } = library.plan(inventory)
  const proposal = library.propose(inventory, library.categorize(inventory, decisions))
  const byRelative = new Map(proposal.files.map((plan) => [plan.path, plan.changes]))
  return new Map(files.map((info) => [info.path, byRelative.get(library.relPath(inventory.roots, info.path)) ?? []]))
}

// A bare number read as an act ('Velo - 03 - Sun' gives '03') is the track's when the file's tag says so, when it is
// written with a leading zero, or when another file of the folder gives another number. Any other may be an act's name.
const BARE_NUMBER = /^\d{1,3}$/
const isTrackNumber = (value, track, numbers) =>
  BARE_NUMBER.test(value) &&
  (value.startsWith('0') || Number(value) === Number.parseInt(track, 10) || numbers.some((other) => other !== value))

// The local source's candidates for every file of one folder: Tagsmith's rules, and Kept's own repairs of
// the file's title and artist (shared/tag-repair.js). Pure, shared with the tagging lab.
// Map of absolute path -> [{ field, value, confidence, basis, label? }].
export function folderCandidates(library, dir, files) {
  const proposals = proposeForFolder(library, dir, files)
  const siblings = files.map((info) => info.tags.title)
  const stems = files.map((info) => parseFileName(path.basename(info.path)).stem)
  const artists = files.map((info) => info.tags.artist)
  const template = folderTemplateCandidates(
    files.map((info) => ({
      title: info.tags.title,
      artist: info.tags.artist,
      albumartist: info.tags.albumartist,
      track: info.tags.track || undefined,
      file: info.path,
    })),
  )
  const named = files.map((info, index) =>
    tagsmithCandidates(proposals.get(info.path), { ambiguous: dashAmbiguous(stems[index], stems) }),
  )
  const numbers = named
    .flat()
    .filter(({ field, value }) => field === 'artist' && BARE_NUMBER.test(value))
    .map(({ value }) => value)
  // A placeholder ('[unknown]', 'Track 03') is no better an answer than it is a tag, and a track number is no act.
  const says =
    (info) =>
    ({ field, value }) =>
      !isJunk(value) && !(field === 'artist' && isTrackNumber(value, info.tags.track, numbers))
  // An answer for a field the file's tag leaves blank says so: what the catalog shows there is the server's stand-in.
  const overTag = (info) => (candidate) => {
    const tag = String(info.tags[candidate.field] ?? '').trim()
    if (!tag) return { ...candidate, blank: true }
    return isJunk(tag) ? candidate : { ...candidate, from: tag }
  }
  return new Map(
    files.map((info, index) => [
      info.path,
      [
        ...named[index],
        ...[
          ...repairCandidates({
            title: info.tags.title,
            artist: info.tags.artist,
            albumartist: info.tags.albumartist,
            track: info.tags.track || undefined,
            file: info.path,
            siblings,
            acts: artists.filter((_, other) => other !== index),
            stems: stems.filter((_, other) => other !== index),
          }),
          ...template[index],
          ...albumCandidates({
            artist: info.tags.artist,
            albumartist: info.tags.albumartist,
            dir,
            others: artists.filter((_, other) => other !== index),
            file: info.path,
            title: info.tags.title,
          }),
        ].map(({ field, value, confidence, rule, bulk, checked }) => ({
          field,
          value,
          confidence,
          rule,
          ...(bulk === undefined ? {} : { bulk }),
          ...(checked === undefined ? {} : { checked }),
          basis: TAGSMITH_BASIS,
          label: REPAIR_LABEL,
        })),
      ]
        .filter(says(info))
        .map(overTag(info)),
    ]),
  )
}
