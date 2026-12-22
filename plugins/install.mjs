import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

const [command, profile, id, file] = process.argv.slice(2)
const MAX_ID_LENGTH = 48
if (!profile || !id || id.length > MAX_ID_LENGTH || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(id) ||
    ['local', 'spotify'].includes(id) || !['install', 'remove'].includes(command) || (command === 'install' && !file)) {
  throw new Error('Use node plugins/install.mjs install <profile> <id> <adapter.mjs> or remove <profile> <id>')
}
const root = path.join(profile, 'adapters', id)
const marker = path.join(root, 'enabled.sha256')
const target = path.join(root, 'adapter.mjs')

async function replace(destination, contents) {
  const temp = destination + '.' + randomUUID()
  try {
    await writeFile(temp, contents, { flag: 'wx', mode: 0o600 })
    await rename(temp, destination)
  } finally { await rm(temp, { force: true }) }
}

if (existsSync(path.join(root, 'github.json'))) {
  throw new Error('Manage this GitHub installation in Settings → Plugins.')
}

const disabled = path.join(root, 'disabled.sha256')
if (command === 'install') {
  const bytes = await readFile(file)
  await mkdir(root, { recursive: true, mode: 0o700 })
  await replace(target, bytes)
  await replace(existsSync(disabled) ? disabled : marker, createHash('sha256').update(bytes).digest('hex'))
} else {
  // The desktop checks this directory for reuse consent even when the
  // plugin only stored collections in the browser cache.
  if (existsSync(target)) {
    const parent = path.join(profile, 'provider-data')
    await mkdir(parent, { recursive: true, mode: 0o700 })
    if (!(await lstat(parent)).isDirectory()) throw new Error('Unexpected plugin data path.')
    await mkdir(path.join(parent, id), { recursive: true, mode: 0o700 })
  }
  await rm(disabled, { force: true })
  await rm(marker, { force: true })
  await rm(target, { force: true })
}
console.log('Restart Kept to apply the change.')
