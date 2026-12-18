import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { CatalogStore, STORE_METHODS } from './catalog-store.js'
import suggestJob from './jobs/suggest-job.js'
import { SOUND_FILE, createSoundSettings } from './sound-settings.js'
import { checkSoundKey, createSoundMatcher, fingerprintOf, resolveFpcalc } from './sound-matcher.js'
import { commitSuggestion, createTrackSuggestions, prepareSuggestion } from './track-suggestions.js'
import { ACOUSTID_SOURCE_ID, runLadder } from '../shared/reconstruct.js'
import { SOUND_MIN_SCORE, heardRecording, heardReleases, reduceSoundMatches } from '../shared/sound-match.js'
import { SOUND_CONFIDENCE_CEILING, soundCandidates, suggestionQuery } from '../shared/suggestion-sources.js'
import { installNetworkGuard } from './tests/network-guard.js'

// Recognising songs by their sound. fpcalc is a script that prints a made-up fingerprint and AcoustID is a fake fetch:
// the network guard fails the test that touches the real one.
const T0 = 1000
const SECONDS = 200
const DAY_MS = 86400000
const CLIENT = 'app-key',
  KEY = 'user-key-1'
const recording = (overrides = {}) => ({
  id: 'rec-1',
  title: 'Harbour Lights',
  artists: [{ name: 'The Band' }],
  duration: SECONDS,
  sources: 9,
  releases: [{ id: 'release-a' }, { id: 'release-b' }],
  ...overrides,
})
const answer = (...recordings) => ({ status: 'ok', results: [{ id: 'track', score: 0.98, recordings }] })
const replies = (...bodies) => {
  const sent = []
  return {
    sent,
    fetch: async (url, options) => {
      sent.push({ url, fields: Object.fromEntries(options.body), headers: options.headers })
      const body = bodies[Math.min(sent.length, bodies.length) - 1]
      return { status: body.status === 'ok' ? 200 : 400, json: async () => body }
    },
  }
}
const fast = { client: CLIENT, key: KEY, intervalMs: 0, sleep: async () => {}, appVersion: '1.0' }
const folder = (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), 'kept-sound-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}
// Prints a fingerprint, or fails for a file called broken.mp3, and notes each run.
function fakeFpcalc(directory) {
  const file = path.join(directory, 'fpcalc')
  writeFileSync(
    file,
    `#!${process.execPath}\nconst { appendFileSync } = require('node:fs')\nappendFileSync(${JSON.stringify(path.join(directory, 'runs'))}, '.')\nif (process.argv.at(-1).includes('broken')) process.exit(2)\nconsole.log(JSON.stringify({ duration: 200.4, fingerprint: 'AQADtest' }))\n`,
  )
  chmodSync(file, 0o755)
  return file
}
const runs = (directory) =>
  existsSync(path.join(directory, 'runs')) ? readFileSync(path.join(directory, 'runs'), 'utf8').length : 0
const safeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (text) => Buffer.from(`enc:${[...text].reverse().join('')}`),
  decryptString: (buffer) => [...buffer.toString().slice(4)].reverse().join(''),
}

test('a close match names a song only where its submitters agree', () => {
  const agreed = reduceSoundMatches(
    answer(
      recording(),
      recording({ id: 'rec-2', title: 'harbour lights', sources: 1 }),
      recording({ id: 'rec-3', title: 'Track 4', artists: [{ name: 'Somebody' }], sources: 1 }),
    ),
  )
  assert.deepEqual(
    soundCandidates(agreed, { duration: SECONDS }),
    ['title', 'artist'].map((field, at) => ({
      field,
      value: ['Harbour Lights', 'The Band'][at],
      confidence: Math.round(0.98 * SOUND_CONFIDENCE_CEILING * 100) / 100,
    })),
  )
  const split = reduceSoundMatches(
    answer(recording({ sources: 5 }), recording({ id: 'rec-2', title: 'Another Name', sources: 5 })),
  )
  assert.deepEqual(
    soundCandidates(split, { duration: SECONDS }).map((item) => item.field),
    ['artist'],
  )
  const weak = [{ ...agreed[0], score: SOUND_MIN_SCORE - 0.01 }]
  assert.deepEqual([soundCandidates(weak), heardReleases(weak), heardRecording(weak)], [[], [], undefined])
  assert.deepEqual(soundCandidates(undefined), [])
  // Two names without a joining word are still two names.
  assert.equal(
    reduceSoundMatches(answer(recording({ artists: [{ name: 'Ada' }, { name: 'Ines' }] })))[0].recordings[0].artist,
    'Ada, Ines',
  )
  assert.equal(heardRecording(reduceSoundMatches(answer(recording()))), 'rec-1')
})

test('only the fingerprint, the length and the keys are sent, once per song', async (t) => {
  const guard = installNetworkGuard()
  t.after(() => guard.restore())
  const directory = folder(t),
    fpcalc = fakeFpcalc(directory),
    service = replies(answer(recording()))
  const matcher = createSoundMatcher({
    ...fast,
    fpcalc,
    fetch: service.fetch,
    known: [{ assetId: 'asset:known', matches: [] }],
  })
  const file = path.join(directory, 'secret name.mp3')
  const matches = await matcher.match({ assetId: 'asset:1', file })
  assert.equal(matches[0].recordings[0].title, 'Harbour Lights')
  await matcher.match({ assetId: 'asset:1', file })
  assert.deepEqual(await matcher.match({ assetId: 'asset:known', file }), [])
  assert.equal(await matcher.match({ assetId: 'asset:2', file: path.join(directory, 'broken.mp3') }), undefined)
  assert.equal(await matcher.match({ assetId: 'asset:3', file: undefined }), undefined)
  assert.equal(service.sent.length, 1)
  assert.deepEqual(service.sent[0].fields, {
    format: 'json',
    client: CLIENT,
    user: KEY,
    meta: 'recordings releaseids sources',
    duration: '200',
    fingerprint: 'AQADtest',
  })
  assert.ok(!JSON.stringify(service.sent[0]).includes('secret') && !service.sent[0].url.includes('key'))
  assert.deepEqual(
    matcher.fresh().map((entry) => entry.assetId),
    ['asset:1'],
  )
  await assert.rejects(fingerprintOf(path.join(directory, 'nothing'), file), { code: 'fingerprint' })
})

test('a refused key, a busy service and a stopped job are told apart', async () => {
  const refused = (code) => replies({ status: 'error', error: { code } })
  await assert.rejects(checkSoundKey({ ...fast, ...refused(6) }), { code: 'user-key' })
  await assert.rejects(checkSoundKey({ ...fast, ...refused(21) }), { code: 'user-key' })
  await assert.rejects(checkSoundKey({ ...fast, ...refused(4) }), { code: 'application-key' })
  const busy = replies({ status: 'error', error: { code: 14 } }, answer())
  await checkSoundKey({ ...fast, fetch: busy.fetch })
  assert.equal(busy.sent.length, 2)
  await assert.rejects(
    checkSoundKey({
      ...fast,
      fetch: async () => {
        throw new Error('user-key-1 leaked')
      },
    }),
    (error) => error.code === 'network' && !error.message.includes(KEY),
  )
  const stopped = new AbortController()
  stopped.abort()
  const late = replies(answer())
  await assert.rejects(checkSoundKey({ ...fast, fetch: late.fetch, signal: stopped.signal }), { code: 'aborted' })
  assert.equal(late.sent.length, 0)
})

test("the key is checked, kept encrypted and never shown, and nothing is offered without Kept's own key and tool", async (t) => {
  const directory = folder(t),
    checked = []
  const settings = createSoundSettings({
    directory,
    safeStorage,
    client: CLIENT,
    fpcalc: '/bin/fpcalc',
    check: async (options) => {
      checked.push(options)
      if (options.key.includes('wrong')) throw new Error('AcoustID does not accept your key')
    },
  })
  assert.deepEqual(
    [settings.status(), settings.tools()],
    [{ available: true, hasKey: false, canStoreKey: true }, undefined],
  )
  await assert.rejects(settings.save('not a key!'), /does not look like/)
  await assert.rejects(settings.save('wrong-key'), /does not accept/)
  assert.equal(settings.status().hasKey, false)
  assert.deepEqual(await settings.save(`  ${KEY} `), { available: true, hasKey: true, canStoreKey: true })
  assert.deepEqual(checked.at(-1), { client: CLIENT, key: KEY })
  assert.ok(!readFileSync(path.join(directory, SOUND_FILE), 'utf8').includes(KEY))
  assert.deepEqual(settings.tools(), { fpcalc: '/bin/fpcalc', client: CLIENT, key: KEY })
  for (const missing of [{ client: '' }, { fpcalc: undefined }]) {
    const without = createSoundSettings({ directory, safeStorage, client: CLIENT, fpcalc: '/bin/fpcalc', ...missing })
    assert.deepEqual([without.status().available, without.status().hasKey, without.tools()], [false, false, undefined])
  }
  settings.clear()
  assert.deepEqual([settings.status().hasKey, settings.tools()], [false, undefined])
  assert.equal(
    resolveFpcalc({ packaged: true, resources: '/app', desktop: '/repo', exists: (file) => !file.startsWith('/app') }),
    undefined,
  )
})

test('a song is recognised only with consent and tools, and its answer outlives a new title', async (t) => {
  const directory = folder(t)
  const raw = new CatalogStore(path.join(directory, 'library.sqlite'))
  t.after(() => raw.close())
  const store = Object.fromEntries(
    STORE_METHODS.map((method) => [method, async (request) => raw.call(method, request)]),
  )
  const policy = { analysisAllowed: true, network: 'none' }
  raw.registerSource({
    id: 'folder-a',
    kind: 'local-folder',
    label: 'Music',
    evidenceClass: 'deterministic',
    licence: 'user',
    policy,
  })
  raw.registerSource({
    id: 'navidrome',
    kind: 'navidrome',
    label: 'Navidrome',
    evidenceClass: 'deterministic',
    licence: 'user',
    policy: { ...policy, network: 'lan' },
  })
  const {
    assetIds: [assetId],
  } = raw.ingestScan({
    sourceId: 'folder-a',
    providerSourceId: 'navidrome',
    observedAt: T0,
    rootAvailable: true,
    complete: true,
    files: [
      {
        path: 'a/01.mp3',
        contentHash: 'hash-1',
        size: 1,
        duration: SECONDS,
        track: 1,
        providerTrackId: 'song-1',
        providerAlbumId: 'album-1',
        tags: { title: '01', artist: '[Unknown Artist]', album: 'a' },
      },
    ],
  })
  const tools = { fpcalc: fakeFpcalc(directory), client: CLIENT, key: KEY, fetch: undefined }
  const fields = () => {
    const { fields: shown } = raw.getAsset({ assetId }).asset
    return { title: shown.title.value, artist: shown.artist.value }
  }
  const due = async (sound) => {
    const queued = []
    await createTrackSuggestions({ store, enqueue: async (jobs) => queued.push(...jobs), sound }).suggestions({
      assetId,
      fields: fields(),
    })
    return queued.map((job) => job.payload.sourceId)
  }
  const job = { payload: { assetId, sourceId: ACOUSTID_SOURCE_ID, issued: T0, roots: { 'folder-a': directory } } }
  assert.ok(!(await due(() => tools)).includes(ACOUSTID_SOURCE_ID))
  assert.equal((await prepareSuggestion(job, store, '1.0', () => tools)).sound, undefined)
  raw.setConsent({ consent: 'acoustid', value: 'granted', decidedAt: T0 })
  assert.ok(!(await due(() => undefined)).includes(ACOUSTID_SOURCE_ID))
  assert.ok((await due(() => tools)).includes(ACOUSTID_SOURCE_ID))

  const service = replies(answer(recording()))
  const run = async () =>
    suggestJob({
      payload: await prepareSuggestion(job, store, '1.0', () => ({ ...tools, ...fast, fetch: service.fetch })),
      rest: async () => {},
    })
  const result = await run()
  assert.deepEqual(
    result.candidates.map((item) => item.value),
    ['Harbour Lights', 'The Band'],
  )
  // Retitled while AcoustID was asked: the answer is stale as a suggestion, and what was heard is kept.
  const retitled = { ...result, query: suggestionQuery({ title: 'Other', artist: 'Other' }) }
  await assert.rejects(
    commitSuggestion(job, retitled, store, () => Date.now()),
    /changed/,
  )
  assert.equal((await run()).candidates.length, 2)
  assert.deepEqual([service.sent.length, runs(directory)], [1, 1])
  // After a month it is asked again.
  assert.deepEqual(
    [
      raw.suggestions.soundMatches([assetId]).length,
      raw.suggestions.soundMatches([assetId], Date.now() + 31 * DAY_MS).length,
    ],
    [1, 0],
  )
})

test('an album is named by the release most of its songs are on, if its tracks fit', async () => {
  const titles = ['Harbour Lights', 'Paper Lanterns', 'Salt and Iron', 'Quiet Machines']
  const release = (id) => ({
    id,
    title: 'Tidewater',
    artist: 'The Band',
    date: '2001',
    releaseGroupId: 'group',
    firstReleaseDate: '2001',
    media: [
      {
        position: 1,
        tracks: titles.map((title, at) => ({
          position: at + 1,
          title,
          length: (SECONDS + at * 10) * 1000,
          recordingId: `rec-${at}`,
        })),
      },
    ],
  })
  const tracks = titles.map((_, at) => ({
    assetId: `asset:${at}`,
    albumId: 'album:a',
    sourceId: 'folder-a',
    path: `x/${at + 1}.mp3`,
    available: true,
    title: undefined,
    artist: undefined,
    track: at + 1,
    duration: SECONDS + at * 10,
    locks: [],
    userFields: [],
    evidence: {},
  }))
  const cluster = (permissions) => ({
    seed: 'album:a',
    version: 1,
    permissions,
    cache: [],
    tracks: structuredClone(tracks),
    albums: [
      {
        id: 'album:a',
        seq: 1,
        title: undefined,
        artist: undefined,
        locks: [],
        userFields: [],
        links: [],
        evidence: {},
      },
    ],
  })
  const permitted = { status: 'permitted' },
    asked = []
  const provider = {
    requests: () => asked.length,
    searchReleases: async () => [],
    searchRecordings: async () => [],
    release: async (id) => {
      asked.push(id)
      return release(id)
    },
  }
  const hears = (share) => async (track) => {
    const at = Number(track.assetId.split(':')[1])
    return at < share ? [{ score: 1, recordings: [{ id: `rec-${at}`, sources: 1, releases: ['release-a'] }] }] : []
  }
  const run = (listen, permissions = { musicbrainz: permitted, acoustid: permitted }) =>
    runLadder(cluster(permissions), { provider, listen })
  const route = (result) => result.outcomes.find((outcome) => outcome.route === 'acoustid')

  const named = await run(hears(4))
  assert.equal(route(named).status, 'succeeded')
  const set = Object.fromEntries(
    named.changeSets
      .flatMap((change) => change.operations)
      .filter((operation) => operation.kind === 'set-field' && operation.subject.kind === 'album')
      .map((operation) => [operation.field, operation.value]),
  )
  assert.deepEqual(set, { title: 'Tidewater', artist: 'The Band', year: 2001 })
  // Half of the songs is not most of them, and no release is even looked at.
  asked.length = 0
  assert.equal(route(await run(hears(2))).status, 'no-match')
  assert.deepEqual(asked, [])
  // It says which consent is missing, so granting it queues the album again.
  const alone = await run(hears(4), {
    musicbrainz: { status: 'not-permitted-by-user', consent: 'online-lookups' },
    acoustid: permitted,
  })
  assert.deepEqual([route(alone).status, alone.blockedBy], ['not-permitted-by-user', ['online-lookups']])
  assert.equal(route(await run(undefined)).status, 'unavailable')
})
