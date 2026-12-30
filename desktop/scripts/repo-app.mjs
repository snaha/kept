import { existsSync } from 'node:fs'
import { cp, mkdir, rm, readFile, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
// Resolve the installed official Electron distribution without loading its CommonJS entry point.
if (process.platform !== 'darwin') throw new Error('dev:app creates a macOS app bundle. Use pnpm dev on this platform.')
const root = path.resolve(import.meta.dirname, '..')
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
const electronRoot = path.dirname(new URL(import.meta.resolve('electron/package.json')).pathname)
const target = path.join(root, '.local-app', 'Kept.app')
await mkdir(path.dirname(target), { recursive: true })
await cp(path.join(electronRoot, 'dist/Electron.app'), target, { recursive: true, force: true, verbatimSymlinks: true })
const resources = path.join(target, 'Contents/Resources')
await mkdir(path.join(resources, 'app'), { recursive: true })
await writeFile(
  path.join(resources, 'app/package.json'),
  JSON.stringify({ name: 'Kept', productName: 'Kept', version: pkg.version, type: 'module', main: 'entry.js' }),
)
await writeFile(path.join(resources, 'app/entry.js'), `import ${JSON.stringify(path.join(root, 'main.js'))};\n`)
const server = path.join(resources, 'navidrome')
if (process.env.KEPT_EDITION === 'compat') {
  execFileSync('pnpm', ['navidrome'], { cwd: root, stdio: 'inherit' })
  await cp(path.join(root, 'bin/navidrome'), server)
} else await rm(server, { force: true })
await cp(path.join(root, 'bin/kept-engine'), path.join(resources, 'kept-engine'))
// The analyser's decoder and model, when this checkout has them (pnpm ffmpeg, pnpm models).
for (const [from, to] of [
  ['bin/now-playing.node', 'now-playing.node'],
  ['bin/sound', 'sound'],
  ['bin/ffmpeg', 'ffmpeg'],
  ['bin/ffmpeg.LGPL-2.1.txt', 'ffmpeg.LGPL-2.1.txt'],
  ['bin/fpcalc', 'fpcalc'],
  ['models', 'models'],
]) {
  if (existsSync(path.join(root, from))) await cp(path.join(root, from), path.join(resources, to), { recursive: true })
}
const plist = path.join(target, 'Contents/Info.plist')
for (const [key, value] of Object.entries({
  CFBundleIdentifier: 'dev.musicapp.desktop',
  CFBundleName: 'Kept',
  CFBundleDisplayName: 'Kept',
  CFBundleShortVersionString: pkg.version,
  CFBundleVersion: pkg.version,
})) {
  try {
    execFileSync('/usr/libexec/PlistBuddy', ['-c', `Set :${key} ${value}`, plist], { stdio: 'ignore' })
  } catch {
    execFileSync('/usr/libexec/PlistBuddy', ['-c', `Add :${key} string ${value}`, plist])
  }
}
execFileSync('codesign', ['--force', '--deep', '--sign', '-', target], { stdio: 'inherit' })
console.log(target)
