// What Kept's track review would show for every track of one folder, built from the app's own
// functions: the music server's reading of the tags, the deterministic title cleanup, Tagsmith's
// no-network proposal, and compareField. The lab measures this; it does not reimplement it.
// Anything that changes how Kept suggests belongs in those shared functions, so the lab picks it up.
import path from 'node:path'
import { DEFAULT_CONFIDENCE, FILE_TAGS_BASIS } from '../../shared/catalog-bridge.js'
import { compareField } from '../../shared/field-comparison.js'
import { cleanTitle } from '../../shared/reconstruct-match.js'
import { TAGSMITH_SOURCE_ID, tagsmithCandidates } from '../../shared/suggestion-sources.js'
import { eligibleFiles, proposeForFolder } from '../tagsmith-suggest.js'

export const REVIEW_FIELDS = ['title', 'artist']
const TAG_FIELDS = ['title', 'artist', 'album', 'albumartist', 'track', 'disc', 'year', 'genre', 'compilation', 'mb_recordingid', 'mb_albumid', 'mb_releasegroupid']
// Navidrome, which reads the tags for the catalog, names a track by its file when the title is blank
// and files a blank artist under this.
export const UNKNOWN_ARTIST = '[Unknown Artist]'
const FILE_TAGS = { sourceId: 'local', label: 'File tags', confidence: DEFAULT_CONFIDENCE.tags, basis: FILE_TAGS_BASIS }
const KEPT = { sourceId: 'kept', label: 'Kept (reconstruct.local-tags)', confidence: DEFAULT_CONFIDENCE.deterministic }

const stem = file => path.basename(file, path.extname(file))

// Tagsmith's FileInfo for a lab track: tags as strings, nothing else read.
export function fileInfo({ file, tags, duration }) {
  return { path: file, tags: Object.fromEntries(TAG_FIELDS.map(field => [field, String(tags[field] ?? '')])), extra: {}, raw: {}, duration, pictures: [] }
}

// What the catalog shows for a file before Kept changes anything (raw), what it shows after Kept's automatic
// title cleanup (shown), and the candidates its own sources give.
function catalogView(info) {
  const title = info.tags.title.trim() || stem(info.path), artist = info.tags.artist.trim() || UNKNOWN_ARTIST
  const raw = { title, artist }, shown = { title, artist }
  const candidates = { title: [{ ...FILE_TAGS, value: title }], artist: [{ ...FILE_TAGS, value: artist }] }
  const cleaned = cleanTitle(title)
  if (cleaned) { shown.title = cleaned; candidates.title.push({ ...KEPT, value: cleaned }) }
  return { raw, shown, candidates }
}

// tagsmith: Tagsmith's read-only entry. infos: FileInfo of one folder. Returns, per file path,
// { raw, shown: { title, artist }, fields: { title: compareField(...), artist: ... } }.
// Not modelled: values a user or an earlier repair already set through the ledger (a fresh library).
// files: how many audio files the folder holds, read or not, which decides whether it is too large.
export function reviewFolder(tagsmith, dir, infos, files = infos.length) {
  const proposals = proposeForFolder(tagsmith, dir, eligibleFiles(infos, files))
  const reviews = new Map()
  for (const info of infos) {
    const { raw, shown, candidates } = catalogView(info)
    for (const candidate of tagsmithCandidates(proposals.get(info.path) ?? [])) {
      candidates[candidate.field]?.push({ ...candidate, sourceId: TAGSMITH_SOURCE_ID, label: 'Tagsmith' })
    }
    const fields = Object.fromEntries(REVIEW_FIELDS.map(field => [field, compareField(candidates[field], shown[field])]))
    reviews.set(info.path, { raw, shown, fields })
  }
  return reviews
}
