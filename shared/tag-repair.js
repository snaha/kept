// Junk and damage in one file's title and artist, and the repairs that follow from the file itself.
// Pure: the tag values, the file name and the folder names in, candidates out. Every repair is a rule
// that holds for any library ("a web address is not part of an artist's name"), never a value learned
// from one. Types: tag-repair.d.ts.
import { cleanTitle, isVarious, norm, parseFileName, sameArtist } from './reconstruct-match.js'

export const REPAIR_SOURCE_ID = 'kept-rules'
export const REPAIR_LABEL = 'Kept rules'
// Rules whose answer is suggested track by track and never taken with a whole album at once: a case is how someone
// chose to write a name, which one file's name does not settle for an album.
const PER_TRACK = new Set(['case-from-file', 'split-title:act'])
// How sure each rule is. A rule that removes something that cannot be part of a name is near certain;
// one that has to choose where a name ends is less so. A file's name that writes the same words as a shouted tag
// in another case had the case right in every measured instance: all of the tagging lab's, and 17 of 17 in a
// private 149-track collection whose own titles were shouted (docs/tagging-lab.md, step 6); 0.8 sits below that
// count's lower 95% bound (0.82), and never changed a title or an act that was right. One collection is weak evidence
// for every library, so the value is provisional, and the rule acts track by track (PER_TRACK).
export const REPAIR_CONFIDENCE = Object.freeze({
  website: 0.85,
  'quality-tag': 0.85,
  'track-number': 0.75,
  'artist-prefix': 0.8,
  'split-title': 0.6,
  'split-title:act': 0.8,
  'case-from-file': 0.8,
})

// A value that names nothing: what servers and rippers write when they know nothing.
const PLACEHOLDER =
  /^\s*(?:\[?(?:unknown|untitled|no title|unknown (?:artist|album|title))\]?|(?:audio ?)?track ?\d{1,3}|piste ?\d{1,3}|titel ?\d{1,3})\s*$/i
// A web address. Some acts are named like one, so a bare one inside a name is left alone: only an address that
// is the whole value, or one set apart by brackets or a dash, is junk.
// An address reads as a site with www or http in front, or with a site's domain. Acts named like addresses use the
// playful endings (.fm, .me, .am), so those are never taken for one, alone or beside other text.
// The domain ending must end the host ('name.com.fm' ends in .fm), and a path stops at the bracket around it.
const SITE =
  /(?:(?:https?:\/\/|www\.)[a-z0-9-]+(?:\.[a-z0-9-]+)+|[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|ru|de|info|biz|to|tk|cc|ws|xyz|mobi))(?![a-z0-9.-])(?:\/[^\s)\]}]*)?/i
const SITE_ONLY = new RegExp(`^\\s*${SITE.source}\\s*$`, 'i')
const SITE_WRAPPED = new RegExp(
  `\\s*(?:[([{]\\s*${SITE.source}\\s*[)\\]}]|\\s[-–|~]\\s*${SITE.source}\\s*$|^\\s*${SITE.source}\\s*[-–|~]\\s)\\s*`,
  'gi',
)
const DASH = /\s+[-–]\s+/
// A track number written into a title with a separator: '03 - Title', '03. Title', '(03) Title'. '99 Lanterns' is a title.
const NUMBERED = /^\s*\(?(\d{1,3})\)?\s*[-–._)]\s*(\S.*)$/
// '03 Title' with a space alone: a number written with a leading zero, as a track number is and a title's own
// seldom is ('7 Rings', '99 Lanterns'), and only when it is the track's, by its tag or its file name.
const SPACED_NUMBER = /^\s*(0\d{1,2})\s+(\S.*)$/
// A quality tag at the end of a title ('[320kbps]', '(128 kbps)', '[FLAC]'): what the file is, never what the
// recording is called. Words a title may carry as its own ('[V2]', '(16 Bit)') are not among them.
const QUALITY_TAG = /\s*[[({]\s*(?:\d{2,3}\s*kbps|flac|mp3|aac|alac|ogg|opus|wav|lossless|[cv]br)\s*[\])}]\s*$/i
// A pattern is the folder's when at least this share of its other titles follows it, and there are at least
// PATTERN_FILES of them: a file never corroborates itself, and one or two others prove nothing.
export const PATTERN_SHARE = 0.5
export const PATTERN_FILES = 3
const MIN_CASE_LENGTH = 3

// Junk: a value that says nothing, so it is no evidence for itself and replacing it loses nothing.
export const isJunk = (value) =>
  typeof value !== 'string' || !value.trim() || PLACEHOLDER.test(value) || SITE_ONLY.test(value)

function withoutSite(value) {
  const rest = value.replace(SITE_WRAPPED, ' ').replace(/\s+/g, ' ').trim()
  return rest !== value.trim() && rest && !PLACEHOLDER.test(rest) ? rest : undefined
}

const shouting = (value) =>
  value.length >= MIN_CASE_LENGTH &&
  /\p{L}/u.test(value) &&
  (value === value.toUpperCase() || value === value.toLowerCase())

// The same words written another way in the file's name: the case to restore. Only the case: a name that also
// drops a mark ('SUN!' and 'Sun', 'HUMBLE.' and 'Humble') may be the act's own styling, which the file lost.
function caseFromFile(value, sources) {
  if (!shouting(value)) return undefined
  const key = value.trim().toLowerCase()
  for (const source of sources) {
    const text = String(source ?? '').replace(/_/g, ' ')
    for (const part of [text, ...text.split(DASH)]) {
      const candidate = part.trim()
      if (candidate !== value && candidate.toLowerCase() === key && !shouting(candidate)) return candidate
    }
  }
  return undefined
}

// A file name split on a dash that the folder's other names do not show as their pattern: the dash may be part of
// the title, so what a rule reads off either side of it is a guess. A folder of one or two shows no pattern.
// stems: the folder's file names, numbers and extensions off.
export function dashAmbiguous(stem, stems) {
  if (!DASH.test(stem)) return false
  const others = stems.filter((other, index) => index !== stems.indexOf(stem))
  return (
    others.length < PATTERN_FILES || others.filter((other) => DASH.test(other)).length / others.length < PATTERN_SHARE
  )
}

// info: { title, artist, albumartist?, track?, file, siblings: [titles of the folder's files, this one included],
// acts: [the folder's other files' artists], stems: [the folder's other file names, numbers and extensions off] }.
// Returns [{ field, value, rule, confidence }]. A rule that has to guess where a name ends acts only when something
// else agrees: the file's own name, the same pattern across the folder, or the folder's tags naming the act it reads.
export function repairCandidates({
  title = '',
  artist = '',
  albumartist = '',
  track,
  file = '',
  siblings = [],
  acts = [],
  stems = [],
}) {
  const out = []
  const add = (field, value, rule) => {
    const text = typeof value === 'string' ? value.trim() : ''
    if (text && !isJunk(text) && text !== (field === 'title' ? title : artist).trim())
      out.push({
        field,
        value: text,
        rule,
        confidence: REPAIR_CONFIDENCE[rule],
        ...(PER_TRACK.has(rule) ? { bulk: false } : {}),
      })
  }
  const name = file.split('/').pop() ?? '',
    stem = parseFileName(name).stem
  // The file's name has `text` as the title: it ends with it (after its number and any act), and does not also
  // carry the whole tag, as a file named after a title that really holds a dash does.
  const ends = (text) => norm(stem) === norm(text) || norm(stem).endsWith(` ${norm(text)}`)
  const named = (text) => ends(text) && !ends(title)
  // The folder's other titles: this file's own (its first occurrence) never counts towards its folder's pattern.
  const others = siblings.filter((text, index) => index !== siblings.indexOf(title))
  const share = (test) => (others.length >= PATTERN_FILES ? others.filter(test).length / others.length : 0)
  for (const [field, value] of [
    ['title', title],
    ['artist', artist],
  ]) {
    const site = withoutSite(value)
    if (site) add(field, site, 'website')
    // Folder names are typed by people and often cased their own way: only the file's name restores a case.
    add(field, caseFromFile(value, [stem]), 'case-from-file')
  }
  // '[320kbps]' and the like, as many as end the title, are taken off first: a track number before them goes in the
  // same answer, so one candidate cleans the title whole.
  let unqualified = title
  while (QUALITY_TAG.test(unqualified)) unqualified = unqualified.replace(QUALITY_TAG, '')
  const base = cleanTitle(unqualified) ?? unqualified
  // '03 - Title' in the title tag, when the number is the track's: its tag, its file name or the folder's pattern.
  const numbered = NUMBERED.exec(base)
  let renumbered
  if (numbered) {
    const number = Number(numbered[1]),
      fileNumber = parseFileName(name).track
    // A number the track tag or the file name contradicts is not the track number: it belongs to the title.
    const known = [track === undefined ? undefined : Number(track), fileNumber].filter((value) => value !== undefined)
    const backed = known.length
      ? known.every((value) => value === number)
      : share((text) => NUMBERED.test(text)) >= PATTERN_SHARE
    if (backed) renumbered = numbered[2]
  } else {
    // The track's own number: its tag's when it has one, else its file name's.
    const own = track === undefined ? parseFileName(name).track : Number(track)
    const spaced = SPACED_NUMBER.exec(base)
    if (spaced && own === Number(spaced[1])) renumbered = spaced[2]
  }
  if (renumbered !== undefined) add('title', renumbered, 'track-number')
  else if (unqualified !== title) add('title', unqualified, 'quality-tag')
  // 'Artist - Title' in the title tag: when the file's name has the title alone, or the folder's titles all do this.
  const [head, ...tail] = title.split(DASH)
  if (tail.length && !/^\s*\d{1,3}\s*$/.test(head)) {
    const rest = tail.join(' - ')
    const pattern = share((text) => DASH.test(text)) >= PATTERN_SHARE
    if (
      sameArtist(head, artist) &&
      (named(rest) || share((text) => sameArtist(text.split(DASH)[0], artist) && DASH.test(text)) >= PATTERN_SHARE)
    )
      add('title', rest, 'artist-prefix')
    else if (isJunk(artist)) {
      // With no artist, the act it reads is confirmed when the album artist is that act, or most of the folder's other
      // artists are (more than half): written the same, case aside ('Home' is not 'Home and Away', nor 'U.P.' 'Up'), and never junk or
      // a compilation's 'Various Artists'. One sibling of a compilation proves nothing.
      const exact = (other) =>
        typeof other === 'string' &&
        !isJunk(other) &&
        !isVarious(other) &&
        other.trim().toLowerCase() === head.trim().toLowerCase()
      const credited = acts.filter((other) => !isJunk(other))
      const credits =
        !isJunk(head) &&
        (exact(albumartist) ||
          (credited.length >= PATTERN_FILES && credited.filter(exact).length / credited.length > PATTERN_SHARE))
      // A file named with the whole tag reads 'Act - Title' only in a folder whose other names start with the act: in
      // one named by title alone, its name says the title is the whole tag ('Velo - Reprise').
      const layout =
        stems.length >= PATTERN_FILES &&
        stems.filter((other) => DASH.test(other) && exact(other.split(DASH)[0])).length / stems.length > PATTERN_SHARE
      const confirmed = credits && (!ends(title) || (norm(stem) === norm(title) && layout))
      if (confirmed) {
        add('title', rest, 'split-title:act')
        add('artist', head, 'split-title:act')
      } else if (named(rest) || pattern) {
        add('title', rest, 'split-title')
        add('artist', head, 'split-title')
      }
    }
  }
  // One candidate per field and value, the surest rule's.
  const best = new Map()
  for (const candidate of out) {
    const key = `${candidate.field}\n${candidate.value}`
    if (!(best.get(key)?.confidence >= candidate.confidence)) best.set(key, candidate)
  }
  return [...best.values()]
}
