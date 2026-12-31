import { EventEmitter } from 'node:events'
import { nowPlaying } from './now-playing.js'
import {
  changePlaylists,
  collectArtwork,
  collectPlaylists,
  playbackSnapshot,
  recoverArtwork,
} from './shared-library.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mainHarness, until } from './tests/main-harness.mjs'
import { featuresFromArgv } from './feature-argument.js'
import { mkdir, mkdtemp, readdir, readlink, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { readFileSync, realpathSync } from 'node:fs'
import { audioFileVersion, hashAudioPayload } from './audio-payload.js'
import { folderSourceId } from './catalog-ingest.js'

const HTTP_OK = 200
const HTTP_BAD_REQUEST = 400
const HTTP_NOT_FOUND = 404
const HTTP_SERVER_ERROR = 500
const LINK_DEADLINE_MS = 2000
const SPOTIFY_CLIENT_ID_LENGTH = 32

test('window visibility follows minimize, restore and reload while playback timers stay active', async (t) => {
  const { state, dispose } = await mainHarness()
  t.after(dispose)
  state.finishMigration()
  await until(() => state.windows[0].url === 'app://music/', 'Library document did not load')
  const win = state.windows[0]
  assert.equal(win.options.webPreferences.backgroundThrottling, false)
  const seen = []
  let minimized = false
  win.isMinimized = () => minimized
  win.webContents.isDestroyed = () => false
  win.webContents.send = (name, value) => {
    if (name === 'desktop:visibility') seen.push(value)
  }
  win.webContents.emit('dom-ready')
  win.emit('blur')
  minimized = true
  win.emit('minimize')
  win.webContents.emit('dom-ready')
  minimized = false
  win.emit('restore')
  win.visible = false
  win.emit('hide')
  win.visible = true
  win.emit('show')
  win.emit('closed')
  win.webContents.emit('dom-ready')
  win.emit('show')
  assert.deepEqual(seen, [true, false, false, true, false, true])
})

test('the renderer’s first Spotify status waits for the profile client ID', async () => {
  const clientId = 'a'.repeat(SPOTIFY_CLIENT_ID_LENGTH)
  const { state, dispose } = await mainHarness({ spotifyClientId: clientId })
  try {
    state.finishMigration()
    await until(() => state.windows[0].url === 'app://music/', 'Library document did not load')
    const request = state.handlers.get('provider-spotify:status')(state.event())
    let response
    void request.then((result) => {
      response = result
    })
    await new Promise(setImmediate)
    assert.equal(response, undefined, 'status is still waiting for the saved settings')
    state.spotifyConfig.resolve()
    const { value } = await request
    assert.equal(value.clientId, clientId)
    assert.equal(
      featuresFromArgv(state.windows[0].options.webPreferences.additionalArguments).has('provider-spotify'),
      true,
    )
    const page = { kind: 'albums', offset: 0 }
    assert.deepEqual(await state.handlers.get('provider-spotify:library')(state.event(), page), {
      value: { collections: [], next: undefined },
    })
    assert.equal(value.connected, false)
  } finally {
    await dispose()
  }
})

test('removing a provider keeps it out of replacement windows until restart', async (t) => {
  const { state, dispose } = await mainHarness({
    previousServer: true,
    spotifyClientId: 'a'.repeat(SPOTIFY_CLIENT_ID_LENGTH),
  })
  t.after(dispose)
  state.spotifyConfig.resolve()
  state.finishMigration()
  await until(() => state.windows[0].url === 'app://music/', 'Library document did not load')
  const original = state.windows[0]
  original.getNormalBounds = () => ({})
  original.isMaximized = () => false
  original.destroy = () => original.emit('closed')
  const enabled = (win) => featuresFromArgv(win.options.webPreferences.additionalArguments).has('provider-spotify')
  assert.equal(enabled(original), true)
  state.confirmPlugin = (options) => {
    assert.equal(options.checkboxChecked, false)
    return { response: 1, checkboxChecked: true }
  }
  const removed = await state.invoke('plugin', 'remove', 'spotify')
  assert.equal(removed.value?.clearCache, true, removed.error)
  assert.deepEqual(removed.value.plugins, [])
  const frame = await state.invoke('set-frame', false)
  assert.equal(frame.error, undefined)
  assert.equal(state.windows.length, 2)
  assert.equal(enabled(state.windows.at(-1)), false)
})

test('Spotify stays out of a profile that has not turned it on', async () => {
  for (const [features, enabled] of [
    [undefined, false],
    [{ spotify: false }, false],
    [{ spotify: true }, false],
  ]) {
    const { state, dispose } = await mainHarness({ features })
    try {
      state.finishMigration()
      await until(() => state.windows[0]?.url === 'app://music/', 'Library document did not load')
      assert.equal(state.handlers.has('provider-spotify:status'), enabled, JSON.stringify(features))
      assert.equal(
        featuresFromArgv(state.windows[0].options.webPreferences.additionalArguments).has('provider-spotify'),
        enabled,
      )
    } finally {
      await dispose()
    }
  }
})

test('frontend contains malformed paths and file errors without stopping the desktop service', async () => {
  const { state, dispose } = await mainHarness()
  try {
    state.finishMigration()
    const { value: status } = await state.invoke('start', { source: 'empty' })
    const base = `http://127.0.0.1:${status.share.webPort}`
    const sibling = path.join(state.directory, 'dist-private')
    await mkdir(sibling)
    await writeFile(path.join(sibling, 'secret.txt'), 'must not be served')
    for (const url of ['/%', '/%E0%A4%A', '/%00', '/%5c..%5csecret']) {
      const response = await fetch(base + url)
      assert.equal(response.status, HTTP_BAD_REQUEST, url)
      await response.text()
    }
    const traversal = await fetch(`${base}/%2e%2e%2fdist-private%2fsecret.txt`)
    assert.equal(traversal.status, HTTP_NOT_FOUND)
    assert.doesNotMatch(await traversal.text(), /must not be served/)
    for (const url of ['/', '/library/album']) {
      const response = await fetch(base + url)
      assert.equal(response.status, HTTP_OK)
      assert.match(await response.text(), /<title>Fixture<\/title>/)
    }
    const index = path.join(state.directory, 'dist/index.html')
    await rm(index)
    const missing = await fetch(base)
    assert.equal(missing.status, HTTP_SERVER_ERROR)
    await missing.text()
    await writeFile(index, 'recovered frontend')
    const recovered = await fetch(base)
    assert.equal(recovered.status, HTTP_OK)
    assert.equal(await recovered.text(), 'recovered frontend')
    assert.equal((await state.invoke('status')).value.phase, 'ready')
    assert.equal(state.stopped, undefined)
    assert.equal(state.children[0].exitCode, null)
    assert.equal(
      state.children[0].options.env.ND_ADDRESS,
      '0.0.0.0',
      'the phone can reach the shared library on the home network',
    )
    const { env } = state.children[0].options
    assert.equal(env.ND_ENABLEARTWORKPRECACHE, 'false')
    assert.equal(env.ND_ENABLEEXTERNALSERVICES, 'false', 'the bundled server never calls out')
    for (const key of [
      'ND_LASTFM_ENABLED',
      'ND_DEEZER_ENABLED',
      'ND_LISTENBRAINZ_ENABLED',
      'ND_PLUGINS_ENABLED',
      'ND_ENABLEINSIGHTSCOLLECTOR',
    ])
      assert.equal(env[key], 'false', key)
    assert.doesNotMatch(`${env.ND_COVERARTPRIORITY} ${env.ND_ARTISTARTPRIORITY}`, /external/, 'no external art sources')
  } finally {
    await dispose()
  }
})

for (const migrationError of [undefined, new Error('fixture import unavailable')]) {
  test(`main shows a window before ${migrationError ? 'failed' : 'successful'} storage import and remains usable`, async () => {
    const { state, dispose } = await mainHarness({ migrationError })
    try {
      assert.deepEqual(state.trace.at(-1), ['migrate', true], 'a visible window exists while import is pending')
      assert.equal(state.windows[0].url, 'app://music/__music_starting')
      assert.equal(state.appName, 'Kept')
      state.finishMigration()
      await until(() => state.windows[0].url === 'app://music/', 'Library document did not load after migration')
      const { value: status } = await state.invoke('status')
      assert.equal(status.phase, 'setup')
      assert.equal(Boolean(status.warning), Boolean(migrationError))
      assert.equal(state.fatal, undefined)
      assert.equal(state.stopped, undefined)
      const { value } = await state.invoke('start', { source: 'empty' })
      assert.equal(value.phase, 'ready', 'an import error must not prevent local library startup')
    } finally {
      await dispose()
    }
  })
}

test('main retry after a server exit closes the prior HTTP server and database before reusing saved ports', async () => {
  const { state, dispose } = await mainHarness()
  try {
    const data = path.join(state.profile.directory, 'navidrome')
    const oldCredentials = { username: 'admin', password: 'fixture-admin', sharePassword: 'fixture-library' }
    await mkdir(data, { recursive: true })
    await writeFile(path.join(data, 'credentials.json'), JSON.stringify(oldCredentials))
    state.finishMigration()
    const { value: initial } = await state.invoke('start', { source: 'empty' })
    assert.equal(initial.phase, 'ready')
    assert.equal(initial.share.password, oldCredentials.sharePassword)
    assert.ok(initial.share.controlSecret)
    assert.notEqual(initial.share.controlSecret, oldCredentials.sharePassword)
    assert.notEqual(initial.share.controlSecret, oldCredentials.password)
    assert.equal((await fetch(`http://127.0.0.1:${initial.share.webPort}`)).status, 200)
    const child = state.children[0]
    child.exitCode = 1
    child.emit('exit', 1, null)
    assert.equal((await state.invoke('status')).value.phase, 'error')
    const { value: retry } = await state.invoke('start')
    assert.equal(retry.phase, 'ready')
    assert.equal(retry.share.webPort, initial.share.webPort, 'old frontend server must not force a new share port')
    assert.equal(retry.share.port, initial.share.port)
    assert.equal(retry.share.controlSecret, initial.share.controlSecret)
    assert.equal(state.databases[0].closed, true)
    assert.equal(state.databases[1].closed, undefined)
    const history = state.handlers.get('music-history:list')
    assert.deepEqual(
      await history(state.event(), { scope: 'desktop:admin' }),
      { databaseId: 1 },
      'history IPC belongs to the replacement worker',
    )
    const write = state.handlers.get('music-history:write')
    // The mocked worker accepts contents here; contracts/store tests establish
    // full rejection there. Main must only validate this request's envelope.
    assert.deepEqual(
      await write(state.event(), { scope: 'desktop:admin', contexts: [{}], entries: [{}] }),
      { databaseId: 1 },
      'snapshot validation belongs to the worker, not the UI thread',
    )
    assert.equal((await fetch(`http://127.0.0.1:${retry.share.webPort}`)).status, 200)
  } finally {
    await dispose()
  }
})

test('main cleans up a partially completed start and trusted IPC rejects subframes', async () => {
  const { state, dispose } = await mainHarness()
  try {
    state.finishMigration()
    state.saveError = new Error('fixture profile write failure')
    const failed = await state.invoke('start', { source: 'empty' })
    assert.match(failed.error, /profile write failure/)
    assert.equal(state.databases[0].closed, true)
    assert.equal(state.children[0].exitCode, 0)
    const saved = (await state.invoke('status')).value.share
    await assert.rejects(fetch(`http://127.0.0.1:${saved.webPort}`), /fetch failed/)
    const { value: ready } = await state.invoke('start')
    assert.equal(ready.phase, 'ready')
    assert.equal(ready.share.webPort, saved.webPort)
    const status = state.handlers.get('desktop:status')
    assert.equal((await status(state.event('app://music/?view=queue#history'))).value.phase, 'ready')
    await assert.rejects(status(state.event('https://music/')), /only in Kept/)
    const subframe = state.event()
    subframe.senderFrame = { url: 'app://music/' }
    await assert.rejects(status(subframe), /only in Kept/)
  } finally {
    await dispose()
  }
})

test('a launch that cannot pick a profile keeps Electron out of the default Kept folder', async () => {
  const { state, dispose } = await mainHarness({ launchFailure: 'Kept could not finish moving its data' })
  try {
    assert.equal(state.fatal, 'Kept could not finish moving its data')
    assert.ok(
      state.paths.userData?.startsWith(path.join(os.tmpdir(), 'kept-launch-')),
      'Electron stores this launch in a throwaway folder',
    )
    assert.equal(state.paths.sessionData, state.paths.userData)
  } finally {
    await dispose()
    if (state.paths.userData) await rm(state.paths.userData, { recursive: true, force: true })
  }
})

test('the catalog opens with the profile, answers only trusted and valid requests, and closes on quit', async () => {
  const { state, dispose } = await mainHarness()
  const call = (operation, event, ...args) => state.handlers.get(`catalog:${operation}`)(event, ...args)
  try {
    const [catalog] = state.catalogs
    assert.equal(catalog.file, path.join(state.profile.directory, 'library.sqlite'))
    assert.deepEqual(state.trace.at(-1), ['migrate', true], 'the catalog is reachable before the storage import ends')
    assert.deepEqual(await call('consent', state.event()), {
      value: { 'online-lookups': 'not-asked', acoustid: 'not-asked' },
    })
    assert.deepEqual(await call('albums', state.event()), { value: { albums: {} } })
    await assert.rejects(call('consent', state.event('https://example.com/')), /only in Kept/)
    assert.deepEqual(await call('set-trait', state.event(), { providerAlbumId: 'album', trait: 'tempo', value: 1 }), {
      error: 'Invalid catalog request',
    })
    assert.deepEqual(await call('set-consent', state.event(), { consent: 'online-lookups', value: 'granted' }), {
      value: {},
    })
    const [method, request] = catalog.calls.at(-1)
    assert.deepEqual(
      [method, request.consent, request.value, Number.isSafeInteger(request.decidedAt)],
      ['setConsent', 'online-lookups', 'granted', true],
    )
    assert.equal(state.interruptedAfter, undefined)
    assert.deepEqual(await call('set-consent', state.event(), { consent: 'online-lookups', value: 'denied' }), {
      value: {},
    })
    assert.equal(state.interruptedAfter[0], 'setConsent')
    assert.equal(state.interruptedAfter[1].value, 'denied')
    const writes = catalog.calls.length
    assert.deepEqual(await call('set-consent', state.event(), { consent: 'spotify', value: 'granted' }), {
      error: 'Invalid catalog request',
    })
    assert.equal(catalog.calls.length, writes, 'the window cannot grant Spotify consent')
    const notifications = []
    state.windows[0].webContents.send = (channel) => notifications.push(channel)
    state.publishRepair()
    state.publishRepair()
    await until(() => notifications.includes('catalog:changed'), 'repairs refresh the window')
    assert.deepEqual(
      notifications.filter((channel) => channel === 'catalog:changed'),
      ['catalog:changed'],
    )
    assert.equal(state.handlers.has('catalog:ingestScan'), false)
    assert.equal(catalog.closed, undefined)
  } finally {
    await dispose()
  }
  assert.equal(state.catalogs[0].closed, true)
})

test('a paused analysis stays paused on the next launch, and only the window may change it', async () => {
  const { state, dispose } = await mainHarness({ analysisSettings: { paused: true } })
  const call = (operation, event, request) => state.handlers.get(`analysis:${operation}`)(event, request)
  const settings = path.join(state.profile.directory, 'analysis.json')
  try {
    await until(() => state.pauses.length === 1, 'the saved choice is applied at launch')
    assert.deepEqual(state.pauses, [true])
    assert.deepEqual(await call('pause', state.event(), false), { value: { mode: 'idle', classes: {} } })
    assert.deepEqual(JSON.parse(readFileSync(settings, 'utf8')), { paused: false })
    assert.deepEqual(await call('pause', state.event(), 'yes'), { error: 'Pause takes true or false.' })
    await assert.rejects(call('pause', state.event('https://example.com/'), true), /only in Kept/)
    assert.deepEqual(state.pauses, [true, false], 'neither the bad value nor the stranger reached the worker')
    assert.deepEqual(await call('restart', state.event()), { value: { tracks: 0 } })
    assert.equal(state.restarts, 1)
  } finally {
    await dispose()
  }
})

test('invalid analysis preferences fall back to unpaused and can be replaced', async () => {
  for (const analysisSettings of [JSON.parse('null'), 'synthetic', false, 1, [], { paused: 'true' }]) {
    const { state, dispose } = await mainHarness({ analysisSettings })
    try {
      assert.equal(state.fatal, undefined)
      await until(() => state.pauses.length === 1, 'analysis starts with its default preference')
      assert.deepEqual(state.pauses, [false])
      assert.ok((await state.handlers.get('analysis:pause')(state.event(), true)).value)
      const settings = path.join(state.profile.directory, 'analysis.json')
      assert.deepEqual(JSON.parse(readFileSync(settings, 'utf8')), { paused: true })
    } finally {
      await dispose()
    }
  }
})

test('a failed pause save preserves the worker and saved choice and analysis IPC reports failures', async () => {
  const { state, dispose } = await mainHarness({ analysisSettings: { paused: true } })
  try {
    const settings = path.join(state.profile.directory, 'analysis.json')
    const event = state.event()
    const pause = state.handlers.get('analysis:pause')
    await until(() => state.pauses.length === 1, 'the saved choice is applied at launch')
    state.writeError = new Error('fixture pause write failure')
    assert.deepEqual(await pause(event, false), { error: 'fixture pause write failure' })
    assert.deepEqual(state.pauses, [true])
    assert.deepEqual(JSON.parse(readFileSync(settings, 'utf8')), { paused: true })
    state.writeError = undefined
    assert.ok((await pause(event, false)).value)
    assert.deepEqual(state.pauses, [true, false])
    assert.deepEqual(JSON.parse(readFileSync(settings, 'utf8')), { paused: false })

    state.restartError = new Error('fixture replacement sweep failed')
    assert.deepEqual(await state.handlers.get('analysis:restart')(event), { error: 'fixture replacement sweep failed' })
  } finally {
    await dispose()
  }
})

test('music folders are added and removed while the app keeps running', async () => {
  const base = realpathSync(await mkdtemp(path.join(os.tmpdir(), 'kept-main-folders-')))
  const [music, drive, unplugged] = ['Music', 'Drive', 'Unplugged'].map((name) => path.join(base, name))
  for (const folder of [music, drive]) {
    await mkdir(folder)
    await writeFile(path.join(folder, 'song.flac'), '')
  }
  const { state, dispose } = await mainHarness({ musicFolders: [music, unplugged] })
  try {
    state.finishMigration()
    const { value: ready, error } = await state.invoke('start')
    assert.equal(error, undefined, 'a drive that is not connected does not keep Kept from starting')
    assert.deepEqual(ready.folderStates, { [music]: 'connected', [unplugged]: 'disconnected' })
    const { env } = state.children[0].options
    const linked = async () =>
      (
        await Promise.all(
          (await readdir(env.ND_MUSICFOLDER)).map((name) => readlink(path.join(env.ND_MUSICFOLDER, name))),
        )
      ).sort()
    assert.deepEqual(await linked(), [music, unplugged])
    state.chosen = drive
    assert.equal((await state.invoke('change-folder', 'add')).error, undefined)
    assert.deepEqual(await linked(), [drive, music, unplugged].sort())
    // The folder being played from is out of the library at once, but its files stay reachable until the song changes.
    const play = (songId) => {
      for (const listener of state.listeners.get('jobs:playback')) listener(state.event(), { kind: 'track', songId })
    }
    state.songSources = { playing: [folderSourceId(drive)], other: [folderSourceId(music)] }
    play('playing')
    assert.equal((await state.invoke('change-folder', 'remove', drive)).error, undefined)
    assert.deepEqual((await state.invoke('status')).value.musicFolders, [music, unplugged])
    assert.deepEqual(await linked(), [drive, music, unplugged].sort())
    // Another folder that changes meanwhile does not cut the stream either.
    const second = path.join(base, 'Second')
    await mkdir(second)
    state.chosen = second
    assert.equal((await state.invoke('change-folder', 'add')).error, undefined)
    assert.deepEqual(await linked(), [drive, music, second, unplugged].sort())
    play('other')
    for (const end = Date.now() + LINK_DEADLINE_MS; (await readdir(env.ND_MUSICFOLDER)).length > 3;) {
      assert.ok(Date.now() < end, 'the link was never removed')
      await new Promise(setImmediate)
    }
    assert.equal(state.children.length, 1, 'the music server kept running')
    assert.equal(state.children[0].exitCode, null)
    assert.equal(state.windows.length, 1)
  } finally {
    await dispose()
    await rm(base, { recursive: true, force: true })
  }
})

test('fresh and obsolete icon choices use Kept Stamp while explicit Original stays vinyl', async () => {
  for (const appIcon of [undefined, 'retired', 'default']) {
    const { state, dispose } = await mainHarness({ appIcon })
    try {
      const original = appIcon === 'default'
      assert.equal((await state.invoke('status')).value.appIcon, original ? 'default' : 'stamp')
      assert.equal(path.basename(state.icon), original ? 'icon-512.png' : 'stamp.png')
    } finally {
      await dispose()
    }
  }
})

test('switching icons preserves the window and rolls back a failed profile save', async (t) => {
  const { state, dispose } = await mainHarness()
  t.after(dispose)
  state.finishMigration()
  const win = state.windows[0]
  assert.equal((await state.invoke('set-icon', 'stamp')).error, undefined)
  assert.equal(path.basename(state.icon), 'stamp.png')
  assert.equal(state.config.appIcon, 'stamp')
  state.saveError = new Error('disk full')
  assert.equal((await state.invoke('set-icon', 'first-pressing')).error, 'disk full')
  assert.equal(path.basename(state.icon), 'stamp.png')
  assert.equal((await state.invoke('status')).value.appIcon, 'stamp')
  state.missingIcon = true
  assert.match((await state.invoke('set-icon', 'red-sleeve')).error, /could not be loaded/)
  state.missingIcon = false
  await state.invoke('set-icon', 'default')
  assert.equal(path.basename(state.icon), 'icon-512.png')
  assert.deepEqual(state.windows, [win])
})

test('hot reload restores and switches icons from the same public artwork as Vite', async (t) => {
  const { state, dispose } = await mainHarness({ appIcon: 'stamp', devServer: 'http://localhost:5183' })
  t.after(dispose)
  const icons = path.resolve(realpathSync(state.directory), '..', 'frontend', 'public', 'app-icons')
  assert.equal(state.icon, path.join(icons, 'stamp.png'))
  await state.invoke('set-icon', 'geode')
  assert.equal(state.icon, path.join(icons, 'geode.png'))
})

test('unavailable startup artwork falls back without erasing the saved preference', async (t) => {
  const { state, dispose } = await mainHarness({ appIcon: 'geode', missingIcon: true })
  t.after(dispose)
  assert.equal((await state.invoke('status')).value.appIcon, 'stamp')
  assert.equal(state.config.appIcon, 'geode')
  state.missingIcon = false
  await state.invoke('set-icon', 'geode')
  assert.equal((await state.invoke('status')).value.appIcon, 'geode')
})

test('Linux icon changes and rollback include the replacement window loading behind the current one', async (t) => {
  const { state, dispose } = await mainHarness({ platform: 'linux' })
  t.after(dispose)
  const [current] = state.windows
  const replacement = new current.constructor(current.options)
  await state.invoke('set-icon', 'stamp')
  assert.equal(path.basename(replacement.icon), 'stamp.png')
  state.saveError = new Error('disk full')
  assert.equal((await state.invoke('set-icon', 'geode')).error, 'disk full')
  assert.equal(replacement.icon, current.icon)
  assert.equal(path.basename(replacement.icon), 'stamp.png')
})

test('Mac Dock replacements center the artwork with transparent margins on launch, change and Original selection', async (t) => {
  const { state, dispose } = await mainHarness({ platform: 'darwin' })
  t.after(dispose)
  const SOURCE_SIZE = 512
  const BYTES_PER_PIXEL = 4
  const TRANSPARENT = 0
  const OPAQUE = 255
  const checkMargins = (inset) => {
    const { width, height, pixels } = state.dockBitmap
    assert.equal(width, SOURCE_SIZE + 2 * inset)
    assert.equal(height, width)
    const first = (width + 1) * inset * BYTES_PER_PIXEL
    assert.equal(pixels.indexOf(OPAQUE), first)
    assert.equal(pixels.lastIndexOf(OPAQUE), pixels.length - first - 1)
    assert.equal(pixels[first + SOURCE_SIZE * BYTES_PER_PIXEL], TRANSPARENT)
    assert.equal(pixels[first + width * BYTES_PER_PIXEL], OPAQUE)
  }
  const STAMP_INSET = 53
  const TILE_INSET = 63
  const GEODE_INSET = 45
  checkMargins(STAMP_INSET)
  for (const id of ['sapphire', 'triple-track', 'geode', 'default']) {
    state.dockBitmap = undefined
    assert.equal((await state.invoke('set-icon', id)).error, undefined)
    checkMargins(id === 'geode' ? GEODE_INSET : TILE_INSET)
  }
})

test('Rust starts only the native server with connected folders and protects the saved profile on failure', async (t) => {
  const root = realpathSync(await mkdtemp(path.join(os.tmpdir(), 'kept-switch-')))
  const folders = [root, path.join(root, 'missing')]
  const { state, dispose } = await mainHarness({ platform: 'darwin', engine: 'rust', musicFolders: folders })
  let attempted = false
  state.scanNative = async () => {
    attempted = true
    throw new Error('Drive changed during scan')
  }
  t.after(async () => {
    await dispose()
    await rm(root, { recursive: true, force: true })
  })
  const file = path.join(root, 'tone.flac')
  await writeFile(file, 'synthetic')
  state.snapshot = {
    albums: [
      {
        id: 'album:one',
        links: [],
        tracks: [{ id: 'occurrence', assetId: 'asset:one', availability: 'available', title: 'Corrected' }],
      },
    ],
    locations: [
      {
        source_id: folderSourceId(root),
        path: 'tone.flac',
        asset_id: 'asset:one',
        file_version: (await audioFileVersion(file)).fileVersion,
      },
    ],
  }
  state.finishMigration()
  const { value, error } = await state.invoke('start')
  assert.equal(error, undefined)
  assert.equal(value.engine, 'rust')
  assert.equal(value.capabilities.lanShare, true)
  assert.equal(value.share.port, value.share.webPort)
  assert.notEqual(value.share.password, value.password)
  assert.notEqual(value.share.password, value.share.controlSecret)
  assert.equal(state.children.length, 1)
  const [child] = state.children
  assert.equal(path.basename(child.file), 'kept-engine')
  assert.equal(child.options.env.KEPT_AUDIO, 'native')
  assert.equal(value.capabilities.sharedCatalog, true)
  assert.equal(child.snapshot.files[0].asset, 'asset:one')
  await until(
    () => attempted && state.analysed,
    'old catalog requests title evidence and resumes work after a failed scan',
  )
  assert.equal(state.catalogOnly, false)
  const ids = ['asset:one', 'asset:one']
  const request = { action: 'create', name: 'Local test', ids }
  const created = await state.invoke('local-playlists', request)
  assert.equal(created.error, undefined)
  assert.deepEqual(child.snapshot.playlists[0].ids, ids)
  const fileName = path.join(state.profile.directory, 'rust', 'local-playlists.json')
  assert.deepEqual(JSON.parse(readFileSync(fileName, 'utf8')), child.snapshot.playlists)
  state.writeError = new Error('Storage unavailable')
  assert.match((await state.invoke('local-playlists', request)).error, /Storage unavailable/)
  state.writeError = undefined
  assert.deepEqual((await state.invoke('local-playlists')).value.lists, created.value.lists)
  assert.equal(child.snapshot.albums[0].tracks[0].title, 'Corrected')
  assert.equal(state.handlers.has('catalog:edit-songs'), true)
  assert.equal(state.handlers.has('catalog:catalog-albums'), true)
  assert.deepEqual(JSON.parse(child.options.env.KEPT_DESKTOP_FOLDERS), [root])
  assert.equal(child.options.env.ND_DATAFOLDER, path.join(state.profile.directory, 'rust'))
  assert.equal(state.databases.length, 1)
  assert.deepEqual(state.config.musicFolders, folders)
  state.saveError = new Error('Cannot save')
  assert.match((await state.invoke('switch-engine', 'navidrome')).error, /Cannot save/)
  assert.equal(state.config.engine, 'rust')
  child.emit('exit', 1)
  assert.equal((await state.invoke('status')).value.phase, 'error')
  assert.equal((await state.invoke('status')).value.engine, 'rust')
})

test('the native snapshot rejects changed recordings, outside paths and stale copies without disturbing album order', async (t) => {
  const root = realpathSync(await mkdtemp(path.join(os.tmpdir(), 'kept-shared-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = path.join(root, 'tone.wav')
  await writeFile(file, 'synthetic')
  const { fileVersion } = await audioFileVersion(file)
  const source_id = folderSourceId(root)
  const locations = [
    { source_id, path: 'tone.wav', file_version: fileVersion, asset_id: 'a' },
    { source_id, path: '../outside', asset_id: 'b' },
  ]
  const albums = [
    { id: 'one', links: [], tracks: ['b', 'a'].map((assetId) => ({ assetId, availability: 'available' })) },
  ]
  const snapshot = await playbackSnapshot({ albums, locations }, [root])
  assert.deepEqual(
    snapshot.files.map((x) => x.asset),
    ['a'],
  )
  assert.deepEqual(
    snapshot.albums[0].tracks.map((x) => x.assetId),
    ['b', 'a'],
  )
  const payload = await hashAudioPayload(file, await audioFileVersion(file))
  const asset_id = 'asset:' + payload.contentHash + ':' + payload.size
  const updates = []
  const cache = { storeFileHashes: (change) => updates.push(change) }
  const changed = { albums, locations: [{ ...locations[0], asset_id, file_version: 'old' }] }
  let deferred = false
  const startup = await playbackSnapshot(changed, [root], cache, {
    defer: () => {
      deferred = true
    },
  })
  assert.ok(deferred)
  assert.deepEqual(startup.files, [])
  assert.deepEqual(updates, [])
  await playbackSnapshot(changed, [root], cache)
  assert.equal(updates[0].entries[0].fileVersion, fileVersion)
  assert.equal(updates[0].prune, false)
  changed.locations[0].file_version = fileVersion
  await playbackSnapshot(changed, [root], cache)
  assert.equal(updates.length, 1)
  await writeFile(file, 'different audio')
  assert.deepEqual((await playbackSnapshot({ albums, locations }, [root])).files, [])
})

test('shared artwork retains uploaded covers, deduplicates server IDs and rejects missing images', async () => {
  const saved = 'kept:' + 'a'.repeat(64)
  const albums = [
    { links: [], cover: saved },
    { links: [], artless: true },
    ...Array(2).fill({ links: [{ sourceId: 'navidrome', externalId: 'one' }] }),
  ]
  const covers = { respond: async () => new Response(), save: async () => saved }
  const connection = { username: 'test', password: 'test', url: 'http://127.0.0.1' }
  let calls = 0
  const artwork = await collectArtwork(albums, covers, connection, async () => {
    calls++
    return new Response(new Uint8Array([1]), { headers: { 'content-type': 'image/jpeg' } })
  })
  assert.deepEqual(artwork, { 'al-one': saved })
  assert.equal(calls, 1)
  await assert.rejects(
    collectArtwork(albums, covers, connection, async () => new Response('missing', { status: HTTP_NOT_FOUND })),
    /preserve/,
  )
})

test('playlist imports preserve duplicates and the last complete copy across refreshes', async () => {
  const store = {
    legacyAssets: async () => [
      ['a', 'one'],
      ['b', 'two'],
    ],
  }
  const connection = { username: 'test', password: 'test', url: 'http://127.0.0.1' }
  let entry = [{ id: 'a' }, { id: 'b' }, { id: 'a' }]
  const read = async (url) =>
    Response.json({
      'subsonic-response': {
        status: 'ok',
        playlists: { playlist: [{ id: 'mix' }] },
        playlist: { name: 'Mix', songCount: entry.length, entry },
      },
    })
  const { lists: original, incomplete } = await collectPlaylists(store, connection, [], read)
  assert.equal(incomplete, false)
  assert.deepEqual(
    original.map((list) => list.ids),
    [['one', 'two', 'one']],
  )
  assert.deepEqual(await collectPlaylists(store, connection, original, read), { lists: original, incomplete: false })
  entry = [{ id: 'unknown' }]
  assert.deepEqual(await collectPlaylists(store, connection, original, read), { lists: original, incomplete: true })
})

test('Rust with Spotify starts one shared player and keeps its phone backend private', async (t) => {
  const { state, dispose } = await mainHarness({
    platform: 'darwin',
    engine: 'rust',
    setupComplete: true,
    spotifyClientId: 'a'.repeat(SPOTIFY_CLIENT_ID_LENGTH),
  })
  t.after(dispose)
  state.finishMigration()
  state.snapshot = { albums: [], locations: [] }
  state.spotifyConfig.resolve()
  const { value, error } = await state.invoke('start')
  assert.equal(error, undefined)
  assert.equal(value.engine, 'rust')
  assert.equal(value.capabilities.nativeAudio, true)
  assert.equal(value.capabilities.mixedQueue, true)
  assert.equal(state.children.length, 1)
  const [child] = state.children
  assert.equal(path.basename(child.file), 'kept-engine')
  assert.equal(child.options.env.KEPT_AUDIO, 'mixed')
  assert.equal(child.options.env.KEPT_LOOPBACK_ONLY, '1')
  assert.notEqual(Number(child.options.env.KEPT_WEB_PORT), value.share.webPort)
  const page = await state.handlers.get('provider-spotify:library')(state.event(), { kind: 'albums', offset: 0 })
  assert.deepEqual(page.value.collections, [])
  const response = await fetch(`http://127.0.0.1:${value.share.webPort}/player`, { method: 'POST' })
  assert.equal(response.status, HTTP_BAD_REQUEST)
})

for (const platform of ['darwin', 'linux']) {
  for (const compatibility of [false, true]) {
    test(`${platform} starts native first with compatibility=${compatibility}`, async (t) => {
      const { state, dispose } = await mainHarness({ platform, native: true, compatibility })
      t.after(dispose)
      state.finishMigration()
      state.snapshot = { albums: [], locations: [] }
      const { value, error } = await state.invoke('start', { source: 'empty' })
      assert.equal(error, undefined)
      assert.equal(value.engine, 'rust')
      assert.equal(value.canSwitchEngine, compatibility)
      assert.equal(state.children.length, 1)
      assert.equal(path.basename(state.children[0].file), 'kept-engine')
      if (!compatibility) assert.match((await state.invoke('switch-engine', 'navidrome')).error, /only one/)
    })
  }
}

test('local playlists preserve repeats and reject stale edits or missing tracks', () => {
  const assets = new Set(['a', 'b'])
  const ids = ['a', 'b', 'a']
  const first = changePlaylists([], { action: 'create', name: 'Test list', ids }, assets)
  const original = first[0]
  assert.deepEqual(original.ids, ids)
  const renamed = changePlaylists(first, { ...original, action: 'rename', name: 'Renamed' }, new Set())
  assert.equal(renamed[0].name, 'Renamed')
  assert.deepEqual(renamed[0].ids, ids)
  assert.throws(() => changePlaylists(renamed, { ...original, action: 'delete' }, assets), /changed/)
  const replace = { ...renamed[0], action: 'replace', ids: ['b'] }
  assert.throws(() => changePlaylists(renamed, replace, new Set()), /available local/)
  const updated = changePlaylists(renamed, replace, assets)
  assert.deepEqual(updated[0].ids, ['b'])
  assert.deepEqual(changePlaylists(updated, { ...updated[0], action: 'delete' }, assets), [])
})

test('cover recovery leaves custom, ambiguous and previously imported artwork alone', async () => {
  const album = {
    links: [{ sourceId: 'navidrome', externalId: 'first' }],
    tracks: [{ assetId: 'a' }, { assetId: 'b' }],
  }
  const pictures = new Map([
    ['a', 'one'],
    ['b', 'two'],
  ])
  assert.deepEqual(await recoverArtwork([album], pictures, {}), {})
  pictures.delete('b')
  const uploaded = 'kept:' + 'a'.repeat(64)
  assert.deepEqual(await recoverArtwork([{ ...album, cover: uploaded }], pictures, {}), {})
  assert.deepEqual(await recoverArtwork([{ ...album, cover: 'mf-track' }], pictures, {}), { 'mf-track': 'one' })
  const prior = { 'al-first': 'imported' }
  assert.deepEqual(await recoverArtwork([album], pictures, prior), prior)
})

test('native setup retains a pending import for an older library with no connected folders', async (t) => {
  const { state, dispose } = await mainHarness({ native: true, compatibility: false, previousServer: true })
  t.after(dispose)
  state.finishMigration()
  state.snapshot = { albums: [], locations: [] }
  const { value, error } = await state.invoke('start', { source: 'empty' })
  assert.equal(error, undefined)
  assert.equal(value.engine, 'rust')
  assert.equal(state.config.importPending, true)
})

test('native import publishes a playable batch, then checks titles after player acknowledgement and analyses last', async (t) => {
  const { state, dispose } = await mainHarness({ engine: 'rust' })
  const finish = Promise.withResolvers()
  const titles = Promise.withResolvers()
  state.titlePage = titles.promise
  t.after(async () => {
    titles.resolve({})
    finish.resolve()
    await dispose()
  })
  const folder = path.join(realpathSync(state.directory), 'collection')
  await mkdir(folder)
  const file = path.join(folder, 'tone.flac')
  await writeFile(file, 'synthetic')
  state.snapshot = { albums: [], locations: [] }
  state.scanNative = async ({ onBatch }) => {
    state.snapshot = {
      albums: [
        {
          id: 'album:one',
          links: [],
          tracks: [{ id: 'track', assetId: 'asset:one', availability: 'available', title: 'Fixture' }],
        },
      ],
      locations: [
        {
          source_id: folderSourceId(folder),
          path: 'tone.flac',
          asset_id: 'asset:one',
          file_version: (await audioFileVersion(file)).fileVersion,
        },
      ],
    }
    await onBatch()
    await finish.promise
    return 0
  }
  state.finishMigration()
  const { error } = await state.invoke('start', { source: 'folder', musicFolders: [folder] })
  assert.equal(error, undefined)
  const [child] = state.children
  await until(() => child.snapshot.files.length === 1, 'first batch reaches player')
  assert.equal(state.catalogOnly, true)
  assert.equal(state.analysed, undefined)
  const write = child.stdin.write
  let acknowledge
  child.stdin.write = (...args) => {
    acknowledge = () => write(...args)
  }
  finish.resolve()
  await until(() => acknowledge, 'final catalog reaches player')
  assert.equal((await state.invoke('status')).value.importSummary, undefined)
  assert.equal(state.catalogOnly, true)
  assert.equal(state.analysed, undefined)
  acknowledge()
  child.stdin.write = write
  await until(() => state.catalogs[0].calls.some(([method]) => method === 'titlePage'), 'title check starts')
  assert.equal(state.catalogOnly, false, 'manual metadata jobs can run during the title check')
  assert.equal(state.analysed, undefined)
  assert.equal(child.snapshot.files.length, 1)
  titles.resolve({ albums: [], cached: [], unresolved: [], excluded: [] })
  await until(() => state.analysed, 'analysis starts after the title check')
  assert.equal(state.catalogOnly, false)
  const summary = async () => (await state.invoke('status')).value.importSummary
  const result = await summary()
  assert.deepEqual(result, { id: result.id, songs: 1, albums: 1, skipped: 0, unavailable: 0, offline: 0 })
  await state.invoke('acknowledge-import', 'older')
  assert.deepEqual(await summary(), result)
  await state.invoke('acknowledge-import', result.id)
  assert.equal(await summary(), undefined)
  assert.equal(state.config.scannedTitleEvidence, true)
  state.scanNative = async () => 0
  assert.equal((await state.invoke('scan-native')).error, undefined)
  assert.equal(await summary(), undefined)
  state.scanNative = async () => 1
  assert.equal((await state.invoke('scan-native')).error, undefined)
  const updated = await summary()
  assert.equal(updated.skipped, 1)
  await state.invoke('acknowledge-import', updated.id)
  state.scanNative = async () => {
    throw new Error('Drive changed during scan')
  }
  state.analysed = false
  assert.match((await state.invoke('scan-native')).error, /Drive changed/)
  await until(() => state.analysed, 'failed rescan releases the catalog hold')
  assert.equal(state.catalogOnly, false)
  assert.equal(await summary(), undefined)
  const scan = Promise.withResolvers()
  const answer = Promise.withResolvers()
  let scanning = false
  let prompting = false
  state.scanNative = () => {
    scanning = true
    return scan.promise
  }
  state.confirmPlugin = () => {
    prompting = true
    return answer.promise
  }
  state.analysed = false
  const rescan = state.invoke('scan-native')
  await until(() => scanning, 'scan started')
  const switching = state.invoke('switch-profile', 'existing')
  await until(() => prompting, 'switch confirmation is open')
  assert.match((await state.invoke('switch-profile', 'existing')).error, /Wait/)
  scan.resolve(2)
  await rescan
  answer.resolve({ response: 0 })
  await switching
  assert.equal((await summary())?.skipped, 2)
  await until(() => state.analysed, 'cancelled switch preserves a completed scan')
  assert.equal(state.catalogOnly, false)
})

test('compatibility startup invalidates the native evidence marker', async (t) => {
  const { state, dispose } = await mainHarness()
  t.after(dispose)
  state.config.scannedTitleEvidence = true
  state.finishMigration()
  const { value } = await state.invoke('start', { source: 'empty' })
  assert.equal(value.engine, 'navidrome')
  assert.equal(state.config.scannedTitleEvidence, false)
})

test('Now Playing rejects stale windows, foreign frames and commands from the previous occurrence', () => {
  const events = []
  const messages = []
  const attach = nowPlaying((data, command) => events.push({ state: data && JSON.parse(data), command }))
  function open() {
    const frame = { url: 'app://music/' }
    const contents = Object.assign(new EventEmitter(), {
      mainFrame: frame,
      ipc: new EventEmitter(),
      isDestroyed: () => false,
      send: (...args) => messages.push(args),
    })
    attach(contents)
    return {
      contents,
      report: (item, senderFrame = frame) => contents.ipc.emit('desktop:now-playing', { senderFrame }, item),
    }
  }
  const a = open()
  const b = open()
  const song = { entry: 1, playing: true, title: 'Fixture', duration: 20, position: 999, password: 'discard' }
  a.report(song, { url: 'app://music/' })
  a.report({ ...song, playing: false })
  assert.equal(events.length, 0)
  const boundary = 511
  a.report({ ...song, title: 'a'.repeat(boundary) + '🎵' })
  assert.equal(events[0].state.title.isWellFormed(), true)
  assert.equal(events[0].state.position, song.duration)
  assert.equal('password' in events[0].state, false)
  b.report(song)
  a.report({ ...song, entry: 2 })
  a.contents.emit('destroyed')
  assert.equal(events.length, 2)
  const { command, state } = events.at(-1)
  command(events[0].state.owner, 'next', 0)
  command(state.owner, 'seek', 1)
  assert.deepEqual(messages, [['desktop:remote-command', 1, 'seek', 1]])
  b.report({ ...song, entry: 2, playing: false })
  assert.equal(events.at(-1).state.playing, false)
  assert.notEqual(events.at(-1).state.owner, state.owner)
  b.contents.emit('render-process-gone')
  assert.equal(events.at(-1).state, undefined)
  command(state.owner, 'previous', 0)
  assert.equal(messages.length, 1)
})

test('About opens only the download for the host package', async (t) => {
  const { state, dispose } = await mainHarness()
  t.after(dispose)
  state.finishMigration()
  await until(() => state.windows[0].url === 'app://music/', 'Library document did not load')
  assert.equal((await state.invoke('status')).value.build.updateTarget, 'mac')
  assert.ok((await state.invoke('open-release', '1.2.3', 'Kept-1.2.3.AppImage')).error)
  assert.equal(state.openedRelease, undefined)
  assert.equal((await state.invoke('open-release', '1.2.3', 'Kept-1.2.3-arm64.dmg')).error, undefined)
  assert.equal(state.openedRelease, 'https://github.com/snaha/kept/releases/download/v1.2.3/Kept-1.2.3-arm64.dmg')
})

test('Mac device suggestions use the system computer name and tolerate unavailable names', async (t) => {
  const { state, dispose } = await mainHarness({ platform: 'darwin' })
  t.after(dispose)
  assert.deepEqual(await state.invoke('mac-computer-name'), { value: 'Fixture Mac' })
  state.nameError = new Error('No computer name')
  assert.deepEqual(await state.invoke('mac-computer-name'), { value: undefined })
})
