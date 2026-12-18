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
// A number at the start of what follows the act ('1. Kite', '01) Kite', '01 - Kite', '01 Kite', with a disc
// '1-01 Kite'), and the text after it: the track's number is the last group.
const INNER_NUMBER = /^(?:\d{1,2}[-.])?(\d{1,3})(?:[.)]\s*|\s+[-–—~]\s+|\s+)(?=\S)/
// An album between the act and the title is one nearly every other name repeats there: one name in five may not.
const ALBUM_SHARE = 0.8
const EXTENSION = /\.[a-z0-9]{2,4}$/i

// A file's name read without assuming anything: its number when it has one, and the parts between dashes.
function shape(file) {
  const name = String(file ?? '')
    .split(/[\\/]/)
    .pop()
    .replace(EXTENSION, '')
    .trim()
  const parsed = parseFileName(name),
    track = parsed.track
  // parseFileName takes '04 - ' off; any other separator after the number ('04 – ') goes too.
  const stem = track === undefined ? parsed.stem : parsed.stem.replace(LEADING_SEPARATOR, '')
  // parseFileName reads underscores as spaces, so a name with any is not read at all: what it says is not what it shows.
  const spaced = !name.includes('_')
  return { name, track, stem, spaced, parts: stem.split(DASH) }
}

// Everything a folder's patterns weigh, worked out once: each file's shape, and which files start with the same act.
// Comparing acts is the dear part, so it is done once per act and only when a pattern of acts is weighed at all.
function folderShapes(files) {
  const shapes = files.map(shape)
  const acts = shapes.map((item) => (item.spaced && item.parts.length > 1 ? item.parts[0] : undefined))
  const known = new Map()
  // The files whose act is this file's, in order, and the same as a set.
  const like = (index) => {
    if (!known.has(index)) {
      const act = acts[index]
      const similar =
        act === undefined
          ? []
          : acts.flatMap((other, at) => (other !== undefined && sameArtist(other, act) ? [at] : []))
      known.set(index, { similar, set: new Set(similar) })
    }
    return known.get(index)
  }
  return { shapes, acts, like }
}

// The pattern of a folder's files, all but the file at skip: numbered or not, and either 'title' (no dash splits the
// name) or 'act-title' (every name starts with one act and a dash). undefined when no pattern has enough files.
function patternOf({ shapes, acts, like }, skip) {
  const kept = shapes.flatMap((item, index) => (index !== skip && item.spaced ? [index] : []))
  if (kept.length < PATTERN_FILES) return undefined
  const share = (test) => kept.filter((index) => test(shapes[index])).length / kept.length
  const numbered = share((item) => item.track !== undefined) >= PATTERN_SHARE
  // A word most names start or end with (an album, a year, '[FLAC]') is not part of every title: such names carry
  // more than a title, and this pattern does not know where it ends.
  const ends = kept.map((index) => (numbered ? shapes[index].stem : shapes[index].name).split(/\s+/).filter(Boolean))
  const common = (pick) => {
    const counts = new Map()
    for (const words of ends) counts.set(norm(pick(words)), (counts.get(norm(pick(words))) ?? 0) + 1)
    return Math.max(...counts.values()) / kept.length
  }
  const lastShared = common((words) => words.at(-1)) > PATTERN_SHARE
  if (lastShared) return undefined
  if (share((item) => item.parts.length === 1) >= PATTERN_SHARE)
    return common((words) => words[0]) > PATTERN_SHARE ? undefined : { numbered, kind: 'title' }
  // Every act the names start with is weighed, whichever file comes first; two that qualify name none. An act is
  // weighed once, at the first file that starts with it.
  const first = (index) => {
    const { similar } = like(index)
    return similar[0] === skip ? similar[1] : similar[0]
  }
  const count = (index) => like(index).similar.length - (like(index).set.has(skip) ? 1 : 0)
  const backed = kept.filter(
    (index) => acts[index] !== undefined && first(index) === index && count(index) / kept.length >= PATTERN_SHARE,
  )
  if (backed.length !== 1) return undefined
  // What the others put between the act and the title, as one grammar: an album every name repeats there
  // ('Velo — Tidewater — 01 Kite'), then a number ('Velo - 1. Kite'). Each is taken off a file's title only when
  // PATTERN_SHARE of the others have it, so a title's own dash or number stays.
  const after = kept.map((index) => shapes[index].parts.slice(1))
  const seconds = new Map()
  for (const rest of after) if (rest.length > 1) seconds.set(norm(rest[0]), (seconds.get(norm(rest[0])) ?? 0) + 1)
  const [middle, times] = [...seconds].sort((a, b) => b[1] - a[1])[0] ?? []
  const album = times / kept.length >= ALBUM_SHARE ? middle : undefined
  const titles = after.map((rest) =>
    (album !== undefined && rest.length > 1 && norm(rest[0]) === album ? rest.slice(1) : rest).join(' - '),
  )
  const innerNumbered = titles.filter((text) => INNER_NUMBER.test(text)).length / kept.length >= PATTERN_SHARE
  // A number the folder could number a track with: no more than its files, so '99 Words' in a small folder stays.
  // Read for one file by the others' names alone (skip undefined), the file is one more.
  const tracks = shapes.length + (skip === undefined ? 1 : 0)
  return {
    numbered,
    kind: 'act-title',
    act: acts[backed[0]],
    ...(album === undefined ? {} : { album }),
    ...(innerNumbered ? { innerNumbered, tracks } : {}),
  }
}

// The folder's pattern, from the other files' names. files: paths.
export const folderTemplate = (files) => patternOf(folderShapes(files))

// A file's title and act as the template reads its name, or undefined when the name does not fit it. track: the
// file's track tag; a number after the act that it contradicts is the title's own ('Velo - 99 Words').
function reading(template, item, track) {
  const base = template.numbered ? item.stem : item.name,
    dash = DASH.exec(base)
  if (template.kind === 'title') return { base, title: base }
  // The title is everything after the act's separator, its own separators as written, less what the folder's
  // grammar puts before it.
  const act = dash ? base.slice(0, dash.index) : ''
  if (!dash || !sameArtist(act, template.act)) return undefined
  let title = base.slice(dash.index + dash[0].length)
  const next = DASH.exec(title)
  if (template.album !== undefined && next && norm(title.slice(0, next.index)) === template.album)
    title = title.slice(next.index + next[0].length)
  const number = template.innerNumbered ? INNER_NUMBER.exec(title) : undefined
  const fits =
    number &&
    (track === undefined
      ? Number(number[1]) >= 1 && Number(number[1]) <= template.tracks
      : Number.parseInt(track, 10) === Number(number[1]))
  if (fits) title = title.slice(number[0].length)
  return { base, title, artist: act }
}

// What the pattern of the others reads in one file's name: [{ field, value, rule }], whatever its tags say.
function readingsOf(template, own, track) {
  if (!template || !own.spaced) return []
  // A number the track tag contradicts may be the title's own ('99 Words'), and in an unnumbered folder it is.
  if (template.numbered && own.track !== undefined && track !== undefined && Number(track) !== own.track) return []
  const read = reading(template, own, track)
  if (!read) return []
  return [
    { field: 'title', value: read.title, rule: `file-template:${template.kind}` },
    ...(read.artist ? [{ field: 'artist', value: read.artist, rule: 'file-template:act' }] : []),
  ]
}

// A written title may carry more than the name (a number, the act, a site): a reading agrees when its words stand,
// whole and in order, in the title ('Sun' is not in 'Sunrise').
const words = (text) =>
  norm(String(text ?? ''))
    .split(' ')
    .filter(Boolean)
function agrees(read, item) {
  if (read.field === 'artist') return sameArtist(read.value, item.artist)
  const written = words(item.title),
    wanted = words(read.value)
  return (
    wanted.length > 0 && written.some((_, start) => wanted.every((word, offset) => written[start + offset] === word))
  )
}

// How sure the replay must be before it vetoes a pattern: 95% that the pattern reads this folder's files right less
// often than it claims (TEMPLATE_CONFIDENCE), by the upper Wilson bound, so a few files, or one typo among them,
// do not veto it.
const REPLAY_Z = 1.96
const wilsonUpper = (right, count) => {
  const p = right / count,
    z2 = REPLAY_Z * REPLAY_Z
  return (p + z2 / (2 * count) + REPLAY_Z * Math.sqrt((p * (1 - p) + z2 / (4 * count)) / count)) / (1 + z2 / count)
}

// Whether the pattern holds for this folder, replayed on the files whose tags already say what it would fill: each
// is read as if its title and artist said nothing, by the pattern of the other files' names, and the reading is
// checked against what is written. A pattern the replay shows to be less reliable than it claims names this
// folder's files some other way, and fills nothing in it. A folder with nothing written to check against gives no
// evidence either way. A file whose field says nothing never votes, so no reading confirms itself.
function holdsFor(files, readings) {
  const tally = { title: [0, 0], artist: [0, 0] }
  files.forEach((item, index) => {
    for (const read of readings[index]) {
      if (isJunk(item[read.field])) continue
      tally[read.field][agrees(read, item) ? 0 : 1] += 1
    }
  })
  const holds = ([right, wrong]) => right + wrong === 0 || wilsonUpper(right, right + wrong) >= TEMPLATE_CONFIDENCE
  return {
    title: holds(tally.title),
    artist: holds(tally.artist),
    voted: { title: tally.title[0] > 0, artist: tally.artist[0] > 0 },
  }
}

// Each file's readings by the pattern of the others: one pass over the folder.
function folderReadings(files) {
  const folder = folderShapes(files.map((item) => item.file))
  return files.map((item, index) => readingsOf(patternOf(folder, index), folder.shapes[index], item.track))
}

// files: [{ title, artist, track?, file }], the whole folder. Returns { title, artist }: whether the pattern holds.
export const templateHolds = (files) => {
  const { title, artist } = holdsFor(files, folderReadings(files))
  return { title, artist }
}

const candidate = (read) => ({ ...read, confidence: TEMPLATE_CONFIDENCE, bulk: false })

// The candidates of every file of a folder: for a title or an artist that says nothing, what the pattern of the
// others reads in its name, where the pattern holds. files: [{ title, artist, albumartist?, track?, file }]. Returns
// one list per file. checked: false marks a reading nothing confirmed: no file of the folder agreed with the pattern
// in the replay, and the act it reads is neither the file's artist nor its album artist.
export function folderTemplateCandidates(files) {
  const readings = folderReadings(files),
    holds = holdsFor(files, readings)
  return files.map((item, index) => {
    const act = readings[index].find((read) => read.field === 'artist')
    const named =
      act !== undefined && [item.artist, item.albumartist].some((tag) => !isJunk(tag) && sameArtist(act.value, tag))
    return readings[index]
      .filter((read) => holds[read.field] && isJunk(item[read.field]))
      .map((read) => ({ ...candidate(read), ...(holds.voted[read.field] || named ? {} : { checked: false }) }))
  })
}

// info: { title, artist, track?, file, others: [the folder's other file paths] }. Returns [{ field, value, rule,
// confidence }] for a title or an artist that says nothing, from the others' pattern alone (no replay).
export function templateCandidates({ title, artist, track, file, others = [] }) {
  const own = { title, artist }
  return readingsOf(folderTemplate(others), shape(file), track)
    .filter((read) => isJunk(own[read.field]))
    .map(candidate)
}
