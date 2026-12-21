import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { installedAdapters, startAdapter, validAdapterId } from '../desktop/features.js'
import '../frontend/tests/plugin-playback.test.ts'

const MAX_NAME = 64
const MAX_PAGES = 100
const MAX_BYTES = 1024 * 1024
const directory = path.resolve(process.argv[2] ?? 'plugins/tone-demo')
const read = async file => {
  const bytes = await readFile(path.join(directory, file))
  assert.ok(bytes.length <= MAX_BYTES, file + ' exceeds 1 MiB')
  return bytes
}

test('load the distribution and exercise a synthetic account through the desktop bridge', async t => {
  const manifest = JSON.parse(await read('kept-plugin.json'))
  const { id, name, apiVersion } = manifest
  assert.equal(apiVersion, 2)
  assert.ok(validAdapterId(id))
  assert.ok(typeof name === 'string' && name.trim() && name.length <= MAX_NAME && !/[\p{Cc}\p{Cf}]/u.test(name))
  const bytes = await read('adapter.mjs')
  const root = await mkdtemp(path.join(tmpdir(), 'kept-validation-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const folder = path.join(root, 'adapters', id)
  await mkdir(folder, { recursive: true })
  await writeFile(path.join(folder, 'adapter.mjs'), bytes)
  await writeFile(path.join(folder, 'enabled.sha256'), createHash('sha256').update(bytes).digest('hex'))
  const module = await installedAdapters(root).get(id)()
  assert.equal(typeof module.createAdapter, 'function')
  assert.deepEqual(module.manifest, manifest)
  const fixturePath = path.join(directory, 'validation.mjs')
  assert.ok(existsSync(fixturePath), 'Provide validation.mjs with an offline createFixture(context, module) factory')
  const { createFixture } = await import(pathToFileURL(fixturePath).href)
  const context = {
    directory: root, onChange() {},
    openExternal: async () => assert.fail('No external authorization in offline validation'),
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: text => Buffer.from(text),
      decryptString: data => Buffer.from(data).toString(),
    },
  }
  const host = startAdapter(id, async () => ({ manifest, createAdapter: ctx => createFixture(ctx, module) }), context)
  try {
    const service = await host.ready
    const api = host.operations
    assert.equal((await api.status(service)).connected, false)
    const { connected, info, settings, error } = await api.connect(service)
    assert.equal(error, '', error)
    assert.equal(connected, true)
    for (const { key, value } of settings) {
      for (const next of [!value, value]) {
        const result = await api['set-setting'](service, { key, value: next })
        for (const state of [result, await api.status(service)]) {
          assert.equal(state.settings.find(item => item.key === key)?.value, next, key)
        }
      }
    }
    if (info.search) {
      const result = await api.search(service, {query: 'a', offset: 0})
      assert.ok(Array.isArray(result.tracks))
    }
    if (info.devices) {
      const [device] = await api.devices(service)
      assert.ok(device, 'Supply a synthetic device')
      assert.equal((await api['select-device'](service, device.id)).deviceId, device.id)
    }
    async function pages(kind, collectionId) {
      const rows = []
      let offset = 0
      for (let page = 0; page < MAX_PAGES; page++) {
        const result = await api.library(service, { kind, id: collectionId, offset })
        rows.push(...(result.collections ?? result.tracks))
        if (result.next === undefined) return rows
        offset = result.next
      }
      assert.fail('Synthetic pagination did not terminate')
    }
    for (const kind of ['albums', 'playlists']) {
      if (!info[kind]) continue
      const collections = await pages(kind)
      assert.ok(collections.length, 'Supply a fixture for ' + kind)
      assert.equal(new Set(collections.map(item => item.id)).size, collections.length)
      const tracks = await pages(kind.slice(0, -1), collections[0].rawId)
      const [track] = tracks
      assert.ok(track?.duration > 2, 'Supply a synthetic song longer than two seconds')
      const command = (action, value) => api.command(service, { action, value, session: kind })
      const device = await command('play', track.id)
      async function check(playing) {
        const state = await api.playback(service, { session: kind, purpose: 'control' })
        assert.equal(state?.deviceId, device, 'Fixture must settle immediately on the commanded device')
        assert.equal(state.trackId, track.id)
        assert.equal(state.playing, playing)
        return state
      }
      await check(true)
      await command('pause')
      await check(false)
      if (info.seek) {
        await command('seek', 2)
        assert.equal((await check(false)).progress, 2)
      } else await assert.rejects(command('seek', 2), /cannot seek/)
      await command('resume', 2)
      await check(true)
      await command('pause')
      await api.release(service, kind)
      assert.equal(await api.playback(service, { session: kind, purpose: 'control' }), undefined)
      await assert.rejects(command('resume', 2), /session changed/)
    }
    assert.equal((await api.disconnect(service)).connected, false)
    assert.equal((await api.status(service)).connected, false)
  } finally {
    await host.dispose()
    await host.dispose()
  }
})
