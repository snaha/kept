import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isUnanalysableId } from '../shared/source-policy.js'
import { MusicStore } from './music-store.js'

const TRACK_ID = 'keptSpotifyTestTrack01'

test('durable history keeps a spotify occurrence beside local ones, with ids and display text only', async (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'kept-spotify-history-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const queue = [
    { id: 'local:track:1', rawId: '1', source: 'local', title: 'Local song', cover: '', available: true },
    {
      id: `spotify:track:${TRACK_ID}`,
      rawId: TRACK_ID,
      source: 'spotify',
      title: 'Spotify song',
      artist: 'A',
      cover: '',
      available: true,
      catalogRef: { kind: 'spotify', id: TRACK_ID },
    },
  ]
  const store = new MusicStore(path.join(directory, 'music.sqlite'))
  t.after(() => store.close())
  store.write({
    scope: 'a',
    contexts: [{ id: 'mixed', queue, order: 'normal', permutation: [] }],
    entries: [0, 1].map((index) => ({
      id: `play-${index}`,
      contextId: 'mixed',
      index,
      cursor: index,
      playedAt: 1000 + index,
    })),
  })
  const { entries } = store.list({ scope: 'a' })
  assert.deepEqual(entries.map((entry) => entry.context.queue[entry.index].source).sort(), ['local', 'spotify'])
  const replayed = entries.find((entry) => entry.index === 1).context.queue[1]
  assert.deepEqual(
    replayed.catalogRef,
    { kind: 'spotify', id: TRACK_ID },
    'the catalog ref survives, so it replays through the resolver',
  )
  assert.equal(store.list({ scope: 'a', query: 'Spotify song' }).total, 1)
})

test('plugin history retains separate IDs, rejects mismatches and stays outside analysis', (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'kept-plugin-history-'))
  const store = new MusicStore(path.join(directory, 'music.sqlite'))
  t.after(() => {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const queue = ['plugin:first', 'plugin:second'].map((source) => ({
    source,
    rawId: TRACK_ID,
    id: `${source}:track:${TRACK_ID}`,
    title: 'Test song',
    catalogRef: { kind: source, id: TRACK_ID },
    cover: '',
    available: true,
  }))
  const batch = {
    scope: 'test',
    contexts: [{ id: 'list', queue, order: 'normal', permutation: [] }],
    entries: [{ id: 'event', contextId: 'list', index: 0, cursor: 0, playedAt: 1 }],
  }
  store.write(batch)
  const saved = store.list({ scope: 'test' }).entries[0].context.queue
  assert.deepEqual(
    saved.map((item) => item.source),
    ['plugin:first', 'plugin:second'],
  )
  assert.ok(saved.every((item) => isUnanalysableId(item.id)))
  queue[0].catalogRef.kind = queue[1].source
  assert.throws(() => store.write(batch), /Invalid history/)
})
