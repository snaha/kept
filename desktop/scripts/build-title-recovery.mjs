import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const cwd = path.join(root, 'title-recovery')
const target = 'wasm32-unknown-unknown'
const out = path.join(cwd, 'target')
execFileSync('cargo', ['build', '--locked', '--release', '--target', target, '--target-dir', out], {
  cwd,
  stdio: 'inherit',
})
const bytes = await readFile(path.join(out, target, 'release/title_recovery.wasm'))
const module = await WebAssembly.compile(bytes)
if (WebAssembly.Module.imports(module).length) throw new Error('Title recovery must be self-contained')
await mkdir(path.join(root, 'bin'), { recursive: true })
await writeFile(path.join(root, 'bin/title-recovery.wasm'), bytes)
