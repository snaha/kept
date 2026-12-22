import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { validAdapterId, startAdapter } from './adapter-runtime.js'

export { validAdapterId, startAdapter }

// Trusted ESM extensions run in the main process. Import exactly the bytes verified here.
// The digest detects a torn install, not a malicious author.
export function installedAdapters(directory) {
  const root = path.join(directory, 'adapters')
  const adapters = new Map()
  let entries
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('Kept: cannot read adapters', error.message)
    return adapters
  }
  for (const entry of entries) {
    const id = entry.name
    if (!entry.isDirectory() || !validAdapterId(id)) continue
    try {
      const folder = path.join(root, id)
      const digest = readFileSync(path.join(folder, 'enabled.sha256'), 'utf8').trim()
      const bytes = readFileSync(path.join(folder, 'adapter.mjs'))
      if (createHash('sha256').update(bytes).digest('hex') !== digest) throw new Error('Adapter checksum mismatch')
      const load = () => import(`data:text/javascript;base64,${bytes.toString('base64')}#${id}`)
      load.hash = digest
      adapters.set(id, load)
    } catch (error) {
      if (error.code !== 'ENOENT') console.error(`Kept: disabled ${id}`, error.message)
    }
  }
  return adapters
}
