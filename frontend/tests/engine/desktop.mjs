import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

const TIMEOUT = 10000
const PROGRESS_MS = 350
const SEEK_FRACTION = 0.6
const TARGET_SECONDS = 3

test(
  'desktop plays and seeks Opus, preserves playlist repeats and exits with its parent',
  { timeout: TIMEOUT },
  async (t) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'kept-desktop-')))
    t.after(() => rm(root, { recursive: true, force: true }))
    const music = join(root, 'music')
    await mkdir(music)
    execFileSync('ffmpeg', [
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=310:duration=5',
      '-ac',
      '2',
      '-c:a',
      'libopus',
      join(music, 'tone.opus'),
    ])
    const legacyName = process.platform === 'linux'
    if (legacyName) {
      const invalid = 255
      await writeFile(Buffer.concat([Buffer.from(music + '/'), Buffer.from([invalid]), Buffer.from('.mp3')]), '')
    }
    const binary = process.env.KEPT_ENGINE ?? 'engine/target/debug/kept-engine'
    const password = randomUUID()
    const env = {
      ...process.env,
      KEPT_DESKTOP_FOLDERS: JSON.stringify([music]),
      ND_DATAFOLDER: root,
      ND_PORT: '0',
      KEPT_WEB: root,
      KEPT_WEB_PORT: '0',
      KEPT_LOOPBACK_ONLY: '1',
      KEPT_AUDIO: 'test-clock',
      KEPT_LISTEN_KEY: randomUUID(),
      KEPT_CONTROL_KEY: randomUUID(),
      ND_DEVAUTOCREATEADMINPASSWORD: password,
    }
    const inventory = JSON.parse(execFileSync(binary, [], { env: { ...env, KEPT_INVENTORY: root } }))
    assert.equal(inventory.skipped, Number(legacyName))
    const [song] = inventory.songs
    const child = spawn(binary, [], { env: { ...env, KEPT_CATALOG_STDIN: '1' } })
    t.after(() => child.kill())
    const signal = AbortSignal.timeout(TIMEOUT)
    child.stdin.write(
      JSON.stringify({
        albums: [
          {
            id: 'one',
            name: 'Fixture',
            tracks: [{ id: 'first', assetId: 'tone', title: 'Test', duration: song.duration }],
          },
        ],
        files: [{ asset: 'tone', path: song.file, version: song.version }],
        playlists: [{ id: 'repeat', name: 'Test', ids: ['tone', 'tone'] }],
      }) + '\n',
    )
    const [line] = await once(child.stdout, 'data', { signal })
    const url = line.toString().trim().split(' ').at(-1)
    const auth = '?u=admin&p=' + password
    const list = await (await fetch(url + '/rest/getPlaylist' + auth + '&id=repeat')).json()
    assert.deepEqual(
      list['subsonic-response'].playlist.entry.map((track) => track.id),
      ['tone', 'tone'],
    )
    const send = async (name, args = {}) =>
      (
        await fetch(url + '/player' + auth, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, ...args }),
        })
      ).json()
    const started = await send('replace', { ids: ['tone'] })
    assert.equal(started.playing, true)
    await sleep(PROGRESS_MS)
    assert.ok((await send('state')).time > 0)
    const seek = await send('seek', { entryId: started.queue[0].entryId, value: SEEK_FRACTION })
    assert.equal(seek.error, '')
    assert.ok(seek.time >= TARGET_SECONDS)
    const end = await send('seek', { entryId: started.queue[0].entryId, value: 1 })
    assert.equal(end.error, '')
    const exit = once(child, 'exit', { signal })
    child.stdin.end()
    assert.equal((await exit)[0], 0)
  },
)

test('native inventory reconnects folder and embedded art to server-linked albums', async (t) => {
  const { scanNative } = await import('../../../desktop/native-scan.js')
  const { recoverArtwork } = await import('../../../desktop/shared-library.js')
  const { CatalogStore } = await import('../../../desktop/catalog-store.js')
  const { createCoverStore } = await import('../../../desktop/cover-store.js')
  const root = await realpath(await mkdtemp(join(tmpdir(), 'kept-pictures-')))
  const catalog = new CatalogStore(':memory:')
  t.after(async () => {
    catalog.close()
    await rm(root, { recursive: true, force: true })
  })
  const folder = join(root, 'music')
  const picture = join(folder, 'first', 'cover.png')
  await mkdir(join(folder, 'first'), { recursive: true })
  await mkdir(join(folder, 'second'))
  const ffmpeg = (...args) => execFileSync('ffmpeg', ['-loglevel', 'error', ...args])
  ffmpeg('-f', 'lavfi', '-i', 'color=blue:s=64x64', '-frames:v', '1', picture)
  ffmpeg(
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=210:duration=1',
    '-metadata',
    'album=First',
    join(folder, 'first', 'one.flac'),
  )
  ffmpeg(
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=320:duration=1',
    '-i',
    picture,
    '-map',
    '0:a',
    '-map',
    '1:v',
    '-c:v',
    'copy',
    '-disposition:v',
    'attached_pic',
    '-metadata',
    'album=Second',
    join(folder, 'second', 'two.flac'),
  )
  const scannedArt = new Map()
  assert.equal(
    await scanNative({
      binary: process.env.KEPT_ENGINE ?? 'engine/target/debug/kept-engine',
      dataDir: root,
      folders: [folder],
      catalog,
      covers: createCoverStore(join(root, 'covers')),
      scannedArt,
      signal: new AbortController().signal,
    }),
    0,
  )
  assert.equal(scannedArt.size, 2)
  const linked = catalog.playbackSnapshot().albums.map(({ tracks }, index) => ({
    tracks,
    links: [{ sourceId: 'navidrome', externalId: String(index) }],
  }))
  const recovered = recoverArtwork(linked, scannedArt, {})
  assert.equal(Object.keys(recovered).length, 2)
  assert.match(recovered['al-0'], /^kept:/)
  assert.equal(recovered['al-0'], recovered['al-1'])
})

test('first native scan publishes a complete album and saves hashes before interruption', async (t) => {
  const { scanNative } = await import('../../../desktop/native-scan.js')
  const { CatalogStore } = await import('../../../desktop/catalog-store.js')
  const { folderSourceId } = await import('../../../desktop/catalog-ingest.js')
  const root = await realpath(await mkdtemp(join(tmpdir(), 'kept-checkpoint-')))
  const file = join(root, 'catalog.sqlite')
  const music = join(root, 'music')
  const catalog = new CatalogStore(file)
  t.after(() => rm(root, { recursive: true, force: true }))
  const controller = new AbortController()
  const sourceId = folderSourceId(music)
  const options = {
    binary: process.env.KEPT_ENGINE ?? 'engine/target/debug/kept-engine',
    dataDir: root,
    folders: [music],
  }
  try {
    const tones = [230, 260, 290, 320]
    for (const [index, frequency] of tones.entries()) {
      const album = String(Math.floor(index / 2))
      const directory = join(music, album)
      await mkdir(directory, { recursive: true })
      execFileSync('ffmpeg', [
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=' + frequency + ':duration=1',
        '-metadata',
        'album=' + album,
        join(directory, String(index) + '.flac'),
      ])
    }
    await assert.rejects(
      scanNative({
        ...options,
        catalog,
        signal: controller.signal,
        onBatch: () => {
          assert.equal(catalog.playbackSnapshot().locations.length, 2)
          controller.abort()
        },
      }),
      { name: 'AbortError' },
    )
  } finally {
    catalog.close()
  }
  const reopened = new CatalogStore(file)
  try {
    assert.equal(reopened.fileHashes({ sourceId }).entries.length, 2)
    assert.equal(await scanNative({ ...options, catalog: reopened, signal: new AbortController().signal }), 0)
    assert.equal(reopened.playbackSnapshot().albums.length, 2)
    assert.equal(reopened.playbackSnapshot().locations.length, 4)
    await writeFile(join(music, 'unsupported.wma'), 'unsupported format')
    await rm(join(music, '0'), { recursive: true })
    assert.equal(await scanNative({ ...options, catalog: reopened, signal: new AbortController().signal }), 1)
    assert.equal(reopened.playbackSnapshot().albums.length, 1)
    assert.equal(reopened.playbackSnapshot().locations.length, 2)
  } finally {
    reopened.close()
  }
})

test('Tauri can mix from a standalone folder without enabling a shared catalog', { timeout: TIMEOUT }, async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'kept-tauri-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const password = randomUUID()
  const child = spawn(process.env.KEPT_ENGINE ?? 'engine/target/debug/kept-engine', [], {
    env: {
      ...process.env,
      KEPT_LITE_PIPE: '1',
      KEPT_AUDIO: 'mixed',
      KEPT_DESKTOP_FOLDERS: JSON.stringify([root]),
      ND_DATAFOLDER: root,
      ND_PORT: '0',
      ND_DEVAUTOCREATEADMINPASSWORD: password,
    },
  })
  t.after(() => child.kill())
  const signal = AbortSignal.timeout(TIMEOUT)
  const [line] = await once(child.stdout, 'data', { signal })
  const url = line.toString().trim().split(' ').at(-1)
  const origin = 'tauri://localhost'
  const ping = await fetch(url + '/rest/ping?u=admin&p=' + password, { headers: { origin }, signal })
  assert.equal(ping.headers.get('access-control-allow-origin'), origin)
  const status = (await ping.json())['subsonic-response']
  assert.equal(status.keptMixed, true)
  assert.equal(status.keptShared, false)
  const endpoint = url + '/player/positions'
  const unauthorized = await fetch(endpoint, { signal })
  assert.equal(unauthorized.status, 401)
  const stream = await fetch(endpoint + '?u=admin&p=' + password, { headers: { origin }, signal })
  assert.equal(stream.headers.get('access-control-allow-origin'), origin)
  assert.match(stream.headers.get('content-type'), /text\/event-stream/)
  const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader()
  let text = ''
  while (!text.includes('\n\n')) {
    const { value, done } = await reader.read()
    assert.equal(done, false)
    text += value
  }
  assert.equal(JSON.parse(text.split('\n')[0].replace(/^data: */, '')).ended, true)
  await reader.cancel()
  const exit = once(child, 'exit', { signal })
  child.stdin.end()
  assert.equal((await exit)[0], 0)
})
