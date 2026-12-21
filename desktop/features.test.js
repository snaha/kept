import { createHash } from 'node:crypto'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { installedAdapters, startAdapter } from './features.js'
import { featureArgument, featuresFromArgv } from './feature-argument.js'

test('absent and modified modules stay disabled', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'kept-features-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  assert.equal(installedAdapters(directory).size, 0)
  const root = path.join(directory, 'adapters', 'spotify')
  await mkdir(root, { recursive: true })
  await writeFile(path.join(root, 'enabled.sha256'), 'untrusted')
  await writeFile(path.join(root, 'adapter.mjs'), 'throw new Error()')
  assert.equal(installedAdapters(directory).size, 0)
})

test('a window learns exactly the features that are on', () => {
  const argv = ['electron', '--type=renderer', featureArgument({ spotify: true, other: false })]
  assert.deepEqual([...featuresFromArgv(argv)], ['spotify'])
  assert.deepEqual([...featuresFromArgv(['electron', featureArgument({ spotify: false })])], [])
  assert.deepEqual([...featuresFromArgv(['electron'])], [])
})

// The preload as it ships: bundled, with Electron replaced by a recorder of what it exposes to the window.
async function exposedBy(argv, ipc = new EventEmitter()) {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL('./preload.js', import.meta.url))],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    write: false,
  })
  const exposed = new Map()
  const electron = {
    contextBridge: { exposeInMainWorld: (name, bridge) => exposed.set(name, bridge) },
    ipcRenderer: Object.assign(ipc, { invoke: async () => ({}), send() {} }),
  }
  vm.runInNewContext(outputFiles[0].text, {
    require: () => electron,
    module: { exports: {} },
    exports: {},
    process: { argv },
    console,
  })
  return exposed
}

test('the visualizer receives the current window visibility on mount and stops listening on disposal', async () => {
  const ipc = new EventEmitter()
  const desktop = (await exposedBy(['electron'], ipc)).get('desktop')
  ipc.emit('desktop:visibility', {}, true)
  const seen = []
  const stop = desktop.onWindowVisibility((visible) => seen.push(visible))
  ipc.emit('desktop:visibility', {}, false)
  stop()
  ipc.emit('desktop:visibility', {}, true)
  assert.deepEqual(seen, [true, false])
})

test('the preload forwards the cover warming limit independently of provider bridges', async () => {
  for (const limitCoverWarming of [false, true]) {
    const bridges = await exposedBy(['electron', featureArgument({ limitCoverWarming })])
    assert.equal(bridges.get('desktop').limitCoverWarming, limitCoverWarming)
    assert.equal(bridges.has('musicProviders'), false)
  }
})

test('the preload gives the window a Spotify bridge only when the main process says Spotify is on', async () => {
  const off = await exposedBy(['electron', featureArgument({ spotify: false })])
  assert.equal(off.has('musicSpotify'), false)
  assert.equal(off.has('desktop'), true, 'the rest of the bridge is still there')
  assert.equal((await exposedBy(['electron'])).has('musicSpotify'), false)
  assert.deepEqual(
    Object.keys((await exposedBy(['electron', featureArgument({ 'provider-spotify': true })])).get('musicProviders')),
    ['spotify'],
  )
})

test('the preload exposes the plugin registry only for enabled provider channels', async () => {
  for (const enabled of [false, true]) {
    const bridges = await exposedBy(['electron', featureArgument({ 'provider-example': enabled })])
    assert.equal(bridges.has('musicProviders'), enabled)
    if (enabled) assert.deepEqual(Object.keys(bridges.get('musicProviders')), ['example'])
    assert.equal(bridges.has('musicSpotify'), false)
  }
})

test('two plugins own separate IDs and shutdown even when a sibling fails initialization', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'kept-providers-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  for (const id of ['one', 'two', 'broken', 'local']) {
    const folder = path.join(directory, 'adapters', id)
    await mkdir(folder, { recursive: true })
    const code = `
      export const manifest = { apiVersion: 2, id: '${id}', name: 'Test ${id}' }
      export const createAdapter = ({ onChange, signal }) => ({
        init() { if (manifest.id === 'broken') throw new Error('test failure') },
        status() { return { connected: true, secret: 'private' } },
        connect() {}, disconnect() {},
        library({offset}) { return { collections: [{ id: 'same', title: 'Album', source: 'local' }], next: offset ? offset : 1 } },
        command() {}, playback() {},
        dispose() { if (!signal.aborted) throw new Error('not aborted') },
      })`
    await writeFile(path.join(folder, 'adapter.mjs'), code)
    await writeFile(path.join(folder, 'enabled.sha256'), createHash('sha256').update(code).digest('hex'))
  }
  const modules = installedAdapters(directory)
  assert.equal(modules.has('local'), false)
  const broken = startAdapter('broken', modules.get('broken'), {})
  await assert.rejects(broken.ready, /test failure/)
  for (const id of ['one', 'two']) {
    const { operations, ready, dispose } = startAdapter(id, modules.get(id), {})
    const service = await ready
    const status = await operations.status(service)
    assert.equal(status.secret, undefined)
    assert.equal(status.info.name, 'Test ' + id)
    const { collections } = await operations.library(service, { kind: 'albums', offset: 0 })
    assert.equal(collections[0].id, `plugin:${id}:album:same`)
    assert.equal(await operations.command(service, { session: 'one', action: 'play', value: 'same' }), `plugin:${id}`)
    await assert.rejects(operations.library(service, { kind: 'albums', offset: 1 }), /offset/)
    const limited = {
      library() {
        throw Object.assign(new Error('limited'), { retryAfterMs: 1 })
      },
    }
    assert.deepEqual(await operations.library(limited, { kind: 'playlist', offset: 0 }), { retryAfterMs: 1 })
    await dispose()
    await dispose()
  }
})

test('capabilities restrict dispatch and multi-device playback needs an identity', async () => {
  const command = () => 'device'
  const service = {
    capabilities: { seek: false, albums: false, reportsEnd: true },
    devices: () => [],
    selectDevice() {},
    status: () => ({ connected: true }),
    connect() {},
    disconnect() {},
    command,
    library() {
      throw new Error('must not dispatch')
    },
    playback: () => ({ trackId: 'same', progress: 1, duration: 1, playing: false, ended: true }),
  }
  const host = startAdapter(
    'sample',
    async () => ({
      manifest: { apiVersion: 2, id: 'sample', name: 'Sample' },
      createAdapter: () => service,
    }),
    {},
  )
  try {
    const plugin = await host.ready
    const { operations } = host
    const { info } = await operations.status(plugin)
    assert.equal(info.playlists, true)
    assert.equal(info.albums, false)
    assert.equal(info.seek, false)
    await assert.rejects(operations.command(plugin, { action: 'seek', value: 1 }), /cannot seek/)
    await assert.rejects(operations.library(plugin, { kind: 'album', offset: 0 }), /Unsupported/)
    await operations.command(plugin, { action: 'play', value: 'same', session: 'one' })
    assert.equal(await operations.playback(plugin, { session: 'one', purpose: 'active' }), undefined)
    await assert.rejects(operations.playback(plugin, { session: 'one', purpose: 'invalid' }), /purpose/)
    const snapshot = plugin.playback()
    plugin.playback = () => ({ ...snapshot, deviceId: 'device' })
    assert.equal((await operations.playback(plugin, { session: 'one', purpose: 'active' })).ended, true)
    const delayed = Promise.withResolvers()
    plugin.playback = () => delayed.promise
    const stale = operations.playback(plugin, { session: 'one', purpose: 'active' })
    await operations.command(plugin, { action: 'play', value: 'same', session: 'two' })
    delayed.resolve({ ...snapshot, deviceId: 'device' })
    assert.equal(await stale, undefined)
    await operations.release(plugin, 'one')
    assert.equal((await operations.playback(plugin, { session: 'two', purpose: 'active' })).ended, true)
    await operations.release(plugin, 'two')
    await assert.rejects(operations.command(plugin, { action: 'pause', session: 'two' }), /session changed/)
  } finally {
    await host.dispose()
  }
})

test('disposal while initialization is pending cannot publish a ready or failed plugin', async () => {
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  let disposals = 0
  const load = async () => ({
    manifest: { apiVersion: 2, id: 'pending', name: 'Pending' },
    createAdapter: () => ({
      async init() {
        started.resolve()
        await release.promise
      },
      connect() {},
      disconnect() {},
      status() {},
      library() {},
      command() {},
      playback() {},
      dispose() {
        disposals++
      },
    }),
  })
  const host = startAdapter('pending', load, {})
  await started.promise
  await host.dispose()
  release.resolve()
  await assert.rejects(host.ready, { name: 'AbortError' })
  assert.equal(load.started, undefined)
  assert.equal(load.failed, undefined)
  assert.equal(disposals, 1)
})

test('plugin track artwork crosses the bridge only as HTTPS URLs', async () => {
  const cover = 'https://example.invalid/large'
  const thumb = 'https://example.invalid/small'
  const song = {
    id: 'song',
    title: 'Synthetic',
    albumId: 'record',
    track: 2,
    disc: 1,
    duration: 1,
    cover,
    coverVariants: [thumb, 'file:///private'],
  }
  const host = startAdapter(
    'sample',
    async () => ({
      manifest: { apiVersion: 2, id: 'sample', name: 'Sample' },
      createAdapter: () => ({
        status() {},
        connect() {},
        disconnect() {},
        command() {},
        playback() {},
        library: ({ kind }) =>
          kind === 'albums'
            ? { collections: [{ id: 'record', title: 'Record', genres: [' Genre ', 'Genre', ''], favorite: true }] }
            : { tracks: [song, { ...song, unavailableReason: 'market', track: -1, cover: 'file:///private' }] },
      }),
    }),
    {},
  )
  try {
    const { tracks } = await host.operations.library(await host.ready, { kind: 'playlist', id: 'list', offset: 0 })
    assert.equal(tracks[0].cover, cover)
    assert.deepEqual(tracks[0].coverVariants, [thumb])
    assert.equal(tracks[1].cover, undefined)
    assert.equal(tracks[0].albumId, 'record')
    assert.equal(tracks[0].track, 2)
    assert.equal(tracks[0].disc, 1)
    assert.equal(tracks[1].track, undefined)
    assert.equal(tracks[1].unavailableReason, 'market')
    assert.equal(tracks[0].unavailableReason, undefined)
    const { collections } = await host.operations.library(await host.ready, { kind: 'albums', offset: 0 })
    assert.deepEqual(collections[0].genres, ['Genre'])
    assert.equal(collections[0].favorite, true)
  } finally {
    await host.dispose()
  }
})

test('plugin cache policy and conditional library responses cross the bridge explicitly', async () => {
  const start = (cache) =>
    startAdapter(
      'sample',
      async () => ({
        manifest: { apiVersion: 2, id: 'sample', name: 'Sample' },
        createAdapter: () => ({
          capabilities: { cache, manualSearch: true },
          status: () => ({
            connected: true,
            usage: {
              search: 2,
              inventory: -1,
              stateReads: 2,
              sessionActiveReads: 1,
              sessionIdleReads: -1,
              commands: -1,
              unknown: 'ignored',
            },
          }),
          connect() {},
          disconnect() {},
          command() {},
          playback() {},
          library: ({ validator }) =>
            validator
              ? { unchanged: true }
              : { validator: 'token', collections: [{ id: 'list', revision: 'v1', title: 'List' }] },
        }),
      }),
      {},
    )
  const invalid = start({ collectionsMs: -1 })
  await assert.rejects(invalid.ready, /Invalid cache policy/)
  await invalid.dispose()
  const policy = { collectionsMs: 'persistent', tracksMs: 0, indexIntervalMs: 1 }
  const host = start(policy)
  try {
    const service = await host.ready
    const status = await host.operations.status(service)
    assert.deepEqual(status.info.cache, policy)
    assert.equal(status.info.manualSearch, true)
    assert.equal(status.usage.search, 2)
    assert.equal(status.usage.stateReads, 2)
    assert.equal(status.usage.sessionActiveReads, 1)
    assert.equal(status.usage.sessionIdleReads, 0)
    assert.equal(status.usage.commands, 0)
    const refreshes = []
    const picker = {
      devices: (refresh) => {
        refreshes.push(refresh)
        return []
      },
    }
    await host.operations.devices(picker)
    await host.operations.devices(picker, true)
    assert.deepEqual(refreshes, [false, true])
    assert.equal(status.usage.inventory, 0)
    assert.equal(status.usage.unknown, undefined)
    const request = { kind: 'playlists', offset: 0 }
    const page = await host.operations.library(service, request)
    assert.equal(page.collections[0].revision, 'v1')
    const bundled = await host.operations.library(
      {
        library: () => ({
          collections: [
            { id: 'list', revision: 'v1', title: 'List', tracks: [{ id: 'entry', title: 'Entry' }] },
            { id: 'session', title: 'Session', tracks: [{ id: 'saved', title: 'Saved' }] },
          ],
        }),
      },
      request,
    )
    assert.equal(bundled.collections[0].tracks, undefined)
    assert.equal(bundled.included[0].id, bundled.collections[0].id)
    assert.equal(bundled.included[0].songs[0].id, 'entry')
    assert.equal(bundled.collections[1].tracks, undefined)
    assert.equal(bundled.collections[1].revision, undefined)
    assert.equal(bundled.included[1].songs[0].id, 'saved')
    const limited = {
      library() {
        throw Object.assign(new Error('limited'), { retryAfterMs: 1, code: 'quota' })
      },
    }
    assert.deepEqual(await host.operations.library(limited, request), { retryAfterMs: 1, quota: true })
    assert.equal(page.validator, 'token')
    assert.deepEqual(await host.operations.library(service, { ...request, validator: page.validator }), {
      unchanged: true,
    })
    await assert.rejects(host.operations.library({ library: () => ({ unchanged: true }) }, request), /validator/)
  } finally {
    await host.dispose()
  }
})

test('the Spotify compatibility path also requires the plugin contract', async () => {
  const createAdapter = () => ({})
  const manifest = { id: 'spotify', name: 'Spotify', apiVersion: 2 }
  await assert.rejects(startAdapter('spotify', async () => ({ createAdapter }), {}).ready, /manifest/)
  await assert.rejects(startAdapter('spotify', async () => ({ manifest, createAdapter }), {}).ready, /Incomplete/)
})

test('settings are scoped to declared toggles and collection visibility survives IPC', async () => {
  const toggle = { type: 'toggle', key: 'hide', label: 'Hide restricted', value: true }
  const settings = [toggle]
  const service = {
    status: () => ({ connected: true, settings }),
    setSetting(key, value) {
      assert.equal(key, toggle.key)
      toggle.value = value
      return this.status()
    },
    library: () => ({ collections: [{ id: 'a', title: 'A', hiddenBy: toggle.key }] }),
    connect() {},
    disconnect() {},
    command() {},
    playback() {},
  }
  const host = startAdapter(
    'sample',
    async () => ({
      manifest: { apiVersion: 2, id: 'sample', name: 'Sample' },
      createAdapter(context) {
        assert.equal(context.supportsSettings, true)
        return service
      },
    }),
    {},
  )
  try {
    const plugin = await host.ready
    const api = host.operations
    const change = (key, value) => api['set-setting'](plugin, { key, value })
    await assert.rejects(change('other', true), /Unknown/)
    await assert.rejects(change('hide', 'false'), /invalid/)
    assert.equal((await change('hide', false)).settings[0].value, false)
    const page = await api.library(plugin, { kind: 'albums', offset: 0 })
    assert.equal(page.collections[0].hiddenBy, 'hide')
    settings.push(toggle)
    const invalid = await api.status(plugin)
    assert.match(invalid.error, /Invalid plugin setting/)
    assert.deepEqual(invalid.settings, [])
    await assert.rejects(change('hide', true), /Unknown/)
    service.disconnect = () => ({ connected: false, settings })
    assert.equal((await api.disconnect(plugin)).connected, false)
  } finally {
    await host.dispose()
  }
})

test('Rust exposes the same installed provider and plugin management bridges', async () => {
  const exposed = await exposedBy([featureArgument({ rustEngine: true, 'provider-spotify': true })])
  assert.equal(typeof exposed.get('musicHistory').write, 'function')
  assert.equal(typeof exposed.get('musicCatalog').setField, 'function')
  assert.equal(typeof exposed.get('musicJobs').reportPlayback, 'function')
  assert.deepEqual(Object.keys(exposed.get('musicProviders')), ['spotify'])
  assert.equal(exposed.get('desktop').rustEngine, true)
  assert.equal(typeof exposed.get('desktop').switchEngine, 'function')
  assert.equal(typeof exposed.get('desktop').plugin, 'function')
})
