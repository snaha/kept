import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { installedAdapters } from './features.js'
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
  const request = async endpoint => {
    if (source.offline) throw new Error('Offline')
    const sha = source.revision.repeat(SHA_LENGTH)
    if (endpoint.endsWith('/commits/HEAD')) return { sha }
    assert.ok(endpoint.endsWith('?ref=' + sha))
    const bytes = Buffer.from(endpoint.includes('/kept-plugin.json?')
      ? JSON.stringify({ apiVersion: 1, id: source.id, name: 'Synth' })
      : `throw new Error("must never evaluate ${source.revision}")`)
    return { type: 'file', encoding: 'base64', size: bytes.length, content: bytes.toString('base64') }
  }
  const launch = () => pluginManager(profile, installedAdapters(profile), request)
  const manage = launch()
  const file = name => path.join(profile, 'adapters', id, name)
  const apply = async () => manage('apply', (await manage('review', repo)).token, approve)
  return { source, profile, launch, manage, apply, file }
}

test('only an explicit confirmation installs the pinned module, even when HEAD moves', async t => {
  const { source, profile, manage, launch } = await fixture(t)
  const review = await manage('review', 'https://github.com/Example/Synth.git')
  assert.equal(review.mode, 'Install')
  assert.equal(await manage('code', review.token, undefined, url => url), `https://github.com/${repo}/blob/${review.sha}/adapter.mjs`)
  assert.deepEqual((await manage('apply', review.token, cancel)).plugins, [])
  await assert.rejects(manage('apply', review.token, approve), /again/)
  const next = await manage('review', repo)
  source.revision = 'b'
  const result = await manage('apply', next.token, approve)
  assert.equal(result.restart, true)
  assert.equal(installedAdapters(profile).get(id).hash, review.hash)
  assert.equal((await launch()('list')).restart, false)
})

test('disabled plugins survive cancelled, failed and successful updates until explicitly enabled', async t => {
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

test('link requires identical trusted bytes and stale reviews cannot modify local changes', async t => {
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

test('rejects external hosts, invalid IDs and malformed revisions', async t => {
  for (const value of ['https://other.test/a/b', 'owner/..', 'owner/repo?ref=x', 'a/b/tree/main']) {
    assert.throws(() => repository(value))
  }
  const { manage, source } = await fixture(t)
  source.id = '../local'
  await assert.rejects(manage('review', repo), /manifest/)
  source.revision = 'z'
  await assert.rejects(manage('review', repo), /revision/)
})
