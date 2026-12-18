// The tagging lab's library: invented albums whose true tags are known, then damaged the ways real
// libraries are damaged. Nothing here comes from a real collection: every name is built from invented
// syllables, so a seed always gives the same library and the library can live in a public repository.
//
// The holdout split's file-name layouts and damage live in sealed/holdout.js, written by a reviewer who
// does not work on the tagger, so that the tagger cannot be fitted to them. Whoever changes the tagger
// does not read that file; it is only run.
import { HOLDOUT_DAMAGES, HOLDOUT_LAYOUTS, holdoutDamage, holdoutFileName } from './sealed/holdout.js'

// Bump when the library a seed gives changes: a baseline from another version is not comparable.
export const GENERATOR_VERSION = 8
const SYLLABLES = [
  'ka',
  'ver',
  'lo',
  'min',
  'dra',
  'sel',
  'tor',
  'pha',
  'ny',
  'quo',
  'bel',
  'zor',
  'ith',
  'mar',
  'eon',
  'vas',
  'tri',
  'lu',
  'ost',
  'cal',
  'fen',
  'rho',
  'dax',
  'wen',
  'ul',
  'bri',
  'sko',
  'yo',
  'nim',
  'gar',
]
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
// Share of album tracks that also turn up as a poorly tagged copy in a folder of copies, and as a well tagged
// track of another edition (a collection with its own album and numbering).
const DUPLICATE_SHARE = 0.04
const EDITION_SHARE = 0.03
// Share of compilations filed under whoever compiled them (a DJ, a label, a composer of a soundtrack), whose
// album-artist tag names them and not the acts on the tracks.
const UNMARKED_SHARE = 0.5
const CURATORS = [(word) => `${word} Records`, (word) => `DJ ${word}`, (word) => `${word} Orchestra`, (word) => word]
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
// The negative control: a library nobody damaged, in every family of layouts, where every change is false.
// It draws from its own stream, so the dev and holdout libraries of a seed stay as they were.
export const CLEAN = 'clean'
const CLEAN_STREAM = 7919
// The transfer check: conventions and damage the dev split never uses, written by the tagger's author, so softer
// than the holdout. A rule fitted to dev's conventions should fall here; no rule is written by reading it.
export const TRANSFER = 'transfer'
const TRANSFER_STREAM = 6007
// File names are built from a grammar, drawn apart from the damage: the order of the parts (nn: the track number,
// disc-nn: disc and track, track: 'Track nn' and nothing else), what follows a number, what joins words, and how
// numbers are padded.
export const GRAMMARS = {
  dev: {
    orders: [
      ['nn', 'title'],
      ['nn', 'artist', 'title'],
      ['artist', 'title'],
      ['title'],
      ['artist', 'nn', 'title'],
      ['track'],
    ],
    numberSeparators: [' - ', '. ', ' ', '-'],
    textSeparators: [' - ', ' – '],
    pads: [2, 1],
  },
  [TRANSFER]: {
    orders: [
      ['title', 'artist'],
      ['nn', 'title', 'artist'],
      ['nn', 'album', 'title'],
      ['disc-nn', 'title'],
      ['artist', 'album', 'nn', 'title'],
    ],
    numberSeparators: [') ', ' _ ', '_', ' '],
    textSeparators: [' ~ ', ' -- ', ' · ', ' — '],
    pads: [3, 2],
  },
}
const NUMBERED = ['nn', 'disc-nn', 'track']
// Damage done to the tags of a dev folder. clean folders are the controls: any change there is a false change.
export const DAMAGES = [
  'clean',
  'clean',
  'empty-tags',
  'track-placeholder',
  'unknown-artist',
  'crammed-title',
  'junk-site-artist',
  'case-title',
  'case-artist',
  'extension-title',
  'mixed',
]
// The transfer split's damage: some of dev's, and kinds dev never has.
export const TRANSFER_DAMAGES = [
  'clean',
  'clean',
  'empty-tags',
  'track-placeholder',
  'unknown-artist',
  'crammed-title',
  'case-title',
  'mixed',
  'leading-number',
  'bitrate-suffix',
  'underscored',
  'title-then-artist',
]
const BITRATES = ['[320kbps]', '(128 kbps)', '[FLAC]', '{V0}']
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
  const pick = (list) => list[Math.floor(rand() * list.length)]
  const chance = (share) => rand() < share
  const capital = (word) => word[0].toUpperCase() + word.slice(1)
  const word = () => capital(Array.from({ length: int(2, 3) }, () => pick(SYLLABLES)).join(''))
  const words = (low, high) => Array.from({ length: int(low, high) }, word).join(' ')
  // Some acts are written in capitals or with dots on purpose: their tags are right as they are.
  const artist = () =>
    chance(CAPS_ACT_SHARE)
      ? word().toUpperCase()
      : chance(DOTTED_ACT_SHARE)
        ? `${word().toLowerCase()}.${pick(DOTTED_ENDINGS)}`
        : pick([
            () => words(2, 2),
            () => `The ${words(1, 2)}`,
            word,
            () => `DJ ${word()}`,
            () => `${word()} & the ${word()}s`,
          ])()
  const seconds = () => MIN_SECONDS + Math.floor(rand() * SPAN_SECONDS)
  const id = () => Math.floor(rand() * UNIT).toString(16)
  // Some titles start with a number, carry a dash or are named after their act on purpose.
  const title = (act) =>
    chance(NUMBER_TITLE_SHARE)
      ? `${int(2, MAX_LEADING_NUMBER)} ${words(1, 2)}`
      : chance(DASH_TITLE_SHARE)
        ? `${words(1, 3)} - ${pick(TITLE_TAILS)}`
        : chance(NAMESAKE_TITLE_SHARE)
          ? `${act} - ${pick(TITLE_TAILS)}`
          : chance(STYLISED_SHARE)
            ? words(1, 3).toLowerCase()
            : words(1, 4)
  return { int, pick, chance, word, words, artist, title, seconds, id }
}

const pad = (number, width = PAD) => String(number).padStart(width, '0')

// One folder's naming convention, drawn from a grammar. numbered: false for a loose folder, whose names carry no
// track numbers. Its name is what the lab reports.
function drawLayout(grammar, t, numbered) {
  const orders = numbered
    ? grammar.orders
    : grammar.orders.filter((order) => !order.some((part) => NUMBERED.includes(part)))
  const layout = {
    order: t.pick(orders),
    numberSeparator: t.pick(grammar.numberSeparators),
    textSeparator: t.pick(grammar.textSeparators),
    pad: t.pick(grammar.pads),
  }
  return {
    ...layout,
    name: `${layout.order.join('+')}|${layout.numberSeparator}|${layout.textSeparator}|${layout.pad}`,
  }
}

function grammarFileName(layout, { artist, album, title, number, disc }) {
  if (layout.order[0] === 'track') return `Track ${pad(number)}`
  const part = (name) =>
    name === 'nn'
      ? pad(number, layout.pad)
      : name === 'disc-nn'
        ? `${disc || 1}-${pad(number, layout.pad)}`
        : { artist, album, title }[name]
  return layout.order
    .map(
      (name, index) =>
        (index === 0
          ? ''
          : NUMBERED.includes(layout.order[index - 1])
            ? layout.numberSeparator
            : layout.textSeparator) + part(name),
    )
    .join('')
}

// What one kind of damage does to one track's tags. Returns the fields it touched.
export function devDamage(kind, tags, { pick, chance }, number) {
  switch (kind) {
    case 'empty-tags':
      tags.title = ''
      if (chance(EVEN)) tags.artist = ''
      return tags.artist ? ['title'] : ['title', 'artist']
    case 'track-placeholder':
      tags.title = `Track ${number}`
      return ['title']
    case 'unknown-artist':
      tags.artist = pick(['[Unknown Artist]', 'Unknown', 'Unknown Artist'])
      return ['artist']
    case 'crammed-title':
      tags.title = `${tags.artist} - ${tags.title}`
      if (chance(EVEN)) {
        tags.artist = ''
        return ['title', 'artist']
      }
      return ['title']
    case 'junk-site-artist':
      tags.artist = chance(EVEN) ? `${tags.artist} (${pick(JUNK_SITES)})` : `${tags.artist} - ${pick(JUNK_SITES)}`
      return ['artist']
    case 'case-title':
      tags.title = chance(EVEN) ? tags.title.toLowerCase() : tags.title.toUpperCase()
      return ['title']
    case 'case-artist':
      tags.artist = chance(EVEN) ? tags.artist.toLowerCase() : tags.artist.toUpperCase()
      return ['artist']
    case 'extension-title':
      tags.title = `${tags.title}.mp3`
      return ['title']
    default:
      return []
  }
}

// Damage only the transfer split has; the rest is dev's.
function transferDamage(kind, tags, t, number) {
  switch (kind) {
    case 'leading-number':
      tags.title = `${pad(number)} ${tags.title}`
      return ['title']
    case 'bitrate-suffix':
      tags.title = `${tags.title} ${t.pick(BITRATES)}`
      return ['title']
    case 'underscored': {
      const spaced = tags.title.replace(/ /g, '_')
      if (spaced === tags.title) return []
      tags.title = spaced
      return ['title']
    }
    case 'title-then-artist':
      tags.title = `${tags.title} - ${tags.artist}`
      if (t.chance(EVEN)) {
        tags.artist = ''
        return ['title', 'artist']
      }
      return ['title']
    default:
      return devDamage(kind, tags, t, number)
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
  const stem = track.file
    .split('/')
    .pop()
    .replace(/\.[^.]+$/, '')
  return Object.fromEntries(
    ['title', 'artist'].map((field) => {
      const truth = track.truth[field],
        kinds = []
      if (Object.values(track.tags).some((value) => writes(value, truth))) kinds.push('tags')
      if (writes(stem, truth)) kinds.push('file-name')
      if (folder.dir.split('/').some((part) => writes(part, truth))) kinds.push('folder')
      if (field === 'artist' && siblings.some((other) => other !== track && other.tags.artist === truth))
        kinds.push('siblings')
      return [field, kinds]
    }),
  )
}

// One folder or, for a multi-disc album, one folder per disc.
function folders(split, t, root) {
  const kind = t.pick(KINDS)
  const family = split === CLEAN ? t.pick([...SPLITS, TRANSFER]) : split
  // The holdout draws its layouts as it always has, so its libraries stay as the reviewer wrote them.
  const layout =
    family === 'holdout'
      ? kind === 'dump'
        ? t.pick(HOLDOUT_LAYOUTS.filter((name) => name !== 'track'))
        : t.pick(HOLDOUT_LAYOUTS)
      : drawLayout(GRAMMARS[family], t, kind !== 'dump')
  const damages = { dev: DAMAGES, holdout: HOLDOUT_DAMAGES, [TRANSFER]: TRANSFER_DAMAGES }
  const harm = split === CLEAN ? 'clean' : t.pick(damages[split])
  const name = family === 'holdout' ? holdoutFileName : grammarFileName
  const unmarked = kind === 'compilation' && t.chance(UNMARKED_SHARE)
  const albumArtist = unmarked ? t.pick(CURATORS)(t.word()) : t.artist(),
    album = t.words(1, 3)
  // Folders are named by people: an act written in capitals is often not, in its folder.
  const folderArtist =
    albumArtist === albumArtist.toUpperCase() && t.chance(EVEN)
      ? albumArtist[0] + albumArtist.slice(1).toLowerCase()
      : albumArtist
  const base =
    kind === 'dump'
      ? `${root}/${t.pick(['Downloads', 'Misc', 'New Folder'])} ${t.word()}`
      : kind === 'compilation' && !unmarked
        ? `${root}/Various Artists/${album}`
        : t.chance(EVEN)
          ? `${root}/${folderArtist}/${album}`
          : `${root}/${folderArtist} - ${album}`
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
      // Two tracks of one disc never share a title: a folder that names its files by title alone would hold one file.
      let title
      do {
        title = t.title(artist)
        if (t.chance(VERSION_SHARE)) title = `${title} ${t.pick(VERSIONS)}`
      } while (tracks.some((other) => other.truth.title === title))
      if (t.chance(FEATURE_SHARE)) artist = `${artist} feat. ${t.word()}`
      const numbered = kind !== 'dump'
      const truth = {
        title,
        artist,
        album: numbered ? album : '',
        track: numbered ? number : 0,
        disc: discs > 1 ? disc : 0,
      }
      const tags = {
        title,
        artist,
        album: blankAlbum ? t.pick(['', '[Unknown Album]']) : truth.album,
        track: numbered ? String(number) : '',
        disc: discs > 1 ? String(disc) : '',
        albumartist: kind === 'compilation' && !unmarked ? 'Various Artists' : numbered ? albumArtist : '',
      }
      const here =
        harm === 'mixed'
          ? t.pick((damages[split] ?? DAMAGES).filter((item) => item !== 'clean' && item !== 'mixed'))
          : harm
      const doDamage = split === 'holdout' ? holdoutDamage : split === TRANSFER ? transferDamage : devDamage
      const touched = !partial || t.chance(PARTIAL_DAMAGE) ? doDamage(here, tags, t, number) : []
      const extension = t.chance(FLAC_SHARE) ? 'flac' : 'mp3'
      tracks.push({
        file: `${dir}/${name(layout, { artist, album, title, number, disc: discs > 1 ? disc : 0 })}.${extension}`,
        tags,
        duration: t.seconds(),
        recording: t.id(),
        truth,
        damaged: Object.fromEntries(touched.map((field) => [field, here])),
      })
    }
    out.push({ split, kind, layout: layout.name ?? layout, damage: harm, dir, tracks })
  }
  for (const folder of out) for (const track of folder.tracks) track.evidence = evidenceOf(track, folder, folder.tracks)
  return out
}

// Copies of a recording elsewhere in the library: a loose folder holding some tracks of the albums, the
// same audio with poorer tags, as libraries collect. Their recording is the original's.
function duplicates(split, t, root, albums) {
  const picked = albums.flatMap((folder) => folder.tracks).filter(() => t.chance(DUPLICATE_SHARE))
  if (!picked.length) return []
  const dir = `${root}/Copies ${t.word()}`
  const tracks = picked.map((original, index) => {
    const tags = { ...original.truth, track: '', disc: '', album: '', albumartist: '' }
    tags.title = `${pad(original.truth.track)} - ${original.truth.title}`
    tags.artist = ''
    const track = {
      file: `${dir}/Track ${pad(index + 1)}.mp3`,
      tags,
      duration: original.duration,
      recording: original.recording,
      truth: { ...original.truth, album: '', track: 0, disc: 0 },
      damaged: { title: 'copy', artist: 'copy' },
    }
    return track
  })
  const folder = { split, kind: 'copies', layout: 'track', damage: 'copy', dir, tracks }
  for (const track of tracks) track.evidence = evidenceOf(track, folder, tracks)
  return [folder]
}

// Another edition of some album tracks: a collection holding the same recordings, well tagged, under its own album
// and numbering. A repair across copies must not carry an album's numbering into another edition.
function editions(split, t, root, albums) {
  const picked = albums
    .filter((folder) => folder.kind === 'album')
    .flatMap((folder) => folder.tracks)
    .filter(() => t.chance(EDITION_SHARE))
  if (!picked.length) return []
  const album = `${t.word()} Collection`,
    dir = `${root}/Various Artists/${album}`,
    layout = drawLayout(GRAMMARS[split], t, true)
  const tracks = picked.map((original, index) => {
    const number = index + 1,
      { title, artist } = original.truth
    const tags = { title, artist, album, track: String(number), disc: '', albumartist: 'Various Artists' }
    return {
      file: `${dir}/${grammarFileName(layout, { artist, album, title, number })}.mp3`,
      tags,
      duration: original.duration,
      recording: original.recording,
      truth: { title, artist, album, track: number, disc: 0 },
      damaged: {},
    }
  })
  const folder = { split, kind: 'edition', layout: layout.name, damage: 'clean', dir, tracks }
  for (const track of tracks) track.evidence = evidenceOf(track, folder, tracks)
  return [folder]
}

// The truth written in another copy's tags is evidence too: the catalog holds them as one recording.
function copyEvidence(folders) {
  const byRecording = new Map()
  for (const track of folders.flatMap((folder) => folder.tracks))
    byRecording.set(track.recording, [...(byRecording.get(track.recording) ?? []), track])
  for (const copies of byRecording.values()) {
    if (copies.length < 2) continue
    for (const track of copies) {
      for (const field of ['title', 'artist']) {
        const truth = track.truth[field]
        if (copies.some((other) => other !== track && Object.values(other.tags).some((value) => writes(value, truth))))
          track.evidence[field] = [...new Set([...track.evidence[field], 'copies'])]
      }
    }
  }
}

// seeds: one library per seed; albums: folders per split per seed. Returns { version, folders }.
// One more album of a split, drawn again while its folder is one an album already has: two albums never share a folder.
function freshFolders(split, t, base, used) {
  for (;;) {
    const drawn = folders(split, t, base)
    if (drawn.every((folder) => !used.has(folder.dir))) {
      for (const folder of drawn) used.add(folder.dir)
      return drawn
    }
  }
}

export function generateLibrary({ seed = 1, albums = 100, root = '/lab' } = {}) {
  const all = [],
    used = new Set()
  for (const [index, split] of SPLITS.entries()) {
    const t = tools(random(seed * SPLITS.length + index))
    const made = []
    for (let n = 0; n < albums; n++) made.push(...freshFolders(split, t, `${root}/${seed}/${split}`, used))
    all.push(...made, ...duplicates(split, t, `${root}/${seed}/${split}`, made))
    if (split === 'dev') all.push(...editions(split, t, `${root}/${seed}/${split}`, made))
  }
  const t = tools(random(seed * SPLITS.length + CLEAN_STREAM))
  for (let n = 0; n < albums; n++) all.push(...freshFolders(CLEAN, t, `${root}/${seed}/${CLEAN}`, used))
  const transfer = tools(random(seed * SPLITS.length + TRANSFER_STREAM)),
    made = []
  for (let n = 0; n < albums; n++) made.push(...freshFolders(TRANSFER, transfer, `${root}/${seed}/${TRANSFER}`, used))
  all.push(
    ...made,
    ...duplicates(TRANSFER, transfer, `${root}/${seed}/${TRANSFER}`, made),
    ...editions(TRANSFER, transfer, `${root}/${seed}/${TRANSFER}`, made),
  )
  copyEvidence(all)
  return { version: GENERATOR_VERSION, seed, folders: all }
}
