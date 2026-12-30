import { execFileSync } from 'node:child_process'
import { mkdirSync, renameSync } from 'node:fs'
import path from 'node:path'

if (process.platform === 'darwin') {
  const cwd = path.resolve(import.meta.dirname, '..')
  const headers = path.resolve(path.dirname(process.execPath), '../include/node')
  mkdirSync(path.join(cwd, 'bin'), { recursive: true })
  execFileSync(
    'xcrun',
    [
      '--sdk',
      'macosx',
      'clang',
      '-mmacosx-version-min=12.0',
      '-fobjc-arc',
      '-fblocks',
      '-O2',
      '-bundle',
      '-undefined',
      'dynamic_lookup',
      '-framework',
      'AppKit',
      '-framework',
      'MediaPlayer',
      '-I',
      headers,
      'native/now-playing.m',
      '-o',
      'bin/now-playing.tmp',
    ],
    { cwd, stdio: 'inherit' },
  )
  renameSync(path.join(cwd, 'bin/now-playing.tmp'), path.join(cwd, 'bin/now-playing.node'))
}
