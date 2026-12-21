import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { installedAdapters, startAdapter } from './features.js'
import { pluginManager, repository } from './plugin-manager.js'

const SHA_LENGTH = 40
const repo = 'example/synth'
const id = 'synth'
const approve = async () => true
const cancel = async () => false

async function fixture(t) {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'plugin-'))
  t.after(() => rm(profile, { recursive: true, force: true }))
  const source = { revision: 'a', id, offline: false }
  const request = async (endpoint) => {
    if (source.offline) throw new Error('Offline')
    const sha = source.revision.repeat(SHA_LENGTH)
    if (endpoint.endsWith('/commits/HEAD')) {
      await source.pending
      return { sha }
    }
    assert.ok(endpoint.endsWith('?ref=' + sha))
    const bytes = Buffer.from(
      endpoint.includes('/kept-plugin.json?')
        ? JSON.stringify({ apiVersion: 2, id: source.id, name: 'Synth' })
        : (source.code ?? `throw new Error("must never evaluate ${source.revision}")`),
    )
    return { type: 'file', encoding: 'base64', size: bytes.length, content: bytes.toString('base64') }
  }
  const launch = () => pluginManager(profile, installedAdapters(profile), request)
  const manage = launch()
  const file = (name) => path.join(profile, 'adapters', id, name)
  const apply = async () => manage('apply', (await manage('review', repo)).token, approve)
  return { source, profile, launch, manage, apply, file, request }
}

test('only an explicit confirmation installs the pinned module, even when HEAD moves', async (t) => {
  const { source, profile, manage, launch } = await fixture(t)
  const review = await manage('review', 'https://github.com/Example/Synth.git')
  assert.equal(review.mode, 'Install')
  assert.equal(
    await manage('code', review.token, undefined, (url) => url),
    `https://github.com/${repo}/blob/${review.sha}/adapter.mjs`,
  )
  assert.deepEqual((await manage('apply', review.token, cancel)).plugins, [])
  await assert.rejects(manage('apply', review.token, approve), /again/)
  const next = await manage('review', repo)
  source.revision = 'b'
  const result = await manage('apply', next.token, approve)
  assert.equal(result.restart, true)
  assert.equal(installedAdapters(profile).get(id).hash, review.hash)
  assert.equal((await launch()('list')).restart, false)
})

test('disabled plugins survive cancelled, failed and successful updates until explicitly enabled', async (t) => {
  const { source, profile, apply, launch } = await fixture(t)
  await apply()
  const manage = launch()
  assert.equal((await manage('update', id)).mode, 'Current')
  const disabled = await manage('disable', id)
  assert.equal(disabled.restart, true)
  source.revision = 'b'
  const review = await manage('update', id)
  assert.equal(review.mode, 'Update')
  assert.deepEqual(await manage('apply', review.token, cancel), disabled)
  source.offline = true
  await assert.rejects(manage('update', id), /Offline/)
  assert.deepEqual(await manage('list'), disabled)
  source.offline = false
  source.id = 'other'
  await assert.rejects(manage('update', id), /changed its plugin ID/)
  source.id = id
  await assert.rejects(manage('review', 'other/synth'), /already uses/)
  const updated = await manage('apply', (await manage('update', id)).token, approve)
  assert.equal(updated.plugins[0].enabled, false)
  assert.equal(updated.plugins[0].sha, review.sha)
  assert.equal(installedAdapters(profile).size, 0)
  assert.equal((await manage('enable', id)).restart, true)
  assert.equal(installedAdapters(profile).get(id).hash, review.hash)
  assert.equal((await manage('remove', id, cancel)).plugins.length, 1)
  assert.deepEqual((await manage('remove', id, approve)).plugins, [])
})

test('link requires identical trusted bytes and stale reviews cannot modify local changes', async (t) => {
  const { source, apply, launch, file } = await fixture(t)
  await apply()
  await rm(file('github.json'))
  const manage = launch()
  source.revision = 'b'
  await assert.rejects(manage('review', repo), /already uses/)
  source.revision = 'a'
  const link = await manage('review', repo)
  assert.equal(link.mode, 'Link')
  assert.equal((await manage('apply', link.token, approve)).restart, false)
  source.revision = 'b'
  const update = await manage('update', id)
  await writeFile(file('adapter.mjs'), 'changed')
  await assert.rejects(manage('apply', update.token, approve), /installation changed/)
  await assert.rejects(manage('enable', id), /files changed/)
  assert.equal(await readFile(file('adapter.mjs'), 'utf8'), 'changed')
  await symlink(file('adapter.mjs'), file('extra'))
  await assert.rejects(manage('remove', id, approve), /Unexpected files/)
})

test('rejects external hosts, invalid IDs and malformed revisions', async (t) => {
  for (const value of ['https://other.test/a/b', 'owner/..', 'owner/repo?ref=x', 'a/b/tree/main']) {
    assert.throws(() => repository(value))
  }
  const { manage, source } = await fixture(t)
  source.id = '../local'
  await assert.rejects(manage('review', repo), /manifest/)
  source.revision = 'z'
  await assert.rejects(manage('review', repo), /revision/)
})

test('Finder metadata allows disabling and never causes a permanent restart prompt', async (t) => {
  const { file, apply, launch, profile } = await fixture(t)
  await apply()
  await writeFile(file('.DS_Store'), 'finder')
  const manage = launch()
  assert.equal((await manage('list')).restart, false)
  await manage('disable', id)
  assert.equal(installedAdapters(profile).size, 0)
  await manage('enable', id)
  assert.equal(installedAdapters(profile).size, 1)
  await writeFile(file('notes'), 'keep')
  await assert.rejects(manage('remove', id, approve), /Unexpected files/)
  await manage('disable', id)
  assert.equal(await readFile(file('notes'), 'utf8'), 'keep')
})

test('a verified repair retains the marker preference and requires confirmation', async (t) => {
  const { manage, file, apply } = await fixture(t)
  await apply()
  for (const enabled of [true, false]) {
    if (!enabled) await manage('disable', id)
    await writeFile(file('adapter.mjs'), 'damaged')
    const review = await manage('update', id)
    assert.equal(review.mode, 'Update')
    assert.equal((await manage('apply', review.token, cancel)).plugins[0].verified, false)
    const repaired = (await apply()).plugins[0]
    assert.equal(repaired.verified, true)
    assert.equal(repaired.enabled, enabled)
  }
})

test('returning to Plugins lists installations while a GitHub check is pending', async (t) => {
  const { manage, apply, source } = await fixture(t)
  await apply()
  const wait = Promise.withResolvers()
  source.pending = wait.promise
  const check = manage('review', repo)
  const reopened = await manage('list')
  wait.reject(new Error('offline'))
  await assert.rejects(check, /offline/)
  assert.equal(reopened.plugins[0].id, id)
})

const workingCode = `
  export const manifest = { apiVersion: 2, id: 'synth', name: 'Synth' }
  export function createAdapter() {
    return { status() {}, connect() {}, disconnect() {}, library() {}, command() {}, playback() {} }
  }`

for (const [reason, code] of [
  ['syntax', 'export const'],
  ['contract', 'export const manifest = {}'],
  ['initialization', workingCode.replace('status() {}', 'init() { throw Error("offline") }, status() {}')],
]) {
  test('restore a working revision after failure during ' + reason, async (t) => {
    const { apply, source, profile, file, request } = await fixture(t)
    source.code = workingCode
    const first = (await apply()).plugins[0]
    const boot = async (ok) => {
      const loaded = installedAdapters(profile)
      const adapter = startAdapter(id, loaded.get(id), {})
      if (ok) await adapter.ready
      else await assert.rejects(adapter.ready)
      await adapter.dispose()
      return pluginManager(profile, loaded, request)
    }
    const original = await boot(true)
    source.code = code
    source.revision = 'b'
    await original('apply', (await original('update', id)).token, approve)
    const broken = await boot(false)
    const [item] = (await broken('list')).plugins
    assert.equal(item.failed, true)
    assert.equal(item.previousSha, first.sha)
    assert.equal((await broken('restore', id, cancel)).plugins[0].sha, item.sha)
    const restored = await broken('restore', id, approve)
    assert.equal(restored.restart, true)
    assert.equal(restored.plugins[0].sha, first.sha)
    assert.equal(await readFile(file('adapter.mjs'), 'utf8'), workingCode)
    assert.equal((await (await boot(true))('list')).restart, false)
  })
}

test('consecutive untried updates keep the same trusted recovery revision', async (t) => {
  const { source, apply, manage, file } = await fixture(t)
  source.code = workingCode
  const first = (await apply()).plugins[0]
  for (const revision of ['b', 'c']) {
    source.revision = revision
    source.code = 'export const broken = "' + revision + '"'
    const updated = await apply()
    assert.equal(updated.plugins[0].previousSha, first.sha)
  }
  await manage('disable', id)
  const result = await manage('restore', id, approve)
  assert.equal(result.plugins[0].enabled, false)
  assert.equal(await readFile(file('adapter.mjs'), 'utf8'), workingCode)
})

test('reinstalling a removed running module still requires a restart', async (t) => {
  const { apply, launch } = await fixture(t)
  await apply()
  const manage = launch()
  assert.equal((await manage('remove', id, cancel)).restart, false)
  assert.equal((await manage('remove', id, approve)).restart, true)
  const review = await manage('review', repo)
  assert.equal((await manage('apply', review.token, approve)).restart, true)
  assert.equal((await launch()('list')).restart, false)
})

test('a new repository cannot silently inherit a removed plugin’s saved data', async (t) => {
  const { profile, apply, manage, launch } = await fixture(t)
  await apply()
  await mkdir(path.join(profile, 'provider-data', id), { recursive: true })
  await manage('remove', id, approve)
  const next = launch()
  const review = await next('review', 'another/synth')
  const modes = []
  const denied = await next('apply', review.token, async (prompt) => {
    modes.push(prompt.mode)
    assert.equal(prompt.repo, 'another/synth')
    return prompt.mode === 'Install'
  })
  assert.deepEqual(modes, ['Install', 'Reuse'])
  assert.deepEqual(denied.plugins, [])
  const approved = await next('apply', (await next('review', repo)).token, approve)
  assert.equal(approved.plugins[0].repo, repo)
})
