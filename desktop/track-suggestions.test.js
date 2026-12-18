import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { CatalogStore, STORE_METHODS } from './catalog-store.js'
import { createMusicBrainz, reduceRecordingMatches } from './musicbrainz.js'
import { candidatesForFile } from './tagsmith-suggest.js'
import suggestJob, { forgetAlbumReleases, keptAlbumReleases, localAnswers } from './jobs/suggest-job.js'
import {
  SUGGEST_CLASS,
  commitSuggestion,
  createTrackSuggestions,
  prepareSuggestion,
  suggestionSubject,
} from './track-suggestions.js'
import { createLibraryJobClasses } from './library-job-classes.js'
import { createCatalogBridge } from '../shared/catalog-bridge.js'
import {
  MB_CONFIDENCE_CEILING,
  MB_FAR_FACTOR,
  MB_MAX_RECORDINGS,
  MB_MIN_SCORE,
  MB_UNKNOWN_LENGTH_FACTOR,
  MUSICBRAINZ_TTL_DAYS,
  TAGSMITH_BASIS,
  TAGSMITH_OVERRIDE_FACTOR,
  TAGSMITH_RULE_CONFIDENCE,
  TAGSMITH_SOURCE_ID,
  MAX_COPIES,
  byPlace,
  durationFactor,
  musicbrainzCandidates,
  planSuggestions,
  suggestionQuery,
  tagsmithCandidates,
} from '../shared/suggestion-sources.js'
import { MUSICBRAINZ_SOURCE_ID } from '../shared/reconstruct.js'
import { installNetworkGuard } from './tests/network-guard.js'

// Track suggestions: the mapping from what a source says to candidates, the cache in library.sqlite, and who may
// publish a refresh. Services are fakes; the network guard fails the test that touches a real one.

const T0 = 1000
const DAY_MS = 86400000
const SIZE = 4096
const SECONDS = 200
const MS_PER_SECOND = 1000
const FULL_SCORE = 100
const RECORDING_ID = '11111111-1111-4111-8111-111111111111'
const FOLDER = {
  id: 'folder-a',
  kind: 'local-folder',
  label: 'Music',
  evidenceClass: 'deterministic',
  licence: 'user',
  policy: { analysisAllowed: true, network: 'none' },
}
const NAVIDROME = {
  id: 'navidrome',
  kind: 'navidrome',
  label: 'Navidrome',
  evidenceClass: 'deterministic',
  licence: 'user',
  policy: { analysisAllowed: true, network: 'lan' },
}
const FIELDS = { title: 'Harbour Lights', artist: 'The Band' }
const hit = (overrides = {}) => ({
  score: FULL_SCORE,
  title: 'Harbour Lights',
  artist: 'The Band',
  length: SECONDS * MS_PER_SECOND,
  ...overrides,
})

test('a recording search becomes candidates by its score and how close its length is', () => {
  const [best] = musicbrainzCandidates([hit()], { duration: SECONDS })
  assert.equal(best.confidence, MB_CONFIDENCE_CEILING)
  const byField = musicbrainzCandidates(
    [hit({ title: 'Harbour Lights (Live)' }), hit({ score: MB_MIN_SCORE - 1, title: 'Weak' })],
    { duration: SECONDS },
  )
  // Below the minimum score nothing is offered; one candidate for each field and value.
  assert.deepEqual(
    byField.map((item) => [item.field, item.value]),
    [
      ['title', 'Harbour Lights (Live)'],
      ['artist', 'The Band'],
    ],
  )
  const near = musicbrainzCandidates([hit()], { duration: SECONDS })[0].confidence,
    far = musicbrainzCandidates([hit()], { duration: SECONDS * 3 })[0].confidence
  assert.ok(far < near)
  assert.equal(far, Math.round(MB_CONFIDENCE_CEILING * MB_FAR_FACTOR * 100) / 100)
  assert.equal(durationFactor(undefined, 1000), MB_UNKNOWN_LENGTH_FACTOR)
  assert.equal(durationFactor(SECONDS, 0), MB_UNKNOWN_LENGTH_FACTOR)
  // Halfway between the exact and the far distance is halfway between the factors.
  assert.ok(Math.abs(durationFactor(SECONDS, SECONDS * MS_PER_SECOND + 8500) - (1 + MB_FAR_FACTOR) / 2) < 0.001)
  // The best candidates only, the highest confidence for a repeated value, best first.
  const many = musicbrainzCandidates(
    Array.from({ length: MB_MAX_RECORDINGS + 2 }, (_, index) =>
      hit({ score: FULL_SCORE - index, title: `Take ${index}` }),
    ),
    { duration: SECONDS },
  )
  assert.equal(new Set(many.filter((item) => item.field === 'title').map((item) => item.value)).size, MB_MAX_RECORDINGS)
  assert.deepEqual(
    many.map((item) => item.confidence),
    [...many.map((item) => item.confidence)].sort((a, b) => b - a),
  )
  assert.deepEqual(musicbrainzCandidates(undefined), [])
})

test('a search answer is reduced to core fields and only a title and an artist are sent', async (t) => {
  const guard = installNetworkGuard()
  t.after(() => guard.restore())
  const body = {
    recordings: [
      {
        id: RECORDING_ID,
        score: 99,
        title: 'Harbour Lights',
        length: 201000,
        tags: [{ name: 'rock' }],
        genres: [{ name: 'rock' }],
        rating: { value: 5 },
        disambiguation: 'x',
        'artist-credit': [{ name: 'The Band', joinphrase: '' }],
      },
      { id: 'not-an-id', score: 100, title: 'Dropped' },
    ],
  }
  assert.deepEqual(reduceRecordingMatches(body), [
    { score: 99, title: 'Harbour Lights', artist: 'The Band', length: 201000 },
  ])
  const urls = []
  const client = createMusicBrainz({
    fetch: async (url) => {
      urls.push(String(url))
      return { ok: true, status: 200, headers: new Headers(), json: async () => body }
    },
    sleep: async () => {},
    now: () => T0,
  })
  assert.equal((await client.matchRecordings({ title: FIELDS.title, artist: FIELDS.artist })).length, 1)
  assert.equal(urls.length, 1)
  assert.match(
    decodeURIComponent(urls[0]),
    /^https:\/\/musicbrainz\.org\/ws\/2\/recording\?query=recording:\(Harbour Lights\) AND artist:\(The Band\)&fmt=json/,
  )
  assert.doesNotMatch(urls[0], /\/Users\/|flac|folder-a/)
})

test('tagsmith changes become candidates with a confidence per rule, and only title and artist', () => {
  const candidates = tagsmithCandidates([
    { field: 'title', from: '', to: 'Harbour Lights', source: 'filename' },
    { field: 'artist', from: 'TheBand', to: 'The Band', source: 'rules' },
    { field: 'album', from: '', to: 'Tidewater', source: 'rules' },
    { field: 'title', from: '', to: 'Offline Only', source: 'musicbrainz' },
  ])
  assert.deepEqual(candidates, [
    { field: 'title', value: 'Harbour Lights', confidence: TAGSMITH_RULE_CONFIDENCE.filename, basis: TAGSMITH_BASIS },
    {
      field: 'artist',
      value: 'The Band',
      confidence: Math.round(TAGSMITH_RULE_CONFIDENCE.rules * TAGSMITH_OVERRIDE_FACTOR * 100) / 100,
      basis: TAGSMITH_BASIS,
    },
  ])
})

test('tagsmith is asked for the one file, reading only its folder, and nothing when it is not there', async () => {
  const dir = path.join(tmpdir(), 'kept-no-such-folder')
  assert.equal(await candidatesForFile(path.join(dir, 'a.flac'), { tagsmith: {} }), undefined)
  const directory = mkdtempSync(path.join(tmpdir(), 'kept-tagsmith-'))
  try {
    writeFileSync(path.join(directory, '01 - Harbour Lights.flac'), '')
    writeFileSync(path.join(directory, 'notes.txt'), '')
    const read = []
    const library = {
      readTags: async (file) => {
        read.push(path.basename(file))
        return { path: file, tags: {}, extra: {}, raw: {}, duration: 0, pictures: [] }
      },
      classify: () => ({ class: 'album', stats: { identified: 0 } }),
      plan: () => ({ decisions: [] }),
      categorize: () => ({}),
      relPath: (roots, file) => path.relative(roots[0], file),
      propose: () => ({
        files: [
          {
            path: '01 - Harbour Lights.flac',
            changes: [{ field: 'title', from: '', to: 'Harbour Lights', source: 'filename' }],
          },
        ],
      }),
    }
    const file = path.join(directory, '01 - Harbour Lights.flac')
    assert.deepEqual(
      await candidatesForFile(file, { tagsmith: library }),
      [
        {
          field: 'title',
          value: 'Harbour Lights',
          confidence: TAGSMITH_RULE_CONFIDENCE.filename,
          basis: TAGSMITH_BASIS,
          blank: true,
        },
      ],
      'the file has no title tag',
    )
    assert.deepEqual(read, ['01 - Harbour Lights.flac'])
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('an album asked about track by track reads its folder once, and again once a file in it changes', async (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), 'kept-folder-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const files = ['01 - Kite.flac', '02 - Moss.flac', '03 - Fern.flac'].map((name) => path.join(directory, name))
  for (const file of files) writeFileSync(file, '')
  const read = []
  const library = {
    readTags: async (file) => {
      read.push(path.basename(file))
      return { path: file, tags: {}, extra: {}, raw: {}, duration: 0, pictures: [] }
    },
    classify: () => ({ class: 'album', stats: { identified: 0 } }),
    plan: () => ({ decisions: [] }),
    categorize: () => ({}),
    relPath: (roots, file) => path.relative(roots[0], file),
    propose: () => ({
      files: files.map((file) => ({
        path: path.basename(file),
        changes: [{ field: 'title', from: '', to: path.basename(file, '.flac').slice(5), source: 'filename' }],
      })),
    }),
  }
  const titles = async () =>
    await Promise.all(
      [files[0], files[1]].map(
        async (file) =>
          (await candidatesForFile(file, { tagsmith: library })).find((item) => item.field === 'title').value,
      ),
    )
  await candidatesForFile(files[2], { tagsmith: library })
  assert.deepEqual(await titles(), ['Kite', 'Moss'])
  assert.equal(read.length, files.length)
  writeFileSync(files[1], 'changed')
  await candidatesForFile(files[0], { tagsmith: library })
  assert.equal(read.length, files.length * 2)
  // A file that cannot be read is tried again each time, and only it.
  writeFileSync(files[1], 'changed again')
  const { readTags } = library
  library.readTags = async (file) => {
    if (file === files[0]) {
      read.push('failed')
      throw new Error('busy')
    }
    return readTags(file)
  }
  read.length = 0
  for (const file of files)
    assert.equal((await candidatesForFile(file, { tagsmith: library })).length, file === files[0] ? 0 : 1)
  assert.deepEqual(
    read.filter((name) => name !== 'failed'),
    ['02 - Moss.flac', '03 - Fern.flac'],
  )
  library.readTags = readTags
  assert.equal((await titles())[0], 'Kite')
  // Two jobs start on a changed folder together. One reads it all; the other fails its last read and is stopped.
  writeFileSync(files[1], 'changed a third time')
  const stopped = new AbortController()
  let slow = () => {},
    reached = () => {}
  const waiting = new Promise((resolve) => {
      slow = resolve
    }),
    blocked = new Promise((resolve) => {
      reached = resolve
    })
  let first = true
  library.readTags = async (file) => {
    if (file === files[2] && first) {
      first = false
      reached()
      await waiting
      throw new Error('busy')
    }
    return readTags(file)
  }
  const late = candidatesForFile(files[2], { tagsmith: library, signal: stopped.signal })
  await blocked
  assert.equal((await candidatesForFile(files[2], { tagsmith: library })).length, 1)
  stopped.abort()
  slow()
  await late
  library.readTags = async () => {
    throw new Error('busy')
  }
  assert.equal(
    (await candidatesForFile(files[2], { tagsmith: library })).length,
    1,
    'what the other job read is still there',
  )
})

// A catalog with one track, as the store worker would answer.
function open(t) {
  const directory = mkdtempSync(path.join(tmpdir(), 'kept-suggestions-'))
  const raw = new CatalogStore(path.join(directory, 'library.sqlite'))
  const store = Object.fromEntries(
    STORE_METHODS.map((method) => [method, async (request) => raw.call(method, request)]),
  )
  raw.registerSource(FOLDER)
  raw.registerSource(NAVIDROME)
  raw.ingestScan({
    sourceId: FOLDER.id,
    providerSourceId: NAVIDROME.id,
    observedAt: T0,
    rootAvailable: true,
    complete: true,
    files: [
      {
        path: 'Tidewater/01 - Harbour Lights.flac',
        contentHash: 'hash-0',
        size: SIZE,
        duration: SECONDS,
        track: 1,
        providerTrackId: 'nd-track-0',
        providerAlbumId: 'nd-album',
        tags: { title: FIELDS.title, artist: FIELDS.artist, album: 'Tidewater' },
      },
    ],
  })
  t.after(() => {
    raw.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const assetId = raw.getCatalogAlbum({ albumId: raw.listCatalogAlbums({}).albums[0].id }).album.tracks[0].assetId
  let clock = T0
  const jobs = []
  const suggestions = createTrackSuggestions({
    store,
    enqueue: async (list) => {
      jobs.push(...list)
    },
    folders: () => [],
    now: () => clock,
  })
  const rename = (title) =>
    raw.commitChangeSet({
      id: `change:rename-${clock + 1}`,
      author: { kind: 'user' },
      committedAt: ++clock,
      operations: [{ kind: 'set-field', subject: { kind: 'asset', id: assetId }, field: 'title', value: title }],
    })
  return {
    raw,
    store,
    assetId,
    jobs,
    suggestions,
    rename,
    advance: (ms) => {
      clock += ms
    },
    now: () => clock,
  }
}
const ask = (env, fields = FIELDS) => env.suggestions.suggestions({ assetId: env.assetId, fields })
const answer = (env, sourceId, candidates, { query = suggestionQuery(FIELDS), issued = env.now() } = {}) =>
  commitSuggestion({ payload: { assetId: env.assetId, sourceId, issued } }, { query, candidates }, env.store, env.now)
const SAID = [{ field: 'title', value: 'Harbour Lights (Remastered)', confidence: 0.7 }]

test('a miss asks in the background, a hit serves at once, and a changed title is a miss', async (t) => {
  const env = open(t)
  // A miss: nothing is served, tagsmith is asked, and MusicBrainz is not until the user allows it.
  let result = await ask(env)
  assert.deepEqual(result, { candidates: [], refreshing: true })
  assert.deepEqual(
    env.jobs.map((job) => [job.class, job.subject]),
    [[SUGGEST_CLASS, suggestionSubject(env.assetId, TAGSMITH_SOURCE_ID)]],
  )
  env.raw.setConsent({ consent: 'online-lookups', value: 'granted', decidedAt: T0 })
  env.jobs.length = 0
  await ask(env)
  assert.deepEqual(env.jobs.map((job) => job.payload.sourceId).sort(), [MUSICBRAINZ_SOURCE_ID, TAGSMITH_SOURCE_ID])

  // A hit: kept, labelled by its source, served without asking again.
  assert.equal((await answer(env, MUSICBRAINZ_SOURCE_ID, SAID)).status, 'stored')
  await answer(env, TAGSMITH_SOURCE_ID, [])
  env.jobs.length = 0
  result = await ask(env)
  assert.deepEqual(result, {
    candidates: [{ ...SAID[0], sourceId: MUSICBRAINZ_SOURCE_ID, label: 'MusicBrainz' }],
    refreshing: false,
  })
  assert.equal(env.jobs.length, 0)
  // The kept answer is a suggestion, never an observation.
  assert.equal(env.raw.all('SELECT 1 FROM observations WHERE source_id=?', MUSICBRAINZ_SOURCE_ID).length, 0)

  // Shown another title: the answer belongs to another question, so it is not served and is asked again.
  env.rename('Harbour Lights Reprise')
  result = await ask(env, { ...FIELDS, title: 'Harbour Lights Reprise' })
  assert.deepEqual(result.candidates, [])
  assert.equal(result.refreshing, true)
  assert.equal(env.jobs.length, 2)
})

test('a stale answer is served while it is asked again, and the same answer is no news', async (t) => {
  const env = open(t)
  env.raw.setConsent({ consent: 'online-lookups', value: 'granted', decidedAt: T0 })
  await answer(env, MUSICBRAINZ_SOURCE_ID, SAID)
  await answer(env, TAGSMITH_SOURCE_ID, [])
  env.advance(MUSICBRAINZ_TTL_DAYS * DAY_MS)
  env.jobs.length = 0
  const result = await ask(env)
  // MusicBrainz is past its TTL (tagsmith's is shorter still): both are asked, the old answer is shown meanwhile.
  assert.equal(result.candidates.length, 1)
  assert.equal(result.refreshing, true)
  assert.deepEqual(env.jobs.map((job) => job.payload.sourceId).sort(), [MUSICBRAINZ_SOURCE_ID, TAGSMITH_SOURCE_ID])
  assert.deepEqual(await answer(env, MUSICBRAINZ_SOURCE_ID, SAID), { status: 'stored', changed: false })
  assert.equal((await answer(env, MUSICBRAINZ_SOURCE_ID, [{ ...SAID[0], confidence: 0.6 }])).changed, true)
})

test('a stale completion cannot publish over a newer one or over another title', async (t) => {
  const env = open(t)
  await answer(env, MUSICBRAINZ_SOURCE_ID, SAID, { issued: T0 + 5 })
  // Asked for earlier than what is kept: dropped, and the kept answer stays.
  const older = await answer(env, MUSICBRAINZ_SOURCE_ID, [{ field: 'title', value: 'Older', confidence: 0.5 }], {
    issued: T0 + 1,
  }).catch((error) => error)
  assert.match(older.message, /changed while/)
  assert.equal(
    (await env.store.suggestionCache({ assetId: env.assetId })).entries[0].candidates[0].value,
    SAID[0].value,
  )
  // Answering the title that was shown before a rename: dropped, nothing kept for it.
  env.rename('Renamed')
  const late = await answer(env, TAGSMITH_SOURCE_ID, SAID, { issued: T0 + 9 }).catch((error) => error)
  assert.match(late.message, /changed while/)
  assert.equal(
    (await env.store.suggestionCache({ assetId: env.assetId })).entries.some(
      (entry) => entry.sourceId === TAGSMITH_SOURCE_ID,
    ),
    false,
  )
})

test('a failed refresh keeps the cached answer, and a job refused by consent keeps nothing', async (t) => {
  const env = open(t)
  const guard = installNetworkGuard()
  t.after(() => guard.restore())
  env.raw.setConsent({ consent: 'online-lookups', value: 'granted', decidedAt: T0 })
  await answer(env, MUSICBRAINZ_SOURCE_ID, SAID)
  // The service is unreachable: the job throws before anything is committed.
  const offline = createMusicBrainz({
    fetch: async () => {
      throw new Error('offline')
    },
    sleep: async () => {},
    now: () => T0,
  })
  await assert.rejects(offline.matchRecordings({ title: FIELDS.title, artist: FIELDS.artist }), { code: 'network' })
  const kept = (await env.store.suggestionCache({ assetId: env.assetId })).entries.find(
    (entry) => entry.sourceId === MUSICBRAINZ_SOURCE_ID,
  )
  assert.deepEqual(kept.candidates, SAID)
  // The cache is still what the review shows, through the bridge.
  const bridge = createCatalogBridge(env.raw, { suggestions: env.suggestions.suggestions })
  const review = await bridge.trackReview({ assetId: env.assetId })
  assert.equal(review.complete, true)
  assert.ok(
    review.fields
      .find((field) => field.field === 'title')
      .candidates.some((candidate) => candidate.value === SAID[0].value && candidate.label === 'MusicBrainz'),
  )
  // Consent withdrawn before the job started: it sends nothing and its result is not kept.
  env.raw.setConsent({ consent: 'online-lookups', value: 'denied', decidedAt: T0 + 1 })
  const payload = await prepareSuggestion(
    { payload: { assetId: env.assetId, sourceId: MUSICBRAINZ_SOURCE_ID, issued: T0 } },
    env.store,
    'test',
  )
  assert.equal(payload.online, false)
  const result = await suggestJob({ payload })
  assert.deepEqual(result, { skipped: 'not-permitted' })
  assert.deepEqual(await commitSuggestion({ payload }, result, env.store), { status: 'skipped' })
  assert.deepEqual(guard.attempts, [])
})

test('a suggestion for a changed track is prepared with the title it shows now', async (t) => {
  const env = open(t)
  env.rename('Renamed')
  const payload = await prepareSuggestion(
    { payload: { assetId: env.assetId, sourceId: TAGSMITH_SOURCE_ID, issued: T0, query: 'old' } },
    env.store,
    'test',
  )
  assert.equal(payload.title, 'Renamed')
  assert.equal(payload.query, suggestionQuery({ title: 'Renamed', artist: FIELDS.artist }))
  assert.equal(payload.location.path, 'Tidewater/01 - Harbour Lights.flac')
})

test('a recording filed twice is prepared with its other copy, so the local source reads both folders', async (t) => {
  const env = open(t)
  const file = {
    contentHash: 'hash-0',
    size: SIZE,
    duration: SECONDS,
    providerAlbumId: 'nd-album',
    tags: { title: FIELDS.title, artist: FIELDS.artist, album: 'Tidewater' },
  }
  env.raw.ingestScan({
    sourceId: FOLDER.id,
    providerSourceId: NAVIDROME.id,
    observedAt: T0 + 1,
    rootAvailable: true,
    complete: true,
    files: [
      { ...file, path: 'Tidewater/01 - Harbour Lights.flac', track: 1, providerTrackId: 'nd-track-0' },
      { ...file, path: 'Loose/harbour.flac', providerTrackId: 'nd-track-1' },
    ],
  })
  const payload = await prepareSuggestion(
    { payload: { assetId: env.assetId, sourceId: TAGSMITH_SOURCE_ID, issued: T0 } },
    env.store,
    'test',
  )
  // In path order, whatever order the scans found them in.
  assert.equal(payload.location.path, 'Loose/harbour.flac')
  assert.deepEqual(payload.copies, [{ sourceId: FOLDER.id, path: 'Tidewater/01 - Harbour Lights.flac' }])
})

test('the copies read are the first in code-unit order, as the lab chooses them, whatever SQLite would sort', async (t) => {
  const env = open(t)
  const file = {
    contentHash: 'hash-0',
    size: SIZE,
    duration: SECONDS,
    providerAlbumId: 'nd-album',
    tags: { title: FIELDS.title, artist: FIELDS.artist, album: 'Tidewater' },
  }
  // U+E000 sorts after an emoji's surrogates by code unit, before them by UTF-8 bytes: one of them is the fifth.
  const paths = ['Loose/\uE000.flac', 'Loose/\u{1F3B5}.flac', 'Loose/c.flac', 'Loose/b.flac', 'Loose/a.flac']
  env.raw.ingestScan({
    sourceId: FOLDER.id,
    providerSourceId: NAVIDROME.id,
    observedAt: T0 + 1,
    rootAvailable: true,
    complete: true,
    files: paths.map((where, index) => ({ ...file, path: where, providerTrackId: `nd-track-${index}` })),
  })
  const payload = await prepareSuggestion(
    { payload: { assetId: env.assetId, sourceId: TAGSMITH_SOURCE_ID, issued: T0 } },
    env.store,
    'test',
  )
  const chosen = [...paths].sort(byPlace).slice(0, 1 + MAX_COPIES)
  assert.deepEqual([payload.location.path, ...payload.copies.map((copy) => copy.path)], chosen)
  assert.deepEqual([chosen.includes('Loose/\u{1F3B5}.flac'), chosen.includes('Loose/\uE000.flac')], [true, false])
})

test('a local answer read before a copy was found or lost is not kept, and a kept one is forgotten', async (t) => {
  const env = open(t)
  // The queue commits with the job as it was queued, and the result of the prepared one (library-worker.js).
  const job = { payload: { assetId: env.assetId, sourceId: TAGSMITH_SOURCE_ID, issued: env.now() } }
  const prepared = await prepareSuggestion(job, env.store, 'test')
  const result = { query: prepared.query, candidates: SAID, places: prepared.places }
  assert.equal((await commitSuggestion(job, result, env.store, env.now)).status, 'stored')
  const file = {
    contentHash: 'hash-0',
    size: SIZE,
    duration: SECONDS,
    providerAlbumId: 'nd-album',
    tags: { title: FIELDS.title, artist: FIELDS.artist, album: 'Tidewater' },
  }
  env.raw.ingestScan({
    sourceId: FOLDER.id,
    providerSourceId: NAVIDROME.id,
    observedAt: T0 + 1,
    rootAvailable: true,
    complete: true,
    files: [
      { ...file, path: 'Tidewater/01 - Harbour Lights.flac', track: 1, providerTrackId: 'nd-track-0' },
      { ...file, path: 'Loose/harbour.flac', providerTrackId: 'nd-track-1' },
    ],
  })
  const { entries } = await env.store.suggestionCache({ assetId: env.assetId })
  assert.equal(
    entries.some((entry) => entry.sourceId === TAGSMITH_SOURCE_ID),
    false,
    "the new copy's folder has not been read",
  )
  await assert.rejects(
    commitSuggestion({ payload: { ...job.payload, issued: env.now() + 1 } }, result, env.store, env.now),
    /changed/,
  )
})

test('the job reads the folder of every copy it is handed', async (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), 'kept-copies-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const { mkdirSync, writeFileSync } = await import('node:fs')
  for (const folder of ['Tidewater', 'Loose']) mkdirSync(path.join(directory, folder))
  writeFileSync(path.join(directory, 'Tidewater', '01 - Harbour Lights.flac'), '')
  writeFileSync(path.join(directory, 'Loose', 'Velo - Harbour Lights.flac'), '')
  const proposals = {
    '01 - Harbour Lights.flac': [{ field: 'title', from: '', to: 'Harbour Lights', source: 'filename' }],
    'Velo - Harbour Lights.flac': [{ field: 'artist', from: '', to: 'Velo', source: 'filename' }],
  }
  const tagsmith = {
    readTags: async (file) => ({ path: file, tags: {}, extra: {}, raw: {}, duration: 0, pictures: [] }),
    classify: () => ({ class: 'album', stats: { identified: 0 } }),
    plan: () => ({ decisions: [] }),
    categorize: () => ({}),
    relPath: (roots, file) => path.relative(roots[0], file),
    propose: () => ({ files: Object.entries(proposals).map(([name, changes]) => ({ path: name, changes })) }),
  }
  const payload = {
    sourceId: TAGSMITH_SOURCE_ID,
    query: 'q',
    roots: { [FOLDER.id]: directory },
    location: { sourceId: FOLDER.id, path: 'Tidewater/01 - Harbour Lights.flac', available: true },
    copies: [{ sourceId: FOLDER.id, path: 'Loose/Velo - Harbour Lights.flac' }],
    places: 'the files read',
  }
  const { candidates, places } = await suggestJob({ payload, tagsmith, rest: async () => {} })
  assert.deepEqual(candidates.map((item) => [item.field, item.value]).sort(), [
    ['artist', 'Velo'],
    ['title', 'Harbour Lights'],
  ])
  assert.equal(places, 'the files read', 'the answer names the files it was read from, for the commit')
})

test('the local answers of every copy are pooled: each value once, at the surest, and an unreadable copy is left out', async () => {
  const said = {
    '/a.flac': [
      { field: 'title', value: 'Harbour Lights', confidence: 0.6 },
      { field: 'artist', value: 'Velo', confidence: 0.5 },
    ],
    '/b.flac': [{ field: 'title', value: 'Harbour Lights', confidence: 0.7 }],
  }
  const pooled = await localAnswers(['/a.flac', '/b.flac', '/gone.flac'], async (file) => said[file])
  assert.deepEqual(
    pooled.map((item) => [item.field, item.value, item.confidence]),
    [
      ['title', 'Harbour Lights', 0.7],
      ['artist', 'Velo', 0.5],
    ],
  )
  assert.equal(await localAnswers(['/gone.flac'], async () => undefined), undefined)
  const blank = { '/a.flac': [{ field: 'title', value: 'Harbour Lights', confidence: 0.74, blank: true }] }
  assert.equal((await localAnswers(['/a.flac'], async (file) => blank[file]))[0].blank, true)
  assert.equal(
    (await localAnswers(['/a.flac', '/gone.flac'], async (file) => blank[file]))[0].blank,
    undefined,
    'a copy not read may have the tag',
  )
})

test('planSuggestions asks MusicBrainz only with consent, a title and an artist', () => {
  const entries = []
  const sources = (request) => planSuggestions({ entries, now: T0, ...request }).due
  assert.deepEqual(sources({ fields: FIELDS, online: false }), [TAGSMITH_SOURCE_ID])
  assert.deepEqual(sources({ fields: FIELDS, online: true }), [MUSICBRAINZ_SOURCE_ID, TAGSMITH_SOURCE_ID])
  assert.deepEqual(sources({ fields: { title: FIELDS.title }, online: true }), [TAGSMITH_SOURCE_ID])
})

test('a changed suggestion tells only the review of that track, never the catalog', async (t) => {
  const env = open(t)
  const catalogChanges = [],
    suggestionChanges = []
  const suggest = createLibraryJobClasses({
    onCatalogChange: () => catalogChanges.push(1),
    onSuggestionsChange: (assetId) => suggestionChanges.push(assetId),
  }).find((definition) => definition.name === SUGGEST_CLASS)
  const job = { payload: { assetId: env.assetId, sourceId: MUSICBRAINZ_SOURCE_ID, issued: env.now() } }
  const result = { query: suggestionQuery(FIELDS), candidates: SAID }
  await suggest.commit(job, result, env.store)
  // The same answer again is no news.
  await suggest.commit({ payload: { ...job.payload, issued: env.now() + 1 } }, result, env.store)
  assert.deepEqual(suggestionChanges, [env.assetId])
  assert.deepEqual(catalogChanges, [])
})

test('a local answer keeps the name of the rule that gave it, through the cache to the review', async (t) => {
  const env = open(t)
  const repair = {
    field: 'title',
    value: 'Harbour Lights',
    confidence: 0.75,
    basis: TAGSMITH_BASIS,
    label: 'Kept rules',
    rule: 'track-number',
  }
  await answer(env, TAGSMITH_SOURCE_ID, [
    repair,
    { field: 'title', value: 'Harbour', confidence: 0.6, basis: TAGSMITH_BASIS },
  ])
  const { candidates } = await ask(env)
  assert.deepEqual(
    candidates.map((item) => [item.value, item.label]),
    [
      ['Harbour Lights', 'Kept rules'],
      ['Harbour', 'Tagsmith'],
    ],
  )
  await answer(env, TAGSMITH_SOURCE_ID, [{ ...repair, bulk: false }])
  assert.equal(
    (await ask(env)).candidates[0].bulk,
    false,
    'an inference stays out of album-wide accept after the cache',
  )
  await assert.rejects(answer(env, TAGSMITH_SOURCE_ID, [{ ...repair, bulk: 'no' }]), /invalid-request/)
  await assert.rejects(answer(env, TAGSMITH_SOURCE_ID, [{ ...repair, label: 'x'.repeat(500) }]), /invalid-request/)
})

// An album of four invented tracks, the last a placeholder, and a release that names it.
const ALBUM_TRACKS = [
  ['Harbour Lights', 214],
  ['Low Tide', 187],
  ['Kite', 244],
  ['Track 4', 173],
]
const PLACEHOLDER = `asset:hash-3:${SIZE}`
const MS = 1000
function fileAlbum(env) {
  env.raw.setConsent({ consent: 'online-lookups', value: 'granted', decidedAt: T0 })
  const file = { size: SIZE, providerAlbumId: 'nd-album', tags: { artist: FIELDS.artist, album: 'Tidewater' } }
  env.raw.ingestScan({
    sourceId: FOLDER.id,
    providerSourceId: NAVIDROME.id,
    observedAt: T0 + 1,
    rootAvailable: true,
    complete: true,
    files: ALBUM_TRACKS.map(([title, duration], index) => ({
      ...file,
      path: `Tidewater/0${index + 1}.flac`,
      contentHash: `hash-${index}`,
      duration,
      track: index + 1,
      providerTrackId: `nd-track-${index}`,
      tags: { ...file.tags, title },
    })),
  })
}
const releaseNaming = (fetched = []) => ({
  async searchReleases(query) {
    fetched.push(query)
    return ['r1']
  },
  async release() {
    return {
      id: 'r1',
      title: 'Tidewater',
      artist: FIELDS.artist,
      media: [
        {
          position: 1,
          tracks: [
            ...ALBUM_TRACKS.slice(0, 3).map(([title, duration], index) => ({
              position: index + 1,
              title,
              artist: FIELDS.artist,
              length: duration * MS,
            })),
            { position: 4, title: 'Fern', artist: FIELDS.artist, length: ALBUM_TRACKS[3][1] * MS },
          ],
        },
      ],
    }
  },
})
const prepared = (env) =>
  prepareSuggestion(
    { payload: { assetId: PLACEHOLDER, sourceId: MUSICBRAINZ_SOURCE_ID, issued: env.now() } },
    env.store,
    'test',
  )

test('a track is prepared with its album as the catalog shows it, and a placeholder is asked about by that album', async (t) => {
  forgetAlbumReleases()
  const env = open(t)
  fileAlbum(env)
  const payload = await prepared(env)
  assert.deepEqual([payload.album.title, payload.album.artist], ['Tidewater', FIELDS.artist])
  assert.deepEqual(
    payload.album.tracks.map((track) => [track.title, track.track]),
    ALBUM_TRACKS.map(([title], index) => [title, index + 1]),
  )
  const fetched = []
  const result = await suggestJob({ payload: { ...payload, online: true }, musicbrainz: releaseNaming(fetched) })
  assert.deepEqual(
    result.candidates.map((item) => [item.field, item.value]),
    [['title', 'Fern']],
  )
  assert.deepEqual(fetched, [{ title: 'Tidewater', artist: FIELDS.artist }])
  assert.deepEqual(await suggestJob({ payload: { ...payload, online: false }, musicbrainz: releaseNaming(fetched) }), {
    skipped: 'not-permitted',
  })
  await suggestJob({ payload: { ...payload, online: true }, musicbrainz: releaseNaming(fetched) })
  assert.equal(fetched.length, 1, "the album's next placeholder does not ask again")
})

test('an answer read by an album is dropped once the album reads otherwise, before or after it is kept', async (t) => {
  forgetAlbumReleases()
  const env = open(t)
  fileAlbum(env)
  const job = { payload: { assetId: PLACEHOLDER, sourceId: MUSICBRAINZ_SOURCE_ID, issued: env.now() } }
  const read = await suggestJob({ payload: { ...(await prepared(env)), online: true }, musicbrainz: releaseNaming() })
  const cached = async () =>
    (await env.store.suggestionCache({ assetId: PLACEHOLDER })).entries.map((entry) => entry.sourceId)
  let edits = 0
  const retitle = async (id, value, field = 'title') =>
    env.raw.commitChangeSet({
      id: `change:album-${++edits}`,
      author: { kind: 'user' },
      committedAt: env.now() + 1,
      operations: [{ kind: 'set-field', subject: { kind: 'asset', id }, field, value }],
    })
  assert.equal((await commitSuggestion(job, read, env.store, env.now)).status, 'stored')
  assert.deepEqual(await cached(), [MUSICBRAINZ_SOURCE_ID])
  await retitle(`asset:hash-1:${SIZE}`, 'The Band & Ida', 'artist')
  assert.deepEqual(await cached(), [], 'a witness credited otherwise')
  const again = await suggestJob({ payload: { ...(await prepared(env)), online: true }, musicbrainz: releaseNaming() })
  assert.deepEqual(again.candidates, read.candidates)
  assert.equal(
    (await commitSuggestion({ payload: { ...job.payload, issued: env.now() + 1 } }, again, env.store, env.now)).changed,
    true,
    'the answer it hid is news, though it says the same',
  )
  await retitle(`asset:hash-1:${SIZE}`, 'Low Tide (Live)')
  assert.deepEqual(await cached(), [], 'a witness renamed')
  const late = await suggestJob({ payload: { ...(await prepared(env)), online: true }, musicbrainz: releaseNaming() })
  await retitle(`asset:hash-2:${SIZE}`, 'Kite (Live)')
  await assert.rejects(
    commitSuggestion({ payload: { ...job.payload, issued: env.now() + 2 } }, late, env.store, env.now),
    /changed/,
  )
})

test("an album's shared search is stopped only when every job waiting on it has gone", async (t) => {
  forgetAlbumReleases()
  const env = open(t)
  fileAlbum(env)
  const payload = { ...(await prepared(env)), online: true }
  let release
  const slow = {
    searchReleases: () =>
      new Promise((resolve) => {
        release = () => resolve(['r1'])
      }),
    release: releaseNaming().release,
  }
  const first = new AbortController(),
    second = new AbortController()
  const firstJob = suggestJob({ payload, musicbrainz: slow, signal: first.signal })
  const secondJob = suggestJob({ payload, musicbrainz: slow, signal: second.signal })
  first.abort(new Error('first gone'))
  await assert.rejects(firstJob, /first gone/)
  release()
  assert.deepEqual(
    (await secondJob).candidates.map((item) => item.value),
    ['Fern'],
    "the first job's leaving did not stop the second's search",
  )
  forgetAlbumReleases()
  let searching
  const hanging = (signal) => {
    searching = signal
    return { searchReleases: () => new Promise(() => {}), release: releaseNaming().release }
  }
  const one = new AbortController(),
    two = new AbortController()
  const waits = [one, two].map((controller) => keptAlbumReleases(hanging, payload.album, controller.signal))
  one.abort(new Error('one gone'))
  assert.equal(searching.aborted, false, 'another job still waits')
  two.abort(new Error('two gone'))
  assert.equal(searching.aborted, true, 'nobody waits: the search stops')
  await assert.rejects(waits[0], /one gone/)
  await assert.rejects(waits[1], /two gone/)
  let asked = 0
  const answering = () => ({
    searchReleases: async () => {
      asked += 1
      return ['r1']
    },
    release: releaseNaming().release,
  })
  assert.equal(
    (await keptAlbumReleases(answering, payload.album, new AbortController().signal)).length,
    1,
    'a job right after asks again',
  )
  assert.equal(asked, 1)
  forgetAlbumReleases()
  const gone = new AbortController()
  gone.abort(new Error('gone already'))
  await assert.rejects(keptAlbumReleases(answering, payload.album, gone.signal), /gone already/)
  assert.equal(asked, 1, 'a job stopped before it asks starts no search')
})

test('the local job keeps a blank mark only when the catalog shows the file name in its place', async (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), 'kept-stand-in-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const { writeFileSync } = await import('node:fs')
  writeFileSync(path.join(directory, '01 - Harbour Lights.flac'), '')
  const tagsmith = {
    readTags: async (file) => ({ path: file, tags: {}, extra: {}, raw: {}, duration: 0, pictures: [] }),
    classify: () => ({ class: 'album', stats: { identified: 0 } }),
    plan: () => ({ decisions: [] }),
    categorize: () => ({}),
    relPath: (roots, file) => path.relative(roots[0], file),
    propose: () => ({
      files: [
        {
          path: '01 - Harbour Lights.flac',
          changes: [{ field: 'title', from: '', to: 'Harbour Lights', source: 'filename' }],
        },
      ],
    }),
  }
  const ask = (title) =>
    suggestJob({
      tagsmith,
      payload: {
        sourceId: TAGSMITH_SOURCE_ID,
        title,
        artist: FIELDS.artist,
        roots: { [FOLDER.id]: directory },
        location: { sourceId: FOLDER.id, path: '01 - Harbour Lights.flac', available: true },
        copies: [],
      },
    })
  assert.equal((await ask('01 - Harbour Lights')).candidates[0].blank, true, "the server's stand-in")
  assert.equal((await ask('Harbour Lights (Live)')).candidates[0].blank, undefined, 'a title from elsewhere')
})

test('the album is read only for an online placeholder, not for every job', async (t) => {
  const env = open(t)
  fileAlbum(env)
  const context = async (assetId, sourceId) => (await env.store.suggestionContext({ assetId, sourceId })).album
  assert.ok(await context(PLACEHOLDER, MUSICBRAINZ_SOURCE_ID))
  assert.equal(await context(PLACEHOLDER, TAGSMITH_SOURCE_ID), undefined)
  assert.equal(await context(`asset:hash-1:${SIZE}`, MUSICBRAINZ_SOURCE_ID), undefined, 'a track with a title')
  env.raw.setConsent({ consent: 'online-lookups', value: 'denied', decidedAt: T0 + 1 })
  assert.equal(await context(PLACEHOLDER, MUSICBRAINZ_SOURCE_ID), undefined)
})

test("a file's name shown for a blank tag is not sent to MusicBrainz as a title", async () => {
  const sent = []
  const musicbrainz = {
    matchRecordings: async (query) => {
      sent.push(query.title)
      return []
    },
  }
  const tagsmith = {
    readTags: async (file) => {
      if (file.includes('gone')) throw new Error('unreadable')
      return { tags: { title: file.includes('tagged') ? 'Kite' : '' } }
    },
  }
  const ask = (title, file) =>
    suggestJob({
      musicbrainz,
      tagsmith,
      payload: {
        sourceId: MUSICBRAINZ_SOURCE_ID,
        title,
        artist: 'Velo',
        online: true,
        query: 'q',
        roots: { a: '/m' },
        location: { sourceId: 'a', path: file, available: true },
      },
    })
  assert.deepEqual(await ask('my tape side b', 'blank/my tape side b.mp3'), { skipped: 'no-query' })
  assert.deepEqual(
    await ask('my tape side b', 'gone/my tape side b.mp3'),
    { skipped: 'no-query' },
    'a tag that cannot be read may be blank',
  )
  assert.deepEqual(
    await ask('Moss', 'tagged/Moss.mp3'),
    { skipped: 'no-query' },
    'a file of that name tagged otherwise does not vouch for it',
  )
  await ask('Kite', 'tagged/Kite.mp3')
  await ask('Moss', 'blank/Kite.mp3')
  assert.deepEqual(sent, ['Kite', 'Moss'])
})

test("a copy's repair of a name the catalog does not show is never taken with a whole album", async () => {
  const repair = { field: 'title', value: 'Other', from: 'Other [FLAC]', confidence: 0.85, basis: TAGSMITH_BASIS }
  const read = async (shown, found = repair) => (await localAnswers(['/b.flac'], async () => [found], shown))[0]
  assert.deepEqual(await read({ title: 'Kite' }), {
    field: 'title',
    value: 'Other',
    confidence: 0.85,
    basis: TAGSMITH_BASIS,
    bulk: false,
  })
  assert.equal((await read({ title: 'Other [FLAC]' })).bulk, undefined, "the shown tag's own repair")
  assert.equal((await read({ title: 'The Other' })).bulk, undefined, 'words in common')
  assert.equal((await read({ title: 'Track 3' })).bulk, undefined, 'nothing shown to contradict')
  assert.equal(
    (await read({ title: 'Kite' }, { ...repair, from: undefined })).bulk,
    undefined,
    'a reading that rewrites no tag',
  )
})
