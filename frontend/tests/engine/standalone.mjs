import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { chmod, mkdtemp, mkdir, writeFile, readFile, rename, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { SubsonicAPI } from 'subsonic-api'

const POLL_MS = 20
const MAX_POLLS = 250
const TIMEOUT_MS = 20000
const PARTIAL = 206
const RANGE_ERROR = 416
const MISSING = 404

test(
  'standalone engine supports the frontend client and retains the catalog on scan failure',
  { timeout: TIMEOUT_MS },
  async (t) => {
    const temp = await mkdtemp(join(tmpdir(), 'kept-engine-'))
    t.after(() => rm(temp, { recursive: true, force: true }))
    const music = join(temp, 'music')
    const web = join(temp, 'web')
    await mkdir(music)
    await mkdir(web)
    await writeFile(join(web, 'index.html'), 'test frontend')
    const tone = (file, track) =>
      execFileSync('ffmpeg', [
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=1',
        '-metadata',
        'album=Fixture A',
        '-metadata',
        'title=Tone ' + track,
        '-metadata',
        'track=' + track,
        file,
      ])
    const art = join(music, 'cover.png')
    execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=blue:s=800x800', '-frames:v', '1', art])
    execFileSync('python3', ['engine/prepare-covers.py', music, temp])
    const first = join(music, 'one.flac')
    tone(join(music, 'two.mp3'), 2)
    tone(first, 1)
    await writeFile(join(music, 'broken.mp3'), 'broken')
    await symlink(first, join(music, 'alias.flac'))
    const password = randomUUID()
    const child = spawn(process.env.KEPT_ENGINE ?? 'engine/target/debug/kept-engine', [], {
      env: {
        ...process.env,
        ND_PORT: '0',
        ND_DATAFOLDER: temp,
        KEPT_AUDIO: 'browser',
        ND_DEVAUTOCREATEADMINPASSWORD: password,
        ND_MUSICFOLDER: music,
        KEPT_WEB: web,
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    t.after(async () => {
      if (child.kill()) await once(child, 'close')
    })
    const output = await Promise.race([
      once(child.stdout, 'data'),
      once(child, 'exit').then(() => {
        throw new Error('Engine exited before listening')
      }),
    ])
    const url = output[0].toString().trim().split(' ').at(-1)
    assert.equal(await (await fetch(url)).text(), 'test frontend')
    const client = (password) => new SubsonicAPI({ url, auth: { username: 'admin', password } })
    const api = client(password)
    assert.equal((await client('wrong').ping()).status, 'failed')
    assert.equal((await api.ping()).status, 'ok')
    const settle = async () => {
      for (let attempt = 0; attempt < MAX_POLLS; attempt++) {
        const { scanStatus } = await api.getScanStatus()
        if (!scanStatus.scanning) return scanStatus
        await sleep(POLL_MS)
      }
      assert.fail('Scan timed out')
    }
    const status = await settle()
    assert.equal(status.count, 2)
    assert.equal(status.skipped, 1)
    const list = async () => (await api.getAlbumList2({ type: 'alphabeticalByArtist' })).albumList2.album
    const [album] = await list()
    assert.equal(album.songCount, 2)
    const cover = new URL(await api.getCoverArtURL({ id: album.coverArt }))
    cover.searchParams.delete('size')
    assert.equal((await fetch(cover)).headers.get('content-type'), 'image/png')
    cover.searchParams.set('size', '300')
    assert.equal((await fetch(cover)).headers.get('content-type'), 'image/jpeg')
    const thumbnails = join(temp, 'thumbnails')
    await rm(thumbnails, { recursive: true })
    const cold = await fetch(cover)
    assert.equal(cold.headers.get('content-type'), 'image/jpeg')
    const warm = await fetch(cover)
    assert.deepEqual(await warm.arrayBuffer(), await cold.arrayBuffer())
    const OVERSIZE_BYTES = 300000
    await writeFile(art, Buffer.alloc(OVERSIZE_BYTES))
    assert.equal((await fetch(cover)).status, MISSING)
    await writeFile(art, 'changed')
    assert.equal((await fetch(cover)).headers.get('content-type'), 'image/png')
    const { song } = (await api.getAlbum({ id: album.id })).album
    assert.deepEqual(
      song.map((item) => item.title),
      ['Tone 1', 'Tone 2'],
    )
    const result = await api.search3({ query: 'tOnE', songCount: 1, songOffset: 1 })
    assert.equal(result.searchResult3.song[0].id, song[1].id)
    const stream = await api.streamURL({ id: song[0].id })
    const range = (range) => fetch(stream, { headers: { range } })
    const response = await range('bytes=1-2')
    assert.equal(response.status, PARTIAL)
    const bytes = await readFile(first)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes.subarray(1, 1 + 2))
    assert.equal((await range('bytes=' + bytes.length + '-')).status, RANGE_ERROR)
    assert.equal((await api.stream({ id: '../one.flac' })).status, MISSING)
    if (process.getuid && process.getuid() !== 0) {
      const locked = join(music, 'restricted')
      const OWNER_ONLY = 0o700
      await mkdir(locked, { mode: 0 })
      try {
        await api.startScan()
        const partial = await settle()
        assert.ok(!partial.error)
        assert.equal(partial.skipped, status.skipped + 1)
        assert.deepEqual(await list(), [album])
      } finally {
        await chmod(locked, OWNER_ONLY)
      }
    }
    await rename(music, join(temp, 'offline'))
    await api.startScan()
    assert.ok((await settle()).error)
    assert.deepEqual(await list(), [album])
    await mkdir(music)
    await api.startScan()
    assert.equal((await settle()).count, 0)
    assert.equal((await fetch(stream)).status, MISSING)

    // Force the MP4 tag reader to fail while keeping the tone decodable.
    await writeFile(join(music, 'untagged.m4a'), bytes)
    await writeFile(join(music, 'broken.m4a'), 'broken')
    await api.startScan()
    const fallback = await settle()
    assert.equal(fallback.count, 1)
    assert.equal(fallback.skipped, 1)
  },
)

test(
  'native queue advances without clients and restores paused across a restart',
  { timeout: TIMEOUT_MS },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'kept-native-'))
    const music = join(root, 'tones')
    await mkdir(music)
    const password = randomUUID()
    let child
    async function stop() {
      if (child?.kill()) await once(child, 'close')
      child = undefined
    }
    t.after(async () => {
      await stop()
      await rm(root, { recursive: true, force: true })
    })
    function tone(name, duration) {
      execFileSync('ffmpeg', [
        '-y',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=' + duration,
        '-metadata',
        'album=Queue fixture',
        '-metadata',
        'title=' + name,
        // A mono Vorbis stream starts with an empty packet. It must play
        // through the stereo converter both directly and when preloaded.
        ...(name === 'one' ? ['-c:a', 'libvorbis'] : []),
        join(music, name + (name === 'one' ? '.ogg' : '.flac')),
      ])
    }
    const LONG = 10
    tone('one', 1)
    tone('two', LONG)
    async function launch() {
      child = spawn(process.env.KEPT_ENGINE ?? 'engine/target/debug/kept-engine', [], {
        env: {
          ...process.env,
          KEPT_AUDIO: 'test-clock',
          ND_MUSICFOLDER: music,
          ND_DATAFOLDER: root,
          ND_PORT: '0',
          ND_DEVAUTOCREATEADMINPASSWORD: password,
        },
        stdio: ['ignore', 'pipe', 'inherit'],
      })
      const [line] = await once(child.stdout, 'data')
      const url = line.toString().trim().split(' ').at(-1)
      const api = new SubsonicAPI({ url, auth: { username: 'admin', password } })
      const send = async (name, fields = {}, encoding) => {
        const response = await fetch(url + '/player?' + new URLSearchParams({ u: 'admin', p: password }), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Accept-Encoding': 'gzip' },
          body: JSON.stringify({ name, ...fields }),
        })
        assert.ok(response.ok)
        if (encoding) assert.equal(response.headers.get('content-encoding') ?? 'identity', encoding)
        return response.json()
      }
      const settle = async () => {
        for (let i = 0; i < MAX_POLLS; i++) {
          const { scanStatus } = await api.getScanStatus()
          if (!scanStatus.scanning) return scanStatus
          await sleep(POLL_MS)
        }
        assert.fail('scan timeout')
      }
      const status = await settle()
      assert.equal(status.count, 2)
      assert.equal((await api.ping()).keptNative, true)
      return { send, api, status, settle }
    }
    const { send, api, status } = await launch()
    assert.equal(status.reused, 0)
    const [a, b] = (await api.search3({ query: '' })).searchResult3.song
    const sample = await send('replace', { ids: [a.albumId, 'absent'], samples: [1 / 2] })
    assert.deepEqual(
      sample.queue.map((track) => track.id),
      [b.id],
    )
    assert.ok((await send('replace', { ids: ['absent', a.id] })).error)
    const recovered = await send('replace', { ids: ['absent', b.id, a.id], index: 1 })
    assert.equal(recovered.queue[recovered.index].id, b.id)
    const LIMIT = 10_000
    const wall = await send('replace', { ids: Array(LIMIT / 2 + 1).fill(a.albumId) })
    assert.equal(wall.queue.length, LIMIT)
    assert.equal(wall.index, 0)
    // The short track already has a successor prepared. Revoke it, then
    // reorder duplicate occurrences while paused and let both short tracks end.
    const original = await send('replace', { ids: [a.id, b.id, b.id, a.id] })
    const [active, removed, survivor, short] = original.queue.map((item) => item.entryId)
    await send('remove', { entryId: removed })
    await send('pause')
    const reordered = await send('move', { entryId: short, targetId: survivor })
    assert.equal(reordered.queue[reordered.index].entryId, active)
    assert.equal(reordered.playing, false)
    await send('toggle')
    const AFTER_TWO_SHORT_TRACKS_MS = 2600
    await sleep(AFTER_TWO_SHORT_TRACKS_MS)
    const handedOff = await send('state')
    assert.equal(handedOff.queue[handedOff.index].entryId, survivor)
    assert.ok(handedOff.playing && handedOff.time > 0 && handedOff.time < 2)
    const queue = await send('replace', { ids: [a.id, b.id, b.id] })
    assert.ok(queue.playing)
    const [first, second, third] = queue.queue.map((s) => s.entryId)
    assert.notEqual(second, third)
    const WITHOUT_BROWSER_MS = 1600
    await sleep(WITHOUT_BROWSER_MS)
    const advanced = await send('state')
    assert.equal(advanced.index, 1)
    assert.ok(advanced.playing && advanced.time > 0)
    assert.ok((await send('seek', { entryId: first, value: 0 })).error)
    assert.equal((await send('pause')).playing, false)
    const middle = await send('seek', { entryId: second, value: 1 / 2 })
    assert.equal(middle.playing, false)
    assert.equal(middle.time, LONG / 2)
    const rewind = await send('seek', { entryId: second, value: 0 })
    assert.equal(rewind.time, 0)
    assert.equal(rewind.playing, false)
    const moved = await send('move', { entryId: third, targetId: first })
    assert.equal(moved.queue[moved.index].entryId, second)
    const level = 35
    await send('volume', { value: level })
    await stop()
    const restarted = await launch()
    assert.equal(restarted.status.reused, 2)
    const restored = await restarted.send('state', { revision: moved.revision })
    assert.notEqual(restored.revision, moved.revision)
    assert.equal(restored.playing, false)
    assert.equal(restored.volume, level)
    assert.equal(restored.queue[restored.index].entryId, second)
    assert.deepEqual(restored.queue, moved.queue)
    assert.ok((await restarted.send('play-current')).playing)
    assert.ok((await restarted.send('play-current')).playing)
    assert.equal((await restarted.send('pause')).playing, false)
    assert.ok((await restarted.send('toggle')).playing)
    const unchanged = { revision: restored.revision }
    await restarted.api.startScan()
    assert.equal((await restarted.settle()).reused, 2)
    assert.equal((await restarted.send('state', unchanged)).queue, undefined)
    tone('one', 2)
    await restarted.api.startScan()
    assert.equal((await restarted.settle()).reused, 1)
    const edited = await restarted.send('state', unchanged)
    assert.notEqual(edited.revision, restored.revision)
    assert.equal(edited.queue.find((item) => item.entryId === first).duration, 2)
    const MANY_ENTRIES = 100
    const large = await restarted.send('append', { ids: Array(MANY_ENTRIES).fill(b.id) }, 'gzip')
    assert.equal(large.queue.length, restored.queue.length + MANY_ENTRIES)
    const delta = await restarted.send('state', { revision: large.revision }, 'identity')
    assert.equal(delta.queue, undefined)
    assert.equal(delta.index, large.index)
    const jumped = await restarted.send('jump', { entryId: third })
    await stop()
    const resumed = await launch()
    const cursor = await resumed.send('state')
    assert.deepEqual(cursor.queue, jumped.queue)
    assert.equal(cursor.queue[cursor.index].entryId, third)
    assert.equal(cursor.volume, level)
    assert.equal((await resumed.send('order', { order: 'random', ids: [a.id, b.id] })).playing, false)
    await resumed.send('replace', { ids: [b.id, a.id, b.id], order: 'normal' })
    assert.ok((await resumed.send('seek', { entryId: 'stale', value: 0, mixed: true })).error)
    const healthy = await resumed.send('state', { mixed: true })
    assert.equal(healthy.error, '')
    assert.equal(healthy.playing, true)
    await rm(join(music, 'one.ogg'))
    assert.ok((await resumed.send('next')).error)
    const skipped = await resumed.send('next')
    assert.equal(skipped.index, 2)
    assert.ok(skipped.playing)
  },
)

test(
  'Desktop inventory restores known audio outside the scanner formats and retires confirmed deletions',
  { skip: process.platform !== 'darwin' && !process.env.KEPT_TEST_DESKTOP, timeout: TIMEOUT_MS },
  async (t) => {
    const { scanNative } = await import('../../../desktop/native-scan.js')
    const { CatalogStore } = await import('../../../desktop/catalog-store.js')
    const { folderSourceId, markUnavailableSources } = await import('../../../desktop/catalog-ingest.js')
    const { hashAudioPayload } = await import('../../../desktop/audio-payload.js')
    const dataDir = await mkdtemp(join(tmpdir(), 'kept-reconnect-'))
    const catalog = new CatalogStore(':memory:')
    t.after(async () => {
      catalog.close()
      await rm(dataDir, { recursive: true, force: true })
    })
    const folders = ['one', 'two'].map((name) => join(dataDir, name))
    const scan = () =>
      scanNative({
        binary: process.env.KEPT_ENGINE ?? 'engine/target/debug/kept-engine',
        dataDir,
        folders,
        catalog,
        signal: new AbortController().signal,
      })
    const tone = (file, frequency) =>
      execFileSync('ffmpeg', [
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=' + frequency + ':duration=1',
        ...(file.endsWith('.fixture') ? ['-f', 'aiff'] : []),
        file,
      ])
    const BASE_HZ = 400
    for (const [index, folder] of folders.entries()) {
      await mkdir(folder)
      tone(join(folder, 'tone.flac'), BASE_HZ + index)
    }
    assert.equal(await scan(), 0)
    const sourceId = folderSourceId(folders[1])
    const file = join(folders[1], 'known.fixture')
    tone(file, BASE_HZ * 2)
    const { contentHash, size } = await hashAudioPayload(file)
    catalog.ingestScan({
      sourceId,
      providerSourceId: sourceId,
      rootAvailable: true,
      complete: false,
      observedAt: Date.now(),
      files: [{ path: 'known.fixture', contentHash, size, providerAlbumId: 'fixture', tags: { album: 'Fixture' } }],
    })
    const albums = () => catalog.playbackSnapshot().albums.map((album) => album.id)
    const saved = albums()
    const disconnected = join(dataDir, 'offline')
    await rename(folders[1], disconnected)
    await markUnavailableSources({ catalog, folders })
    assert.equal(albums().length, 1)
    await rename(disconnected, folders[1])
    assert.equal(await scan(), 0)
    assert.deepEqual(albums(), saved)
    assert.deepEqual(catalog.playbackSnapshot().offline, [])
    const old = join(folders[1], 'tone.flac')
    const renamed = join(folders[1], 'Tone.flac')
    const spare = join(folders[1], 'other.flac')
    const paths = () =>
      catalog
        .playbackSnapshot()
        .locations.filter((row) => row.source_id === sourceId)
        .map((row) => row.path)
        .sort()
    tone(spare, BASE_HZ + 2)
    assert.equal(await scan(), 0)
    await rename(old, renamed)
    await rm(spare)
    const broken = join(folders[1], 'broken.flac')
    await writeFile(broken, 'invalid audio')
    assert.equal(await scan(), 1)
    await rm(broken)
    assert.deepEqual(paths(), ['Tone.flac', 'known.fixture'])
    tone(spare, BASE_HZ + 2)
    assert.equal(await scan(), 0)
    await rm(file)
    tone(file, BASE_HZ - 1)
    await rm(spare)
    assert.equal(await scan(), 0)
    assert.deepEqual(paths(), ['Tone.flac'])
    assert.equal(await scan(), 0)
    await rm(file)
    assert.equal(await scan(), 0)
    assert.equal(albums().length, 2)
  },
)
