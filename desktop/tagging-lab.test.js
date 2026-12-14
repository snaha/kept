import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { LAYOUTS, generateLibrary, writes } from './tagging-lab/generate.js'
import { answerFinder, scoreSynthetic, verdict } from './tagging-lab/run.js'
import { judge } from './tagging-lab/score.js'

const option = (value, confidence, current = false) => ({ value, confidence, current, sources: [], witnesses: 1 })
const comparison = (suggested, options) => ({ suggested, options, agreement: 'disagree' })

test('the lab library is the same for a seed and keeps the holdout layouts out of development', () => {
  const a = generateLibrary({ seed: 3, albums: 20 }), b = generateLibrary({ seed: 3, albums: 20 })
  assert.deepEqual(a, b)
  assert.notDeepEqual(a, generateLibrary({ seed: 4, albums: 20 }))
  for (const folder of a.folders.filter(item => item.split === 'dev' && item.kind !== 'copies')) assert.ok(LAYOUTS.includes(folder.layout))
  assert.ok(a.folders.some(folder => folder.damage === 'clean'), 'clean folders are the controls')
  assert.ok(a.folders.some(folder => folder.kind === 'multidisc') && a.folders.some(folder => folder.kind === 'copies'))
  const files = a.folders.flatMap(folder => folder.tracks.map(track => track.file))
  assert.equal(new Set(files).size, files.length, 'every file has its own path')
})

test('evidence is the truth written whole, in its own case', () => {
  assert.equal(writes('03 - Dawn Song', 'Dawn Song'), true)
  assert.equal(writes('03_Dawn_Song', 'Dawn Song'), true)
  assert.equal(writes('dawn song', 'Dawn Song'), false)
  assert.equal(writes('Dawn Songs', 'Dawn Song'), false, 'a fragment of a longer word is not evidence')
})

test('a field is judged by what the user ends up with, against what was there before Kept', () => {
  const fixed = judge({ truth: 'Dawn Song', raw: 'Track 3', shown: 'Track 3', comparison: comparison('Dawn Song', [option('Dawn Song', 0.8), option('Track 3', 0.6, true)]), evidence: ['file-name'] })
  assert.deepEqual([fixed.damaged, fixed.recoverable, fixed.fixed, fixed.offered, fixed.wrong], [true, true, true, true, false])
  const automatic = judge({ truth: 'Dawn Song', raw: 'Dawn Song.mp3', shown: 'Dawn Song', comparison: comparison(undefined, [option('Dawn Song', 0.8, true)]), evidence: ['tags'] })
  assert.equal(automatic.fixed, true, 'an automatic repair is a fix')
  const broken = judge({ truth: 'Dawn Song', raw: 'Dawn Song', shown: 'Dawn', comparison: comparison(undefined, [option('Dawn', 0.8, true)]) })
  assert.deepEqual([broken.damaged, broken.changed], [false, true], 'an automatic change to a right value is a false change')
  const miscased = judge({ truth: 'Dawn Song', raw: 'DAWN SONG', shown: 'DAWN SONG', comparison: comparison('Dawn song', [option('Dawn song', 0.8)]), evidence: ['file-name'] })
  assert.deepEqual([miscased.fixed, miscased.wrong, miscased.miscased], [false, false, true])
  const buried = judge({ truth: 'Dawn Song', raw: 'Track 3', shown: 'Track 3', comparison: comparison(undefined, [option('A', 0.4), option('B', 0.3), option('C', 0.2), option('Dawn Song', 0.1), option('Track 3', 0, true)]), evidence: ['file-name'] })
  assert.deepEqual([buried.offered, buried.noise], [false, 3], 'only the top options earn credit, and wrong ones count as noise')
})

test('the act without a guest no file names is partial where the act was missing, and wrong where it drops the guest', () => {
  const truth = 'Velo Marquee feat. Ida Quell', act = comparison('Velo Marquee', [option('Velo Marquee', 0.8)])
  const artist = record => judge({ field: 'artist', truth, evidence: [], comparison: act, ...record })
  const filled = artist({ raw: '[Unknown Artist]', shown: '[Unknown Artist]' })
  assert.deepEqual([filled.fixed, filled.partial, filled.wrong], [false, true, false])
  assert.deepEqual([artist({ raw: truth, shown: truth }).partial, artist({ raw: truth, shown: truth }).changed], [false, true], 'dropping a guest someone wrote is a false change')
  assert.equal(artist({ raw: 'Velo Marquee feat. Ida', shown: 'Velo Marquee feat. Ida' }).wrong, true, 'cutting a credit that was shown is wrong')
  assert.equal(artist({ raw: 'Ida Quell', shown: 'Ida Quell' }).wrong, true, 'replacing the guest with the act is wrong')
  assert.equal(artist({ truth: 'Velo Marquee feat. Qélvix', raw: 'Qelvix', shown: 'Qe\u0301lvix' }).wrong, true, 'the same guest without its accent')
  assert.equal(artist({ raw: '', shown: truth }).wrong, true, 'a credit shown in full is not replaced by a part of it')
  assert.equal(artist({ raw: 'IdaQuell', shown: 'IdaQuell' }).wrong, true, 'the guest written without a space')
  assert.equal(artist({ truth: 'Velo Marquee feat. Qelvix', raw: 'Qel-vix', shown: 'Qel-vix' }).wrong, true, 'the guest written with a hyphen')
  assert.equal(artist({ raw: '', shown: '[Unknown Artist]', evidence: ['file-name'] }).wrong, true, 'the whole credit was there to read')
  assert.equal(judge({ field: 'title', truth: 'Kite feat. Ida', raw: '', shown: 'Track 3', evidence: [], comparison: comparison('Kite', [option('Kite', 0.8)]) }).wrong, true, 'only an artist is a credit')
  assert.equal(artist({ truth: 'Velo & the Marquees', raw: '', shown: '[Unknown Artist]', comparison: comparison('Velo', [option('Velo', 0.8)]) }).wrong, true, 'a band name is not an act and a guest')
  assert.equal(artist({ truth: undefined, raw: '', shown: '[Unknown Artist]' }).partial, false, 'a field with no answer is not judged')
})

test('a change is kept only when something improves and nothing gets worse, on the same libraries', () => {
  const run = values => ({ config: { seeds: [1] }, splits: { dev: { fix: 0.2, fixAll: 0.1, offer: 0.3, wrong100: 1, miscased100: 0, false100: 1, noise100: 10, ece: 0.2, eceN: 50, ...values } } })
  assert.equal(verdict(run(), run({ fix: 0.3 })).keep, true)
  assert.equal(verdict(run(), run({ fix: 0.3, false100: 2 })).keep, false)
  assert.equal(verdict(run(), run({ offer: 0.5, fix: 0.19 })).keep, false, 'more offers do not make up for fewer fixes')
  assert.equal(verdict(run(), run({ fix: 0.3, miscased100: 1 })).keep, false)
  assert.equal(verdict(run(), run({ fix: 0.3, noise100: 20 })).keep, false)
  assert.equal(verdict(run(), run()).keep, false)
  assert.equal(verdict(run({ ece: undefined, eceN: 0 }), run({ fix: 0.3, ece: 0.6 })).keep, true, 'nothing to compare calibration with')
  assert.throws(() => verdict(run(), { ...run(), config: { seeds: [2] } }), /Not comparable/)
})

test('an answer key entry belongs to one file only', () => {
  const find = answerFinder({ 'A/01 x.mp3': { title: 'X' }, 'z.mp3': { title: 'Z' }, '02 w.mp3': { title: 'W' } }, ['Root/A/01 x.mp3', 'C/z.mp3', 'D/z.mp3', 'E/02 w.mp3'])
  assert.equal(find('Root/A/01 x.mp3').title, 'X')
  assert.equal(find('C/z.mp3'), undefined, 'an entry that fits two files labels neither')
  assert.equal(find('E/02 w.mp3').title, 'W')
})

test('the tagger does not fall behind the recorded baseline', async () => {
  const baseline = JSON.parse(readFileSync(new URL('./tagging-lab/baseline.json', import.meta.url), 'utf8'))
  const { worse, reasons } = verdict(baseline, await scoreSynthetic({ seeds: baseline.config.seeds, albums: baseline.config.albums }))
  assert.equal(worse, false, reasons.join(', '))
})
