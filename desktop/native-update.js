import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, readFileSync, unlinkSync } from 'node:fs'
import { access, constants, copyFile, readdir, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, extname } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { feed, matchesPackage, releases, stable } from '../shared/updates.js'

const run = promisify(execFile)
const MAX_BYTES = 2 ** 31
const TIMEOUT = 45000
const RETRIES = 3
const SECOND = 1000
const PARTIAL = 206
const PRIVATE = 0o600
const RESTART = 'Restart & Update'
const REQUIREMENT =
  '=anchor apple generic and identifier "dev.keptapp.desktop" and certificate leaf[subject.OU] = "LMR9MY7Q58" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists'
const models = 'Contents/Resources/sound/portable'
const newer = (a, b) => a.localeCompare(b, 'en', { numeric: true }) > 0

class ReleaseChanged extends Error {}

export function packages(release, installed, version, target) {
  if (
    !stable(version) ||
    !newer(version, installed) ||
    release.tag_name !== 'v' + version ||
    release.draft ||
    release.prerelease
  )
    throw new ReleaseChanged('The release changed. Check for updates again.')
  const mac = target === 'mac'
  const prefix = 'Kept-' + version + '-arm64'
  const files = release.assets.filter(
    (a) =>
      a.state === 'uploaded' &&
      Number.isSafeInteger(a.size) &&
      a.size > 0 &&
      a.size <= MAX_BYTES &&
      /^sha256:[a-f0-9]{64}$/.test(a.digest),
  )
  const full = files.find((a) =>
    mac ? [prefix + '.zip', prefix + '-not-notarized.zip'].includes(a.name) : matchesPackage(version, target, a.name),
  )
  if (!full) throw new Error('No verified package available. Use the release page.')
  const patch = mac && files.find((a) => a.name === prefix + '-reuse-models.patch' && a.size < full.size)
  return patch ? [patch, full] : [full]
}

async function digest(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return 'sha256:' + hash.digest('hex')
}

// The renderer never supplies URLs, sizes, digests or filesystem paths.
class ChecksumError extends Error {}

export async function receive(asset, version, directory, signal, progress, request = fetch) {
  const file = join(directory, asset.digest.slice('sha256:'.length) + '.part')
  const url = releases + '/download/v' + version + '/' + asset.name
  let received = await stat(file).then(
    (s) => s.size,
    (e) => {
      if (e.code === 'ENOENT') return 0
      throw e
    },
  )
  if (received > asset.size) {
    await rm(file)
    received = 0
  }
  const start = Date.now()
  let initial = received
  progress(received)
  for (let attempt = 0; received < asset.size; attempt++) {
    signal.throwIfAborted()
    const controller = new AbortController()
    let timer
    function arm() {
      clearTimeout(timer)
      timer = setTimeout(() => controller.abort(), TIMEOUT)
    }
    try {
      arm()
      const response = await request(url, {
        signal: AbortSignal.any([signal, controller.signal]),
        headers: { 'accept-encoding': 'identity', ...(received ? { Range: 'bytes=' + received + '-' } : {}) },
      })
      if (response.status === PARTIAL) {
        if (response.headers.get('content-range') !== 'bytes ' + received + '-' + (asset.size - 1) + '/' + asset.size)
          throw new Error('Unexpected download range.')
      } else if (response.status === 200) {
        received = initial = 0
        await writeFile(file, '', { mode: PRIVATE })
      } else throw new Error('Download unavailable.')
      for await (const chunk of response.body) {
        arm()
        signal.throwIfAborted()
        if (received + chunk.length > asset.size) throw new Error('Oversized update.')
        await writeFile(file, chunk, { flag: 'a', mode: PRIVATE })
        received += chunk.length
        const elapsed = Date.now() - start
        const speed = elapsed >= SECOND ? ((received - initial) * SECOND) / elapsed : 0
        progress(received, speed)
      }
      if (received !== asset.size) throw new Error('Incomplete download.')
      break
    } catch (error) {
      if (signal.aborted || attempt >= RETRIES) throw error
      await delay(SECOND * 2 ** attempt, undefined, { signal })
      received = await stat(file).then(
        (s) => s.size,
        () => 0,
      )
    } finally {
      clearTimeout(timer)
      controller.abort()
    }
  }
  signal.throwIfAborted()
  if (received !== asset.size || (await digest(file)) !== asset.digest) {
    await rm(file, { force: true })
    throw new ChecksumError('Checksum mismatch. Download again.')
  }
  return file
}

export async function verifyMac(app, version) {
  await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R', REQUIREMENT, app])
  const build = JSON.parse(await readFile(join(app, 'Contents/Resources/app/build-info.json'), 'utf8'))
  if (build.version !== version || build.channel !== 'stable' || build.dirty || !build.developerSigned)
    throw new Error('Wrong build.')
}

export async function stageMac(file, current, version, patch, signal, marker) {
  const root = await mkdtemp(join(dirname(current), '.kept-update-'))
  const app = join(root, 'Kept.app')
  try {
    if (marker) await writeFile(marker, basename(root), { mode: PRIVATE })
    await run('/usr/bin/ditto', ['-x', '-k', file, root], { signal })
    if (patch) await run('/usr/bin/ditto', [join(current, models), join(app, models)], { signal })
    await verifyMac(app, version)
    return root
  } catch (error) {
    await rm(root, { recursive: true, force: true })
    throw error
  }
}

function initialState(cache, version) {
  const marker = join(cache, 'rolled-back')
  try {
    const failed = readFileSync(marker, 'utf8')
    if (stable(failed) && newer(failed, version)) return { phase: 'rolledBack', version: failed }
    unlinkSync(marker)
  } catch {
    // Most profiles have no rollback receipt.
  }
  return { phase: 'idle' }
}

async function clearStage(current, marker) {
  const name = await readFile(marker, 'utf8').catch(() => '')
  if (!/^\.kept-update-[a-zA-Z0-9]{6}$/.test(name)) return
  const root = join(dirname(current), name)
  // Never remove a helper's backup or follow a replaced stage directory.
  const entries = await readdir(dirname(current), { withFileTypes: true })
  if (entries.some((entry) => entry.name === name && entry.isDirectory())) {
    const files = await readdir(root)
    if (files.every((file) => file === 'Kept.app')) await rm(root, { recursive: true, force: true })
  }
  await rm(marker, { force: true })
}

export function nativeUpdate({ target, version, profile, current, downloads, confirm, quit, request = fetch }) {
  const cache = join(profile, 'updates')
  const marker = join(cache, 'stage')
  const recovering =
    target === 'mac' && !process.env.KEPT_UPDATE_NONCE ? clearStage(current, marker).catch(() => {}) : undefined
  let state = initialState(cache, version),
    active,
    staged,
    pending,
    stopped = false
  async function download(next, signal) {
    const response = await request(feed, { signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT)]) })
    if (!response.ok) throw new Error('Check GitHub and retry.')
    const list = packages(await response.json(), version, next, target)
    signal.throwIfAborted()
    await mkdir(cache, { recursive: true, mode: 0o700 })
    await recovering
    const keep = new Set(list.map((item) => item.digest.slice('sha256:'.length) + '.part'))
    for (const name of await readdir(cache)) {
      if (/^[a-f0-9]{64}\.part$/.test(name) && !keep.has(name)) await rm(join(cache, name), { force: true })
    }
    if (target === 'mac') await access(dirname(current), constants.W_OK)
    for (const asset of list) {
      const patch = asset !== list.at(-1)
      let verified = false
      try {
        const file = await receive(
          asset,
          next,
          cache,
          signal,
          (received, speed) => {
            state = { phase: 'downloading', version: next, patch, received, speed, total: asset.size }
          },
          request,
        )
        verified = true
        state = { phase: 'verifying', version: next }
        signal.throwIfAborted()
        if (target !== 'mac') {
          let path = join(downloads, asset.name)
          if (basename(path) !== asset.name) throw new Error('Invalid download.')
          try {
            await copyFile(file, path, constants.COPYFILE_EXCL)
          } catch (error) {
            if (error.code !== 'EEXIST') throw error
            const ext = extname(asset.name)
            path = join(downloads, basename(asset.name, ext) + '-' + randomUUID() + ext)
            await copyFile(file, path, constants.COPYFILE_EXCL)
          }
          state = { phase: 'saved', version: next, file: path }
        } else {
          const root = await stageMac(file, current, next, patch, signal, marker)
          if (signal.aborted) {
            await rm(root, { recursive: true, force: true })
            signal.throwIfAborted()
          }
          staged = { root, next }
          state = { phase: 'ready', version: next, patch }
        }
        await rm(file, { force: true }).catch(() => {})
        return
      } catch (error) {
        if (!patch || signal.aborted || (!verified && !(error instanceof ChecksumError))) throw error
        await rm(join(cache, asset.digest.slice('sha256:'.length) + '.part'), { force: true })
      }
    }
  }
  async function command(action, next) {
    if (stopped) return state
    if (
      action === 'status' &&
      ['rolledBack', 'changed'].includes(state.phase) &&
      stable(next) &&
      next !== state.version
    )
      state = { phase: 'idle' }
    if (action === 'status' && state.phase === 'saved' && stable(next) && newer(next, state.version))
      state = { phase: 'idle' }
    if (action === 'status' && state.phase === 'ready' && staged && stable(next) && newer(next, staged.next)) {
      const previous = staged
      staged = undefined
      state = { phase: 'idle' }
      await rm(previous.root, { recursive: true, force: true })
    }
    if (action === 'pause') active?.abort()
    if (action === 'download' && !active && !staged && stable(next) && newer(next, version)) {
      const controller = new AbortController()
      active = controller
      state = { phase: 'checking', version: next }
      pending = download(next, controller.signal)
        .catch((error) => {
          state = {
            phase: controller.signal.aborted ? 'paused' : error instanceof ReleaseChanged ? 'changed' : 'failed',
            version: next,
          }
        })
        .finally(() => {
          active = undefined
        })
    }
    if (action === 'install' && staged && staged.next === next && state.phase === 'ready') {
      const { root } = staged
      state = { ...state, phase: 'confirming' }
      try {
        await verifyMac(join(root, 'Kept.app'), next)
        if (stopped || !(await confirm(RESTART, next)) || stopped) {
          state = { ...state, phase: 'ready' }
          return state
        }
        state = { phase: 'restarting', version: next }
        unlinkSync(marker)
        const nonce = randomUUID()
        const helper = spawn(
          '/bin/sh',
          [
            join(current, 'Contents/Resources/app/update-mac.sh'),
            String(process.pid),
            current,
            root,
            cache,
            nonce,
            next,
          ],
          { detached: true, stdio: 'ignore' },
        )
        await new Promise((resolve, reject) => {
          helper.once('error', reject)
          helper.once('spawn', resolve)
        })
        helper.unref()
        quit()
      } catch {
        state = { phase: 'failed', version: next }
        staged = undefined
        await rm(root, { force: true, recursive: true })
      }
    }
    return state
  }
  return {
    command,
    async stop() {
      stopped = true
      active?.abort()
      await recovering
      await pending
      if (staged && state.phase !== 'restarting')
        await rm(staged.root, { force: true, recursive: true }).catch(() => {})
    },
  }
}
