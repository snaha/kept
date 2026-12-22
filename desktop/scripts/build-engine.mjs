import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, renameSync } from 'node:fs'
import path from 'node:path'

const desktop = path.resolve(import.meta.dirname, '..')
const cwd = path.resolve(desktop, '../engine')
const targets = {
  'darwin-arm64': 'aarch64-apple-darwin',
  'linux-arm64': 'aarch64-unknown-linux-gnu',
  'linux-x64': 'x86_64-unknown-linux-gnu',
}
const target = targets[`${process.platform}-${process.arch}`]
if (!target) throw new Error('Unsupported Kept desktop target')
execFileSync(
  'cargo',
  ['build', '--locked', '--features', 'desktop', '--release', '--target', target, '--target-dir', 'target'],
  {
    cwd,
    stdio: 'inherit',
  },
)
mkdirSync(path.join(desktop, 'bin'), { recursive: true })
const output = path.join(desktop, 'bin/kept-engine')
const temporary = output + '.new-' + process.pid
copyFileSync(path.join(cwd, 'target', target, 'release/kept-engine'), temporary)
renameSync(temporary, output)
