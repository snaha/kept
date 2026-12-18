import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { GRAMMARS, TRANSFER, generateLibrary, writes } from './tagging-lab/generate.js'
import { answerFinder, copyNames, pairedLow, scoreSynthetic, verdict } from './tagging-lab/run.js'
import { judge } from './tagging-lab/score.js'
import { inventedProvider } from './tagging-lab/provider.js'

const option = (value, confidence, current = false) => ({ value, confidence, current, sources: [], witnesses: 1 })
// Whether a layout's name was drawn from a family's grammar: its order of parts and its separators.
const drawnFrom = (name, family) => {
  const [order, numberSeparator, textSeparator] = String(name).split('|'),
    grammar = GRAMMARS[family]
  return (
    grammar.orders.some((parts) => parts.join('+') === order) &&
    grammar.numberSeparators.includes(numberSeparator) &&
    grammar.textSeparators.includes(textSeparator)
  )
}
const comparison = (suggested, options) => ({ suggested, options, agreement: 'disagree' })
// A run measured alike on three libraries, so a gain holds across them.
const PAIRED_SEEDS = [1, 2, 3]
const seededAlike = (run) => ({ ...run, bySeed: Object.fromEntries(PAIRED_SEEDS.map((seed) => [seed, run.splits])) })

test('the lab library is the same for a seed and keeps the holdout layouts out of development', () => {
  const a = generateLibrary({ seed: 3, albums: 20 }),
    b = generateLibrary({ seed: 3, albums: 20 })
  assert.deepEqual(a, b)
  assert.notDeepEqual(a, generateLibrary({ seed: 4, albums: 20 }))
  for (const folder of a.folders.filter((item) => item.split === 'dev' && item.kind !== 'copies'))
    assert.ok(drawnFrom(folder.layout, 'dev'), folder.layout)
  for (const folder of a.folders.filter((item) => item.split === TRANSFER && item.kind !== 'copies'))
    assert.ok(drawnFrom(folder.layout, TRANSFER) && !drawnFrom(folder.layout, 'dev'), folder.layout)
  assert.ok(
    a.folders.some((folder) => folder.damage === 'clean'),
    'clean folders are the controls',
  )
  assert.ok(
    a.folders.some((folder) => folder.kind === 'multidisc') && a.folders.some((folder) => folder.kind === 'copies'),
  )
  const files = a.folders.flatMap((folder) => folder.tracks.map((track) => track.file))
  assert.equal(new Set(files).size, files.length, 'every file has its own path')
})

test('evidence is the truth written whole, in its own case', () => {
  assert.equal(writes('03 - Dawn Song', 'Dawn Song'), true)
  assert.equal(writes('03_Dawn_Song', 'Dawn Song'), true)
  assert.equal(writes('dawn song', 'Dawn Song'), false)
  assert.equal(writes('Dawn Songs', 'Dawn Song'), false, 'a fragment of a longer word is not evidence')
})

test('a field is judged by what the user ends up with, against what was there before Kept', () => {
  const fixed = judge({
    truth: 'Dawn Song',
    raw: 'Track 3',
    shown: 'Track 3',
    comparison: comparison('Dawn Song', [option('Dawn Song', 0.8), option('Track 3', 0.6, true)]),
    evidence: ['file-name'],
  })
  assert.deepEqual(
    [fixed.damaged, fixed.recoverable, fixed.fixed, fixed.offered, fixed.wrong],
    [true, true, true, true, false],
  )
  const automatic = judge({
    truth: 'Dawn Song',
    raw: 'Dawn Song.mp3',
    shown: 'Dawn Song',
    comparison: comparison(undefined, [option('Dawn Song', 0.8, true)]),
    evidence: ['tags'],
  })
  assert.equal(automatic.fixed, true, 'an automatic repair is a fix')
  const broken = judge({
    truth: 'Dawn Song',
    raw: 'Dawn Song',
    shown: 'Dawn',
    comparison: comparison(undefined, [option('Dawn', 0.8, true)]),
  })
  assert.deepEqual(
    [broken.damaged, broken.changed],
    [false, true],
    'an automatic change to a right value is a false change',
  )
  const miscased = judge({
    truth: 'Dawn Song',
    raw: 'DAWN SONG',
    shown: 'DAWN SONG',
    comparison: comparison('Dawn song', [option('Dawn song', 0.8)]),
    evidence: ['file-name'],
  })
  assert.deepEqual([miscased.fixed, miscased.wrong, miscased.miscased], [false, false, true])
  const buried = judge({
    truth: 'Dawn Song',
    raw: 'Track 3',
    shown: 'Track 3',
    comparison: comparison(undefined, [
      option('A', 0.4),
      option('B', 0.3),
      option('C', 0.2),
      option('Dawn Song', 0.1),
      option('Track 3', 0, true),
    ]),
    evidence: ['file-name'],
  })
  assert.deepEqual(
    [buried.offered, buried.noise],
    [false, 3],
    'only the top options earn credit, and wrong ones count as noise',
  )
})

test('the act without a guest no file names is partial where the act was missing, and wrong where it drops the guest', () => {
  const truth = 'Velo Marquee feat. Ida Quell',
    act = comparison('Velo Marquee', [option('Velo Marquee', 0.8)])
  const artist = (record) => judge({ field: 'artist', truth, evidence: [], comparison: act, ...record })
  const filled = artist({ raw: '[Unknown Artist]', shown: '[Unknown Artist]' })
  assert.deepEqual([filled.fixed, filled.partial, filled.wrong], [false, true, false])
  assert.deepEqual(
    [artist({ raw: truth, shown: truth }).partial, artist({ raw: truth, shown: truth }).changed],
    [false, true],
    'dropping a guest someone wrote is a false change',
  )
  assert.equal(
    artist({ raw: 'Velo Marquee feat. Ida', shown: 'Velo Marquee feat. Ida' }).wrong,
    true,
    'cutting a credit that was shown is wrong',
  )
  assert.equal(
    artist({ raw: 'Ida Quell', shown: 'Ida Quell' }).wrong,
    true,
    'replacing the guest with the act is wrong',
  )
  assert.equal(
    artist({ truth: 'Velo Marquee feat. Qélvix', raw: 'Qelvix', shown: 'Qe\u0301lvix' }).wrong,
    true,
    'the same guest without its accent',
  )
  assert.equal(artist({ raw: '', shown: truth }).wrong, true, 'a credit shown in full is not replaced by a part of it')
  assert.equal(artist({ raw: 'IdaQuell', shown: 'IdaQuell' }).wrong, true, 'the guest written without a space')
  assert.equal(
    artist({ truth: 'Velo Marquee feat. Qelvix', raw: 'Qel-vix', shown: 'Qel-vix' }).wrong,
    true,
    'the guest written with a hyphen',
  )
  assert.equal(
    artist({ raw: '', shown: '[Unknown Artist]', evidence: ['file-name'] }).wrong,
    true,
    'the whole credit was there to read',
  )
  assert.equal(
    judge({
      field: 'title',
      truth: 'Kite feat. Ida',
      raw: '',
      shown: 'Track 3',
      evidence: [],
      comparison: comparison('Kite', [option('Kite', 0.8)]),
    }).wrong,
    true,
    'only an artist is a credit',
  )
  assert.equal(
    artist({
      truth: 'Velo & the Marquees',
      raw: '',
      shown: '[Unknown Artist]',
      comparison: comparison('Velo', [option('Velo', 0.8)]),
    }).wrong,
    true,
    'a band name is not an act and a guest',
  )
  assert.equal(
    artist({ truth: undefined, raw: '', shown: '[Unknown Artist]' }).partial,
    false,
    'a field with no answer is not judged',
  )
})

test('a change is kept only when something improves and nothing gets worse, on the same libraries', () => {
  const run = (values) =>
    seededAlike({
      config: { seeds: [1] },
      splits: {
        dev: {
          fix: 0.2,
          fixAll: 0.1,
          offer: 0.3,
          wrong100: 1,
          miscased100: 0,
          false100: 1,
          noise100: 10,
          ece: 0.2,
          eceOver: 0.1,
          eceN: 50,
          ...values,
        },
      },
    })
  assert.equal(verdict(run(), run({ fix: 0.3 })).keep, true)
  assert.equal(verdict(run(), run({ fix: 0.3, false100: 2 })).keep, false)
  assert.equal(verdict(run(), run({ offer: 0.5, fix: 0.19 })).keep, false, 'more offers do not make up for fewer fixes')
  assert.equal(verdict(run(), run({ fix: 0.3, miscased100: 1 })).keep, false)
  assert.equal(verdict(run(), run({ fix: 0.3, noise100: 20 })).keep, false)
  assert.equal(verdict(run(), run()).keep, false)
  assert.equal(
    verdict(run(), { ...run({ fix: 0.3 }), bySeed: undefined }).keep,
    false,
    'one library is too little to keep a change on',
  )
  assert.equal(
    verdict(run({ ece: undefined, eceOver: undefined, eceN: 0 }), run({ fix: 0.3, ece: 0.6, eceOver: 0.6 })).keep,
    true,
    'nothing to compare calibration with',
  )
  assert.throws(() => verdict(run(), { ...run(), config: { seeds: [2] } }), /Not comparable/)
})

test('a recoverable field that is not fixed is lost for one reason, and each change is put down to what made it', () => {
  const lost = (suggested, options) =>
    judge({
      field: 'title',
      truth: 'Dawn Song',
      raw: 'Track 3',
      shown: 'Track 3',
      comparison: comparison(suggested, options),
      evidence: ['file-name'],
    })
  assert.equal(lost(undefined, [option('Track 3', 0.6, true), option('Dawn', 0.4)]).loss, 'absent')
  assert.equal(lost(undefined, [option('Dawn Song', 0.7), option('Track 3', 0.6, true)]).loss, 'unsure')
  assert.equal(
    lost(undefined, [option('Track 3', 0.6, true), option('Dawn Song', 0.5)]).loss,
    'outranked',
    'the value shown ranks above the truth',
  )
  assert.equal(lost('Dawn', [option('Dawn', 0.8), option('Dawn Song', 0.7)]).loss, 'outranked')
  assert.equal(lost('Dawn Song', [option('Dawn Song', 0.8)]).loss, undefined, 'a fix is not lost')
  const rule = {
    value: 'Dawn Song',
    confidence: 0.8,
    current: false,
    witnesses: 1,
    sources: [
      { id: 'local', label: 'File tags' },
      { id: 'tagsmith', label: 'Kept rules: track-number' },
    ],
  }
  assert.equal(lost('Dawn Song', [rule]).by, 'Kept rules: track-number')
  const shownOnly = (record) =>
    judge({
      field: 'title',
      truth: 'Dawn Song',
      raw: 'Track 3',
      comparison: comparison(undefined, [option(record.shown, 0.6, true)]),
      evidence: ['file-name'],
      ...record,
    })
  assert.equal(
    shownOnly({ named: 'Dawn Song', shown: 'Dawn Song' }).by,
    'named from a copy',
    "the catalog showed a copy's name",
  )
  assert.equal(shownOnly({ named: 'Dawn Song.mp3', shown: 'Dawn Song' }).by, 'automatic cleanup')
})

test('only over-confidence is harm, and a change can be kept for being safer at a bounded cost', () => {
  const run = (values) =>
    seededAlike({
      config: { seeds: [1] },
      splits: {
        dev: {
          fix: 0.5,
          fixAll: 0.4,
          offer: 0.6,
          fixed: 500,
          fixedAll: 500,
          wrong: 20,
          miscased: 0,
          falseChanges: 0,
          wrong100: 2,
          miscased100: 0,
          false100: 0,
          noise100: 1,
          harm100: 1,
          bulkMiss100: 0,
          ece: 0.2,
          eceOver: 0.02,
          eceN: 100,
          ...values,
        },
      },
    })
  assert.equal(
    verdict(run(), run({ fix: 0.6, ece: 0.3, eceOver: 0.02 })).keep,
    true,
    'more under-confidence is no harm',
  )
  assert.equal(verdict(run(), run({ fix: 0.6, eceOver: 0.1 })).keep, false)
  assert.equal(verdict(run(), run({ fix: 0.6, bulkMiss100: 1 })).keep, false, 'a wrong album-wide accept is harm')
  const safer = run({ fix: 0.498, fixed: 498, wrong: 10, wrong100: 1, harm100: 0.5 })
  assert.deepEqual([verdict(run(), safer).keep, verdict(run(), safer).route], [true, 'safety'])
  assert.equal(
    verdict(run(), run({ fix: 0.49, fixed: 490, wrong: 10, wrong100: 1, harm100: 0.5 })).keep,
    false,
    'too many fixes lost',
  )
  assert.equal(
    verdict(run(), run({ fix: 0.498, fixed: 494, wrong: 10, wrong100: 1, harm100: 0.5 })).keep,
    false,
    'a lost fix needs two harms avoided',
  )
  assert.equal(
    verdict(run(), run({ fix: 0.498, fixed: 498, wrong: 19, wrong100: 1.9, harm100: 0.95 })).keep,
    false,
    'too little safer',
  )
  const twoSplits = (dev, clean) =>
    seededAlike({
      config: { seeds: [1] },
      splits: { dev: run(dev).splits.dev, clean: { ...run().splits.dev, ...clean } },
    })
  assert.equal(
    verdict(
      twoSplits({}, {}),
      twoSplits(
        { fix: 0.498, fixed: 498, wrong: 10, wrong100: 1, harm100: 0.5 },
        { falseChanges: 5, false100: 0.4, harm100: 1.2 },
      ),
    ).keep,
    false,
    'harm moved to another split is not safer',
  )
  assert.equal(
    verdict(run(), run({ fixed: 500, fixAll: 0.398, fixedAll: 480, wrong: 10, wrong100: 1, harm100: 0.5 })).keep,
    false,
    'fixes lost outside the recoverable ones are paid for too',
  )
})

test('a gain counts only when it holds across the libraries of every seed', () => {
  const seeded = (fixes) => ({
    config: { seeds: fixes.map((_, index) => index) },
    splits: {
      dev: {
        fix: fixes.reduce((sum, fix) => sum + fix, 0) / fixes.length,
        fixAll: 0,
        offer: 0,
        wrong100: 0,
        miscased100: 0,
        false100: 0,
        noise100: 0,
      },
    },
    bySeed: Object.fromEntries(fixes.map((fix, index) => [index, { dev: { fix } }])),
  })
  const base = seeded([0.5, 0.5, 0.5, 0.5, 0.5])
  assert.equal(verdict(base, seeded([0.52, 0.53, 0.52, 0.53, 0.52])).keep, true)
  assert.ok(pairedLow(base, seeded([0.52, 0.53, 0.52, 0.53, 0.52]), 'dev', 'fix') > 0)
  assert.equal(verdict(base, seeded([0.6, 0.49, 0.49, 0.5, 0.49])).keep, false, 'one lucky library is not a gain')
  assert.equal(pairedLow(seeded([0.5, 0.5]), seeded([0.6, 0.6]), 'dev', 'fix'), undefined, 'too few seeds to tell')
})

test('copies name a recording alike whatever order a scan lists them in', () => {
  const tracks = [
    { file: 'A/01.mp3', recording: 'r', tags: { title: 'Kite', artist: 'Velo' } },
    { file: 'B/x.mp3', recording: 'r', tags: { title: 'Track 1', artist: '' } },
    { file: 'C/y.mp3', recording: 's', tags: { title: 'Moss', artist: 'Velo' } },
  ]
  assert.deepEqual(copyNames(tracks, 'forward').get('A/01.mp3'), { title: 'Kite', artist: 'Velo' })
  assert.deepEqual(copyNames(tracks, 'reversed').get('B/x.mp3'), copyNames(tracks, 'forward').get('A/01.mp3'))
  assert.equal(copyNames(tracks).has('C/y.mp3'), false, 'a recording with no copies keeps its own tags')
})

test('another edition holds the same recordings, well tagged, under its own album and numbering', () => {
  const { folders } = generateLibrary({ seed: 1, albums: 100 })
  const edition = folders.find((folder) => folder.split === 'dev' && folder.kind === 'edition'),
    tracks = folders.flatMap((folder) => folder.tracks)
  assert.ok(edition && edition.tracks.every((track) => !Object.keys(track.damaged).length))
  for (const track of edition.tracks) {
    const original = tracks.find((other) => other !== track && other.recording === track.recording && other.truth.album)
    assert.ok(original && original.truth.title === track.truth.title && original.truth.album !== track.truth.album)
  }
  const copied = tracks.find((track) => track.damaged.artist === 'copy' && track.evidence.artist.includes('copies'))
  assert.ok(copied, 'what another copy says is evidence')
})

test('some compilations are filed under whoever compiled them, not Various Artists, and name none of their acts', () => {
  const compilations = generateLibrary({ seed: 1, albums: 100 }).folders.filter(
    (folder) => folder.split === 'dev' && folder.kind === 'compilation',
  )
  const curated = compilations.filter((folder) => !folder.dir.includes('/Various Artists/'))
  assert.ok(curated.length && compilations.length > curated.length)
  for (const folder of curated) {
    const curator = folder.tracks.map((track) => track.tags.albumartist).find(Boolean)
    assert.ok(
      curator === undefined ||
        (curator !== 'Various Artists' && folder.tracks.every((track) => track.truth.artist !== curator)),
      folder.dir,
    )
  }
  assert.ok(
    curated.some((folder) => folder.tracks.some((track) => track.tags.albumartist)),
    'and the album-artist tag names who compiled them',
  )
})

test('the clean library is damaged nowhere and uses every family of layouts', () => {
  const clean = generateLibrary({ seed: 2, albums: 30 }).folders.filter((folder) => folder.split === 'clean')
  assert.ok(clean.length >= 30)
  assert.ok(
    clean.every(
      (folder) =>
        folder.damage === 'clean' &&
        folder.tracks.every((track) => !Object.keys(track.damaged).length && track.tags.title === track.truth.title),
    ),
  )
  assert.ok(
    clean.some((folder) => drawnFrom(folder.layout, 'dev')) &&
      clean.some((folder) => drawnFrom(folder.layout, TRANSFER)),
  )
  assert.ok(
    clean.some((folder) => !drawnFrom(folder.layout, 'dev') && !drawnFrom(folder.layout, TRANSFER)),
    "and the holdout's",
  )
})

test('an answer key entry belongs to one file only', () => {
  const find = answerFinder({ 'A/01 x.mp3': { title: 'X' }, 'z.mp3': { title: 'Z' }, '02 w.mp3': { title: 'W' } }, [
    'Root/A/01 x.mp3',
    'C/z.mp3',
    'D/z.mp3',
    'E/02 w.mp3',
  ])
  assert.equal(find('Root/A/01 x.mp3').title, 'X')
  assert.equal(find('C/z.mp3'), undefined, 'an entry that fits two files labels neither')
  assert.equal(find('E/02 w.mp3').title, 'W')
})

test('the tagger does not fall behind the recorded baseline', async () => {
  const baseline = JSON.parse(readFileSync(new URL('./tagging-lab/baseline.json', import.meta.url), 'utf8'))
  const { worse, reasons } = verdict(
    baseline,
    await scoreSynthetic({ seeds: baseline.config.seeds, albums: baseline.config.albums }),
  )
  assert.equal(worse, false, reasons.join(', '))
})

test("the lab's invented MusicBrainz knows albums by their truth, imperfectly, and searches as the real one does", async () => {
  const { folders } = generateLibrary({ seed: 1, albums: 100 })
  const provider = inventedProvider(folders, 1)
  const albums = new Set(
    folders
      .filter((folder) => !['dump', 'copies'].includes(folder.kind) && folder.tracks[0]?.truth.album)
      .map((folder) => `${folder.split}\n${folder.tracks[0].truth.album}\n${folder.tracks[0].tags.albumartist}`),
  )
  const groups = new Map()
  for (const release of provider.releases)
    groups.set(release.releaseGroupId, [...(groups.get(release.releaseGroupId) ?? []), release])
  const found = [...groups.values()].filter((group) =>
    folders.some(
      (folder) =>
        folder.tracks[0]?.truth.album === group[0].title && folder.tracks[0]?.tags.albumartist === group[0].artist,
    ),
  )
  assert.ok(found.length < albums.size, 'some albums are missing')
  assert.ok(
    found.some((group) => group.length > 1),
    'some have another edition',
  )
  const lengths = provider.releases.flatMap((release) =>
    release.media.flatMap((medium) => medium.tracks.map((track) => track.length % 1000)),
  )
  assert.ok(lengths.some(Boolean), 'lengths are not exact')
  const [release] = provider.releases
  assert.ok((await provider.searchReleases({ title: release.title, artist: release.artist })).includes(release.id))
  assert.deepEqual(await provider.searchReleases({ title: release.title, artist: 'Nobody Here' }), [])
  assert.deepEqual(inventedProvider(folders, 1).releases, provider.releases, 'a seed is one world')
})
