import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile, mkdir, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { packages, receive, nativeUpdate } from './native-update.js'

const execute = promisify(execFile)
const version = '0.12.0'
const bytes = Buffer.from('fixture')
const origin = '0.11.2'
const partial = 206
const asset = {
  name: 'Kept-0.12.0-arm64.zip',
  size: bytes.length,
  state: 'uploaded',
  digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
}
const patch = { ...asset, name: 'Kept-0.12.0-arm64-reuse-models.patch', size: 2 }
const info = { tag_name: 'v' + version, assets: [patch, asset], draft: false, prerelease: false }
async function temporary(t) {
  const path = await mkdtemp(join(tmpdir(), 'kept-update-'))
  t.after(() => rm(path, { recursive: true, force: true }))
  return path
}
test('only newer stable, architecture-matched and digest-backed packages can be staged', () => {
  assert.deepEqual(packages(info, origin, version, 'mac'), [patch, asset])
  assert.throws(() => packages(info, version, version, 'mac'))
  assert.throws(() => packages({ ...info, draft: true }, origin, version, 'mac'))
  assert.throws(() => packages({ ...info, assets: [{ ...asset, digest: '' }] }, origin, version, 'mac'))
  assert.throws(() => packages(info, origin, version, 'linux-x64'))
})
for (const resume of [true, false])
  test('partial downloads recover with range support ' + resume, async (t) => {
    const root = await temporary(t)
    const file = join(root, asset.digest.split(':')[1] + '.part')
    await writeFile(file, bytes.subarray(0, 2))
    await receive(
      asset,
      version,
      root,
      new AbortController().signal,
      () => {},
      async (url, { headers }) => {
        assert.equal(headers.Range, 'bytes=2-')
        assert.equal(url, 'https://github.com/snaha/kept/releases/download/v0.12.0/' + asset.name)
        return resume
          ? new Response(bytes.subarray(2), { status: partial, headers: { 'content-range': 'bytes 2-6/7' } })
          : new Response(bytes)
      },
    )
    assert.deepEqual(await readFile(file), bytes)
  })
test('checksum mismatch discards partial data instead of installing', async (t) => {
  const root = await temporary(t)
  await assert.rejects(
    receive(
      asset,
      version,
      root,
      new AbortController().signal,
      () => {},
      async () => new Response('invalid'),
    ),
    /Checksum/,
  )
  await assert.rejects(stat(join(root, asset.digest.split(':')[1] + '.part')), { code: 'ENOENT' })
})
test('cancelled downloads stop, a later run can resume and never quits Linux', async (t) => {
  const root = await temporary(t)
  const linux = { ...asset, name: 'Kept-0.12.0.AppImage' }
  await writeFile(join(root, linux.name), 'existing')
  let pause = true
  const updater = nativeUpdate({
    profile: root,
    downloads: root,
    target: 'linux-x64',
    version: origin,
    quit: () => assert.fail(),
    request: async (url, { signal }) => {
      if (url.endsWith('/latest')) return Response.json({ ...info, assets: [linux] })
      if (pause) await delay(10000, undefined, { signal })
      return new Response(bytes)
    },
  })
  async function waitFor(phase) {
    const deadline = Date.now() + 2000
    while ((await updater.command('status')).phase !== phase) {
      if (Date.now() > deadline) assert.fail('Timeout waiting for ' + phase)
      await delay(10)
    }
  }
  await updater.command('download', version)
  await updater.command('pause')
  await waitFor('paused')
  pause = false
  await updater.command('download', version)
  await waitFor('saved')
  const saved = await updater.command('status')
  assert.deepEqual(await readFile(saved.file), bytes)
  assert.equal(await readFile(join(root, linux.name), 'utf8'), 'existing')
  assert.equal((await updater.command('status', '0.12.1')).phase, 'idle')
  await updater.stop()
})
for (const success of [false, true])
  test(
    'restart swaps only after exit and restores on failed startup, healthy=' + success,
    { skip: process.platform === 'win32' },
    async (t) => {
      const root = await temporary(t)
      const stage = join(root, 'new')
      const app = join(root, 'Kept.app')
      const executable = 'Contents/MacOS/Kept'
      const marker = join(root, 'result')
      for (const [path, source] of [
        [app, 'echo restored > "' + marker + '"'],
        [
          join(stage, 'Kept.app'),
          success
            ? 'echo installed > "' + marker + '"\necho ' + version + ' > "' + root + '/ready-test"\nexit 0'
            : 'exit 1',
        ],
      ]) {
        await mkdir(join(path, 'Contents/MacOS'), { recursive: true })
        await writeFile(join(path, executable), '#!/bin/sh\n' + source + '\n', { mode: 0o700 })
      }
      const script = fileURLToPath(new URL('./update-mac.sh', import.meta.url))
      const operation = execute('/bin/sh', [script, '99999999', app, stage, root, 'test', version], { timeout: 10000 })
      await operation
      await delay(150)
      assert.equal((await readFile(marker, 'utf8')).trim(), success ? 'installed' : 'restored')
      assert.match(await readFile(join(app, executable), 'utf8'), success ? /installed/ : /restored/)
    },
  )

test('network loss keeps a resumable model patch without switching to a full download', async (t) => {
  const root = await temporary(t)
  await mkdir(join(root, 'updates'))
  const partialFile = join(root, 'updates', patch.digest.split(':')[1] + '.part')
  await writeFile(partialFile, bytes.subarray(0, 1))
  const urls = []
  const updater = nativeUpdate({
    target: 'mac',
    version: origin,
    profile: root,
    current: join(root, 'Kept.app'),
    request: async (url) => {
      if (url.endsWith('/latest')) return Response.json(info)
      urls.push(url)
      throw new Error('offline')
    },
  })
  t.after(() => updater.stop())
  await updater.command('download', version)
  const deadline = Date.now() + 20000
  while ((await updater.command('status')).phase !== 'failed') {
    if (Date.now() > deadline) assert.fail('timeout waiting for network retries')
    await delay(100)
  }
  assert.ok(urls.length && urls.every((url) => url.endsWith(patch.name)))
  assert.deepEqual(await readFile(partialFile), bytes.subarray(0, 1))
})

test('recovery expires failed versions and cleans only abandoned stages without a backup', async (t) => {
  const root = await temporary(t)
  const cache = join(root, 'updates')
  await mkdir(cache)
  const marker = join(cache, 'rolled-back')
  const name = '.kept-update-xyz123'
  const stage = join(root, name)
  const options = { target: 'mac', current: join(root, 'Kept.app'), profile: root, version: origin }
  await writeFile(marker, version)
  await mkdir(join(stage, 'previous.app'), { recursive: true })
  await writeFile(join(cache, 'stage'), name)
  const app = nativeUpdate(options)
  assert.equal((await app.command('status', version)).phase, 'rolledBack')
  assert.equal((await app.command('status', '0.12.1')).phase, 'idle')
  await app.stop()
  await stat(join(stage, 'previous.app'))
  await rm(join(stage, 'previous.app'), { recursive: true })
  await mkdir(join(stage, 'Kept.app'))
  await writeFile(join(cache, 'stage'), name)
  const upgraded = nativeUpdate({ ...options, version })
  assert.equal((await upgraded.command('status')).phase, 'idle')
  await upgraded.stop()
  for (const path of [stage, marker]) await assert.rejects(stat(path), { code: 'ENOENT' })
})

test('a missing candidate reopens the original app', { skip: process.platform === 'win32' }, async (t) => {
  const root = await temporary(t)
  const app = join(root, 'Kept.app')
  const bin = join(app, 'Contents/MacOS')
  await mkdir(bin, { recursive: true })
  await writeFile(join(bin, 'Kept'), '#!/bin/sh\necho reopened > "' + root + '/result"\n', { mode: 0o700 })
  const script = fileURLToPath(new URL('./update-mac.sh', import.meta.url))
  await execute('/bin/sh', [script, '99999999', app, join(root, 'missing'), root, 'test', version], { timeout: 10000 })
  assert.equal((await readFile(join(root, 'result'), 'utf8')).trim(), 'reopened')
})

test('an outdated release asks for a refresh instead of retrying the same download', async (t) => {
  const profile = await temporary(t)
  const updater = nativeUpdate({
    profile,
    version: origin,
    target: 'linux-x64',
    request: async () => Response.json({ ...info, tag_name: 'v0.12.1' }),
  })
  await updater.command('download', version)
  await delay(0)
  assert.equal((await updater.command('status', version)).phase, 'changed')
  assert.equal((await updater.command('status', '0.12.1')).phase, 'idle')
  await updater.stop()
})
