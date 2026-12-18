import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SUGGEST_FROM, compareField } from '../shared/field-comparison.js'
import { tagsmithCandidates } from '../shared/suggestion-sources.js'
import { USER_SOURCE_ID } from '../shared/catalog-rules.js'
import { dashAmbiguous, isJunk, repairCandidates } from '../shared/tag-repair.js'

const repaired = (input, field) =>
  Object.fromEntries(
    repairCandidates(input)
      .filter((item) => item.field === field)
      .map((item) => [item.rule, item.value]),
  )

test('junk is what says nothing: placeholders, numbered tracks and bare web addresses', () => {
  for (const value of [
    '',
    '  ',
    '[Unknown Artist]',
    'Unknown',
    'unknown album',
    'Untitled',
    'Track 7',
    'track07',
    'Audio Track 12',
    'www.vexomusic.net',
  ])
    assert.equal(isJunk(value), true, value)
  for (const value of [
    'Dawn Song',
    'Velo Marquee (www.vexomusic.net)',
    '311',
    'Track Seven',
    'The Unknowns',
    'zorvel.fm',
    'Velo@Night',
  ])
    assert.equal(isJunk(value), false, value)
})

test('a web address is taken off a name, wherever it is stuck', () => {
  assert.equal(repaired({ artist: 'Velo Marquee (www.vexomusic.net)' }, 'artist').website, 'Velo Marquee')
  assert.equal(repaired({ artist: 'Velo Marquee - tunezora.com' }, 'artist').website, 'Velo Marquee')
  assert.equal(repaired({ title: 'Dawn Song [mp3lodo.ru]' }, 'title').website, 'Dawn Song')
  assert.deepEqual(repaired({ artist: 'www.vexomusic.net' }, 'artist'), {}, 'nothing is left to keep')
  assert.deepEqual(
    repaired({ artist: 'zorvel.fm feat. Ida Quell' }, 'artist'),
    {},
    'an act named like an address keeps its name',
  )
})

test('a track number in the title goes only when something says it is the track number', () => {
  assert.equal(repaired({ title: '03 - Dawn Song', track: '3' }, 'title')['track-number'], 'Dawn Song')
  assert.equal(
    repaired({ title: '03 - Dawn Song', file: '/m/03 Dawn Song.mp3' }, 'title')['track-number'],
    'Dawn Song',
    'the file name has the number',
  )
  assert.equal(repaired({ title: '03 - Dawn Song', track: '7' }, 'title')['track-number'], undefined)
  assert.equal(
    repaired({ title: '03 - Dawn Song', file: '/m/Dawn Song.mp3' }, 'title')['track-number'],
    undefined,
    'nothing backs the number',
  )
  assert.equal(
    repaired({ title: '99 Lanterns', file: '/m/99 Lanterns.mp3' }, 'title')['track-number'],
    undefined,
    'a number that is part of a title',
  )
})

test('an artist written before the title comes off when the file name or the folder agrees', () => {
  assert.equal(
    repaired({ title: 'Velo Marquee - Dawn Song', artist: 'Velo Marquee', file: '/m/03 - Dawn Song.mp3' }, 'title')[
      'artist-prefix'
    ],
    'Dawn Song',
  )
  const crammed = ['Velo Marquee - Dawn Song', 'Velo Marquee - Low Tide', 'Velo Marquee - Kite', 'Velo Marquee - Moss']
  assert.equal(
    repaired({ title: crammed[0], artist: 'Velo Marquee', file: '/m/03.mp3', siblings: crammed }, 'title')[
      'artist-prefix'
    ],
    'Dawn Song',
    'the whole folder is written so',
  )
  assert.equal(
    repaired(
      {
        title: 'Velo - Live',
        artist: 'Velo',
        file: '/m/05 - Velo - Live.mp3',
        siblings: ['Velo - Live', 'Kite', 'Low Tide', 'Moss'],
      },
      'title',
    )['artist-prefix'],
    undefined,
    'a song named after its act',
  )
  assert.deepEqual(
    repairCandidates({ title: 'Velo Marquee - Dawn Song', artist: '', file: '/m/Dawn Song.mp3' })
      .map((item) => [item.field, item.value])
      .sort(),
    [
      ['artist', 'Velo Marquee'],
      ['title', 'Dawn Song'],
    ],
  )
  assert.deepEqual(
    repairCandidates({
      title: 'Intro - Live',
      artist: '',
      file: '/m/07 - Intro - Live.mp3',
      siblings: ['Intro - Live', 'Kite', 'Low Tide', 'Moss'],
    }),
    [],
    'one dashed title is not an act and a song',
  )
  assert.equal(
    repairCandidates({ title: '10 - Dawn Song', artist: '', file: '/m/Dawn Song.mp3' }).some(
      (item) => item.field === 'artist',
    ),
    false,
    'a number is not an act',
  )
})

test('a dash only one file name has may be part of the title, and a folder of one shows no pattern', () => {
  assert.equal(dashAmbiguous('Kite - Outro', ['Dawn Song', 'Kite - Outro', 'Low Tide', 'Moss']), true)
  assert.equal(
    dashAmbiguous('Velo - Kite', ['Velo - Dawn Song', 'Velo - Kite', 'Ida Quell - Low Tide', 'Ida Quell - Moss']),
    false,
  )
  assert.equal(dashAmbiguous('Kite', ['Dawn Song', 'Kite']), false)
  assert.equal(dashAmbiguous('Zyxom - Reprise', ['Zyxom - Reprise']), true)
})

test('a file never corroborates itself, and a number the file name contradicts stays in the title', () => {
  assert.deepEqual(
    repairCandidates({
      title: 'Zyqavo - Live',
      artist: 'Zyqavo',
      file: '/m/07 - Zyqavo - Live.mp3',
      siblings: ['Zyqavo - Live'],
    }),
    [],
  )
  assert.deepEqual(
    repairCandidates({
      title: 'Zyqavo - Live',
      artist: 'Zyqavo',
      file: '/m/07 - Zyqavo - Live.mp3',
      siblings: ['Zyqavo - Live', 'Moss'],
    }),
    [],
  )
  assert.deepEqual(
    repairCandidates({
      title: 'Zyqavo - Live',
      artist: 'Zyqavo',
      file: '/m/07 - Zyqavo - Live.mp3',
      siblings: ['Zyqavo - Live', 'Zyqavo - Rain'],
    }),
    [],
    'one other file is no pattern',
  )
  assert.equal(
    repaired(
      {
        title: '94 - Zyxo',
        file: '/m/07 - 94 - Zyxo.mp3',
        siblings: ['94 - Zyxo', '01 - Kite', '02 - Moss', '03 - Fern'],
      },
      'title',
    )['track-number'],
    undefined,
  )
  assert.equal(
    repaired({ title: '03 - Qyvex', track: '3', file: '/m/07 - 03 - Qyvex.mp3' }, 'title')['track-number'],
    undefined,
    'the file name contradicts the track tag',
  )
})

test('one file read two ways is one witness', async () => {
  const { folderCandidates } = await import('./tagsmith-suggest.js')
  const file = '/m/07 - Zyxom - Reprise.mp3'
  const library = {
    classify: () => ({ class: 'album', stats: { identified: 0 } }),
    plan: () => ({ decisions: [] }),
    categorize: () => ({}),
    relPath: () => '07 - Zyxom - Reprise.mp3',
    propose: () => ({
      files: [
        { path: '07 - Zyxom - Reprise.mp3', changes: [{ field: 'artist', from: '', to: 'Zyxom', source: 'filename' }] },
      ],
    }),
  }
  const candidates = folderCandidates(library, '/m', [
    {
      path: file,
      tags: { title: 'Zyxom - Reprise', artist: '', track: '' },
      extra: {},
      raw: {},
      duration: 0,
      pictures: [],
    },
  ]).get(file)
  const artist = candidates
    .filter((item) => item.field === 'artist')
    .map((item) => ({ ...item, sourceId: 'tagsmith', label: item.label ?? 'Tagsmith' }))
  const { options } = compareField(
    [
      { value: '[Unknown Artist]', sourceId: 'local', label: 'File tags', confidence: 0.6, basis: 'file-tags' },
      ...artist,
    ],
    '[Unknown Artist]',
  )
  assert.ok(options[0].confidence < SUGGEST_FROM, `two readings of one file reached ${options[0].confidence}`)
})

test('an act named like an address keeps its name wherever it stands', () => {
  assert.deepEqual(repaired({ artist: 'Qyzz.fm - Zyqavo' }, 'artist'), {})
  assert.deepEqual(repaired({ artist: 'Zyqavo (qyzz.fm)' }, 'artist'), {})
  assert.deepEqual(repaired({ artist: 'Zyqavo (qyzz.com.fm)' }, 'artist'), {}, 'the ending that counts is the last one')
  assert.equal(
    repaired({ artist: 'Zyqavo [qyzz.com](Qvx)' }, 'artist').website,
    'Zyqavo (Qvx)',
    'an address stops at its bracket',
  )
  assert.equal(repaired({ title: 'Kite (qyzz.com/get/kite.mp3)' }, 'title').website, 'Kite')
  assert.equal(repaired({ artist: 'Zyqavo (www.qyzz.fm)' }, 'artist').website, 'Zyqavo', 'www still marks a site')
})

test('the case is restored only from the same words written properly in the file name', () => {
  assert.equal(
    repaired({ title: 'DAWN SONG', file: '/m/Velo/03 - Dawn Song.mp3' }, 'title')['case-from-file'],
    'Dawn Song',
  )
  assert.equal(
    repaired({ title: 'DAWN SONG', file: '/m/Velo/03 - DAWN SONG.mp3' }, 'title')['case-from-file'],
    undefined,
  )
  assert.equal(
    repaired({ artist: 'VELMOR', file: '/m/Velmor/03 - Kite.mp3' }, 'artist')['case-from-file'],
    undefined,
    'a folder name is not how an act writes itself',
  )
})

test("a file name's case is suggested over a shouted tag on its own, and a stylised one it agrees with stays", () => {
  const [fromFile] = repairCandidates({ title: 'DAWN SONG', file: '/m/Velo/03 - Dawn Song.mp3' })
  const field = compareField(
    [
      { value: 'DAWN SONG', sourceId: 'local', label: 'File tags', confidence: 0.6, basis: 'file-tags' },
      { ...fromFile, sourceId: 'tagsmith', label: 'Kept rules', basis: 'local-files' },
    ],
    'DAWN SONG',
  )
  assert.deepEqual(
    [field.suggested, field.confident],
    ['Dawn Song', false],
    'suggested on the track, never accepted with its album',
  )
  assert.deepEqual(repairCandidates({ title: 'SUN!', file: '/m/Velo/03 - SUN!.mp3' }), [])
  for (const [title, file] of [
    ['SUN!', '03 - Sun.mp3'],
    ['HUMBLE.', '03 - Humble.mp3'],
    ['GO!', '03 - go.mp3'],
    ['ÅNGSTRÖM', '03 - Angstrom.mp3'],
  ]) {
    assert.deepEqual(
      repairCandidates({ title, file: `/m/Velo/${file}` }).filter((item) => item.rule === 'case-from-file'),
      [],
      `${title}: a name that loses a mark is not only cased otherwise`,
    )
  }
  assert.equal(repaired({ artist: 'VELO', file: '/m/Dawn/Velo - Kite.mp3' }, 'artist')['case-from-file'], 'Velo')
})

test('junk is no witness, and over junk a value more likely right than not is suggested', () => {
  const tags = { value: 'Track 3', sourceId: 'local', label: 'File tags', confidence: 0.6, basis: 'file-tags' }
  const guess = { value: 'Dawn Song', sourceId: 'tagsmith', label: 'Tagsmith', confidence: 0.6 }
  const { suggested, options } = compareField([tags, guess], 'Track 3')
  assert.equal(suggested, 'Dawn Song')
  assert.equal(options.find((option) => option.value === 'Track 3').confidence, 0)
  assert.equal(
    compareField([{ ...tags, value: 'Dusk' }, guess], 'Dusk').suggested,
    undefined,
    `over a real value the bar stays at ${SUGGEST_FROM}`,
  )
})

test('what the user typed is never junk to them, and junk is no witness at all', () => {
  const typed = { value: 'Untitled', sourceId: USER_SOURCE_ID, label: 'You', confidence: 1 }
  const guess = { value: 'Dawn Song', sourceId: 'tagsmith', label: 'Tagsmith', confidence: 0.6 }
  assert.equal(compareField([typed, guess], 'Untitled').suggested, undefined)
  const both = compareField(
    [
      { value: 'Track 3', sourceId: 'local', label: 'File tags', confidence: 0.6, basis: 'file-tags' },
      { value: 'Track 3', sourceId: 'navidrome', label: 'Navidrome', confidence: 0.6 },
    ],
    'Track 3',
  )
  assert.equal(both.options[0].witnesses, 0)
  assert.equal(both.agreement, 'single')
})

test('a suggestion made only because it replaces junk is not taken with a whole album', () => {
  const junk = { value: 'Track 3', sourceId: 'local', label: 'File tags', confidence: 0.6, basis: 'file-tags' }
  assert.deepEqual(
    ['suggested', 'confident'].map(
      (key) =>
        compareField(
          [junk, { value: 'Dawn Song', sourceId: 'tagsmith', label: 'Tagsmith', confidence: 0.6 }],
          'Track 3',
        )[key],
    ),
    ['Dawn Song', false],
  )
  assert.equal(
    compareField([junk, { value: 'Dawn Song', sourceId: 'kept', label: 'Kept rules', confidence: 0.8 }], 'Track 3')
      .confident,
    true,
  )
})

test('an inference marked so is suggested at its own confidence but never decides a whole album', () => {
  const junk = { value: 'Track 3', sourceId: 'local', label: 'File tags', confidence: 0.6, basis: 'file-tags' }
  const inferred = {
    value: 'Velo Marquee',
    sourceId: 'tagsmith',
    label: 'Kept rules',
    confidence: 0.9,
    basis: 'local-files',
    bulk: false,
  }
  assert.deepEqual(
    ['suggested', 'confident'].map((key) => compareField([junk, inferred], 'Track 3')[key]),
    ['Velo Marquee', false],
  )
  const read = {
    ...inferred,
    sourceId: 'musicbrainz',
    label: 'MusicBrainz',
    basis: 'musicbrainz',
    confidence: 0.8,
    bulk: undefined,
  }
  assert.equal(
    compareField([junk, inferred, read], 'Track 3').confident,
    true,
    'another witness that may decide an album can',
  )
  assert.equal(
    compareField([junk, inferred, { ...read, confidence: 0.5 }], 'Track 3').confident,
    false,
    'the inference does not lift a weaker one over the bar',
  )
  const rival = { value: 'Velo', sourceId: 'navidrome', label: 'Navidrome', basis: 'navidrome', confidence: 0.85 }
  const lifted = compareField([junk, inferred, read, rival], 'Track 3')
  assert.deepEqual(
    [lifted.suggested, lifted.confident],
    ['Velo Marquee', false],
    'nor does it decide which of two album-worthy values wins',
  )
})

test('replacing junk costs Tagsmith nothing; overriding a real tag still does', () => {
  const [overJunk] = tagsmithCandidates([{ field: 'title', from: 'Track 3', to: 'Dawn Song', source: 'filename' }])
  const [overTag] = tagsmithCandidates([{ field: 'title', from: 'Dusk', to: 'Dawn Song', source: 'filename' }])
  assert.ok(overJunk.confidence > overTag.confidence)
})

test("over a blank tag the server's stand-in is no better than junk, unless the user set it, a reading contests it or nothing confirmed it", async () => {
  const { compareField: compare } = await import('../shared/field-comparison.js')
  const { pooledCandidates } = await import('../shared/suggestion-sources.js')
  const stand = {
    value: '04 - Velo - Sun',
    sourceId: 'navidrome',
    label: 'Navidrome',
    confidence: 0.6,
    basis: 'file-tags',
  }
  const reading = (value, extra = {}) => ({
    value,
    sourceId: 'tagsmith',
    label: 'Kept rules',
    confidence: 0.74,
    basis: 'tagsmith',
    blank: true,
    ...extra,
  })
  assert.equal(compare([stand, reading('Sun')], stand.value).suggested, 'Sun')
  assert.equal(
    compare([stand, { ...reading('Sun'), blank: undefined }], stand.value).suggested,
    undefined,
    'a written tag keeps its bar',
  )
  assert.equal(
    compare([stand, reading('Sun'), { value: stand.value, sourceId: 'user', label: 'You', confidence: 1 }], stand.value)
      .suggested,
    undefined,
  )
  assert.equal(
    compare([stand, reading('Sun'), reading('Velo - Sun', { confidence: 0.55 })], stand.value).suggested,
    undefined,
    'contested',
  )
  assert.equal(compare([stand, reading('Sun', { checked: false })], stand.value).suggested, undefined, 'unconfirmed')
  assert.equal(
    compare([stand, reading('Sun', { checked: false }), reading('Sun', { basis: 'other' })], stand.value).suggested,
    'Sun',
    'one confirmed source is enough',
  )
  const field = (blank, value = 'Sun') => ({
    field: 'title',
    value,
    confidence: 0.6,
    rule: 'file-template:act-title',
    ...(blank ? { blank } : {}),
  })
  assert.deepEqual(
    pooledCandidates([[field(true)], [field(true, 'Sun Rise')]]).map((item) => item.blank),
    [true, true],
    'blank in every copy',
  )
  assert.deepEqual(
    pooledCandidates([[field(true)], [field(undefined, 'Sun Rise')]]).map((item) => item.blank),
    [undefined, undefined],
    'one copy has the tag',
  )
  assert.deepEqual(
    pooledCandidates([[field(true)], []]).map((item) => item.blank),
    [undefined],
    'a copy that said nothing may have it',
  )
  const unconfirmed = { ...field(true), checked: false }
  for (const lists of [
    [[unconfirmed], [field(true)]],
    [[field(true)], [unconfirmed]],
  ])
    assert.equal(pooledCandidates(lists)[0].checked, undefined, 'one copy confirmed it, whichever comes first')
  assert.equal(pooledCandidates([[unconfirmed], [unconfirmed]])[0].checked, false)
  assert.equal(
    pooledCandidates([[unconfirmed, { ...field(true), rule: undefined, confidence: 0.5 }]])[0].checked,
    false,
    'another rule reading the same name',
  )
})

test("a blank mark stands only over the server's stand-in: a title that is one of the recording's file names, or a junk artist", async () => {
  const { standInMarks } = await import('../shared/suggestion-sources.js')
  const marked = [
    { field: 'title', value: 'Sun', confidence: 0.74, blank: true },
    { field: 'artist', value: 'Velo', confidence: 0.74, blank: true },
  ]
  const files = ['/m/Dawn/04 - Velo - Sun.flac', '/m/Copy/Sun.mp3']
  const marks = (shown) => standInMarks(marked, shown, files).map((item) => item.blank)
  assert.deepEqual(marks({ title: '04 - Velo - Sun', artist: '[Unknown Artist]' }), [true, true])
  assert.deepEqual(
    marks({ title: 'Sun', artist: 'Velo' }),
    [true, undefined],
    "another copy's name, and a written artist",
  )
  assert.deepEqual(
    marks({ title: 'Sun Rise', artist: '' }),
    [undefined, true],
    'a title from another copy, a provider or the user',
  )
})

test("with no artist, a title's 'Act - ' is split off when the album artist or most of the folder's artists are that act", () => {
  const split = (info) =>
    repairCandidates({ title: 'Velo - Kite', artist: '', file: '/m/Dawn/03 Kite and more.mp3', ...info }).map(
      (item) => [item.field, item.value, item.rule, item.confidence, item.bulk],
    )
  const confirmed = [
    ['title', 'Kite', 'split-title:act', 0.8, false],
    ['artist', 'Velo', 'split-title:act', 0.8, false],
  ]
  assert.deepEqual(split({ albumartist: 'Velo' }), confirmed)
  assert.deepEqual(split({ acts: ['velo', 'Velo', 'Ida'] }), confirmed, "most of the folder's artists, case aside")
  assert.deepEqual(split({ acts: ['Velo', 'Ida', 'Oslo'] }), [], 'one sibling of a compilation')
  assert.deepEqual(split({ acts: ['Velo', 'Velo', 'Ida', 'Oslo'] }), [], 'half is not most')
  assert.deepEqual(split({ title: 'Home and Away - Reprise', albumartist: 'Home' }), [], 'a partial credit')
  assert.deepEqual(split({ title: 'Up - Reprise', albumartist: 'U.P.' }), [], 'punctuation is part of a name')
  assert.deepEqual(
    split({ title: 'Track 1 - Reprise', acts: ['Track 1', 'Track 1', 'Track 1'] }),
    [],
    'junk names no act',
  )
  assert.deepEqual(
    split({ title: 'Various Artists - Kite', albumartist: 'Various Artists' }),
    [],
    'nor does a compilation',
  )
  assert.deepEqual(
    split({ artist: 'Ida', albumartist: 'Velo' }),
    [],
    'a track with an artist of its own keeps its title',
  )
  // A file named with the whole tag: in a folder named by title alone, the name says the title is the whole tag.
  const whole = (stems) =>
    split({ title: 'Velo - Reprise', albumartist: 'Velo', file: '/m/Dawn/03 - Velo - Reprise.mp3', stems })
  assert.deepEqual(whole(['Kite', 'Moss', 'Fern']), [])
  assert.deepEqual(whole(['Velo - Kite', 'Velo - Moss', 'Fern', 'Dawn']), [], 'half the names are no layout')
  assert.deepEqual(
    whole(['Velo - Kite', 'Velo - Moss', 'Velo - Fern']).map((item) => item[1]),
    ['Reprise', 'Velo'],
    'a folder named Act - Title reads it so',
  )
  assert.ok(
    !compareField(
      [
        { value: 'Velo - Kite', sourceId: 'local', label: 'File tags', confidence: 0.6, basis: 'file-tags' },
        { value: 'Kite', sourceId: 'tagsmith', label: 'Kept rules', confidence: 0.8, basis: 'tagsmith', bulk: false },
      ],
      'Velo - Kite',
    ).confident,
    'never with a whole album',
  )
})

test("through the local source, the folder's other artists confirm the act a title starts with", async () => {
  const { folderCandidates } = await import('./tagsmith-suggest.js')
  const library = {
    classify: () => ({ class: 'album', stats: { identified: 0 } }),
    plan: () => ({ decisions: [] }),
    categorize: () => ({}),
    relPath: (roots, file) => file,
    propose: () => ({ files: [] }),
  }
  const files = [
    ['Kite', 'Velo'],
    ['Moss', 'Velo'],
    ['Fern', 'Velo'],
    ['Velo - Sun', ''],
  ].map(([title, artist], index) => ({
    path: `/m/Dawn/0${index + 1} track.mp3`,
    tags: { title, artist, track: '' },
    extra: {},
    raw: {},
    duration: 0,
    pictures: [],
  }))
  const local = folderCandidates(library, '/m/Dawn', files).get('/m/Dawn/04 track.mp3')
  assert.deepEqual(
    local.filter((item) => item.rule === 'split-title:act').map((item) => [item.field, item.value]),
    [
      ['title', 'Sun'],
      ['artist', 'Velo'],
    ],
  )
  // Named with the whole tag, in a folder whose names start with the act.
  const named = files.map((info, index) => ({
    ...info,
    path: `/m/Dawn/0${index + 1} - Velo - ${['Kite', 'Moss', 'Fern', 'Sun'][index]}.mp3`,
  }))
  const read = folderCandidates(library, '/m/Dawn', named).get('/m/Dawn/04 - Velo - Sun.mp3')
  assert.deepEqual(
    read.filter((item) => item.rule === 'split-title:act').map((item) => item.value),
    ['Sun', 'Velo'],
  )
})

test("a quality tag at a title's end goes, and '03 Title' loses a zero-padded number that is the track's", () => {
  const titles = (info) =>
    repairCandidates({ artist: 'Velo', file: '/m/Dawn/x.mp3', ...info })
      .filter((item) => item.field === 'title')
      .map((item) => [item.value, item.rule])
  for (const tag of ['[320kbps]', '(128 kbps)', '[FLAC]', '{lossless}'])
    assert.deepEqual(titles({ title: `Kite ${tag}` }), [['Kite', 'quality-tag']], tag)
  assert.deepEqual(titles({ title: 'Kite [FLAC] [320kbps]' }), [['Kite', 'quality-tag']], 'every one that ends it')
  for (const own of ['Kite (Live)', 'Kite [V2]', 'Kite (16 Bit)', 'Kite (128 BPM)', 'Kite (Live 1999)'])
    assert.deepEqual(titles({ title: own }), [], `${own} is a title of its own`)
  assert.deepEqual(titles({ title: 'Kite [320] Remix' }), [], 'only at the end')
  assert.deepEqual(titles({ title: '03 Kite', track: '3' }), [['Kite', 'track-number']])
  assert.deepEqual(
    titles({ title: '03 Kite', file: '/m/Dawn/03 x.mp3' }),
    [['Kite', 'track-number']],
    "the file name's number",
  )
  assert.deepEqual(titles({ title: '03 Kite' }), [], 'no number to agree with')
  assert.deepEqual(titles({ title: '03 Kite', track: '4' }), [], 'another track')
  assert.deepEqual(titles({ title: '7 Rings', track: '7' }), [], "a title's own number has no leading zero")
  assert.deepEqual(
    titles({ title: '03 Kite', track: '3', file: '/m/Dawn/2-03 Kite.mp3' }),
    [['Kite', 'track-number']],
    'the tag over a disc-track file name',
  )
  assert.deepEqual(
    titles({ title: '03 Kite [FLAC]', track: '3' }),
    [['Kite', 'track-number']],
    'one answer cleans both',
  )
  assert.deepEqual(titles({ title: '03 - Kite [FLAC]', track: '3' }), [['Kite', 'track-number']])
})

test('a placeholder or a track number in a file name is never suggested as the artist, and an act named by a number still is', async () => {
  const FIELDS = [
    'title',
    'artist',
    'album',
    'albumartist',
    'track',
    'totaltracks',
    'disc',
    'totaldiscs',
    'date',
    'genre',
    'compilation',
  ]
  const { loadTagsmith } = await import('./embedded-tags.js')
  const { folderCandidates } = await import('./tagsmith-suggest.js')
  const library = await loadTagsmith()
  const artists = (names, track = () => '', artist = '[unknown]') => {
    const files = names.map((name, index) => ({
      path: `/m/Dawn/${name}.mp3`,
      tags: {
        ...Object.fromEntries(FIELDS.map((field) => [field, ''])),
        title: `Song ${'abcd'[index]}`,
        artist,
        album: 'Dawn',
        track: track(index),
      },
      extra: {},
      raw: {},
      duration: 0,
      pictures: [],
    }))
    return [...folderCandidates(library, '/m/Dawn', files).values()].map((list) => [
      ...new Set(list.filter((item) => item.field === 'artist').map((item) => item.value)),
    ])
  }
  const songs = ['Sun', 'Moss', 'Fern', 'Kite']
  assert.deepEqual(
    artists(
      songs.map((song, index) => `[unknown] - 0${index + 1} - ${song}`),
      (index) => String(index + 1),
    ),
    [[], [], [], []],
  )
  assert.deepEqual(
    artists(songs.map((song, index) => `[unknown] - ${index + 11} - ${song}`)),
    [[], [], [], []],
    'numbers that differ from file to file',
  )
  // A song alone in its folder has no other number to compare with.
  assert.deepEqual(artists(['847 - 03 - Sun'], undefined, ''), [[]], 'a leading zero')
  assert.deepEqual(
    artists(['847 - 12 - Sun'], () => '12', ''),
    [[]],
    'the number its tag gives',
  )
  assert.deepEqual(
    artists(
      songs.map((song, index) => `0${index + 1} - 847 - ${song}`),
      (index) => String(index + 1),
    ),
    [['847'], ['847'], ['847'], ['847']],
  )
})
