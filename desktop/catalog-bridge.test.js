import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DEFAULT_CONFIDENCE,
  FILE_TAGS_BASIS,
  createCatalogBridge,
  validateCatalogBridgeRequest,
} from '../shared/catalog-bridge.js'
import { compareField } from '../shared/field-comparison.js'
import { MAX_OPERATIONS, MAX_SUMMARY_LENGTH } from '../shared/catalog-ledger.js'
import { createFakeCatalogService } from '../shared/catalog-fake.js'

const T1 = 1000,
  T2 = 2000
const SIZE = 4096,
  YEAR = 1959,
  OTHER_YEAR = 1997
const policy = { analysisAllowed: true, network: 'none' }
const folder = {
  id: 'folder-a',
  kind: 'local-folder',
  label: 'Music',
  evidenceClass: 'deterministic',
  licence: 'user',
  policy,
}
const navidrome = {
  id: 'navidrome',
  kind: 'navidrome',
  label: 'Navidrome',
  evidenceClass: 'deterministic',
  licence: 'user',
  policy: { ...policy, network: 'lan' },
}
const musicbrainz = {
  id: 'musicbrainz',
  kind: 'musicbrainz',
  label: 'MusicBrainz',
  evidenceClass: 'deterministic',
  licence: 'CC0-1.0',
  policy: { analysisAllowed: false, network: 'internet', consent: 'online-lookups' },
}
const route = { kind: 'route', id: 'route-release' }
const blue = { album: 'Kind of Blue', albumArtist: 'Miles Davis', artist: 'Miles Davis', year: YEAR, genre: 'Jazz' }
const file = (name, albumId, track, tags) => ({
  path: `${albumId}/${name}.flac`,
  contentHash: `hash-${name}`,
  size: SIZE,
  track,
  providerTrackId: `song-${name}`,
  providerAlbumId: albumId,
  tags,
})

async function library() {
  const service = createFakeCatalogService()
  let clock = T2
  const bridge = createCatalogBridge(service, { now: () => ++clock })
  for (const source of [folder, navidrome, musicbrainz]) await service.registerSource(source)
  const {
    albumIds: [blueId, aguasId],
  } = await service.ingestScan({
    sourceId: folder.id,
    providerSourceId: navidrome.id,
    observedAt: T1,
    rootAvailable: true,
    complete: true,
    files: [
      file('so-what', 'nd-blue', 1, { ...blue, title: 'So What' }),
      file('all-blues', 'nd-blue', 2, { ...blue, title: 'All Blues' }),
      file('aguas', 'nd-aguas', 1, { album: 'Águas de Março', artist: 'Elis Regina', title: 'Águas de Março' }),
    ],
  })
  const version = async () => (await service.listCatalogAlbums({})).version
  const propose = async (id, operations) =>
    service.commitChangeSet({
      id,
      author: route,
      operations,
      evidence: [{ supports: true, sourceId: musicbrainz.id }],
      baseVersion: await version(),
      committedAt: ++clock,
    })
  return { service, bridge, blueId, aguasId, propose }
}
const field = (review, name) => review.fields.find((item) => item.field === name)

test('the window browses, opens and searches the projection, with the provider IDs it needs for covers and streams', async () => {
  const { bridge, blueId, aguasId } = await library()
  const page = await bridge.catalogAlbums({ sort: 'artist' })
  assert.deepEqual(
    page.albums.map((album) => [album.id, album.title, album.links[0].externalId, album.genre]),
    [
      [aguasId, 'Águas de Março', 'nd-aguas', undefined],
      [blueId, 'Kind of Blue', 'nd-blue', 'Jazz'],
    ],
  )
  const { album, version } = await bridge.catalogAlbum({ albumId: blueId })
  assert.deepEqual(
    album.tracks.map((track) => [track.title, track.links[0].externalId]),
    [
      ['So What', 'song-so-what'],
      ['All Blues', 'song-all-blues'],
    ],
  )
  // Each kind pages on its own, and a track brings the album it belongs to.
  const found = await bridge.catalogSearch({
    query: 'blues',
    albums: { offset: 0, limit: 5 },
    tracks: { offset: 0, limit: 5 },
  })
  assert.deepEqual(
    [found.albums, found.tracks.map((track) => track.title), found.trackAlbums.map((item) => item.id)],
    [[], ['All Blues'], [blueId]],
  )
  assert.equal(found.trackAlbums[0].tracks, undefined)
  assert.deepEqual((await bridge.catalogSearch({ query: 'blue', tracks: { offset: 1, limit: 5 } })).tracks, [])
  assert.deepEqual(
    (await bridge.catalogSearch({ query: 'blue', albums: { offset: 0, limit: 5 } })).albums.map((item) => item.id),
    [blueId],
  )
  const assetId = album.tracks[0].assetId
  assert.deepEqual(await bridge.playbackLinks({ assetIds: [assetId, 'asset-none'] }), {
    links: { [assetId]: album.tracks[0].links, 'asset-none': [] },
    version,
  })
  // The decisions keyed by the provider's ID come from the same rows.
  assert.equal((await bridge.albums()).albums['nd-blue'].albumId, blueId)
})

test('a field shows who set it, and a correction, a lock and an undo each change that', async () => {
  const { bridge, blueId, propose } = await library()
  const review = async () => bridge.albumReview({ albumId: blueId })
  assert.deepEqual((await review()).fields, [
    { field: 'title', value: 'Kind of Blue', origin: 'tags', by: undefined, locked: false, undoable: false },
    { field: 'artist', value: 'Miles Davis', origin: 'tags', by: undefined, locked: false, undoable: false },
    { field: 'year', value: YEAR, origin: 'tags', by: undefined, locked: false, undoable: false },
    { field: 'genre', value: 'Jazz', origin: 'tags', by: undefined, locked: false, undoable: false },
  ])
  // A route repairs the title and the year.
  const repaired = await propose('repair-1', [
    {
      kind: 'set-field',
      subject: { kind: 'album', id: blueId },
      field: 'title',
      value: 'Kind of Blue (Legacy Edition)',
    },
    { kind: 'set-field', subject: { kind: 'album', id: blueId }, field: 'year', value: OTHER_YEAR },
  ])
  assert.equal(repaired.status, 'applied')
  assert.deepEqual(field(await review(), 'title'), {
    field: 'title',
    value: 'Kind of Blue (Legacy Edition)',
    origin: 'route',
    by: 'route-release',
    locked: false,
    undoable: true,
  })
  // The user corrects it: the value is theirs, and undoing it shows the route's value again.
  assert.deepEqual(await bridge.setField({ albumId: blueId, field: 'title', value: '  Kind of Blue (Mono) ' }), {
    applied: true,
  })
  assert.deepEqual(field(await review(), 'title'), {
    field: 'title',
    value: 'Kind of Blue (Mono)',
    origin: 'user',
    by: undefined,
    locked: false,
    undoable: true,
  })
  assert.deepEqual(await bridge.undoField({ albumId: blueId, field: 'title' }), { status: 'undone' })
  assert.equal(field(await review(), 'title').origin, 'route')
  // Undoing the route's title leaves its year, and the tags show again.
  assert.deepEqual(await bridge.undoField({ albumId: blueId, field: 'title' }), { status: 'undone' })
  assert.deepEqual(
    [field(await review(), 'title').value, field(await review(), 'title').origin, field(await review(), 'year').value],
    ['Kind of Blue', 'tags', OTHER_YEAR],
  )
  assert.deepEqual(await bridge.undoField({ albumId: blueId, field: 'title' }), {
    status: 'blocked',
    reason: 'nothing-to-undo',
    blockedBy: [],
  })
  // A locked field refuses the route, not the user.
  assert.deepEqual(await bridge.lockField({ albumId: blueId, field: 'artist', locked: true }), { applied: true })
  assert.equal(field(await review(), 'artist').locked, true)
  assert.equal(
    (
      await propose('repair-2', [
        { kind: 'set-field', subject: { kind: 'album', id: blueId }, field: 'artist', value: 'Miles Davis Sextet' },
      ])
    ).reason,
    'locked',
  )
  assert.deepEqual(await bridge.setField({ albumId: blueId, field: 'artist', value: 'Miles Davis Sextet' }), {
    applied: true,
  })
  assert.deepEqual(await bridge.lockField({ albumId: blueId, field: 'artist', locked: false }), { applied: true })
  assert.equal(field(await review(), 'artist').locked, false)
})

test('the activity list compares each operation of a route change and undoes one of them', async () => {
  const { bridge, blueId, aguasId, propose } = await library()
  await propose('repair-1', [
    {
      kind: 'set-field',
      subject: { kind: 'album', id: blueId },
      field: 'title',
      value: 'Kind of Blue (Legacy Edition)',
    },
    { kind: 'set-field', subject: { kind: 'album', id: aguasId }, field: 'year', value: OTHER_YEAR },
  ])
  const [entry] = (await bridge.activity()).entries
  assert.deepEqual([entry.actor, entry.route, entry.undoable], ['kept', 'route-release', true])
  assert.deepEqual(entry.operations, [
    { index: 0, label: 'Title', before: 'Kind of Blue', after: 'Kind of Blue (Legacy Edition)', undone: false },
    { index: 1, label: 'Year', before: undefined, after: String(OTHER_YEAR), undone: false },
  ])
  assert.deepEqual(await bridge.undo({ id: 'repair-1', operations: [1] }), { status: 'undone' })
  const [partly] = (await bridge.activity()).entries
  assert.deepEqual([partly.undone, partly.operations.map((item) => item.undone)], [false, [false, true]])
  assert.equal((await bridge.catalogAlbum({ albumId: blueId })).album.title, 'Kind of Blue (Legacy Edition)')
  assert.equal((await bridge.catalogAlbum({ albumId: aguasId })).album.year, undefined)
  assert.deepEqual(await bridge.undo({ id: 'repair-1' }), { status: 'undone' })
  assert.equal((await bridge.activity()).entries[0].undone, true)
  // A hand-set trait and a favourite name the album by its anchor too.
  assert.deepEqual(await bridge.setFavorite({ albumId: blueId, value: true }), { applied: true })
  assert.deepEqual((await bridge.activity()).entries[0].operations, [
    { index: 0, label: 'Favourite', before: 'No', after: 'Yes', undone: false },
  ])
  const older = await bridge.activity({ offset: 1, limit: 1 })
  assert.deepEqual([older.total, older.entries.map((receipt) => receipt.id)], [2, [entry.id]])
})

test('the activity list names the song a change is about, and claims no earlier number', async () => {
  const { service, bridge, blueId, propose } = await library()
  const [, second] = (await service.getCatalogAlbum({ albumId: blueId })).album.tracks
  await propose('repair-numbers', [{ kind: 'move-track', assetId: second.assetId, albumId: blueId, disc: 1, track: 4 }])
  const [entry] = (await bridge.activity()).entries
  assert.deepEqual(entry.operations, [
    { index: 0, of: 'All Blues', label: 'Number', beforeUnknown: true, after: 'disc 1, track 4', undone: false },
  ])
})

test('requests of the catalog and review operations are validated before they cross IPC', () => {
  const valid = [
    ['catalog-albums', []],
    ['catalog-albums', [{ offset: 0, limit: 500, sort: 'artist' }]],
    ['catalog-albums', [{ limit: 1, all: true }]],
    ['catalog-album', [{ albumId: 'album:1' }]],
    ['catalog-search', [{ query: 'blue', tracks: { offset: 50, limit: 50 } }]],
    ['playback-links', [{ assetIds: ['asset:1'] }]],
    ['album-review', [{ albumId: 'album:1' }]],
    ['set-field', [{ albumId: 'album:1', field: 'year', value: YEAR }]],
    ['lock-field', [{ albumId: 'album:1', field: 'title', locked: true }]],
    ['undo-field', [{ albumId: 'album:1', field: 'genre' }]],
    ['undo', [{ id: 'change:1', operations: [0] }]],
    ['set-trait', [{ albumId: 'album:1', trait: 'energy', value: 1 }]],
    ['activity', [{ offset: 1, limit: 2 }]],
  ]
  for (const [method, args] of valid) assert.doesNotThrow(() => validateCatalogBridgeRequest(method, args), method)
  const invalid = [
    ['catalog-albums', [{ limit: 501 }]],
    ['catalog-albums', [{ all: 'yes' }]],
    ['catalog-album', [{ albumId: '/etc/passwd' }]],
    ['catalog-search', [{ query: 'blue', tracks: { offset: 0, limit: 101 } }]],
    ['catalog-search', [{ albums: { offset: 0, limit: 1 } }]],
    ['playback-links', [{ assetIds: ['../x'] }]],
    ['set-field', [{ albumId: 'album:1', field: 'trait.mood', value: 1 }]],
    ['set-field', [{ albumId: 'album:1', field: 'title', value: '   ' }]],
    ['set-field', [{ albumId: 'album:1', field: 'year', value: '1959' }]],
    ['lock-field', [{ albumId: 'album:1', field: 'tracks', locked: true }]],
    ['undo', [{ id: 'change:1', operations: [] }]],
    ['set-trait', [{ albumId: 'album:1', providerAlbumId: 'nd', trait: 'energy', value: 1 }]],
    ['set-favorite', [{ value: true }]],
    ['activity', [{ offset: -1 }]],
    ['activity', [{ offset: '1' }]],
  ]
  for (const [method, args] of invalid)
    assert.throws(
      () => validateCatalogBridgeRequest(method, args),
      /Invalid catalog request/,
      `${method} ${JSON.stringify(args)}`,
    )
})

test('a track is reviewed against its sources, and what the user picks is one change set that undoes field by field', async () => {
  const { service, blueId } = await library()
  const MB_SURE = 0.9,
    RULE_SURE = 0.5
  let clock = T2,
    online = true
  const suggestions = async ({ fields }) => {
    if (!online) throw new Error('offline')
    return [
      {
        field: 'title',
        value: `${fields.title} (Remastered)`,
        sourceId: musicbrainz.id,
        label: 'MusicBrainz',
        confidence: MB_SURE,
      },
      { field: 'title', value: 'So  What', sourceId: 'tagsmith-filename', label: 'File name', confidence: RULE_SURE },
      { field: 'title', value: 'x', sourceId: '../not-an-id', label: 'Bad', confidence: MB_SURE },
    ]
  }
  const bridge = createCatalogBridge(service, { now: () => ++clock, suggestions })
  const { album } = await bridge.catalogAlbum({ albumId: blueId })
  const [{ assetId }] = album.tracks,
    subject = { kind: 'asset', id: assetId }
  // The music server reads the same tags as the folder: listed, and counted as one witness.
  await service.recordObservation({ sourceId: navidrome.id, subject, field: 'title', value: 'So What', observedAt: T2 })
  const before = (await service.getAsset({ assetId })).asset
  const reviewed = async () => bridge.trackReview({ assetId })
  const title = field(await reviewed(), 'title')
  assert.deepEqual([title.value, title.origin, title.undoable], ['So What', 'tags', false])
  assert.deepEqual(
    title.candidates.map((item) => [item.label, item.value, item.confidence, item.basis]),
    [
      ['File tags', 'So What', DEFAULT_CONFIDENCE.tags, FILE_TAGS_BASIS],
      ['Navidrome', 'So What', DEFAULT_CONFIDENCE.tags, FILE_TAGS_BASIS],
      ['MusicBrainz', 'So What (Remastered)', MB_SURE, undefined],
      ['File name', 'So  What', RULE_SURE, undefined],
    ],
  )
  const compared = compareField(title.candidates, title.value)
  assert.deepEqual(
    compared.options.map((option) => [option.value, option.witnesses, option.sources.length, option.current]),
    [
      ['So What (Remastered)', 1, 1, false],
      ['So What', 2, 3, true],
    ],
  )
  assert.deepEqual(
    [compared.agreement, compared.suggested, compared.options[1].confidence.toFixed(2)],
    ['disagree', 'So What (Remastered)', '0.80'],
  )
  assert.equal(compareField(field(await reviewed(), 'artist').candidates, 'Miles Davis').agreement, 'single')

  // Accepting a suggestion and typing another value is one gesture: one receipt.
  const request = {
    assetId,
    values: { title: ' So What (Remastered) ', artist: 'Miles Davis Sextet' },
    changeId: 'change:review-1',
  }
  assert.deepEqual(await bridge.applyTrackReview(request), {
    applied: true,
    changeId: 'change:review-1',
    fields: ['title', 'artist'],
  })
  assert.deepEqual(await bridge.applyTrackReview(request), {
    applied: true,
    changeId: 'change:review-1',
    fields: ['title', 'artist'],
  })
  assert.deepEqual(await bridge.applyTrackReview({ assetId, values: { title: 'So What (Remastered)' } }), {
    applied: false,
    reason: 'unchanged',
  })
  const track = async () => {
    const [first] = (await bridge.catalogAlbum({ albumId: blueId })).album.tracks
    return [first.title, first.artist]
  }
  assert.deepEqual(await track(), ['So What (Remastered)', 'Miles Davis Sextet'])
  assert.deepEqual(
    (await bridge.catalogSearch({ query: 'remastered', tracks: { offset: 0, limit: 5 } })).tracks.map(
      (item) => item.assetId,
    ),
    [assetId],
  )
  const receipts = async () =>
    (await bridge.activity()).entries.map((entry) => [
      entry.id,
      entry.summary,
      entry.undone,
      entry.operations.map((item) => [item.label, item.before, item.after, item.undone]),
    ])
  assert.deepEqual(await receipts(), [
    [
      'change:review-1',
      'Reviewed the details of So What',
      false,
      [
        ['Title', 'So What', 'So What (Remastered)', false],
        ['Artist', 'Miles Davis', 'Miles Davis Sextet', false],
      ],
    ],
  ])
  // The user's value is certain, so nothing is suggested over it. The file is as it was.
  const mine = field(await reviewed(), 'title')
  assert.deepEqual(
    [mine.origin, mine.undoable, mine.candidates.at(-1).label, compareField(mine.candidates, mine.value).suggested],
    ['user', true, 'You', undefined],
  )
  const after = (await service.getAsset({ assetId })).asset
  assert.deepEqual([after.contentHash, after.locations], [before.contentHash, before.locations])

  // Undo one field, then the rest of the change set from Activity.
  assert.deepEqual(await bridge.undoField({ assetId, field: 'title' }), { status: 'undone' })
  assert.deepEqual(await track(), ['So What', 'Miles Davis Sextet'])
  assert.deepEqual(
    (await receipts())[0][3].map((item) => item[3]),
    [true, false],
  )
  assert.equal((await bridge.undoField({ assetId, field: 'title' })).status, 'blocked')
  assert.deepEqual(await bridge.undo({ id: 'change:review-1' }), { status: 'undone' })
  assert.deepEqual([await track(), (await receipts())[0][2]], [['So What', 'Miles Davis'], true])
  assert.equal(field(await reviewed(), 'artist').origin, 'tags')

  // A service that cannot be asked leaves the stored sources on show.
  online = false
  const offline = await reviewed()
  assert.deepEqual(
    [offline.complete, field(offline, 'title').candidates.map((item) => item.label)],
    [false, ['File tags', 'Navidrome']],
  )
  assert.deepEqual(await bridge.trackReview({ assetId: 'asset-none' }), {
    assetId: 'asset-none',
    fields: [],
    complete: true,
  })

  for (const [method, args] of [
    ['track-review', [{ assetId }]],
    ['apply-track-review', [{ assetId, values: { title: 'A' } }]],
    ['undo-field', [{ assetId, field: 'artist' }]],
  ])
    assert.doesNotThrow(() => validateCatalogBridgeRequest(method, args))
  for (const [method, args] of [
    ['track-review', [{ assetId: '../x' }]],
    ['apply-track-review', [{ assetId, values: {} }]],
    ['apply-track-review', [{ assetId, values: { year: '1959' } }]],
    ['apply-track-review', [{ assetId, values: { title: '  ' } }]],
    ['undo-field', [{ assetId, field: 'year' }]],
    ['undo-field', [{ assetId, albumId: blueId, field: 'title' }]],
  ])
    assert.throws(() => validateCatalogBridgeRequest(method, args), /Invalid catalog request/)
})

test('an inference kept out of album-wide accept is still suggested on its track', async () => {
  const { service, blueId } = await library()
  const SURE = 0.9
  const suggestions = async () => [
    {
      field: 'title',
      value: 'Velo Kite',
      sourceId: 'tagsmith',
      label: 'Kept rules',
      confidence: SURE,
      basis: 'local-files',
      bulk: false,
    },
  ]
  const bridge = createCatalogBridge(service, { now: () => T2, suggestions })
  const [assetId] = (await bridge.catalogAlbum({ albumId: blueId })).album.tracks.map((track) => track.assetId)
  const title = field(await bridge.trackReview({ assetId }), 'title')
  assert.equal(title.candidates.find((item) => item.value === 'Velo Kite').bulk, false)
  assert.deepEqual(
    ['suggested', 'confident'].map((key) => compareField(title.candidates, title.value)[key]),
    ['Velo Kite', false],
  )
  assert.deepEqual((await bridge.albumSuggestions({ albumId: blueId })).tracks, [])
})

test("a local answer's marks for a blank tag and an unconfirmed reading reach the review", async () => {
  const { service, blueId } = await library()
  const READING = 0.74
  const suggestions = async () => [
    {
      field: 'title',
      value: 'Velo Kite',
      sourceId: 'tagsmith',
      label: 'Kept rules',
      confidence: READING,
      basis: 'local-files',
      bulk: false,
      blank: true,
    },
    {
      field: 'title',
      value: 'Velo Moss',
      sourceId: 'tagsmith',
      label: 'Kept rules',
      confidence: READING,
      basis: 'local-files',
      bulk: false,
      blank: true,
      checked: false,
    },
  ]
  const bridge = createCatalogBridge(service, { now: () => T2, suggestions })
  const [assetId] = (await bridge.catalogAlbum({ albumId: blueId })).album.tracks.map((track) => track.assetId)
  const title = field(await bridge.trackReview({ assetId }), 'title')
  assert.deepEqual(
    ['Velo Kite', 'Velo Moss'].map((value) => {
      const item = title.candidates.find((candidate) => candidate.value === value)
      return [item.blank, item.checked]
    }),
    [
      [true, undefined],
      [true, false],
    ],
  )
})

test('an album accepts every suggested field as one change set, leaving hand-set values and tracks without suggestions alone', async () => {
  const { service, blueId } = await library()
  const MB_SURE = 0.9,
    WEAK = 0.3
  let clock = T2
  const suggestions = async ({ fields }) =>
    fields.title === 'So What'
      ? [
          {
            field: 'title',
            value: 'So What (Remastered)',
            sourceId: musicbrainz.id,
            label: 'MusicBrainz',
            confidence: MB_SURE,
          },
          {
            field: 'artist',
            value: 'Miles Davis Quintet',
            sourceId: musicbrainz.id,
            label: 'MusicBrainz',
            confidence: MB_SURE,
          },
        ]
      : [
          {
            field: 'title',
            value: 'All Blues (Mono)',
            sourceId: musicbrainz.id,
            label: 'MusicBrainz',
            confidence: MB_SURE,
          },
          { field: 'artist', value: 'Davis', sourceId: 'tagsmith-filename', label: 'File name', confidence: WEAK },
        ]
  const bridge = createCatalogBridge(service, { now: () => ++clock, suggestions })
  const { album } = await bridge.catalogAlbum({ albumId: blueId })
  const [one, two] = album.tracks.map((track) => track.assetId)
  const shown = async () =>
    (await bridge.catalogAlbum({ albumId: blueId })).album.tracks.map((track) => [track.title, track.artist])
  // The second title is the user's own: nothing is suggested over it. A weak artist suggestion is not one.
  assert.deepEqual(await bridge.applyTrackReview({ assetId: two, values: { title: 'All Blues (mine)' } }), {
    applied: true,
    changeId: (await bridge.activity()).entries[0].id,
    fields: ['title'],
  })
  const listed = await bridge.albumSuggestions({ albumId: blueId })
  assert.deepEqual(
    listed.tracks.map((track) => [
      track.assetId,
      track.changes.map((change) => [change.field, change.from, change.to, change.by]),
    ]),
    [
      [
        one,
        [
          ['title', 'So What', 'So What (Remastered)', ['MusicBrainz']],
          ['artist', 'Miles Davis', 'Miles Davis Quintet', ['MusicBrainz']],
        ],
      ],
    ],
  )
  assert.equal(listed.complete, true)
  // A suggestion for the track the user set by hand is refused even if a stale review still names it.
  const items = [
    { assetId: one, field: 'title', value: 'So What (Remastered)', from: 'So What' },
    { assetId: one, field: 'artist', value: 'Miles Davis Quintet', from: 'Miles Davis' },
    { assetId: two, field: 'title', value: 'All Blues (Mono)', from: 'All Blues (mine)' },
  ]
  const before = (await bridge.activity()).total
  const request = { albumId: blueId, items, changeId: 'change:album-1' }
  assert.deepEqual(await bridge.applyAlbumSuggestions(request), {
    applied: true,
    changeId: 'change:album-1',
    changes: 2,
    tracks: 1,
    skipped: 1,
  })
  assert.deepEqual(await shown(), [
    ['So What (Remastered)', 'Miles Davis Quintet'],
    ['All Blues (mine)', 'Miles Davis'],
  ])
  // A resend after a lost reply applies nothing twice and is answered as the first send was.
  assert.deepEqual(await bridge.applyAlbumSuggestions(request), {
    applied: true,
    changeId: 'change:album-1',
    changes: 2,
    tracks: 1,
    skipped: 1,
  })
  const { entries, total } = await bridge.activity()
  assert.equal(total, before + 1)
  assert.deepEqual(
    [entries[0].id, entries[0].summary, entries[0].operations.map((item) => [item.label, item.before, item.after])],
    [
      'change:album-1',
      'Accepted suggested details for Kind of Blue',
      [
        ['Title', 'So What', 'So What (Remastered)'],
        ['Artist', 'Miles Davis', 'Miles Davis Quintet'],
      ],
    ],
  )
  assert.deepEqual((await bridge.albumSuggestions({ albumId: blueId })).tracks, [])
  assert.deepEqual(await bridge.applyAlbumSuggestions({ albumId: blueId, items: [items[0]] }), {
    applied: false,
    reason: 'unchanged',
  })

  // One field can be undone on its own, then the whole change set from Activity.
  assert.deepEqual(await bridge.undoField({ assetId: one, field: 'artist' }), { status: 'undone' })
  assert.deepEqual(await shown(), [
    ['So What (Remastered)', 'Miles Davis'],
    ['All Blues (mine)', 'Miles Davis'],
  ])
  assert.deepEqual(await bridge.undo({ id: 'change:album-1' }), { status: 'undone' })
  assert.deepEqual(await shown(), [
    ['So What', 'Miles Davis'],
    ['All Blues (mine)', 'Miles Davis'],
  ])
  assert.equal((await bridge.albumSuggestions({ albumId: blueId })).tracks.length, 1)

  // Tracks the album does not own, and an album that is not known, are not written.
  assert.deepEqual(
    await bridge.applyAlbumSuggestions({
      albumId: blueId,
      items: [{ assetId: 'asset-none', field: 'title', value: 'x' }],
    }),
    { applied: false, reason: 'unchanged' },
  )
  assert.deepEqual(await bridge.albumSuggestions({ albumId: 'album-none' }), {
    albumId: 'album-none',
    tracks: [],
    complete: true,
    refreshing: false,
  })

  assert.doesNotThrow(() => validateCatalogBridgeRequest('album-suggestions', [{ albumId: blueId }]))
  assert.doesNotThrow(() => validateCatalogBridgeRequest('apply-album-suggestions', [request]))
  for (const [method, args] of [
    ['album-suggestions', [{ albumId: '../x' }]],
    ['album-suggestions', [{ albumId: blueId, assetId: one }]],
    ['apply-album-suggestions', [{ albumId: blueId, items: [] }]],
    ['apply-album-suggestions', [{ albumId: blueId, items: [{ assetId: one, field: 'year', value: '1959' }] }]],
    ['apply-album-suggestions', [{ albumId: blueId, items: [{ assetId: one, field: 'title', value: '  ' }] }]],
    ['apply-album-suggestions', [{ albumId: blueId, items: [{ ...items[0], note: 'x' }] }]],
    ['apply-album-suggestions', [{ albumId: blueId, items: [{ ...items[0], from: 1 }] }]],
    ['apply-album-suggestions', [{ items }]],
    ['apply-album-suggestions', [{ albumId: blueId, items, changeId: '../x' }]],
  ])
    assert.throws(() => validateCatalogBridgeRequest(method, args), /Invalid catalog request/)
})

test('an album accept leaves alone a value that is no longer the one reviewed', async () => {
  const { service, blueId } = await library()
  let clock = T2
  const bridge = createCatalogBridge(service, { now: () => ++clock })
  const [one, two] = (await bridge.catalogAlbum({ albumId: blueId })).album.tracks.map((track) => track.assetId)
  const items = [
    { assetId: one, field: 'title', value: 'Kite (Live)', from: 'Kite' },
    { assetId: two, field: 'title', value: 'All Blues (Mono)', from: 'All Blues' },
  ]
  assert.deepEqual(await bridge.applyAlbumSuggestions({ albumId: blueId, items, changeId: 'change:album-old' }), {
    applied: true,
    changeId: 'change:album-old',
    changes: 1,
    tracks: 1,
    skipped: 1,
  })
  assert.deepEqual(
    (await bridge.catalogAlbum({ albumId: blueId })).album.tracks.map((track) => track.title),
    ['So What', 'All Blues (Mono)'],
  )
})

test('an album accept checks again when a hand edit lands while it is being checked, and leaves the hand edit alone', async () => {
  const { service, blueId } = await library()
  let clock = T2,
    during
  // The hand edit lands while the accept reads the second track, after it has checked the first.
  const watched = new Proxy(service, {
    get: (target, name) =>
      name !== 'getAsset'
        ? target[name]
        : async (request) => {
            const edit = request.assetId === during?.when ? during.edit : undefined
            if (edit) {
              during = undefined
              await edit()
            }
            return target.getAsset(request)
          },
  })
  const bridge = createCatalogBridge(watched, { now: () => ++clock })
  const [one, two] = (await bridge.catalogAlbum({ albumId: blueId })).album.tracks.map((track) => track.assetId)
  during = { when: two, edit: () => bridge.applyTrackReview({ assetId: one, values: { title: 'So What (mine)' } }) }
  const items = [
    { assetId: one, field: 'title', value: 'So What (Remastered)', from: 'So What' },
    { assetId: two, field: 'title', value: 'All Blues (Mono)', from: 'All Blues' },
  ]
  assert.deepEqual(await bridge.applyAlbumSuggestions({ albumId: blueId, items, changeId: 'change:album-race' }), {
    applied: true,
    changeId: 'change:album-race',
    changes: 1,
    tracks: 1,
    skipped: 1,
  })
  assert.equal(during, undefined)
  assert.deepEqual(
    (await bridge.catalogAlbum({ albumId: blueId })).album.tracks.map((track) => track.title),
    ['So What (mine)', 'All Blues (Mono)'],
  )
})

test('a resend is answered from the change set it names, and a change ID of another request is refused', async () => {
  const { service, blueId } = await library()
  let clock = T2
  const bridge = createCatalogBridge(service, { now: () => ++clock })
  const [one, two] = (await bridge.catalogAlbum({ albumId: blueId })).album.tracks.map((track) => track.assetId)
  const request = {
    assetId: one,
    values: { title: 'So What (Remastered)', artist: 'Miles Davis Sextet' },
    changeId: 'change:resend-1',
  }
  const receipt = { applied: true, changeId: 'change:resend-1', fields: ['title', 'artist'] }
  assert.deepEqual(await bridge.applyTrackReview(request), receipt)
  // Undoing one field since does not turn the resend into a new, smaller change.
  assert.deepEqual(await bridge.undoField({ assetId: one, field: 'artist' }), { status: 'undone' })
  assert.deepEqual(await bridge.applyTrackReview(request), receipt)
  const shown = async () =>
    (await bridge.catalogAlbum({ albumId: blueId })).album.tracks.map((track) => [track.title, track.artist])
  assert.deepEqual(await shown(), [
    ['So What (Remastered)', 'Miles Davis'],
    ['All Blues', 'Miles Davis'],
  ])
  // The same ID for another track, or for other values, is not a resend.
  assert.deepEqual(
    await bridge.applyTrackReview({ assetId: two, values: { artist: 'Miles Davis' }, changeId: 'change:resend-1' }),
    { applied: false, reason: 'conflict' },
  )
  assert.deepEqual(
    await bridge.applyTrackReview({ assetId: one, values: { title: 'Something else' }, changeId: 'change:resend-1' }),
    { applied: false, reason: 'conflict' },
  )
  assert.deepEqual(
    await bridge.applyAlbumSuggestions({
      albumId: blueId,
      items: [{ assetId: two, field: 'title', value: 'All Blues (Mono)' }],
      changeId: 'change:resend-1',
    }),
    { applied: false, reason: 'conflict' },
  )
  // Asking for more than the first send did, or naming its change from an album accept, is not a resend either.
  assert.deepEqual(
    await bridge.applyTrackReview({
      ...request,
      values: { ...request.values, title: 'So What (Remastered)' },
      changeId: 'change:resend-1',
    }),
    receipt,
  )
  assert.deepEqual(
    await bridge.applyTrackReview({
      assetId: one,
      values: { title: 'So What (Remastered)' },
      changeId: 'change:resend-1',
    }),
    { applied: false, reason: 'conflict' },
  )
  assert.deepEqual(
    await bridge.applyAlbumSuggestions({
      albumId: blueId,
      items: [{ assetId: one, field: 'title', value: 'So What (Remastered)' }],
      changeId: 'change:resend-1',
    }),
    { applied: false, reason: 'conflict' },
  )
  assert.deepEqual(await shown(), [
    ['So What (Remastered)', 'Miles Davis'],
    ['All Blues', 'Miles Davis'],
  ])

  // A resend that arrives while the first send is still saved gets the same answer, and one change set.
  const both = [
    { assetId: two, values: { title: 'All Blues (Mono)' }, changeId: 'change:resend-2' },
    { assetId: two, values: { title: 'All Blues (Mono)' }, changeId: 'change:resend-2' },
  ]
  const answers = await Promise.all(both.map((item) => bridge.applyTrackReview(item)))
  assert.deepEqual(answers, [
    { applied: true, changeId: 'change:resend-2', fields: ['title'] },
    { applied: true, changeId: 'change:resend-2', fields: ['title'] },
  ])
  assert.equal((await bridge.activity()).entries.filter((entry) => entry.id === 'change:resend-2').length, 1)
  assert.deepEqual(
    await bridge.applyTrackReview({
      assetId: two,
      values: { title: 'All Blues (Mono)', artist: 'Someone' },
      changeId: 'change:resend-2',
    }),
    { applied: false, reason: 'conflict' },
  )
  // A change made before this bridge started, or by another one, is not this request's.
  const later = createCatalogBridge(service, { now: () => ++clock })
  assert.deepEqual(
    await later.applyTrackReview({ assetId: two, values: { title: 'All Blues (Mono)' }, changeId: 'change:resend-2' }),
    { applied: false, reason: 'conflict' },
  )
})

test('an album accept and a review stay within what one change set takes', async () => {
  const { service, blueId } = await library()
  let clock = T2
  const many = MAX_OPERATIONS + 1
  const items = Array.from({ length: many }, (_, index) => ({ assetId: `asset-${index}`, field: 'title', value: 'x' }))
  assert.throws(
    () => validateCatalogBridgeRequest('apply-album-suggestions', [{ albumId: blueId, items }]),
    /Invalid catalog request/,
  )
  assert.doesNotThrow(() =>
    validateCatalogBridgeRequest('apply-album-suggestions', [
      { albumId: blueId, items: items.slice(0, MAX_OPERATIONS) },
    ]),
  )
  // Two values for one field of one track would be undone one at a time.
  const twice = [
    { assetId: 'asset-a', field: 'title', value: 'One' },
    { assetId: 'asset-a', field: 'title', value: 'Two' },
  ]
  assert.throws(
    () => validateCatalogBridgeRequest('apply-album-suggestions', [{ albumId: blueId, items: twice }]),
    /Invalid catalog request/,
  )

  // An album with more suggested changes than one change set takes offers the first ones; the rest come after.
  const big = createFakeCatalogService()
  for (const source of [folder, navidrome]) await big.registerSource(source)
  const count = MAX_OPERATIONS / 2 + 1
  const {
    albumIds: [bigId],
  } = await big.ingestScan({
    sourceId: folder.id,
    providerSourceId: navidrome.id,
    observedAt: T1,
    rootAvailable: true,
    complete: true,
    files: Array.from({ length: count }, (_, index) =>
      file(`song-${index}`, 'nd-big', index + 1, { album: 'Big', artist: 'Band', title: `Song ${index}` }),
    ),
  })
  const sure = async ({ fields }) => [
    {
      field: 'title',
      value: `${fields.title} (Live)`,
      sourceId: musicbrainz.id,
      label: 'MusicBrainz',
      confidence: 0.9,
    },
    { field: 'artist', value: 'Band Two', sourceId: musicbrainz.id, label: 'MusicBrainz', confidence: 0.9 },
  ]
  const offered = await createCatalogBridge(big, { now: () => ++clock, suggestions: sure }).albumSuggestions({
    albumId: bigId,
  })
  assert.deepEqual(
    [offered.tracks.length, offered.tracks.flatMap((track) => track.changes).length],
    [count - 1, MAX_OPERATIONS],
  )

  // A long title is saved, and saved again: the receipt names it within the ledger's length.
  const bridge = createCatalogBridge(service, { now: () => ++clock })
  const [one] = (await bridge.catalogAlbum({ albumId: blueId })).album.tracks.map((track) => track.assetId)
  const long = 'Ω'.repeat(MAX_SUMMARY_LENGTH)
  assert.equal((await bridge.applyTrackReview({ assetId: one, values: { title: long } })).applied, true)
  assert.equal((await bridge.applyTrackReview({ assetId: one, values: { title: `${long} again` } })).applied, true)
  const [latest] = (await bridge.activity()).entries
  assert.ok(
    latest.summary.length <= MAX_SUMMARY_LENGTH &&
      latest.summary.startsWith('Reviewed the details of Ω') &&
      latest.summary.endsWith('…'),
    latest.summary,
  )
})

test('a request still being saved keeps its change ID, and a commit whose reply was lost is recognised as saved', async () => {
  const { service, blueId } = await library()
  let clock = T2,
    hold,
    lose = false
  const watched = new Proxy(service, {
    get: (target, name) => {
      if (name === 'getAsset')
        return async (request) => {
          if (hold && request.assetId === hold.assetId) await hold.promise
          return target.getAsset(request)
        }
      if (name === 'commitChangeSet')
        return async (input) => {
          const result = await target.commitChangeSet(input)
          if (lose) {
            lose = false
            throw new Error('reply lost')
          }
          return result
        }
      return target[name]
    },
  })
  const bridge = createCatalogBridge(watched, { now: () => ++clock })
  const [one, two] = (await bridge.catalogAlbum({ albumId: blueId })).album.tracks.map((track) => track.assetId)
  let release = () => {}
  hold = {
    assetId: one,
    promise: new Promise((resolve) => {
      release = resolve
    }),
  }
  const first = bridge.applyTrackReview({ assetId: one, values: { title: 'Held' }, changeId: 'change:held' })
  // Many other named requests while it waits do not push it out.
  await Promise.all(
    Array.from({ length: 101 }, (_, index) =>
      bridge.applyTrackReview({
        assetId: `asset-none-${index}`,
        values: { title: 'x' },
        changeId: `change:other-${index}`,
      }),
    ),
  )
  assert.deepEqual(
    await bridge.applyTrackReview({ assetId: two, values: { title: 'Other' }, changeId: 'change:held' }),
    { applied: false, reason: 'conflict' },
  )
  hold = undefined
  release()
  assert.deepEqual(await first, { applied: true, changeId: 'change:held', fields: ['title'] })

  lose = true
  assert.deepEqual(
    await bridge.applyTrackReview({ assetId: two, values: { title: 'Saved anyway' }, changeId: 'change:lost' }),
    { applied: true, changeId: 'change:lost', fields: ['title'] },
  )
  assert.deepEqual(
    (await bridge.catalogAlbum({ albumId: blueId })).album.tracks.map((track) => track.title),
    ['Held', 'Saved anyway'],
  )
})
