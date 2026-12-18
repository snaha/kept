// What Kept's track review would show for every track of one folder, built from the app's own
// functions: the music server's reading of the tags, the deterministic title cleanup, Tagsmith's
// no-network proposal, and compareField. The lab measures this; it does not reimplement it.
// Anything that changes how Kept suggests belongs in those shared functions, so the lab picks it up.
import path from 'node:path'
import { DEFAULT_CONFIDENCE, FILE_TAGS_BASIS } from '../../shared/catalog-bridge.js'
import { compareField } from '../../shared/field-comparison.js'
import { cleanTitle } from '../../shared/reconstruct-match.js'
import { MUSICBRAINZ_SOURCE_ID } from '../../shared/reconstruct.js'
import { TAGSMITH_SOURCE_ID, heldToShown, pooledCandidates, standInMarks } from '../../shared/suggestion-sources.js'
import { eligibleFiles, folderCandidates } from '../tagsmith-suggest.js'

export const REVIEW_FIELDS = ['title', 'artist']
const TAG_FIELDS = [
  'title',
  'artist',
  'album',
  'albumartist',
  'track',
  'disc',
  'year',
  'genre',
  'compilation',
  'mb_recordingid',
  'mb_albumid',
  'mb_releasegroupid',
]
// Navidrome, which reads the tags for the catalog, names a track by its file when the title is blank
// and files a blank artist under this.
export const UNKNOWN_ARTIST = '[Unknown Artist]'
const FILE_TAGS = { sourceId: 'local', label: 'File tags', confidence: DEFAULT_CONFIDENCE.tags, basis: FILE_TAGS_BASIS }
const KEPT = { sourceId: 'kept', label: 'Kept (reconstruct.local-tags)', confidence: DEFAULT_CONFIDENCE.deterministic }

const stem = (file) => path.basename(file, path.extname(file))

// Tagsmith's FileInfo for a lab track: tags as strings, nothing else read.
export function fileInfo({ file, tags, duration }) {
  return {
    path: file,
    tags: Object.fromEntries(TAG_FIELDS.map((field) => [field, String(tags[field] ?? '')])),
    extra: {},
    raw: {},
    duration,
    pictures: [],
  }
}

// What the catalog shows for a file before Kept changes anything (raw), what it shows after Kept's automatic
// title cleanup (shown), and the candidates its own sources give. asset: the title and artist the catalog projects
// for the file's recording when copies of it lie elsewhere (catalog-projection.js tagObservations), which it shows
// and its sources report instead of this file's own tags; raw stays this file's, as when it was the one scanned.
function catalogView(info, asset) {
  const own = { title: info.tags.title.trim() || stem(info.path), artist: info.tags.artist.trim() || UNKNOWN_ARTIST }
  const title = asset ? asset.title?.trim() || stem(info.path) : own.title,
    artist = asset ? asset.artist?.trim() || UNKNOWN_ARTIST : own.artist
  const raw = own,
    shown = { title, artist },
    named = { title, artist }
  const candidates = { title: [{ ...FILE_TAGS, value: title }], artist: [{ ...FILE_TAGS, value: artist }] }
  const cleaned = cleanTitle(title)
  if (cleaned) {
    shown.title = cleaned
    candidates.title.push({ ...KEPT, value: cleaned })
  }
  return { raw, named, shown, candidates }
}

// tagsmith: Tagsmith's read-only entry. infos: FileInfo of one folder. Returns, per file path,
// { raw, named, shown: { title, artist }, fields: { title: compareField(...), artist: ... } }: named is what the catalog
// names the recording before the cleanup, which is raw unless copies of it lie elsewhere.
// Not modelled: values a user or an earlier repair already set through the ledger (a fresh library).
// files: how many audio files the folder holds, read or not, which decides whether it is too large.
// assets: per file path, its recording's projected { title, artist } when the recording has copies elsewhere.
// copies: per file path of a recording with copies, the local answer lists its one review pools (in place of the
// file's own).
export const localCandidates = (tagsmith, dir, infos, files = infos.length) =>
  folderCandidates(tagsmith, dir, eligibleFiles(infos, files))
// What the catalog shows for a file of its own: its title and artist as the music server reads them, cleaned.
export const catalogShown = (info) => catalogView(info).shown
// local: the folder's local answers when they were read already.
// without: rule names whose candidates are left out, to measure what a rule earns by what is lost without it.
// online: per file path, MusicBrainz's candidates, when the user allows it to be asked.
export function reviewFolder(
  tagsmith,
  dir,
  infos,
  files = infos.length,
  assets = new Map(),
  copies = new Map(),
  local = localCandidates(tagsmith, dir, infos, files),
  { without = [], online = new Map() } = {},
) {
  const reviews = new Map()
  for (const info of infos) {
    const { raw, named, shown, candidates } = catalogView(info, assets.get(info.path))
    // The lab names each candidate by its rule too, so its changes can be counted per rule; the label is not scored.
    // A rule left out is left out before pooling, as if it had never answered: a weaker answer of the same value stays.
    const kept = (list) => list.filter((item) => !without.some((rule) => item.rule?.startsWith(rule)))
    // The catalog's stand-in for a blank title is the file's own name (catalogView), as the job tells it.
    const lists = (copies.get(info.path) ?? [local.get(info.path) ?? []]).map((list) => heldToShown(kept(list), shown))
    for (const candidate of standInMarks(pooledCandidates(lists), shown, [info.path])) {
      const label = candidate.label ?? 'Tagsmith'
      candidates[candidate.field]?.push({
        ...candidate,
        sourceId: TAGSMITH_SOURCE_ID,
        label: candidate.rule ? `${label}: ${candidate.rule}` : label,
      })
    }
    for (const candidate of online.get(info.path) ?? [])
      candidates[candidate.field]?.push({ ...candidate, sourceId: MUSICBRAINZ_SOURCE_ID, label: 'MusicBrainz' })
    const fields = Object.fromEntries(
      REVIEW_FIELDS.map((field) => [field, compareField(candidates[field], shown[field])]),
    )
    reviews.set(info.path, { raw, named, shown, fields })
  }
  return reviews
}
