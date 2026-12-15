// The tagging lab's library: invented albums whose true tags are known, then damaged the ways real
// libraries are damaged. Nothing here comes from a real collection: every name is built from invented
// syllables, so a seed always gives the same library and the library can live in a public repository.
//
// The holdout split's file-name layouts and damage live in sealed/holdout.js, written by a reviewer who
// does not work on the tagger, so that the tagger cannot be fitted to them. Whoever changes the tagger
// does not read that file; it is only run.
import { HOLDOUT_DAMAGES, HOLDOUT_LAYOUTS, holdoutDamage, holdoutFileName } from './sealed/holdout.js'

// Bump when the library a seed gives changes: a baseline from another version is not comparable.
export const GENERATOR_VERSION = 5
const SYLLABLES = ['ka', 'ver', 'lo', 'min', 'dra', 'sel', 'tor', 'pha', 'ny', 'quo', 'bel', 'zor', 'ith', 'mar', 'eon', 'vas', 'tri', 'lu', 'ost', 'cal', 'fen', 'rho', 'dax', 'wen', 'ul', 'bri', 'sko', 'yo', 'nim', 'gar']
const UNIT = 2 ** 32
const PAD = 2
const EVEN = 0.5
const FLAC_SHARE = 0.2
const PARTIAL_SHARE = 0.3
const PARTIAL_DAMAGE = 0.6
const ALBUM_TAG_DAMAGE = 0.25
const STYLISED_SHARE = 0.06
const FEATURE_SHARE = 0.08
const VERSION_SHARE = 0.08
// Share of album tracks that also turn up as a poorly tagged copy in a folder of copies.
const DUPLICATE_SHARE = 0.04
const MIN_SECONDS = 150
const SPAN_SECONDS = 240
const DISCS = 2
// Lookalikes: right values that resemble damage, so a repair that is too eager shows up as a false change.
const NUMBER_TITLE_SHARE = 0.04
const DASH_TITLE_SHARE = 0.04
const NAMESAKE_TITLE_SHARE = 0.02
const CAPS_ACT_SHARE = 0.04
const DOTTED_ACT_SHARE = 0.03
const DOTTED_ENDINGS = ['fm', 'me', 'am', 'in', 'co']
const TITLE_TAILS = ['Reprise', 'Live', 'Part Two', 'Interlude', 'Outro']
const MAX_LEADING_NUMBER = 99

export const SPLITS = ['dev', 'holdout']
// The negative control: a library nobody damaged, in dev and holdout layouts alike, where every change is false.
// It draws from its own stream, so the dev and holdout libraries of a seed stay as they were.
export const CLEAN = 'clean'
const CLEAN_STREAM = 7919
// File-name layouts of the dev split. track: the file name says nothing but a number.
export const LAYOUTS = ['nn-title', 'nn.title', 'artist-title', 'nn-artist-title', 'title', 'track']
// Damage done to the tags of a dev folder. clean folders are the controls: any change there is a false change.
export const DAMAGES = ['clean', 'clean', 'empty-tags', 'track-placeholder', 'unknown-artist', 'crammed-title', 'junk-site-artist', 'case-title', 'case-artist', 'extension-title', 'mixed']
const KINDS = ['album', 'album', 'album', 'multidisc', 'compilation', 'dump']
const JUNK_SITES = ['www.vexomusic.net', 'tunezora.com', 'mp3lodo.ru', 'www.dalbeat.org']
const VERSIONS = ['(Live)', '(Radio Edit)', '(Extended Mix)', '(Acoustic)']
const ESCAPE = /[.*+?^${}()|[\]\\]/g

// mulberry32: small, seedable, the same on every machine.
export function random(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / UNIT
  }
}

export function tools(rand) {
  const int = (low, high) => low + Math.floor(rand() * (high - low + 1))
  const pick = list => list[Math.floor(rand() * list.length)]
  const chance = share => rand() < share
  const capital = word => word[0].toUpperCase() + word.slice(1)
  const word = () => capital(Array.from({ length: int(2, 3) }, () => pick(SYLLABLES)).join(''))
  const words = (low, high) => Array.from({ length: int(low, high) }, word).join(' ')
  // Some acts are written in capitals or with dots on purpose: their tags are right as they are.
  const artist = () => chance(CAPS_ACT_SHARE) ? word().toUpperCase()
    : chance(DOTTED_ACT_SHARE) ? `${word().toLowerCase()}.${pick(DOTTED_ENDINGS)}`
    : pick([() => words(2, 2), () => `The ${words(1, 2)}`, word, () => `DJ ${word()}`, () => `${word()} & the ${word()}s`])()
  const seconds = () => MIN_SECONDS + Math.floor(rand() * SPAN_SECONDS)
  const id = () => Math.floor(rand() * UNIT).toString(16)
  // Some titles start with a number, carry a dash or are named after their act on purpose.
  const title = act => chance(NUMBER_TITLE_SHARE) ? `${int(2, MAX_LEADING_NUMBER)} ${words(1, 2)}`
    : chance(DASH_TITLE_SHARE) ? `${words(1, 3)} - ${pick(TITLE_TAILS)}`
    : chance(NAMESAKE_TITLE_SHARE) ? `${act} - ${pick(TITLE_TAILS)}`
    : chance(STYLISED_SHARE) ? words(1, 3).toLowerCase() : words(1, 4)
  return { int, pick, chance, word, words, artist, title, seconds, id }
}

const pad = number => String(number).padStart(PAD, '0')

function devFileName(layout, { artist, title, number }) {
  switch (layout) {
    case 'nn-title': return `${pad(number)} - ${title}`
    case 'nn.title': return `${pad(number)}. ${title}`
    case 'artist-title': return `${artist} - ${title}`
    case 'nn-artist-title': return `${pad(number)} - ${artist} - ${title}`
    case 'title': return title
    case 'track': return `Track ${pad(number)}`
    default: throw new Error(`Unknown layout ${layout}`)
  }
}

// What one kind of damage does to one track's tags. Returns the fields it touched.
export function devDamage(kind, tags, { pick, chance }, number) {
  switch (kind) {
    case 'empty-tags': tags.title = ''; if (chance(EVEN)) tags.artist = ''; return tags.artist ? ['title'] : ['title', 'artist']
    case 'track-placeholder': tags.title = `Track ${number}`; return ['title']
    case 'unknown-artist': tags.artist = pick(['[Unknown Artist]', 'Unknown', 'Unknown Artist']); return ['artist']
    case 'crammed-title': tags.title = `${tags.artist} - ${tags.title}`; if (chance(EVEN)) { tags.artist = ''; return ['title', 'artist'] } return ['title']
    case 'junk-site-artist': tags.artist = chance(EVEN) ? `${tags.artist} (${pick(JUNK_SITES)})` : `${tags.artist} - ${pick(JUNK_SITES)}`; return ['artist']
    case 'case-title': tags.title = chance(EVEN) ? tags.title.toLowerCase() : tags.title.toUpperCase(); return ['title']
    case 'case-artist': tags.artist = chance(EVEN) ? tags.artist.toLowerCase() : tags.artist.toUpperCase(); return ['artist']
    case 'extension-title': tags.title = `${tags.title}.mp3`; return ['title']
    default: return []
  }
}

// The truth written out whole, in its own case, as a word or words of text: not a fragment of a longer word.
export function writes(text, truth) {
  if (!truth) return false
  const spaced = String(text ?? '').replace(/_+/g, ' ')
  return new RegExp(`(^|[^\\p{L}\\p{N}])${truth.replace(ESCAPE, '\\$&')}($|[^\\p{L}\\p{N}])`, 'u').test(spaced)
}

// Where a field's truth can still be read once the tags are damaged. An empty list: only an outside source could know.
export function evidenceOf(track, folder, siblings) {
  const stem = track.file.split('/').pop().replace(/\.[^.]+$/, '')
  return Object.fromEntries(['title', 'artist'].map(field => {
    const truth = track.truth[field], kinds = []
    if (Object.values(track.tags).some(value => writes(value, truth))) kinds.push('tags')
    if (writes(stem, truth)) kinds.push('file-name')
    if (folder.dir.split('/').some(part => writes(part, truth))) kinds.push('folder')
    if (field === 'artist' && siblings.some(other => other !== track && other.tags.artist === truth)) kinds.push('siblings')
    return [field, kinds]
  }))
}

// One folder or, for a multi-disc album, one folder per disc.
function folders(split, t, root) {
  const kind = t.pick(KINDS)
  const family = split === CLEAN ? t.pick(SPLITS) : split
  const layouts = family === 'dev' ? LAYOUTS : HOLDOUT_LAYOUTS
  const layout = kind === 'dump' ? t.pick(layouts.filter(name => name !== 'track')) : t.pick(layouts)
  const harm = split === CLEAN ? 'clean' : t.pick(split === 'dev' ? DAMAGES : HOLDOUT_DAMAGES)
  const name = family === 'dev' ? devFileName : holdoutFileName
  const albumArtist = t.artist(), album = t.words(1, 3)
  // Folders are named by people: an act written in capitals is often not, in its folder.
  const folderArtist = albumArtist === albumArtist.toUpperCase() && t.chance(EVEN) ? albumArtist[0] + albumArtist.slice(1).toLowerCase() : albumArtist
  const base = kind === 'dump' ? `${root}/${t.pick(['Downloads', 'Misc', 'New Folder'])} ${t.word()}`
    : kind === 'compilation' ? `${root}/Various Artists/${album}`
    : t.chance(EVEN) ? `${root}/${folderArtist}/${album}` : `${root}/${folderArtist} - ${album}`
  const discs = kind === 'multidisc' ? DISCS : 1
  const partial = harm !== 'clean' && t.chance(PARTIAL_SHARE)
  const blankAlbum = harm !== 'clean' && kind !== 'dump' && t.chance(ALBUM_TAG_DAMAGE)
  const out = []
  for (let disc = 1; disc <= discs; disc++) {
    const dir = discs > 1 ? `${base}/CD${disc}` : base
    const count = kind === 'dump' ? t.int(8, 20) : t.int(6, 14)
    const tracks = []
    for (let number = 1; number <= count; number++) {
      let artist = kind === 'album' || kind === 'multidisc' ? albumArtist : t.artist()
      let title = t.title(artist)
      if (t.chance(VERSION_SHARE)) title = `${title} ${t.pick(VERSIONS)}`
      if (t.chance(FEATURE_SHARE)) artist = `${artist} feat. ${t.word()}`
      const numbered = kind !== 'dump'
      const truth = { title, artist, album: numbered ? album : '', track: numbered ? number : 0, disc: discs > 1 ? disc : 0 }
      const tags = {
        title, artist, album: blankAlbum ? t.pick(['', '[Unknown Album]']) : truth.album, track: numbered ? String(number) : '', disc: discs > 1 ? String(disc) : '',
        albumartist: kind === 'compilation' ? 'Various Artists' : numbered ? albumArtist : '',
      }
      const here = harm === 'mixed' ? t.pick(DAMAGES.filter(item => item !== 'clean' && item !== 'mixed')) : harm
      const doDamage = split === 'holdout' ? holdoutDamage : devDamage
      const touched = !partial || t.chance(PARTIAL_DAMAGE) ? doDamage(here, tags, t, number) : []
      const extension = t.chance(FLAC_SHARE) ? 'flac' : 'mp3'
      tracks.push({
        file: `${dir}/${name(layout, { artist, album, title, number })}.${extension}`, tags, duration: t.seconds(), recording: t.id(), truth,
        damaged: Object.fromEntries(touched.map(field => [field, here])),
      })
    }
    out.push({ split, kind, layout, damage: harm, dir, tracks })
  }
  for (const folder of out) for (const track of folder.tracks) track.evidence = evidenceOf(track, folder, folder.tracks)
  return out
}

// Copies of a recording elsewhere in the library: a loose folder holding some tracks of the albums, the
// same audio with poorer tags, as libraries collect. Their recording is the original's.
function duplicates(split, t, root, albums) {
  const picked = albums.flatMap(folder => folder.tracks).filter(() => t.chance(DUPLICATE_SHARE))
  if (!picked.length) return []
  const dir = `${root}/Copies ${t.word()}`
  const tracks = picked.map((original, index) => {
    const tags = { ...original.truth, track: '', disc: '', album: '', albumartist: '' }
    tags.title = `${pad(original.truth.track)} - ${original.truth.title}`
    tags.artist = ''
    const track = { file: `${dir}/Track ${pad(index + 1)}.mp3`, tags, duration: original.duration, recording: original.recording, truth: { ...original.truth, album: '', track: 0, disc: 0 }, damaged: { title: 'copy', artist: 'copy' } }
    return track
  })
  const folder = { split, kind: 'copies', layout: 'track', damage: 'copy', dir, tracks }
  for (const track of tracks) track.evidence = evidenceOf(track, folder, tracks)
  return [folder]
}

// seeds: one library per seed; albums: folders per split per seed. Returns { version, folders }.
export function generateLibrary({ seed = 1, albums = 100, root = '/lab' } = {}) {
  const all = []
  for (const [index, split] of SPLITS.entries()) {
    const t = tools(random(seed * SPLITS.length + index))
    const made = []
    for (let n = 0; n < albums; n++) made.push(...folders(split, t, `${root}/${seed}/${split}`))
    all.push(...made, ...duplicates(split, t, `${root}/${seed}/${split}`, made))
  }
  const t = tools(random(seed * SPLITS.length + CLEAN_STREAM))
  for (let n = 0; n < albums; n++) all.push(...folders(CLEAN, t, `${root}/${seed}/${CLEAN}`))
  return { version: GENERATOR_VERSION, seed, folders: all }
}

