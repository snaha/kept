import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { validAdapterId } from './features.js'

const run = promisify(execFile)
const TIMEOUT_MS = 20000
const MAX_RESPONSE = 2 * 1024 * 1024
const MAX_MODULE = 1024 * 1024
const MAX_NAME = 64
const REVISION = /^[0-9a-f]{40}$/
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const metadata = (item) => JSON.stringify({ repo: item.repo, name: item.name, sha: item.sha })
const files = ['.DS_Store', 'previous.json', 'adapter.mjs', 'github.json', 'enabled.sha256', 'disabled.sha256']
const missing = (error) => error.code === 'ENOENT'

export function repository(value) {
  const match =
    typeof value === 'string' &&
    /^(?:(?:https:\/\/)?github\.com\/)?([a-z0-9][a-z0-9-]*\/[a-z0-9_.-]+)\/?$/i.exec(value.trim())
  const repo = match && match[1].replace(/\.git$/i, '').toLowerCase()
  if (!repo || /\/(?:\.*)$/.test(repo)) throw new Error('Enter a GitHub repository URL or owner/repository.')
  return repo
}

// Use an existing GitHub login without asking the renderer for credentials. Finder
// launches usually omit the Homebrew directories from PATH.
async function github(endpoint) {
  const cli = ['/opt/homebrew/bin/gh', '/usr/local/bin/gh', '/usr/bin/gh'].find((file) => existsSync(file)) ?? 'gh'
  try {
    const { stdout } = await run(cli, ['api', '--hostname', 'github.com', '--method', 'GET', endpoint], {
      timeout: TIMEOUT_MS,
      maxBuffer: MAX_RESPONSE,
      windowsHide: true,
      env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' },
    })
    return JSON.parse(stdout)
  } catch {
    // Public repositories also work without gh. Never forward login material.
    try {
      const response = await fetch(`https://api.github.com/${endpoint}`, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: 'error',
      })
      if (response.ok) return await response.json()
    } catch {
      /* Show a stable, credential-free error below. */
    }
    throw new Error(
      'Could not read the repository or plugin files. Check the URL, your connection and GitHub CLI access for private repositories.',
    )
  }
}

async function download(repo, request) {
  const base = `repos/${repo}`
  const { sha } = await request(`${base}/commits/HEAD`)
  if (typeof sha !== 'string' || !REVISION.test(sha)) throw new Error('GitHub returned an invalid revision.')
  async function contents(file) {
    const data = await request(`${base}/contents/${file}?ref=${sha}`)
    if (
      data.type !== 'file' ||
      data.encoding !== 'base64' ||
      typeof data.content !== 'string' ||
      !data.content ||
      data.size > MAX_MODULE
    ) {
      throw new Error(`Missing or oversized ${file}. The limit is 1 MiB.`)
    }
    const bytes = Buffer.from(data.content, 'base64')
    if (bytes.length !== data.size) throw new Error('Incomplete plugin download.')
    return bytes
  }
  const metadata = await contents('kept-plugin.json')
  let manifest
  try {
    manifest = JSON.parse(metadata.toString())
  } catch {
    throw new Error('Invalid kept-plugin.json.')
  }
  const { id, name, apiVersion } = manifest ?? {}
  if (
    apiVersion !== 2 ||
    !validAdapterId(id) ||
    typeof name !== 'string' ||
    !name.trim() ||
    name.length > MAX_NAME ||
    /[\p{Cc}\p{Cf}]/u.test(name)
  ) {
    throw new Error('Invalid or unsupported plugin manifest.')
  }
  const bytes = await contents('adapter.mjs')
  return { id, name, repo, sha, bytes, hash: digest(bytes) }
}

async function directory(folder) {
  const info = await lstat(folder).catch((error) => {
    if (!missing(error)) throw error
  })
  if (info && !info.isDirectory()) throw new Error('Unexpected plugin path.')
  return !!info
}

export const providerDirectory = (profile, id) =>
  id === 'spotify' ? path.join(profile, id) : path.join(profile, 'provider-data', id)

export function pluginManager(profile, loaded, request = github) {
  const root = path.join(profile, 'adapters')
  const initial = new Map([...loaded].map(([id, loader]) => [id, loader.hash]))
  let removedRunningPlugin = false
  let pending
  let tail = Promise.resolve()
  let disk = Promise.resolve()
  function serializeDisk(operation) {
    const task = disk.then(operation)
    disk = task.catch(() => {})
    return task
  }

  async function read(id) {
    if (!validAdapterId(id)) throw new Error('Invalid plugin ID.')
    const folder = path.join(root, id)
    if (!(await directory(root)) || !(await directory(folder))) return
    const entries = await readdir(folder, { withFileTypes: true })
    const extras = entries.some((entry) => !files.includes(entry.name) || !entry.isFile())
    if (entries.some((entry) => files.includes(entry.name) && !entry.isFile()))
      throw new Error('Unexpected files in the plugin folder. No changes made.')
    const has = (name) => entries.some((entry) => entry.name === name)
    if (!entries.length) return
    if (!has('adapter.mjs') || (has('enabled.sha256') && has('disabled.sha256')))
      throw new Error('Incomplete plugin installation.')
    const bytes = await readFile(path.join(folder, 'adapter.mjs'))
    const hash = digest(bytes)
    const enabled = has('enabled.sha256')
    const marker = enabled ? 'enabled.sha256' : 'disabled.sha256'
    const verified = has(marker) && (await readFile(path.join(folder, marker), 'utf8')).trim() === hash
    const meta = has('github.json') ? JSON.parse(await readFile(path.join(folder, 'github.json'), 'utf8')) : {}
    let previous
    if (has('previous.json')) {
      const saved = JSON.parse(await readFile(path.join(folder, 'previous.json'), 'utf8'))
      const bytes = Buffer.from(saved.content, 'base64')
      if (
        saved.repo !== meta.repo ||
        !REVISION.test(saved.sha) ||
        bytes.length > MAX_MODULE ||
        digest(bytes) !== saved.hash
      ) {
        throw new Error('Invalid backup.')
      }
      previous = { name: saved.name, repo: saved.repo, sha: saved.sha, hash: saved.hash, bytes }
    }
    const runtime = loaded.get(id)
    const failed = runtime?.hash === hash && runtime.failed === true
    return {
      id,
      extras,
      failed,
      previous,
      wantsEnabled: enabled,
      name: meta.name ?? (id === 'spotify' ? 'Spotify' : id),
      repo: meta.repo && repository(meta.repo),
      sha: meta.sha,
      enabled: verified && enabled,
      verified,
      hash,
      bytes,
    }
  }

  async function list() {
    const plugins = []
    const active = new Map()
    for (const id of (await directory(root)) ? await readdir(root) : []) {
      if (!validAdapterId(id)) continue
      try {
        const item = await read(id)
        if (!item) continue
        const { bytes, hash, previous, wantsEnabled, ...summary } = item
        if (item.enabled) active.set(id, hash)
        plugins.push({ ...summary, previousSha: previous?.sha })
      } catch {
        plugins.push({ id, name: id, error: 'Cannot manage this folder. Check the files and permissions.' })
      }
    }
    return {
      plugins,
      restart:
        removedRunningPlugin ||
        active.size !== initial.size ||
        [...active].some(([id, hash]) => initial.get(id) !== hash),
    }
  }

  // Stage the complete replacement outside discovery. A failed rename restores the old installation.
  async function replace(id, item) {
    const target = path.join(root, id)
    await mkdir(root, { recursive: true, mode: 0o700 })
    const work = path.join(root, '.' + randomUUID())
    await mkdir(work, { mode: 0o700 })
    const old = path.join(work, 'previous')
    const next = path.join(work, 'next')
    let recover = false
    try {
      if (item) {
        await mkdir(next, { mode: 0o700 })
        const write = (file, data) => writeFile(path.join(next, file), data, { mode: 0o600 })
        await write('adapter.mjs', item.bytes)
        await write(item.enabled ? 'enabled.sha256' : 'disabled.sha256', item.hash)
        if (item.previous) {
          const { bytes, hash, name, repo, sha } = item.previous
          await write('previous.json', JSON.stringify({ hash, name, repo, sha, content: bytes.toString('base64') }))
        }
        if (item.repo) await write('github.json', metadata(item))
      }
      if (await directory(target)) {
        await rename(target, old)
        recover = true
      }
      try {
        if (item) await rename(next, target)
      } catch (error) {
        if (recover) await rename(old, target)
        recover = false
        throw error
      }
      recover = false
    } finally {
      if (!recover) await rm(work, { recursive: true, force: true })
    }
  }

  const fingerprint = (item) =>
    JSON.stringify(
      item && [
        item.hash,
        item.repo,
        item.sha,
        item.wantsEnabled,
        item.verified,
        item.previous?.sha,
        item.previous?.hash,
        item.extras,
      ],
    )
  function checkFolder(item) {
    if (item?.extras) throw new Error('Unexpected files in the plugin folder. No changes made.')
  }
  async function manage(action, value, confirm, open) {
    if (action === 'review' || action === 'update') {
      pending = undefined
      const source = action === 'update' ? (await read(value))?.repo : value
      const item = await download(repository(source), request)
      if (action === 'update' && item.id !== value) throw new Error('The repository changed its plugin ID.')
      const before = await read(item.id)
      checkFolder(before)
      if (before && (before.repo ? before.repo !== item.repo : !before.verified || before.hash !== item.hash)) {
        throw new Error('Another plugin already uses this ID. Remove it first if you want to replace it.')
      }
      const mode = !before
        ? 'Install'
        : !before.repo
          ? 'Link'
          : before.sha === item.sha && before.hash === item.hash && before.verified
            ? 'Current'
            : 'Update'
      const { bytes, ...summary } = item
      const review = { ...summary, mode, token: randomUUID() }
      if (mode !== 'Current') pending = { review, item, snapshot: fingerprint(before) }
      return review
    }
    if (action === 'code') {
      if (!pending || pending.review.token !== value) throw new Error('Review the repository again.')
      const { repo, sha } = pending.item
      return open(`https://github.com/${repo}/blob/${sha}/adapter.mjs`)
    }
    if (action === 'apply') {
      if (!pending || pending.review.token !== value) throw new Error('Review the repository again.')
      const { review, item, snapshot } = pending
      pending = undefined
      if (!(await confirm(review))) return list()
      // An ID can outlive its installation. Never silently hand its data to a new repository.
      if (
        review.mode === 'Install' &&
        (initial.has(item.id) || (await directory(providerDirectory(profile, item.id))))
      ) {
        if (!(await confirm({ ...review, mode: 'Reuse' }))) return list()
      }
      const before = await read(item.id)
      if (fingerprint(before) !== snapshot) throw new Error('The installation changed. Review it again.')
      if (review.mode === 'Link') {
        await writeFile(path.join(root, item.id, 'github.json'), metadata(item), { flag: 'wx', mode: 0o600 })
      } else {
        // Never overwrite a working backup with an untried or failed revision.
        const active = loaded.get(item.id)
        const started = active?.started && active.hash === before?.hash
        const previous =
          before?.verified && !before.failed && before.hash !== item.hash && (started || !before.previous)
            ? before
            : before?.previous
        await replace(item.id, { ...item, enabled: before?.wantsEnabled ?? true, previous })
      }
    } else {
      const item = await read(value)
      if (!item) throw new Error('Plugin not found.')
      if (action === 'restore') {
        checkFolder(item)
        if (!item.previous) throw new Error('No previous version is available.')
        const { name, sha, repo } = item.previous
        if (await confirm({ mode: 'Restore', name, sha, repo })) {
          if (fingerprint(await read(value)) !== fingerprint(item))
            throw new Error('The installation changed. Review it again.')
          await replace(value, { ...item.previous, enabled: item.wantsEnabled })
        }
      } else if (action === 'remove') {
        checkFolder(item)
        if (await confirm({ name: item.name, mode: 'Remove' })) {
          if (fingerprint(await read(value)) !== fingerprint(item))
            throw new Error('The installation changed. Review it again.')
          // A plugin can cache a library without writing credentials. Keep a
          // directory so the next installation still requests reuse consent.
          const data = providerDirectory(profile, value)
          if (value !== 'spotify') await directory(path.dirname(data))
          if (!(await directory(data))) await mkdir(data, { recursive: true, mode: 0o700 })
          await replace(value, undefined)
          // The renderer retired this provider. Reinstalling identical bytes
          // cannot reactivate its old session until the desktop restarts.
          if (initial.has(value)) removedRunningPlugin = true
        }
      } else if (action === 'enable' || action === 'disable') {
        if (!item.verified) throw new Error('The installed files changed. Reinstall from a trusted repository.')
        const enabled = action === 'enable'
        if (item.enabled !== enabled) {
          const marker = (active) => path.join(root, value, active ? 'enabled.sha256' : 'disabled.sha256')
          await rename(marker(item.enabled), marker(enabled))
        }
      } else throw new Error('Unknown plugin action.')
    }
    return list()
  }
  // Listing shares the disk lock with swaps, never with network requests.
  return (action, ...args) => {
    if (action === 'list') return serializeDisk(list)
    const run = () => manage(action, ...args)
    const task = tail.then(() => (action === 'review' || action === 'update' ? run() : serializeDisk(run)))
    tail = task.catch(() => {})
    return task
  }
}
