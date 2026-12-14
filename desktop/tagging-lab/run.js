// The tagging lab: measures how well Kept repairs titles and artists, and whether a change is worth keeping.
//
//   node tagging-lab/run.js                                       seeds 1-3, scored
//   node tagging-lab/run.js --compare tagging-lab/baseline.json   deltas on the same seeds and a keep or skip verdict
//   node tagging-lab/run.js --write-baseline tagging-lab/baseline.json
//   node tagging-lab/run.js --seeds 11,12,13 --albums 150         other libraries, to check a gain is not one library's luck
//   node tagging-lab/run.js --library <folder> --key <answer-key.json>   a real library, local only
//
// A real library prints totals only: no names, paths or tags. Its answer key lists the tracks someone
// checked, { tracks: { 'relative/path.mp3': { title?, artist? } } }; every other track counts as unknown,
// and only how often Kept changes something there is reported.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { GENERATOR_VERSION, generateLibrary } from './generate.js'
import { REVIEW_FIELDS, fileInfo, reviewFolder } from './review.js'
import { OFFER_TOP, score } from './score.js'

const AUDIO = /\.(mp3|flac|m4a|ogg|opus|wma|wav|aac|aiff|ape|wv)$/i
export const DEFAULT_SEEDS = [1, 2, 3]
export const DEFAULT_ALBUMS = 100
// Better: a share up by this much. Worse: a share down by LOSS, a rate per 100 up by HARM_PER_100,
// noise up by HARM_NOISE per 100 fields, or calibration off by HARM_ECE more.
export const GAIN = 0.01
export const LOSS = 0.002
export const HARM_PER_100 = 0.5
export const HARM_NOISE = 5
export const HARM_ECE = 0.05
const DIGITS = 1000

// Tagsmith's sources as they are now, never an earlier build: a change to its rules must be what is measured.
const loadTagsmith = () => import('../../tagsmith/src/read.ts')

export async function scoreSynthetic({ seeds = DEFAULT_SEEDS, albums = DEFAULT_ALBUMS } = {}) {
  const tagsmith = await loadTagsmith()
  const records = []
  for (const seed of seeds) {
    for (const folder of generateLibrary({ seed, albums }).folders) {
      const reviews = reviewFolder(tagsmith, folder.dir, folder.tracks.map(fileInfo))
      for (const track of folder.tracks) {
        const { raw, shown, fields } = reviews.get(track.file)
        for (const field of REVIEW_FIELDS) {
          records.push({ split: folder.split, field, truth: track.truth[field], raw: raw[field], shown: shown[field], comparison: fields[field], damage: track.damaged[field], evidence: track.evidence[field] })
        }
      }
    }
  }
  return { config: { generator: GENERATOR_VERSION, seeds, albums, offerTop: OFFER_TOP }, ...score(records) }
}

function audioFolders(root) {
  const folders = new Map()
  const walk = dir => {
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
  const slash = text => text.split(path.sep).join('/').normalize('NFC')
  const entries = Object.entries(tracks ?? {}).map(([listed, answer]) => [slash(listed), answer])
  const fits = (listed, key) => listed === key || key.endsWith(`/${listed}`)
  const keys = files.map(slash)
  const unique = new Set(entries.filter(([listed]) => keys.filter(key => fits(listed, key)).length === 1).map(([listed]) => listed))
  return relative => {
    const key = slash(relative)
    const exact = entries.find(([listed]) => listed === key)
    if (exact) return unique.has(exact[0]) ? exact[1] : undefined
    const ends = entries.filter(([listed]) => fits(listed, key))
    return ends.length === 1 && unique.has(ends[0][0]) ? ends[0][1] : undefined
  }
}

export async function scoreLibrary({ library, key }) {
  const tagsmith = await loadTagsmith()
  const folders = audioFolders(library)
  const answerFor = answerFinder(JSON.parse(readFileSync(key, 'utf8')).tracks, [...folders.values()].flat().map(file => path.relative(library, file)))
  const records = []
  for (const [dir, files] of folders) {
    const infos = []
    for (const file of files) { try { infos.push(await tagsmith.readTags(file)) } catch { /* unreadable: left out */ } }
    // The app counts the folder's audio files before reading them, unreadable ones included.
    const reviews = reviewFolder(tagsmith, dir, infos, files.length)
    for (const info of infos) {
      const answer = answerFor(path.relative(library, info.path)), { raw, shown, fields } = reviews.get(info.path)
      for (const field of REVIEW_FIELDS) {
        // A real library has no generator to say where the truth survives: every checked field counts as recoverable.
        records.push({ split: answer ? 'checked' : 'unchecked', field, truth: answer?.[field], raw: raw[field], shown: shown[field], comparison: fields[field], evidence: ['answer-key'] })
      }
    }
  }
  return score(records)
}

const sameConfig = (a, b) => JSON.stringify(a ?? {}) === JSON.stringify(b ?? {})

// Keep a change when some split improves and no split gets worse. The same rule guards CI.
export function verdict(base, next) {
  if (!sameConfig(base.config, next.config)) throw new Error(`Not comparable: the baseline was measured on ${JSON.stringify(base.config)}, this run on ${JSON.stringify(next.config)}`)
  const rows = [], reasons = []
  let better = false
  for (const split of Object.keys(next.splits)) {
    const a = base.splits[split], b = next.splits[split]
    if (!a) continue
    const delta = name => Math.round(((b[name] ?? 0) - (a[name] ?? 0)) * DIGITS) / DIGITS
    const row = { split }
    for (const name of ['fix', 'fixAll', 'offer', 'wrong100', 'partial100', 'miscased100', 'false100', 'noise100', 'ece']) row[name] = delta(name)
    rows.push(row)
    if (row.fix >= GAIN || row.offer >= GAIN || row.fixAll >= GAIN) better = true
    for (const name of ['fix', 'fixAll', 'offer']) if (row[name] <= -LOSS) reasons.push(`${split} ${name} ${row[name]}`)
    for (const name of ['wrong100', 'miscased100', 'false100']) if (row[name] > HARM_PER_100) reasons.push(`${split} ${name} +${row[name]}`)
    if (row.noise100 > HARM_NOISE) reasons.push(`${split} noise100 +${row.noise100}`)
    // Calibration with nothing measured on one side is not compared.
    if (a.eceN && b.eceN && row.ece > HARM_ECE) reasons.push(`${split} ece +${row.ece}`)
  }
  const worse = reasons.length > 0
  return { keep: better && !worse, better, worse, reasons, rows }
}

function print(result) {
  const percent = value => `${(value * 100).toFixed(1)}%`
  const rate = value => value.toFixed(2).padStart(6)
  console.log('split      damaged  recoverable  fix     fixAll  offer   wrong  partial  miscased  false (case)  noise   ece (n)')
  for (const [split, s] of Object.entries(result.splits)) {
    console.log(`${split.padEnd(10)} ${String(s.damaged).padStart(7)}  ${String(s.recoverable).padStart(11)}  ${percent(s.fix).padStart(6)}  ${percent(s.fixAll).padStart(6)}  ${percent(s.offer).padStart(6)}  ${rate(s.wrong100)}  ${rate(s.partial100 ?? 0)}   ${rate(s.miscased100)}  ${rate(s.false100)} (${s.falseCosmetic})  ${rate(s.noise100)}  ${s.ece === undefined ? '-' : s.ece.toFixed(3)} (${s.eceN})${s.unknown ? `  unknown fields changed: ${s.unknownChanged} (${s.unknownCosmetic} case-only)` : ''}`)
  }
  console.log('(wrong, partial, miscased, false: per 100 damaged or healthy fields; noise: wrong options per 100 fields)')
  for (const [title, table] of [['damage', result.damage], ['evidence', result.evidence]]) {
    for (const [split, classes] of Object.entries(table ?? {})) {
      // The holdout's damage is sealed: its names are not shown to whoever reads this output.
      if (title === 'damage' && split === 'holdout') continue
      console.log(`\n${split} by ${title}:`.padEnd(42) + 'recoverable  fix     offer   wrong')
      for (const [name, s] of Object.entries(classes).sort((a, b) => b[1].damaged - a[1].damaged)) {
        console.log(`  ${name.padEnd(38)} ${String(s.recoverable).padStart(5)}/${String(s.damaged).padEnd(5)} ${percent(s.fix).padStart(6)}  ${percent(s.offer).padStart(6)}  ${s.wrong + s.miscased}`)
      }
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { values } = parseArgs({ options: { seeds: { type: 'string' }, albums: { type: 'string' }, library: { type: 'string' }, key: { type: 'string' }, compare: { type: 'string' }, json: { type: 'string' }, 'write-baseline': { type: 'string' }, quiet: { type: 'boolean' } } })
  const result = values.library ? await scoreLibrary({ library: values.library, key: values.key })
    : await scoreSynthetic({ seeds: values.seeds ? values.seeds.split(',').map(Number) : DEFAULT_SEEDS, albums: Number(values.albums ?? DEFAULT_ALBUMS) })
  print(values.library || values.quiet ? { splits: result.splits } : result)
  // The holdout's damage names stay sealed in what is written too.
  if (values.json) writeFileSync(values.json, `${JSON.stringify({ ...result, damage: { ...result.damage, holdout: undefined } }, null, 2)}\n`)
  if (values['write-baseline']) writeFileSync(values['write-baseline'], `${JSON.stringify({ config: result.config, splits: result.splits }, null, 2)}\n`)
  if (values.compare) {
    const { keep, reasons, rows } = verdict(JSON.parse(readFileSync(values.compare, 'utf8')), result)
    console.log('\nchange against the baseline')
    for (const { split, ...row } of rows) console.log(`  ${split.padEnd(10)} ${Object.entries(row).map(([name, value]) => `${name} ${value}`).join('  ')}`)
    console.log(keep ? '\nverdict: KEEP' : `\nverdict: SKIP${reasons.length ? ` (${reasons.join(', ')})` : ' (no split improved)'}`)
  }
}
