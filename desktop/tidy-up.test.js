import test from 'node:test'
import assert from 'node:assert/strict'
import { CatalogStore, STORE_METHODS } from './catalog-store.js'
import { createTidyUp, TROUBLE_LIMIT } from './tidy-up.js'
import { SUGGEST_CLASS, commitSuggestion, createTrackSuggestions } from './track-suggestions.js'
import { MUSICBRAINZ_SOURCE_ID } from '../shared/reconstruct.js'

// "Tidy up library" over a real catalog, with a queue that answers from a table: what is filled, what is left alone, and
// that stopping, failing and undoing leave the library as they say.
const T0 = 1000
const WAIT_MS = 2000
const SURE = 0.8,
  UNSURE = 0.6
const policy = { analysisAllowed: true, network: 'none' }
const unnamed = { title: 'Track 1', artist: '[Unknown Artist]' }
// What such a song shows.
const NOTHING = ['Track 1', undefined]
const song = (id, album, tags) => ({
  path: `${album}/${id}.mp3`,
  contentHash: `hash-${id}`,
  size: 1,
  duration: 200,
  track: 1,
  providerTrackId: `song-${id}`,
  providerAlbumId: album,
  tags: { album, albumArtist: 'The Band', year: 2001, ...tags },
})

function setup(t, files, answers = {}) {
  const raw = new CatalogStore(':memory:')
  t.after(() => raw.close())
  const store = Object.fromEntries(
    STORE_METHODS.map((method) => [method, async (request) => raw.call(method, request)]),
  )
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
  const { assetIds } = raw.ingestScan({
    sourceId: 'folder-a',
    providerSourceId: 'navidrome',
    observedAt: T0,
    rootAvailable: true,
    complete: true,
    files,
  })
  raw.setConsent({ consent: 'online-lookups', value: 'granted', decidedAt: T0 })
  raw.reconstruct.permissions()
  const nameOf = new Map(files.map((file, at) => [assetIds[at], file.path.split('/')[1].replace('.mp3', '')]))
  const jobs = new Map(),
    asked = [],
    repaired = []
  let gate = Promise.resolve(),
    next = 1,
    tidy
  const worker = {
    async enqueue(list) {
      return list.map((job) => {
        jobs.set(next, job)
        if (job.class === SUGGEST_CLASS) asked.push(`${nameOf.get(job.payload.assetId)} ${job.payload.sourceId}`)
        return next++
      })
    },
    async waitFor(id, signal) {
      await gate
      const job = jobs.get(id)
      if (signal.aborted) throw new Error('Aborted')
      const answer = answers[nameOf.get(job.payload.assetId)]
      // The queue tries a failed job again later: nobody hears from it until then.
      if (answer === 'trouble') {
        tidy.jobFailed(id)
        return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('Aborted'))))
      }
      const candidates = job.payload.sourceId === MUSICBRAINZ_SOURCE_ID ? (answer ?? []) : []
      await commitSuggestion(job, { query: job.payload.query, candidates }, store)
      return {}
    },
  }
  const library = {
    worker,
    reconstruct: {
      claim: (albumId, { batch, only }) => ({
        repair: async () => {
          repaired.push({ albumId, batch, only })
          return []
        },
        changed: () => answers.repairs === true,
        release: () => {},
      }),
    },
  }
  const suggestions = createTrackSuggestions({ store, enqueue: worker.enqueue })
  const seen = [],
    errors = []
  tidy = createTidyUp({
    store,
    service: store,
    library,
    suggestions,
    onError: (error) => errors.push(error.message),
    onChange: (status) => seen.push(status),
  })
  const until = async (state) => {
    for (const deadline = Date.now() + WAIT_MS; tidy.status().state !== state;) {
      if (Date.now() > deadline) throw new Error(`still ${JSON.stringify(tidy.status())} ${errors}`)
      await new Promise((resolve) => setTimeout(resolve, 1))
    }
    return tidy.status()
  }
  const idOf = (name) => [...nameOf].find(([, value]) => value === name)[0]
  const values = (name) => JSON.parse(raw.songs.songValues({ assetIds: [idOf(name)] }).values[0])
  const named = (name) => {
    const { title, artist } = values(name)
    return [title, artist]
  }
  return {
    raw,
    store,
    tidy,
    until,
    named,
    idOf,
    asked,
    repaired,
    seen,
    hold: () => {
      let open
      gate = new Promise((resolve) => {
        open = resolve
      })
      return open
    },
  }
}
const says = (title, artist, confidence = SURE) => [
  { field: 'title', value: title, confidence },
  { field: 'artist', value: artist, confidence },
]

test('only empty fields are filled, only with what is sure, as one batch that can be undone', async (t) => {
  const library = setup(
    t,
    [
      song('a', 'One', unnamed),
      song('b', 'One', { title: 'Own Name', artist: '[Unknown Artist]' }),
      song('c', 'One', { title: 'Complete', artist: 'The Band' }),
      song('d', 'Two', unnamed),
    ],
    {
      a: says('Harbour Lights', 'The Band'),
      b: says('Other Name', 'The Band'),
      c: says('Wrong', 'Wrong'),
      d: says('Maybe', 'Maybe', UNSURE),
    },
  )
  assert.equal((await library.tidy.start()).total, 3)
  const status = await library.until('finished')
  assert.deepEqual([status.checked, status.edited], [3, 2])
  assert.deepEqual(
    [library.named('a'), library.named('b')[0], library.named('c')],
    [['Harbour Lights', 'The Band'], 'Own Name', ['Complete', 'The Band']],
  )
  assert.equal(library.named('b')[1], 'The Band')
  assert.deepEqual(library.named('d'), NOTHING)
  assert.ok(!library.asked.some((item) => item.startsWith('c ')))
  // What it filled in is a suggestion, not a confirmed value.
  const { listId } = library.raw.songs.openSongs({ query: { edits: ['suggested'] } })
  assert.equal(library.raw.songs.songWindow({ listId, offset: 0, limit: 10 }).rows.length, 2)

  const undone = library.raw.undoBatch({ batch: status.batch, undoneAt: Date.now() })
  assert.deepEqual([undone.skipped, library.named('a')], [0, NOTHING])
  // What the user took back is not filled in again.
  await library.tidy.start()
  assert.equal((await library.until('finished')).edited, 0)
  assert.deepEqual(library.named('a'), NOTHING)
})

test('a confirmed field stays as it is, and the songs of a selection are the only ones asked about', async (t) => {
  const library = setup(t, [song('a', 'One', unnamed), song('b', 'Two', unnamed)], {
    a: says('Harbour Lights', 'The Band'),
    b: says('Salt and Iron', 'The Band'),
  })
  const { listId } = library.raw.songs.openSongs({ query: {} })
  const at = library.raw.songs
    .songWindow({ listId, offset: 0, limit: 2 })
    .rows.findIndex((row) => row.assetId === library.idOf('a'))
  library.raw.songs.editSongs({ listId, ranges: [[at, at]], action: 'confirm', batch: 'edit:1', now: Date.now() })
  await library.tidy.start({ listId, ranges: [[at, at]] })
  await library.until('finished')
  assert.deepEqual([library.named('a')[0], library.named('a')[1], library.named('b')], ['Track 1', 'The Band', NOTHING])
  assert.ok(library.asked.every((item) => item.startsWith('a ')))
})

test('a stopped run changes nothing more, and goes on where it was', async (t) => {
  const library = setup(t, [song('a', 'One', unnamed)], { a: says('Harbour Lights', 'The Band') })
  const open = library.hold()
  await library.tidy.start()
  assert.equal(library.tidy.stop().state, 'stopped')
  open()
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(
    [library.tidy.status().state, library.tidy.status().checked, library.named('a')[0]],
    ['stopped', 0, NOTHING[0]],
  )
  const { batch } = library.tidy.status()
  await library.tidy.resume()
  const status = await library.until('finished')
  assert.deepEqual(
    [status.checked, status.edited, status.batch, library.named('a')[0]],
    [1, 1, batch, 'Harbour Lights'],
  )
  assert.equal(library.tidy.close().state, 'idle')
})

test('a service that keeps failing ends the run with what it has, and one bad song does not', async (t) => {
  const names = Array.from({ length: TROUBLE_LIMIT }, (_, at) => `x${at}`)
  const one = setup(t, [song('a', 'One', unnamed), song('b', 'Two', unnamed)], {
    a: 'trouble',
    b: says('Salt and Iron', 'The Band'),
  })
  await one.tidy.start()
  assert.deepEqual([(await one.until('finished')).checked, one.named('b')[0]], [2, 'Salt and Iron'])
  const all = setup(
    t,
    names.map((name) => song(name, 'One', unnamed)),
    Object.fromEntries(names.map((name) => [name, 'trouble'])),
  )
  await all.tidy.start()
  assert.equal((await all.until('failed')).edited, 0)
  // Trying again is possible, and says so at once.
  assert.equal((await all.tidy.resume()).state, 'running')
  await all.until('failed')
})

test('an album that lacks something is repaired in the same batch, after its songs', async (t) => {
  const library = setup(t, [song('a', 'One', { title: 'Harbour Lights', artist: 'The Band', year: undefined })])
  await library.tidy.start()
  const { batch } = await library.until('finished')
  assert.deepEqual([library.repaired.length, library.repaired[0].batch, library.asked], [1, batch, []])
})

test('sources that name different things leave the choice to the user', async (t) => {
  const library = setup(t, [song('a', 'One', unnamed)], {
    a: [...says('Harbour Lights', 'The Band', 0.92), { field: 'title', value: 'Salt and Iron', confidence: SURE }],
  })
  await library.tidy.start()
  await library.until('finished')
  assert.deepEqual(library.named('a'), ['Track 1', 'The Band'])
})

test('a run that was stopped before it knew its songs stays stopped when another one starts', async (t) => {
  const library = setup(t, [song('a', 'One', unnamed), song('b', 'Two', unnamed)], {
    a: says('Harbour Lights', 'The Band'),
    b: says('Salt and Iron', 'The Band'),
  })
  const { listId } = library.raw.songs.openSongs({ query: {} }),
    targets = library.store.tidyTargets
  const at = library.raw.songs
    .songWindow({ listId, offset: 0, limit: 2 })
    .rows.findIndex((row) => row.assetId === library.idOf('a'))
  let answer
  library.store.tidyTargets = async (request) => {
    library.store.tidyTargets = targets
    await new Promise((resolve) => {
      answer = resolve
    })
    return targets(request)
  }
  const first = library.tidy.start()
  library.tidy.stop()
  await library.tidy.start({ listId, ranges: [[at, at]] })
  answer()
  await first
  const status = await library.until('finished')
  assert.deepEqual(
    [status.total, status.checked, library.named('a')[0], library.named('b')],
    [1, 1, 'Harbour Lights', NOTHING],
  )
})

test('a run that only changed songs that lacked nothing can be undone too', async (t) => {
  const library = setup(t, [song('a', 'One', unnamed)], { repairs: true })
  await library.tidy.start()
  const status = await library.until('finished')
  assert.deepEqual([status.edited, status.undoable], [0, true])
})
