import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'

// A trusted, single-file ESM extension with main-process privileges. Import the verified
// bytes, never a path that could change between verification and execution.
export function installedAdapter(directory) {
  try {
    const root = path.join(directory, 'adapters', 'spotify')
    const digest = readFileSync(path.join(root, 'enabled.sha256'), 'utf8').trim()
    const bytes = readFileSync(path.join(root, 'adapter.mjs'))
    if (createHash('sha256').update(bytes).digest('hex') !== digest) throw new Error('Adapter checksum mismatch')
    return () => import(`data:text/javascript;base64,${bytes.toString('base64')}`)
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('Kept: adapter disabled', error.message)
    return undefined
  }
}
