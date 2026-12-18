import test from 'node:test'
import assert from 'node:assert/strict'
import { compareField } from '../shared/field-comparison.js'
import {
  TEMPLATE_CONFIDENCE,
  folderTemplate,
  folderTemplateCandidates,
  templateCandidates,
  templateHolds,
} from '../shared/file-template.js'

const folder = (names) => names.map((name) => `/m/Dawn/${name}`)
const read = (info, others) =>
  Object.fromEntries(
    templateCandidates({ title: '', artist: '', ...info, others }).map((item) => [
      item.field,
      [item.value, item.confidence],
    ]),
  )

test('a folder pattern takes three other files, half of them alike', () => {
  assert.deepEqual(folderTemplate(['/m/01 - Kite.mp3', '/m/02 - Moss.mp3', '/m/03 - Low Tide.mp3']), {
    numbered: true,
    kind: 'title',
  })
  assert.deepEqual(folderTemplate(['/m/01 - Velo - Kite.mp3', '/m/02 - Velo - Moss.mp3', '/m/03 - Velo - Fern.mp3']), {
    numbered: true,
    kind: 'act-title',
    act: 'Velo',
  })
  assert.equal(folderTemplate(['/m/01 - Kite.mp3', '/m/02 - Moss.mp3']), undefined)
  assert.equal(
    folderTemplate(['/m/01 - Kite [Dawn].mp3', '/m/02 - Moss [Dawn].mp3', '/m/03 - Fern [Dawn].mp3']),
    undefined,
    'a word every name shares is not a title',
  )
  assert.equal(
    folderTemplate(['/m/01_Kite.mp3', '/m/02_Moss.mp3', '/m/03_Fern.mp3']),
    undefined,
    'underscores are not read',
  )
  assert.deepEqual(
    templateCandidates({
      title: 'Track 4',
      artist: '',
      file: '/m/Dawn/04 - Sun_Light.mp3',
      others: ['/m/Dawn/01 - Kite.mp3', '/m/Dawn/02 - Moss.mp3', '/m/Dawn/03 - Fern.mp3'],
    }),
    [],
    'nor is a file with them',
  )
})

test("a title that says nothing is read from the file's name by its folder's pattern", () => {
  const others = folder(['01 - Kite.mp3', '02 - Moss.mp3', '03 - Low Tide.mp3'])
  assert.deepEqual(
    read({ title: 'Track 4', file: '/m/Dawn/04 - Words - Reprise.mp3' }, others).title,
    ['Words - Reprise', TEMPLATE_CONFIDENCE],
    "the folder's names have no act, so the dash is the title's",
  )
  const acts = folder(['01 - Velo - Kite.mp3', '02 - Velo - Moss.mp3', '03 - Velo - Fern.mp3'])
  assert.deepEqual(read({ file: '/m/Dawn/04 - Velo feat. Ida - Words.mp3' }, acts), {
    title: ['Words', TEMPLATE_CONFIDENCE],
    artist: ['Velo feat. Ida', TEMPLATE_CONFIDENCE],
  })
  assert.deepEqual(
    read({ title: 'Track 4', file: '/m/Dawn/04 - Ida - Words.mp3' }, acts),
    {},
    'a name without the act does not fit',
  )
})

test('a number the track tag contradicts is part of the title, and so is any number in an unnumbered folder', () => {
  const numbered = folder(['01 - Kite.mp3', '02 - Moss.mp3', '03 - Fern.mp3'])
  assert.deepEqual(read({ title: 'Track 4', track: '4', file: '/m/Dawn/99 - Words.mp3' }, numbered), {})
  assert.equal(
    read({ title: 'Track 4', track: '4', file: '/m/Dawn/04 - Words.mp3' }, numbered).title[0],
    'Words',
    'the track tag agrees',
  )
  assert.equal(read({ title: 'Track 4', file: '/m/Dawn/04 - Words.mp3' }, numbered).title[0], 'Words', 'no track tag')
  assert.equal(
    read({ title: 'Track 4', file: '/m/Dawn/04 - 1979.mp3' }, numbered).title[0],
    '1979',
    'a title that is a number',
  )
  assert.equal(
    read({ title: 'Track 9', file: '/m/Dawn/Bonus Words.mp3' }, numbered).title[0],
    'Bonus Words',
    'an unnumbered bonus track',
  )
  const plain = folder(['Kite.mp3', 'Moss.mp3', 'Fern.mp3'])
  assert.equal(read({ title: 'Track 4', file: '/m/Dawn/99 Words.mp3' }, plain).title[0], '99 Words')
})

test('a written title is never replaced, whatever the pattern says', () => {
  const names = folder(['01 - Velo - Kite.mp3', '02 - Velo - Moss.mp3', '03 - Velo - Fern.mp3'])
  const file = '/m/Dawn/04 - Velo - Sun.mp3'
  for (const title of ['Velo - Sun', 'Velo - SUN!', 'Sun (Live)'])
    assert.equal(read({ title, artist: 'Velo', file }, names).title, undefined, title)
  assert.equal(
    read({ title: 'Velo - Sun [320kbps]', artist: 'Velo', file: '/m/Dawn/04 - Velo - Sun [320kbps].mp3' }, names).title,
    undefined,
  )
  assert.deepEqual(
    read({ title: 'Track 4', artist: 'Ida Quell', file }, names),
    { title: ['Sun', TEMPLATE_CONFIDENCE] },
    'a written artist stays',
  )
})

test('any separator after the number or the act is the separator, and the title keeps its own', () => {
  const acts = folder(['01 – Velo – Kite.mp3', '02 – Velo – Moss.mp3', '03 – Velo – Fern.mp3'])
  assert.deepEqual(read({ file: '/m/Dawn/04 – Velo – Sun — Reprise.mp3' }, acts), {
    title: ['Sun — Reprise', TEMPLATE_CONFIDENCE],
    artist: ['Velo', TEMPLATE_CONFIDENCE],
  })
  const long = folder(['01 — Velo — Kite.mp3', '02 — Velo — Moss.mp3', '03 — Velo — Fern.mp3'])
  assert.equal(
    read({ title: 'Track 4', file: '/m/Dawn/04 — Velo — Sun.mp3' }, long).title[0],
    'Sun',
    'an em dash separates the act',
  )
  const tilde = folder(['01 ~ Kite.mp3', '02 ~ Moss.mp3', '03 ~ Fern.mp3'])
  assert.equal(read({ title: 'Track 4', file: '/m/Dawn/04 ~ Sun.mp3' }, tilde).title[0], 'Sun')
})

test('a reading is never taken with a whole album at once, even when another source agrees', () => {
  const [reading] = templateCandidates({
    title: 'Track 4',
    artist: 'Velo',
    file: '/m/04 - Fern.mp3',
    others: folder(['01 - Kite.mp3', '02 - Moss.mp3', '03 - Low Tide.mp3']),
  })
  const junk = { value: 'Track 4', sourceId: 'local', label: 'File tags', confidence: 0.6, basis: 'file-tags' }
  const own = { ...reading, sourceId: 'tagsmith', label: 'Kept rules', basis: 'local-files' }
  const weak = { value: 'Fern', sourceId: 'musicbrainz', label: 'MusicBrainz', confidence: 0.6, basis: 'musicbrainz' }
  const compared = compareField([junk, own, weak], 'Track 4')
  assert.deepEqual([reading.confidence, compared.suggested, compared.confident], [TEMPLATE_CONFIDENCE, 'Fern', false])
})

test('the act of a folder is weighed over every name, whichever comes first, and two acts name none', () => {
  const outlierFirst = ['01 - Ida - Kite.mp3', '02 - Velo - Moss.mp3', '03 - Velo - Fern.mp3', '04 - Velo - Dusk.mp3']
  assert.deepEqual(folderTemplate(outlierFirst), { numbered: true, kind: 'act-title', act: 'Velo' })
  assert.deepEqual(folderTemplate([...outlierFirst].reverse()), folderTemplate(outlierFirst))
  assert.equal(
    folderTemplate(['01 - Ida - Kite.mp3', '02 - Ida - Moss.mp3', '03 - Velo - Fern.mp3', '04 - Velo - Dusk.mp3']),
    undefined,
  )
})

test('through the review, a placeholder title takes the reading and a written one with another act stays', async () => {
  const { folderCandidates } = await import('./tagsmith-suggest.js')
  const { compareField } = await import('../shared/field-comparison.js')
  const files = ['01 - Velo - Kite', '02 - Velo - Moss', '03 - Velo - Fern', '04 - Velo - Sun'].map((stem, index) => ({
    path: `/m/Dawn/${stem}.mp3`,
    tags: { title: index === 3 ? 'Track 4' : '', artist: '', track: '' },
    extra: {},
    raw: {},
    duration: 0,
    pictures: [],
  }))
  const library = {
    classify: () => ({ class: 'album', stats: { identified: 0 } }),
    plan: () => ({ decisions: [] }),
    categorize: () => ({}),
    relPath: (roots, file) => file,
    propose: () => ({ files: [] }),
  }
  const local = folderCandidates(library, '/m/Dawn', files).get('/m/Dawn/04 - Velo - Sun.mp3')
  const of = (field) =>
    local
      .filter((item) => item.field === field)
      .map((item) => ({ ...item, sourceId: 'tagsmith', label: item.label ?? 'Tagsmith' }))
  const title = compareField(
    [{ value: 'Track 4', sourceId: 'local', label: 'File tags', confidence: 0.6, basis: 'file-tags' }, ...of('title')],
    'Track 4',
  )
  assert.deepEqual([title.suggested, title.confident], ['Sun', false])
  const artist = compareField(
    [{ value: '[Unknown Artist]', sourceId: 'navidrome', label: 'Navidrome', confidence: 0.6 }, ...of('artist')],
    '[Unknown Artist]',
  )
  assert.equal(artist.suggested, 'Velo')
})

test("a pattern is replayed on the folder's tagged files, and holds only when it reads them as they are tagged", () => {
  const tagged = (names, titles, artist = 'Velo') =>
    names.map((name, index) => ({ title: titles[index], artist, file: `/m/Dawn/${name}.mp3` }))
  const names = ['01 - Kite', '02 - Moss', '03 - Fern', '04 - Sun']
  assert.deepEqual(templateHolds(tagged(names, ['Kite', 'Moss', 'Fern', ''])), { title: true, artist: true })
  assert.deepEqual(
    templateHolds(tagged(names, ['03 - Kite', 'Velo - Moss', 'Fern (www.site.com)', ''])).title,
    true,
    'a written title that carries the name and more agrees',
  )
  // Named album, then title: the pattern takes the album for the act, which the tagged artists contradict.
  const albums = ['01 - Dawn - Kite', '02 - Dawn - Moss', '03 - Dawn - Fern', '04 - Dawn - Sun']
  assert.deepEqual(templateHolds(tagged(albums, ['Kite', 'Moss', 'Fern', ''])), { title: true, artist: false })
  assert.deepEqual(
    templateHolds(
      tagged(['01 - Kite 320', '02 - Moss 256', '03 - Fern 128', '04 - Sun 192'], ['Kite', 'Moss', 'Fern', '']),
    ).title,
    false,
    'names that carry more than the title',
  )
  assert.deepEqual(
    templateHolds(tagged(['01 - Sun', '02 - Art', '03 - Rain', '04 - Moss'], ['Sunrise', 'Heart', 'Train', ''])).title,
    false,
    "'Sun' is not in 'Sunrise': words agree whole",
  )
  assert.deepEqual(
    templateHolds(tagged(names, ['Kite', 'Moss', 'Ferm', ''])).title,
    true,
    'one typo among few files is not evidence enough',
  )
  assert.deepEqual(
    templateHolds(tagged(names, ['', '', '', ''], '')),
    { title: true, artist: true },
    'nothing written is no evidence',
  )
})

test('through the review, a pattern the tagged files contradict fills nothing, and one they bear out does', async () => {
  const { folderCandidates } = await import('./tagsmith-suggest.js')
  const library = {
    classify: () => ({ class: 'album', stats: { identified: 0 } }),
    plan: () => ({ decisions: [] }),
    categorize: () => ({}),
    relPath: (roots, file) => file,
    propose: () => ({ files: [] }),
  }
  const review = (stems, titles) =>
    folderCandidates(
      library,
      '/m/Dawn',
      stems.map((stem, index) => ({
        path: `/m/Dawn/${stem}.mp3`,
        tags: { title: titles[index], artist: 'Velo', track: '' },
        extra: {},
        raw: {},
        duration: 0,
        pictures: [],
      })),
    )
      .get(`/m/Dawn/${stems[3]}.mp3`)
      .filter((item) => item.rule?.startsWith('file-template'))
      .map((item) => item.value)
  assert.deepEqual(review(['01 - Kite', '02 - Moss', '03 - Fern', '04 - Sun'], ['Kite', 'Moss', 'Fern', 'Track 4']), [
    'Sun',
  ])
  assert.deepEqual(
    review(['01 - Kite 320', '02 - Moss 256', '03 - Fern 128', '04 - Sun 192'], ['Kite', 'Moss', 'Fern', 'Track 4']),
    [],
  )
})

test("one pass over a folder reads every file as the others' pattern alone would", () => {
  const sets = [
    ['01 - Kite', '02 - Moss', '03 - Fern', '04 - Sun', 'Loose'],
    ['01 - Velo - Kite', '02 - Velo feat. Ida - Moss', '03 - velo - Fern', '04 - Ida - Sun', '05 - Velo - Dawn'],
    ['01 - Velo - Kite', '02 - Ida - Moss', '03 - Velo - Fern', '04 - Ida - Sun'],
    // Velo is the act of half the names only with the file whose pattern is wanted, which never counts.
    ['01 - Velo - Kite', '02 - Velo - Moss', '03 - Ida - Fern', '04 - Oslo - Sun'],
    ['Kite', 'Moss', '03 - Fern', 'Sun_Rise', 'Dawn - Low'],
  ]
  for (const stems of sets) {
    const files = stems.map((stem) => ({ title: '', artist: '', file: `/m/Dawn/${stem}.mp3` }))
    // Nothing is written in these folders, so the one pass marks every reading unchecked; the readings are the same.
    const unmarked = (list) =>
      list.map((item) => {
        assert.equal(item.checked, false)
        return Object.fromEntries(Object.entries(item).filter(([key]) => key !== 'checked'))
      })
    files.forEach((item, index) => {
      const others = files.filter((_, other) => other !== index).map((other) => other.file)
      assert.deepEqual(
        unmarked(folderTemplateCandidates(files)[index]),
        templateCandidates({ ...item, others }),
        item.file,
      )
    })
  }
})

test('a large compilation is read in one pass, not once per file', () => {
  const ACTS = 20,
    FILES = 200,
    BOUND_MS = 2000
  const files = Array.from({ length: FILES }, (_, index) => ({
    title: index % 2 ? `Song ${index}` : '',
    artist: '',
    file: `/m/Mix/${String(index + 1).padStart(3, '0')} - Act${index % ACTS} Guest${index} - Song ${index}.mp3`,
  }))
  const credits = Array.from({ length: FILES }, (_, index) => ({
    title: '',
    artist: '',
    file: `/m/Mix/${String(index + 1).padStart(3, '0')} - Act${index} feat. Guest Singer${index} and the Long Named Ensemble ${index} - Song ${index} [FLAC].mp3`,
  }))
  for (const folder of [files, credits]) {
    const started = performance.now()
    folderTemplateCandidates(folder)
    assert.ok(performance.now() - started < BOUND_MS)
  }
})

test("what a folder's names put between the act and the title is not the title: an album they all repeat, then a number", () => {
  const acts = (names) => folder(names.map((name) => `${name}.mp3`))
  assert.deepEqual(
    read({ file: '/m/Dawn/Velo - 4. Words.mp3' }, acts(['Velo - 1. Kite', 'Velo - 2. Moss', 'Velo - 3. Fern']))
      .title[0],
    'Words',
  )
  assert.deepEqual(
    read({ file: '/m/Dawn/Velo - 04) Words.mp3' }, acts(['Velo - 01) Kite', 'Velo - 02) Moss', 'Velo - 03) Fern']))
      .title[0],
    'Words',
  )
  const albums = acts(['Velo — Tidewater — 01 Kite', 'Velo — Tidewater — 02 Moss', 'Velo — Tidewater — 03 Fern'])
  assert.deepEqual(
    read({ file: '/m/Dawn/Velo — Tidewater — 04 19 Words.mp3' }, albums).title[0],
    '19 Words',
    "only the folder's number goes",
  )
  assert.deepEqual(
    read(
      { track: '4', file: '/m/Dawn/Velo - 99 Words.mp3' },
      acts(['Velo - 01 Kite', 'Velo - 02 Moss', 'Velo - 03 Fern']),
    ).title[0],
    '99 Words',
    "a number the track tag contradicts is the title's",
  )
  assert.deepEqual(
    read({ file: '/m/Dawn/Velo - 4 Words.mp3' }, acts(['Velo - Kite', 'Velo - Moss', 'Velo - Fern'])).title[0],
    '4 Words',
    'a folder without numbers there keeps it',
  )
  assert.deepEqual(
    read(
      { file: '/m/Dawn/Velo - Words - Reprise.mp3' },
      acts(['Velo - Kite - Live', 'Velo - Moss - Demo', 'Velo - Fern - Edit']),
    ).title[0],
    'Words - Reprise',
    "a second part that differs is the title's own",
  )
  assert.deepEqual(
    read(
      { file: '/m/Dawn/Velo - Kite - Reprise.mp3' },
      acts(['Velo - Kite - Live', 'Velo - Moss - Demo', 'Velo - Fern - Edit']),
    ).title[0],
    'Kite - Reprise',
    'one other name with the same part is no album',
  )
  assert.deepEqual(
    read(
      { file: '/m/Dawn/Velo - Tide - Reprise.mp3' },
      acts(['Velo - Tide - 01 Kite', 'Velo - Tide - 02 Moss', 'Velo - 03 Fern']),
    ).title[0],
    'Tide - Reprise',
    'two names in three are no album',
  )
  assert.deepEqual(
    read({ file: '/m/Dawn/Velo - 99 Words.mp3' }, acts(['Velo - 01 Kite', 'Velo - 02 Moss', 'Velo - 03 Fern']))
      .title[0],
    '99 Words',
    'more than the folder has files',
  )
  assert.deepEqual(
    read({ file: '/m/Dawn/Velo - 1-04 Words.mp3' }, acts(['Velo - 1-01 Kite', 'Velo - 1-02 Moss', 'Velo - 1-03 Fern']))
      .title[0],
    'Words',
    'a disc and a number go together',
  )
})

test("a reading nothing confirmed says so: no tagged file agreed with the pattern, and the act is not the file's artist", () => {
  const files = (artist, albumartist, titles = ['', '', '', '']) =>
    ['Velo - Kite', 'Velo - Moss', 'Velo - Fern', 'Velo - Sun'].map((stem, index) => ({
      title: titles[index],
      artist,
      albumartist,
      file: `/m/Dawn/${stem}.mp3`,
    }))
  const checkedOf = (list) => folderTemplateCandidates(list)[3].map((item) => [item.field, item.checked])
  assert.deepEqual(
    checkedOf(files('', '')),
    [
      ['title', false],
      ['artist', false],
    ],
    'nothing written',
  )
  assert.deepEqual(checkedOf(files('Velo', '')), [['title', undefined]], "the file's artist is the act")
  assert.deepEqual(
    checkedOf(files('', 'Velo')),
    [
      ['title', undefined],
      ['artist', undefined],
    ],
    'so is its album artist',
  )
  assert.deepEqual(
    checkedOf(files('', '', ['Kite', 'Moss', 'Fern', ''])),
    [
      ['title', undefined],
      ['artist', false],
    ],
    'tagged titles bore the pattern out',
  )
})

test('through the review, an answer for a field the file leaves blank says so, and one for a written field does not', async () => {
  const { folderCandidates } = await import('./tagsmith-suggest.js')
  const library = {
    classify: () => ({ class: 'album', stats: { identified: 0 } }),
    plan: () => ({ decisions: [] }),
    categorize: () => ({}),
    relPath: (roots, file) => file,
    propose: () => ({ files: [] }),
  }
  const files = ['01 - Velo - Kite', '02 - Velo - Moss', '03 - Velo - Fern', '04 - Velo - Sun'].map((stem, index) => ({
    path: `/m/Dawn/${stem}.mp3`,
    tags: { title: index === 3 ? '' : stem.slice(-4).trim(), artist: index === 3 ? 'Track 4' : 'Velo', track: '' },
    extra: {},
    raw: {},
    duration: 0,
    pictures: [],
  }))
  const local = folderCandidates(library, '/m/Dawn', files).get('/m/Dawn/04 - Velo - Sun.mp3')
  assert.deepEqual(
    local.filter((item) => item.rule?.startsWith('file-template')).map((item) => [item.field, item.value, item.blank]),
    [
      ['title', 'Sun', true],
      ['artist', 'Velo', undefined],
    ],
  )
})
