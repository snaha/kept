import { readdir } from 'node:fs/promises'
import path from 'node:path'
import { loadTagsmith } from './embedded-tags.js'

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
const isAudio = name => !name.startsWith('.') && AUDIO_EXTENSIONS.has(path.extname(name).slice(1).toLowerCase())

// tagsmith: the read-only entry (read.ts), injectable for tests. Resolves to the changes tagsmith
// proposes for the file: [{ field, from, to, source }], or [] when it has nothing to say, and to
// undefined when Tagsmith is not available or the file is not in a readable folder.
export async function proposeForFile(file, { rest = async () => {}, tagsmith, signal } = {}) {
  const library = tagsmith ?? await loadTagsmith()
  if (!library) return undefined
  const dir = path.dirname(file)
  let names
  try { names = (await readdir(dir)).filter(isAudio).sort() } catch { return undefined }
  if (!names.includes(path.basename(file)) || names.length > MAX_FOLDER_FILES) return []
  const files = []
  for (const name of names) {
    if (signal?.aborted) throw new Error('Aborted')
    // Between files, so playback is never starved by an album being read.
    await rest()
    try { files.push(await library.readTags(path.join(dir, name))) } catch { /* an unreadable file counts as absent */ }
  }
  if (!files.some(info => info.path === file)) return []
  const { class: kind, stats } = library.classify(dir, files)
  const folder = { dir, class: kind, files, images: [], stats, identified: stats.identified / files.length >= IDENTIFIED_SHARE, findings: [] }
  const inventory = { roots: [dir], scanned: '', folders: [folder], unreadable: [] }
  const { decisions } = library.plan(inventory)
  const proposal = library.propose(inventory, library.categorize(inventory, decisions))
  return proposal.files.find(plan => plan.path === library.relPath(inventory.roots, file))?.changes ?? []
}
