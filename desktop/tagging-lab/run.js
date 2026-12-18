// The tagging lab: measures how well Kept repairs titles and artists, and whether a change is worth keeping.
//
//   node tagging-lab/run.js                                       seeds 1-3, scored
//   node tagging-lab/run.js --compare tagging-lab/baseline.json   deltas on the same seeds and a keep or skip verdict
//   node tagging-lab/run.js --write-baseline tagging-lab/baseline.json
//   node tagging-lab/run.js --seeds 11,12,13 --albums 150         other libraries, to check a gain is not one library's luck
//   node tagging-lab/run.js --online                                with MusicBrainz allowed: the lab's invented one
//   node tagging-lab/run.js --without album-artist,album-consensus  the same without some rules, against a baseline:
//                                                                  what a rule earns, by what is lost without it
//   node tagging-lab/run.js --library <folder> [--key <answer-key.json>]   a real library, local only
//
// A real library prints totals only: no names, paths or tags. Its answer key lists the tracks someone
// checked, { tracks: { 'relative/path.mp3': { title?, artist? } } } (split checked); every other track counts as
// unknown, and only how often Kept changes something there is reported. Without a key it is still measured two ways:
// real-clean takes every track whose title and artist say something as right and counts what Kept changes there;
// self-damage damages those tags in memory the way the dev library is damaged and scores the repair, so the
// library's own layouts are tested. Both score reproducing what was written, which is not always the truth.
//
// Every synthetic run is a look at the holdout: it is logged, uncommitted, in fixtures/local/, and a warning is
// printed past HOLDOUT_LOOK_BUDGET looks at one holdout. Decide a change before looking, not after.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { hashAudioPayload } from '../audio-payload.js'
import { tagObservations } from '../../shared/catalog-projection.js'
import { MAX_COPIES, byPlace, trackNumber } from '../../shared/suggestion-sources.js'
import { isJunk } from '../../shared/tag-repair.js'
import { DAMAGES, GENERATOR_VERSION, devDamage, evidenceOf, generateLibrary, random, tools } from './generate.js'
import { REVIEW_FIELDS, UNKNOWN_ARTIST, catalogShown, fileInfo, localCandidates, reviewFolder } from './review.js'
import { inventedProvider } from './provider.js'
import { createMusicBrainz } from '../musicbrainz.js'
import { albumReleaseCandidates, wantsRelease } from '../../shared/release-suggestions.js'
import { OFFER_TOP, score } from './score.js'

const AUDIO = /\.(mp3|flac|m4a|ogg|opus|wma|wav|aac|aiff|ape|wv)$/i
export const DEFAULT_SEEDS = [1, 2, 3, 4, 5]
export const DEFAULT_ALBUMS = 100
// Better: a share up by this much. Worse: a share down by LOSS, a rate per 100 up by HARM_PER_100,
// noise up by HARM_NOISE per 100 fields, or calibration off by HARM_ECE more.
export const GAIN = 0.01
export const LOSS = 0.002
export const HARM_PER_100 = 0.5
export const HARM_NOISE = 5
export const HARM_ECE = 0.05
// Calibration is compared only where both sides measured at least this many top options.
const MIN_CALIBRATED = 30
// A change kept only for being safer: harm (wrong, miscased, false) per 100 known fields falls by SAFETY_GAIN in a
// split, the fall holds across libraries, and harm rises in no split; no fix, fixAll or offer falls by more than
// SAFETY_LOSS; and every fix lost (recoverable or not) is paid for by SAFETY_RATIO harms avoided in its split, so it
// beats abstaining everywhere.
export const SAFETY_GAIN = 0.25
export const SAFETY_LOSS = 0.005
export const SAFETY_RATIO = 2
// A gain must hold across libraries: the mean of the per-seed gains, less SPREAD standard errors, stays above zero.
export const SPREAD = 2
const MIN_PAIRED = 3
// Outcomes may not depend on the order a scan lists files in: any rise is harm.
export const HARM_UNSTABLE = 0
const DIGITS = 1000
const HOLDOUT_LOOK_BUDGET = 40
const HERE = path.dirname(fileURLToPath(import.meta.url))
// One log for every worktree of the checkout, beside the main one's git directory.
const commonRoot = () => {
  try {
    return path.dirname(
      path.resolve(
        HERE,
        execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: HERE, encoding: 'utf8' }).trim(),
      ),
    )
  } catch {
    return path.join(HERE, '../..')
  }
}
const LOOKS = path.join(commonRoot(), 'fixtures/local/tagging-lab-looks.jsonl')
const FORWARD = 'forward',
  REVERSED = 'reversed'
// Self-damage: how many damaged versions of a real library are scored, and how much of a folder is damaged.
const SELF_SEEDS = [1, 2, 3]
const SELF_STREAM = 104729
const SELF_PARTIAL_SHARE = 0.3
const SELF_PARTIAL_DAMAGE = 0.6

// Tagsmith's sources as they are now, never an earlier build: a change to its rules must be what is measured.
const loadTagsmith = () => import('../../tagsmith/src/read.ts')

// The catalog holds copies of one recording (the same audio, tagged apart) as one asset and names it as the app's
// projection does from all of them, scanned in path order or its reverse. tracks: [{ file, recording, tags }].
// Returns, per file of a recording with copies, that { title, artist }.
const NAMES = ['title', 'artist']
export function copyNames(tracks, order = FORWARD) {
  const count = new Map()
  for (const track of tracks) count.set(track.recording, (count.get(track.recording) ?? 0) + 1)
  const copied = tracks.filter((track) => count.get(track.recording) > 1).sort((a, b) => (a.file < b.file ? -1 : 1))
  if (order === REVERSED) copied.reverse()
  // The music server names a file whose title is blank by its name, and files a blank artist as unknown, before the
  // catalog ranks the copies.
  const scanned = copied.map(({ file, recording, tags }) => ({
    assetId: recording,
    path: file,
    track: trackNumber(tags.track),
    tags: {
      title: tags.title?.trim() || path.basename(file, path.extname(file)),
      artist: tags.artist?.trim() || UNKNOWN_ARTIST,
      album: tags.album,
      albumArtist: tags.albumartist,
      year: Number(tags.year) || undefined,
    },
  }))
  const named = new Map()
  for (const { subject, field, value } of tagObservations(scanned, () => undefined))
    if (NAMES.includes(field)) named.set(subject.id, { ...named.get(subject.id), [field]: value })
  return new Map(copied.map((track) => [track.file, named.get(track.recording) ?? {}]))
}

const outcome = (review, field) => review.fields[field].suggested ?? review.shown[field]

// Every folder reviewed with its files in scan order, or the same library scanned the other way round.
// folders: [{ dir, files, tracks: [{ file, recording, info }] }]. Returns reviews by file path.
// A recording with copies has one review: it pools what the local source reads in each copy's folder (the app's
// suggestion job reads every available copy, track-suggestions.js).
// Every folder's local answers, read once (the local source sorts a folder's files, so the order does not matter),
// and per file of a recording with copies the answers its one review pools: those of the files the app's job reads,
// the first 1 + MAX_COPIES in path order (suggestion-store.js localFiles), whichever of them the file is.
function localAnswers(tagsmith, folders) {
  const byFolder = new Map(
    folders.map((folder) => [
      folder.dir,
      localCandidates(
        tagsmith,
        folder.dir,
        folder.tracks.map((track) => track.info),
        folder.files,
      ),
    ]),
  )
  const local = new Map([...byFolder.values()].flatMap((answers) => [...answers]))
  const byRecording = new Map(),
    tracks = folders.flatMap((folder) => folder.tracks)
  for (const track of tracks)
    byRecording.set(track.recording, [...(byRecording.get(track.recording) ?? []), track.file])
  const read = (files) =>
    [...files]
      .sort(byPlace)
      .slice(0, 1 + MAX_COPIES)
      .map((file) => local.get(file) ?? [])
  const copies = new Map(
    tracks
      .filter((track) => byRecording.get(track.recording).length > 1)
      .map((track) => [track.file, read(byRecording.get(track.recording))]),
  )
  return { byFolder, copies }
}

function reviewLibrary(tagsmith, folders, order, { byFolder, copies } = localAnswers(tagsmith, folders), options = {}) {
  const assets = copyNames(
    folders.flatMap((folder) =>
      folder.tracks.map(({ file, recording, info }) => ({ file, recording, tags: info.tags })),
    ),
    order,
  )
  const reviews = new Map()
  for (const folder of folders) {
    const infos = folder.tracks.map((track) => track.info)
    for (const [file, review] of reviewFolder(
      tagsmith,
      folder.dir,
      order === REVERSED ? infos.reverse() : infos,
      folder.files,
      assets,
      copies,
      byFolder.get(folder.dir),
      options,
    ))
      reviews.set(file, review)
  }
  return reviews
}

// Records for one library: each track's fields, judged, and whether scanning the other way round changes them.
// folders as reviewLibrary takes them, each track with { truth, damaged, evidence } and folder with its split.
function libraryRecords(tagsmith, folders, options = {}) {
  const answers = localAnswers(tagsmith, folders)
  const forward = reviewLibrary(tagsmith, folders, FORWARD, answers, options),
    reversed = reviewLibrary(tagsmith, folders, REVERSED, answers, options)
  return folders.flatMap((folder) =>
    folder.tracks.flatMap((track) =>
      REVIEW_FIELDS.map((field) => {
        const review = forward.get(track.file)
        return {
          split: folder.split,
          field,
          truth: track.truth[field],
          raw: review.raw[field],
          named: review.named[field],
          shown: review.shown[field],
          comparison: review.fields[field],
          damage: track.damaged?.[field],
          evidence: track.evidence?.[field],
          unstable: outcome(review, field) !== outcome(reversed.get(track.file), field),
        }
      }),
    ),
  )
}

// Each folder as the catalog shows it as one album: its most common album tag and album artist, and its tracks.
function albumOf(folder) {
  const common = (values) => {
    const counts = new Map()
    for (const value of values.filter((item) => !isJunk(item))) counts.set(value, (counts.get(value) ?? 0) + 1)
    return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0]
  }
  const tracks = folder.tracks.map((track) => ({
    id: track.file,
    ...catalogShown(track.info),
    duration: track.duration ?? track.info.duration,
    track: trackNumber(track.info.tags.track),
    disc: trackNumber(track.info.tags.disc),
  }))
  return {
    title: common(folder.tracks.map((track) => track.info.tags.album)),
    artist:
      common(folder.tracks.map((track) => track.info.tags.albumartist)) ?? common(tracks.map((track) => track.artist)),
    tracks,
  }
}

// MusicBrainz's answers by album for every track the app would ask about, from a provider (the lab's invented one).
// asked: counts what was asked and answered, when given.
async function onlineAnswers(provider, folders, asked = { tracks: 0, answered: 0 }) {
  const answers = new Map()
  for (const folder of folders) {
    const album = albumOf(folder)
    for (const own of album.tracks) {
      if (!wantsRelease(album, own)) continue
      const candidates = await albumReleaseCandidates(provider, album, own)
      answers.set(own.id, candidates)
      asked.tracks += 1
      if (candidates.length) asked.answered += 1
    }
  }
  return answers
}

// online: ask the lab's invented MusicBrainz, as the app does when the user allows it.
export async function scoreSynthetic({
  seeds = DEFAULT_SEEDS,
  albums = DEFAULT_ALBUMS,
  without = [],
  online = false,
} = {}) {
  const tagsmith = await loadTagsmith()
  const records = [],
    bySeed = {}
  for (const seed of seeds) {
    const folders = generateLibrary({ seed, albums }).folders.map((folder) => ({
      ...folder,
      files: folder.tracks.length,
      tracks: folder.tracks.map((track) => ({ ...track, info: fileInfo(track) })),
    }))
    const answers = online ? await onlineAnswers(inventedProvider(folders, seed), folders) : new Map()
    const seeded = libraryRecords(tagsmith, folders, { without, online: answers })
    bySeed[seed] = score(seeded).splits
    records.push(...seeded)
  }
  return {
    config: { generator: GENERATOR_VERSION, seeds, albums, offerTop: OFFER_TOP, ...(online ? { online: true } : {}) },
    ...score(records),
    bySeed,
  }
}

function audioFolders(root) {
  const folders = new Map()
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (AUDIO.test(entry.name)) folders.set(dir, [...(folders.get(dir) ?? []), full])
    }
  }
  walk(root)
  return folders
}

// The answer for each file of the library: the entry naming its own path, or else the one entry its path ends
// with. An entry that fits several files labels none of them, and a file that fits several entries gets none.
export function answerFinder(tracks, files) {
  const slash = (text) => text.split(path.sep).join('/').normalize('NFC')
  const entries = Object.entries(tracks ?? {}).map(([listed, answer]) => [slash(listed), answer])
  const fits = (listed, key) => listed === key || key.endsWith(`/${listed}`)
  const keys = files.map(slash)
  const unique = new Set(
    entries.filter(([listed]) => keys.filter((key) => fits(listed, key)).length === 1).map(([listed]) => listed),
  )
  return (relative) => {
    const key = slash(relative)
    const exact = entries.find(([listed]) => listed === key)
    if (exact) return unique.has(exact[0]) ? exact[1] : undefined
    const ends = entries.filter(([listed]) => fits(listed, key))
    return ends.length === 1 && unique.has(ends[0][0]) ? ends[0][1] : undefined
  }
}

// A title and artist that say something are taken as right: neither junk nor dressed as a file name.
const ADORNED = /^\s*\d{1,3}\s*[-–._)]|\.(?:mp3|flac|m4a|ogg|opus|wav)\s*$/i
const intact = (tags) =>
  !isJunk(tags.title) && !isJunk(tags.artist) && tags.artist.trim() !== UNKNOWN_ARTIST && !ADORNED.test(tags.title)

// The library as reviewLibrary takes it: tags read by Tagsmith, copies found by the app's own audio hash.
async function readLibrary(tagsmith, library) {
  const folders = []
  for (const [dir, files] of audioFolders(library)) {
    const tracks = []
    for (const file of files) {
      try {
        tracks.push({
          file,
          info: await tagsmith.readTags(file),
          recording: (await hashAudioPayload(file)).contentHash,
        })
      } catch {
        /* unreadable: left out */
      }
    }
    // The app counts the folder's audio files before reading them, unreadable ones included.
    folders.push({ dir, files: files.length, tracks })
  }
  return folders
}

// The library with its intact tags damaged in memory, as the dev library is damaged. Returns folders split
// self-damage, each intact track with truth, damaged and evidence; the others are unknown.
function selfDamaged(library, folders, seed) {
  return folders.map((folder, index) => {
    const t = tools(random(seed * SELF_STREAM + index))
    const harm = t.pick(DAMAGES),
      partial = harm !== 'clean' && t.chance(SELF_PARTIAL_SHARE)
    const tracks = folder.tracks.map((track, number) => {
      const tags = { ...track.info.tags }
      if (!intact(tags)) return { ...track, tags, truth: {} }
      const truth = { title: tags.title, artist: tags.artist },
        here = harm === 'mixed' ? t.pick(DAMAGES.filter((item) => item !== 'clean' && item !== 'mixed')) : harm
      const touched =
        !partial || t.chance(SELF_PARTIAL_DAMAGE) ? devDamage(here, tags, t, Number(tags.track) || number + 1) : []
      return {
        ...track,
        info: { ...track.info, tags },
        tags,
        truth,
        damaged: Object.fromEntries(touched.map((field) => [field, here])),
      }
    })
    // Evidence is read against the folder's path inside the library, not where the library lies.
    const relative = { dir: path.relative(library, folder.dir) }
    // Every readable sibling's tags, as the repair reads them, but never the track itself.
    for (const track of tracks)
      if (track.truth.title)
        track.evidence = evidenceOf(
          { ...track, file: path.relative(library, track.file) },
          relative,
          tracks.filter((other) => other !== track),
        )
    return { ...folder, split: 'self-damage', tracks }
  })
}

// The most requests a real library's online run may send: one album search and a few releases per album, at
// MusicBrainz's rate of one a second.
const LIBRARY_REQUEST_BUDGET = 200

// online: ask MusicBrainz itself by album, as the app does when the user allows it. What it answers is kept in memory
// for the run only, and only counts are reported.
export async function scoreLibrary({ library, key, online = false }) {
  const tagsmith = await loadTagsmith()
  const provider = online ? createMusicBrainz({ budget: LIBRARY_REQUEST_BUDGET }) : undefined
  const asked = { tracks: 0, answered: 0 }
  const recordsOf = async (folders) =>
    libraryRecords(tagsmith, folders, { online: provider ? await onlineAnswers(provider, folders, asked) : new Map() })
  const folders = await readLibrary(tagsmith, library)
  const answerFor = key
    ? answerFinder(
        JSON.parse(readFileSync(key, 'utf8')).tracks,
        folders.flatMap((folder) => folder.tracks.map((track) => path.relative(library, track.file))),
      )
    : () => undefined
  // A real library has no generator to say where the truth survives: every checked field counts as recoverable.
  const checked = folders.map((folder) => ({
    ...folder,
    split: 'checked',
    tracks: folder.tracks.map((track) => {
      const answer = answerFor(path.relative(library, track.file))
      return { ...track, truth: answer ?? {}, evidence: { title: ['answer-key'], artist: ['answer-key'] } }
    }),
  }))
  const clean = folders.map((folder) => ({
    ...folder,
    split: 'real-clean',
    tracks: folder.tracks.map((track) => ({
      ...track,
      truth: intact(track.info.tags) ? { title: track.info.tags.title, artist: track.info.tags.artist } : {},
    })),
  }))
  const records = [...(key ? await recordsOf(checked) : []), ...(await recordsOf(clean))]
  for (const seed of SELF_SEEDS) records.push(...(await recordsOf(selfDamaged(library, folders, seed))))
  const copies = new Map()
  for (const folder of folders)
    for (const track of folder.tracks) copies.set(track.recording, (copies.get(track.recording) ?? 0) + 1)
  return {
    ...score(records),
    library: {
      folders: folders.length,
      files: folders.reduce((sum, folder) => sum + folder.tracks.length, 0),
      copied: [...copies.values()].filter((count) => count > 1).length,
      ...(provider ? { asked, requests: provider.requests() } : {}),
    },
  }
}

// The same libraries, measured the same way. Whether MusicBrainz was allowed is not compared: a change that asks it
// is measured against what the tagger did without it.
const libraries = ({ online, ...config } = {}) => config
const sameConfig = (a, b) => JSON.stringify(libraries(a)) === JSON.stringify(libraries(b))

// The lower bound of a gain over libraries: the per-seed gains' mean less SPREAD standard errors. Undefined when
// fewer than MIN_PAIRED seeds were measured on both sides, which is too little to keep a change on.
export function pairedLow(base, next, split, name) {
  const seeds = Object.keys(next.bySeed ?? {}).filter(
    (seed) => base.bySeed?.[seed]?.[split] && next.bySeed[seed][split],
  )
  if (seeds.length < MIN_PAIRED) return undefined
  const gains = seeds.map((seed) => (next.bySeed[seed][split][name] ?? 0) - (base.bySeed[seed][split][name] ?? 0))
  const mean = gains.reduce((sum, gain) => sum + gain, 0) / gains.length
  const variance = gains.reduce((sum, gain) => sum + (gain - mean) ** 2, 0) / (gains.length - 1)
  return mean - SPREAD * Math.sqrt(variance / gains.length)
}

// Keep a change when some split improves and no split gets worse (route gain), or when it only makes Kept safer at
// a bounded cost in fixes (route safety). The same rule guards CI.
export function verdict(base, next) {
  if (!sameConfig(base.config, next.config))
    throw new Error(
      `Not comparable: the baseline was measured on ${JSON.stringify(base.config)}, this run on ${JSON.stringify(next.config)}`,
    )
  const rows = [],
    reasons = [],
    losses = []
  let better = false,
    safer = false,
    affordable = true,
    level = true
  for (const split of Object.keys(next.splits)) {
    const a = base.splits[split],
      b = next.splits[split]
    if (!a) continue
    // Gates read the exact change; the row shows it rounded.
    const change = {},
      row = { split }
    for (const name of [
      'fix',
      'fixAll',
      'offer',
      'wrong100',
      'partial100',
      'miscased100',
      'false100',
      'noise100',
      'unstable100',
      'bulkMiss100',
      'harm100',
      'ece',
      'eceOver',
    ]) {
      change[name] = (b[name] ?? 0) - (a[name] ?? 0)
      row[name] = Math.round(change[name] * DIGITS) / DIGITS
    }
    rows.push(row)
    const holds = (name) => pairedLow(base, next, split, name) > 0
    if (['fix', 'offer', 'fixAll'].some((name) => change[name] >= GAIN && holds(name))) better = true
    if (change.unstable100 > HARM_UNSTABLE) reasons.push(`${split} unstable100 +${row.unstable100}`)
    for (const name of ['fix', 'fixAll', 'offer'])
      if (change[name] <= -LOSS) losses.push(`${split} ${name} ${row[name]}`)
    for (const name of ['wrong100', 'miscased100', 'false100', 'bulkMiss100'])
      if (change[name] > HARM_PER_100) reasons.push(`${split} ${name} +${row[name]}`)
    if (change.noise100 > HARM_NOISE) reasons.push(`${split} noise100 +${row.noise100}`)
    // Calibration with too little measured on one side is not compared; only over-confidence is harm.
    if (a.eceN >= MIN_CALIBRATED && b.eceN >= MIN_CALIBRATED && change.eceOver > HARM_ECE)
      reasons.push(`${split} eceOver +${row.eceOver}`)
    // The safety route: harm falls in some split, holding across libraries, and rises in none.
    if (-change.harm100 >= SAFETY_GAIN && pairedLow(next, base, split, 'harm100') > 0) safer = true
    if (change.harm100 > 0) level = false
    const avoided = a.wrong + a.miscased + a.falseChanges - (b.wrong + b.miscased + b.falseChanges)
    const lost = Math.max((a.fixed ?? 0) - (b.fixed ?? 0), (a.fixedAll ?? 0) - (b.fixedAll ?? 0))
    if (
      ['fix', 'fixAll', 'offer'].some((name) => change[name] < -SAFETY_LOSS) ||
      lost > Math.max(0, avoided) / SAFETY_RATIO
    )
      affordable = false
  }
  const worse = reasons.length + losses.length > 0
  const route =
    !reasons.length && better && !losses.length
      ? 'gain'
      : !reasons.length && safer && level && affordable
        ? 'safety'
        : undefined
  return { keep: route !== undefined, route, better, safer, worse, reasons: [...reasons, ...losses], rows }
}

function print(result) {
  const percent = (value) => `${(value * 100).toFixed(1)}%`
  const rate = (value) => value.toFixed(2).padStart(6)
  console.log(
    'split        damaged  recoverable  fix     fixAll  offer   wrong  partial  miscased  false (case)  noise  unstable  ece (n)',
  )
  for (const [split, s] of Object.entries(result.splits)) {
    console.log(
      `${split.padEnd(12)} ${String(s.damaged).padStart(7)}  ${String(s.recoverable).padStart(11)}  ${percent(s.fix).padStart(6)}  ${percent(s.fixAll).padStart(6)}  ${percent(s.offer).padStart(6)}  ${rate(s.wrong100)}  ${rate(s.partial100 ?? 0)}   ${rate(s.miscased100)}  ${rate(s.false100)} (${s.falseCosmetic})  ${rate(s.noise100)}  ${rate(s.unstable100 ?? 0)}  ${s.ece === undefined ? '-' : s.ece.toFixed(3)} (${s.eceN})${s.unknown ? `  unknown fields changed: ${s.unknownChanged} (${s.unknownCosmetic} case-only)` : ''}`,
    )
  }
  console.log(
    '(wrong, partial, miscased, false: per 100 damaged or healthy fields; noise: wrong options per 100 fields; unstable: per 100 fields)',
  )
  console.log('\nrecoverable fields not fixed:')
  for (const [split, s] of Object.entries(result.splits))
    if (s.recoverable)
      console.log(
        `  ${split.padEnd(12)} absent ${s.absent}  outranked ${s.outranked}  unsure ${s.unsure}  (of ${s.recoverable - s.fixed})`,
      )
  for (const [title, table] of [
    ['damage', result.damage],
    ['evidence', result.evidence],
  ]) {
    for (const [split, classes] of Object.entries(table ?? {})) {
      // The holdout's damage is sealed: its names are not shown to whoever reads this output.
      if (title === 'damage' && split === 'holdout') continue
      console.log(`\n${split} by ${title}:`.padEnd(42) + 'recoverable  fix     offer   wrong')
      for (const [name, s] of Object.entries(classes).sort((a, b) => b[1].damaged - a[1].damaged)) {
        console.log(
          `  ${name.padEnd(38)} ${String(s.recoverable).padStart(5)}/${String(s.damaged).padEnd(5)} ${percent(s.fix).padStart(6)}  ${percent(s.offer).padStart(6)}  ${s.wrong + s.miscased}`,
        )
      }
    }
  }
  for (const [split, rules] of Object.entries(result.rules ?? {})) {
    console.log(`\n${split} changes by rule:`.padEnd(62) + 'changes  fixed  wrong  miscased  partial  false')
    for (const [rule, c] of Object.entries(rules).sort((a, b) => b[1].changes - a[1].changes)) {
      console.log(
        `  ${rule.slice(0, 58).padEnd(58)} ${String(c.changes).padStart(7)}  ${String(c.fixed).padStart(5)}  ${String(c.wrong).padStart(5)}  ${String(c.miscased).padStart(8)}  ${String(c.partial).padStart(7)}  ${String(c.falseChanges).padStart(5)}`,
      )
    }
  }
}

// One more look at the holdout, logged where it is never committed. Returns how many this holdout has had.
function logLook(seeds) {
  const holdout = createHash('sha256')
    .update(readFileSync(path.join(HERE, 'sealed/holdout.js')))
    .digest('hex')
    .slice(0, DIGITS.toString().length + 1)
  let head = 'unknown'
  try {
    head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: HERE, encoding: 'utf8' }).trim()
  } catch {
    /* not a checkout */
  }
  try {
    mkdirSync(path.dirname(LOOKS), { recursive: true })
    appendFileSync(LOOKS, `${JSON.stringify({ at: new Date().toISOString(), head, seeds, holdout })}\n`)
    return readFileSync(LOOKS, 'utf8')
      .split('\n')
      .filter((line) => line && JSON.parse(line).holdout === holdout).length
  } catch {
    return undefined /* a read-only checkout: the look is not logged */
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { values } = parseArgs({
    options: {
      seeds: { type: 'string' },
      albums: { type: 'string' },
      library: { type: 'string' },
      key: { type: 'string' },
      compare: { type: 'string' },
      json: { type: 'string' },
      'write-baseline': { type: 'string' },
      quiet: { type: 'boolean' },
      without: { type: 'string' },
      online: { type: 'boolean' },
    },
  })
  // A real library's failure is reported without its message, which can hold a path or a tag.
  const result = values.library
    ? await scoreLibrary({ library: values.library, key: values.key, online: values.online }).catch((error) => {
        console.error(`library run failed: ${error?.code ?? error?.name ?? 'error'}`)
        process.exit(1)
      })
    : await scoreSynthetic({
        seeds: values.seeds ? values.seeds.split(',').map(Number) : DEFAULT_SEEDS,
        albums: Number(values.albums ?? DEFAULT_ALBUMS),
        without: values.without ? values.without.split(',') : [],
        online: values.online,
      })
  if (values.library)
    console.log(
      `library: ${result.library.files} files in ${result.library.folders} folders, ${result.library.copied} recordings with copies`,
    )
  if (result.library?.asked)
    console.log(
      `by album: ${result.library.asked.tracks} tracks asked, ${result.library.asked.answered} answered, ${result.library.requests} requests`,
    )
  print(values.quiet ? { splits: result.splits } : result)
  if (!values.library) {
    const looks = logLook(result.config.seeds)
    console.log(
      `\nholdout looks: ${looks ?? 'not logged'}${looks > HOLDOUT_LOOK_BUDGET ? ` (past the budget of ${HOLDOUT_LOOK_BUDGET}: ask the reviewer for a fresh holdout)` : ''}`,
    )
  }
  // The holdout's damage names stay sealed in what is written too.
  if (values.json)
    writeFileSync(
      values.json,
      `${JSON.stringify({ ...result, damage: { ...result.damage, holdout: undefined } }, null, 2)}\n`,
    )
  if (values['write-baseline'])
    writeFileSync(
      values['write-baseline'],
      `${JSON.stringify({ config: result.config, splits: result.splits, bySeed: result.bySeed }, null, 2)}\n`,
    )
  if (values.compare) {
    const { keep, route, reasons, rows } = verdict(JSON.parse(readFileSync(values.compare, 'utf8')), result)
    console.log('\nchange against the baseline')
    for (const { split, ...row } of rows)
      console.log(
        `  ${split.padEnd(10)} ${Object.entries(row)
          .map(([name, value]) => `${name} ${value}`)
          .join('  ')}`,
      )
    console.log(
      keep
        ? `\nverdict: KEEP (${route})`
        : `\nverdict: SKIP${reasons.length ? ` (${reasons.join(', ')})` : ' (no split improved)'}`,
    )
  }
}
