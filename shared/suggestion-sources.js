// The live sources behind a track review (M1): what each says about a track's title and artist, how
// sure that makes Kept, and when an answer that was kept is due again. Pure, so every mapping is
// tested without a network or a file. A suggestion is never an observation: it is offered next to
// the stored values and the user decides.
import { ACOUSTID_SOURCE_ID, MUSICBRAINZ_SOURCE_ID } from './reconstruct.js'
import { isJunk } from './tag-repair.js'
import { candidateText } from './field-comparison.js'
import { norm } from './reconstruct-match.js'
import { heardRecordings } from './sound-match.js'

export const TAGSMITH_SOURCE_ID = 'tagsmith'
const MS_PER_DAY = 86400000
// The recording database moves slowly: a month. A local read of the album folder is cheap, and the files may have been fixed by hand since.
export const MUSICBRAINZ_TTL_DAYS = 30
export const TAGSMITH_TTL_DAYS = 7
export const ACOUSTID_TTL_DAYS = 30
const SUGGESTION_FIELDS = ['title', 'artist']

// ttlMs: how long a kept answer is served without asking again. online: needs the user's online-lookups consent.
// sound: needs the user's AcoustID consent and key, and no title or artist.
export const SUGGESTION_SOURCES = Object.freeze([
  Object.freeze({
    id: MUSICBRAINZ_SOURCE_ID,
    label: 'MusicBrainz',
    ttlMs: MUSICBRAINZ_TTL_DAYS * MS_PER_DAY,
    online: true,
  }),
  Object.freeze({
    id: ACOUSTID_SOURCE_ID,
    label: 'AcoustID',
    ttlMs: ACOUSTID_TTL_DAYS * MS_PER_DAY,
    online: false,
    sound: true,
  }),
  Object.freeze({ id: TAGSMITH_SOURCE_ID, label: 'Tagsmith', ttlMs: TAGSMITH_TTL_DAYS * MS_PER_DAY, online: false }),
])

// MusicBrainz. A search match is never certain, so the ceiling stays under 1, and a single source
// reaches the "Suggested" mark only with a near perfect score and the right length.
export const MB_MIN_SCORE = 70
export const MB_MAX_RECORDINGS = 3
export const MB_CONFIDENCE_CEILING = 0.8
const MB_SCORE_SCALE = 100
// A recording within this of the track's length is the same recording, up to a trimmed silence.
export const MB_DURATION_EXACT_MS = 2000
// A recording this far off is probably another version: it keeps this share of the confidence.
export const MB_DURATION_FAR_MS = 15000
export const MB_FAR_FACTOR = 0.5
// Either length is unknown: the match stands on its score alone, with a small discount.
export const MB_UNKNOWN_LENGTH_FACTOR = 0.8
const MS_PER_SECOND = 1000
const CONFIDENCE_DIGITS = 100

// AcoustID.
// One source, so it stays under certain, and above a text search (MB_CONFIDENCE_CEILING): it heard the song.
export const SOUND_CONFIDENCE_CEILING = 0.92
// One fingerprint can have several names, some of them typed wrong. A name counts when this share of the people who
// submitted the recording gave it.
export const SOUND_MIN_AGREEMENT = 0.7

// Tagsmith has no confidence of its own: its score (score.ts) grades a whole library against an
// answer key a person wrote, which a real library does not have. What it does say, per change, is
// which rule made it, so the confidence is the rule's: reading a title off a file name is the
// surest, the folder rules less, credits least. A rule that overrides a tag the file already has is
// worth a fifth less than one that fills a blank or replaces junk.
export const TAGSMITH_RULE_CONFIDENCE = Object.freeze({ filename: 0.6, rules: 0.55, credits: 0.5 })
export const TAGSMITH_OVERRIDE_FACTOR = 0.8
// A file name that can be split more than one way (tag-repair.js dashAmbiguous): what Tagsmith read off it is a guess.
export const TAGSMITH_AMBIGUOUS_FACTOR = 0.75
// Everything read locally from a file (its name, its tags, its folder) is one witness, whichever rule or source
// read it: a file's name and its tags are often written from each other, so two readings of them are not two proofs.
export const TAGSMITH_BASIS = 'local-files'

const round = (value) => Math.round(value * CONFIDENCE_DIGITS) / CONFIDENCE_DIGITS
const isText = (value) => typeof value === 'string' && value.trim().length > 0
const squash = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')

// The question a kept answer belongs to. A different shown title or artist is a different question.
export const suggestionQuery = (fields) =>
  `${squash(fields?.title).toLowerCase()}\n${squash(fields?.artist).toLowerCase()}`
export const sourceById = (id) => SUGGESTION_SOURCES.find((source) => source.id === id)

// 1 for a recording of the same length, down to MB_FAR_FACTOR for one far off.
export function durationFactor(trackSeconds, recordingMs) {
  if (!(trackSeconds > 0) || !(recordingMs > 0)) return MB_UNKNOWN_LENGTH_FACTOR
  const off = Math.abs(trackSeconds * MS_PER_SECOND - recordingMs)
  if (off <= MB_DURATION_EXACT_MS) return 1
  if (off >= MB_DURATION_FAR_MS) return MB_FAR_FACTOR
  return 1 - (1 - MB_FAR_FACTOR) * ((off - MB_DURATION_EXACT_MS) / (MB_DURATION_FAR_MS - MB_DURATION_EXACT_MS))
}

// Reduced recordings [{ score, title, artist, length }] -> candidates [{ field, value, confidence }].
// The best matches only, one candidate per field and value (the highest confidence), best first.
export function musicbrainzCandidates(matches, { duration } = {}) {
  const best = new Map()
  const usable = (Array.isArray(matches) ? matches : [])
    .filter((match) => Number(match?.score) >= MB_MIN_SCORE)
    .slice(0, MB_MAX_RECORDINGS)
  for (const match of usable) {
    const confidence = round(
      MB_CONFIDENCE_CEILING *
        (Math.min(Number(match.score), MB_SCORE_SCALE) / MB_SCORE_SCALE) *
        durationFactor(duration, match.length),
    )
    for (const field of SUGGESTION_FIELDS) {
      const value = squash(match[field])
      if (!isText(value)) continue
      const key = `${field}\n${value}`
      if (!(best.get(key)?.confidence >= confidence)) best.set(key, { field, value, confidence })
    }
  }
  return [...best.values()].sort((a, b) => b.confidence - a.confidence)
}

// The title and the artist most submissions agree on, as candidates of a track review. duration: the file's, in seconds.
export function soundCandidates(matches, { duration } = {}) {
  const recordings = heardRecordings(matches)
  return ['title', 'artist'].flatMap((field) => {
    const named = recordings.filter((recording) => recording[field] !== undefined)
    const total = named.reduce((sum, recording) => sum + recording.sources, 0)
    const groups = new Map()
    for (const recording of named) {
      const key = candidateText(recording[field])
      groups.set(key, [...(groups.get(key) ?? []), recording])
    }
    const weigh = (group) => group.reduce((sum, recording) => sum + recording.sources, 0)
    const best = [...groups.values()].sort((a, b) => weigh(b) - weigh(a))[0]
    if (!best || weigh(best) / total < SOUND_MIN_AGREEMENT) return []
    const most = [...best].sort((a, b) => b.sources - a.sources)[0]
    const fit = Math.max(...best.map((recording) => durationFactor(duration, recording.length)))
    const confidence = round(matches[0].score * SOUND_CONFIDENCE_CEILING * fit)
    return [{ field, value: most[field], confidence }]
  })
}

// A tagsmith plan for one file: its changes [{ field, from, to, source }]. Only the title and the
// artist, only from the rules that need no network. ambiguous: the file's name can be split more than one way.
export function tagsmithCandidates(changes, { ambiguous = false } = {}) {
  const best = new Map()
  for (const change of Array.isArray(changes) ? changes : []) {
    const base = TAGSMITH_RULE_CONFIDENCE[change?.source],
      value = squash(change?.to)
    if (base === undefined || !SUGGESTION_FIELDS.includes(change.field) || !isText(value)) continue
    const read = ambiguous && change.source === 'filename' ? base * TAGSMITH_AMBIGUOUS_FACTOR : base
    const confidence = round(isText(change.from) && !isJunk(change.from) ? read * TAGSMITH_OVERRIDE_FACTOR : read)
    const key = `${change.field}\n${value}`
    if (!(best.get(key)?.confidence >= confidence))
      best.set(key, { field: change.field, value, confidence, basis: TAGSMITH_BASIS })
  }
  return [...best.values()]
}

// The local answers for one recording, read from each of its copies' folders: one list, each value of a field kept
// once at the surest any copy gives it, surest first, at most POOLED_LIMIT (the cache keeps no more for a source).
// Everything read locally is still one witness: copies travel with each other's tags, so they never add up.
export const POOLED_LIMIT = 20
// Other copies of a recording whose folders the local source also reads, at most: the first in path order.
export const MAX_COPIES = 3
// The order copies are chosen in, by code unit and the same in the app and the lab (SQLite orders bytes, which
// differs past the basic plane).
export const byPlace = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
// A track number as a copy confirms one: zero, like none, numbers nothing.
export const trackNumber = (value) =>
  Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : undefined
const without = (candidate, key) => Object.fromEntries(Object.entries(candidate).filter(([name]) => name !== key))

// One file's local answers, held against what the catalog shows. An answer that rewrites a tag the file has (from)
// where neither shares its words with what is shown repairs another name: a copy tagged otherwise, or a tag a provider
// already replaced. It may still be right, so the track's review offers it, but a whole album never takes it.
export function heldToShown(candidates, shown) {
  const words = (text) => norm(text).split(' ')
  const within = (a, b) => a.every((word) => b.includes(word))
  const related = (a, b) => within(a, b) || within(b, a)
  const contradicts = ({ field, value, from }) =>
    from !== undefined &&
    !isJunk(shown?.[field]) &&
    ![value, from].some((text) => related(words(text), words(shown[field])))
  return candidates.map((candidate) =>
    without(contradicts(candidate) ? { ...candidate, bulk: false } : candidate, 'from'),
  )
}

export function pooledCandidates(lists) {
  const best = new Map(),
    confirmed = new Set()
  for (const candidate of lists.flat()) {
    const key = `${candidate.field}\n${candidate.value}`
    if (!(best.get(key)?.confidence >= candidate.confidence)) best.set(key, candidate)
    if (candidate.checked !== false) confirmed.add(`${key}\n${candidate.rule}`)
  }
  // A field is blank for the recording only when every copy read leaves it blank: the catalog shows a copy's tag
  // when one has it. A rule's reading that any copy confirmed is confirmed, whichever copy came first; another rule
  // reading the same file name to the same value is no confirmation.
  const blank = (field) =>
    lists.every(
      (list) =>
        list.some((candidate) => candidate.field === field) &&
        list.every((candidate) => candidate.field !== field || candidate.blank === true),
    )
  const pooled = [...best.entries()].map(([key, candidate]) => {
    const marked = blank(candidate.field) ? { ...candidate, blank: true } : without(candidate, 'blank')
    return confirmed.has(`${key}\n${candidate.rule}`) ? without(marked, 'checked') : marked
  })
  return pooled.sort((a, b) => b.confidence - a.confidence).slice(0, POOLED_LIMIT)
}

// Blank marks kept only where the catalog shows the music server's stand-in, told positively: for a title, the
// name of one of the recording's files (its extension off, as the server writes it); for an artist, junk. A title
// the catalog took from another copy, a provider or the user is no stand-in, whatever the files read leave blank.
// shown: { title, artist } as the catalog shows them. files: the paths of the recording's files the answer read.
export const fileStem = (file) =>
  String(file)
    .split(/[\\/]/)
    .pop()
    .replace(/\.[^.]+$/, '')
export function standInMarks(candidates, shown, files) {
  const stems = new Set(files.map((file) => candidateText(fileStem(file))))
  const standIn = { title: stems.has(candidateText(shown?.title)), artist: isJunk(shown?.artist) }
  return candidates.map((candidate) =>
    candidate.blank === true && !standIn[candidate.field] ? without(candidate, 'blank') : candidate,
  )
}

export const isStale = (entry, now) => now - entry.fetchedAt >= (sourceById(entry.sourceId)?.ttlMs ?? 0)

// What to serve of the kept answers [{ sourceId, query, candidates, fetchedAt }] and which sources to ask
// again. An answer to another question is neither served nor kept. A stale one is served while it is asked
// again. online: whether the user allows online lookups. sound: whether songs may and can be recognised by their sound.
export function planSuggestions({ entries, fields, now, online, sound = false }) {
  const query = suggestionQuery(fields)
  const served = [],
    due = []
  for (const source of SUGGESTION_SOURCES) {
    const entry = entries.find((item) => item.sourceId === source.id)
    const current = entry !== undefined && entry.query === query
    if (current)
      for (const candidate of entry.candidates)
        served.push({
          ...candidate,
          sourceId: source.id,
          label: typeof candidate.label === 'string' ? candidate.label : source.label,
        })
    // MusicBrainz is asked with a title and an artist, and only with consent. Tagsmith reads the folder.
    const askable = source.sound
      ? sound
      : source.online
        ? online && isText(fields?.title) && isText(fields?.artist)
        : true
    if (askable && (!current || isStale(entry, now))) due.push(source.id)
  }
  return { served, due, query }
}
