// How a folder names its files, learned from the folder's other files, and a file's title and act read by it.
// A folder whose files are named '03 - Title' tells that the dash in '04 - Words - Reprise' is the title's; one named
// '03 - Velo - Title' tells that 'Velo' is the act. One file alone never sets the pattern: at least PATTERN_FILES
// others, PATTERN_SHARE of them alike. The reading only fills a title or an artist that says nothing: it never
// rewrites one someone wrote, whose odd words ('[320kbps]', 'SUN!') the pattern cannot tell from the title's own.
// Types: file-template.d.ts.
import { norm, parseFileName, sameArtist } from './reconstruct-match.js'
import { isJunk, PATTERN_FILES, PATTERN_SHARE } from './tag-repair.js'

// A guess about one file from how the others are named: suggested track by track, and never taken with a whole album
// at once, however it is corroborated (bulk: false).
export const TEMPLATE_CONFIDENCE = 0.74
// What separates a name's parts: a dash of any length or a tilde, with spaces around it.
const DASH = /\s+[-–—~]\s+/
const LEADING_SEPARATOR = /^[\s\-–—~.]+/
const EXTENSION = /\.[a-z0-9]{2,4}$/i

// A file's name read without assuming anything: its number when it has one, and the parts between dashes.
function shape(file) {
  const name = String(file ?? '').split(/[\\/]/).pop().replace(EXTENSION, '').trim()
  const parsed = parseFileName(name), track = parsed.track
  // parseFileName takes '04 - ' off; any other separator after the number ('04 – ') goes too.
  const stem = track === undefined ? parsed.stem : parsed.stem.replace(LEADING_SEPARATOR, '')
  // parseFileName reads underscores as spaces, so a name with any is not read at all: what it says is not what it shows.
  const spaced = !name.includes('_')
  return { name, track, stem, spaced, parts: stem.split(DASH) }
}

// The folder's pattern, from the other files' names: numbered or not, and either 'title' (no dash splits the name)
// or 'act-title' (every name starts with one act and a dash). undefined when no pattern has enough files.
export function folderTemplate(files) {
  const shapes = files.map(shape).filter(item => item.spaced)
  if (shapes.length < PATTERN_FILES) return undefined
  const share = test => shapes.filter(test).length / shapes.length
  const numbered = share(item => item.track !== undefined) >= PATTERN_SHARE
  // A word most names start or end with (an album, a year, '[FLAC]') is not part of every title: such names carry
  // more than a title, and this pattern does not know where it ends.
  const ends = shapes.map(item => (numbered ? item.stem : item.name).split(/\s+/).filter(Boolean))
  const common = pick => { const counts = new Map(); for (const words of ends) counts.set(norm(pick(words)), (counts.get(norm(pick(words))) ?? 0) + 1); return Math.max(...counts.values()) / shapes.length }
  const lastShared = common(words => words.at(-1)) > PATTERN_SHARE
  if (lastShared) return undefined
  if (share(item => item.parts.length === 1) >= PATTERN_SHARE) return common(words => words[0]) > PATTERN_SHARE ? undefined : { numbered, kind: 'title' }
  // Every act the names start with is weighed, whichever file comes first; two that qualify name none.
  const acts = shapes.filter(item => item.parts.length > 1).map(item => item.parts[0])
  const backed = acts.filter((act, index) => acts.findIndex(other => sameArtist(other, act)) === index && share(item => item.parts.length > 1 && sameArtist(item.parts[0], act)) >= PATTERN_SHARE)
  return backed.length === 1 ? { numbered, kind: 'act-title', act: backed[0] } : undefined
}

// A file's title and act as the template reads its name, or undefined when the name does not fit it.
function reading(template, item) {
  const base = template.numbered ? item.stem : item.name, dash = DASH.exec(base)
  if (template.kind === 'title') return { base, title: base }
  // The title is everything after the act's separator, its own separators as written.
  const act = dash ? base.slice(0, dash.index) : ''
  return dash && sameArtist(act, template.act) ? { base, title: base.slice(dash.index + dash[0].length), artist: act } : undefined
}

// info: { title, artist, track?, file, others: [the folder's other file paths] }. Returns [{ field, value, rule,
// confidence }] for a title or an artist that says nothing.
export function templateCandidates({ title, artist, track, file, others = [] }) {
  const template = folderTemplate(others), own = shape(file)
  if (!template || !own.spaced) return []
  // A number the track tag contradicts may be the title's own ('99 Words'), and in an unnumbered folder it is.
  if (template.numbered && own.track !== undefined && track !== undefined && Number(track) !== own.track) return []
  const read = reading(template, own)
  if (!read) return []
  const out = []
  if (isJunk(title)) out.push({ field: 'title', value: read.title, rule: `file-template:${template.kind}`, confidence: TEMPLATE_CONFIDENCE, bulk: false })
  if (read.artist && isJunk(artist)) out.push({ field: 'artist', value: read.artist, rule: 'file-template:act', confidence: TEMPLATE_CONFIDENCE, bulk: false })
  return out
}
