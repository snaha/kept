import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'

const desktop = path.resolve(import.meta.dirname, '..')
const cwd = path.resolve(desktop, '../engine')
const target = 'aarch64-apple-darwin'
execFileSync('cargo', ['build', '--locked', '--release', '--target', target, '--target-dir', 'target'], {
  cwd,
  stdio: 'inherit',
})
mkdirSync(path.join(desktop, 'bin'), { recursive: true })
copyFileSync(path.join(cwd, 'target', target, 'release/kept-engine'), path.join(desktop, 'bin/kept-engine'))
