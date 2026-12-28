import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { stageLinuxPortable } from './scripts/portable-linux.mjs'

test('Linux portable updates keep the launcher and data while starting the unpacked app', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'music portable '))
  const release = path.join(directory, 'release'),
    installed = path.join(directory, 'installed'),
    update = path.join(directory, 'update')
  try {
    await Promise.all([mkdir(release), mkdir(path.join(installed, 'Data'), { recursive: true }), mkdir(update)])
    const marker = path.join(installed, 'Data', 'library.json')
    await writeFile(marker, 'existing library')
    for (const version of ['1.0.0-preview.1', '1.0.0-preview.2']) {
      await writeFile(
        path.join(release, `Kept-${version}.AppImage`),
        `#!/bin/sh
set -eu
test "$1" = --appimage-extract
mkdir squashfs-root
cat > squashfs-root/AppRun <<'EOF'
#!/bin/sh
test -x "$APPDIR/AppRun" || exit 1
test "$APPIMAGE" = "$APPDIR/AppRun" || exit 1
if [ "$#" -eq 2 ]; then
  exec "$APPIMAGE" --profile "second profile" "$@"
fi
printf '%s\\n' '${version}' "$@"
EOF
chmod +x squashfs-root/AppRun
`,
        { mode: 0o755 },
      )
      await stageLinuxPortable(release, version.endsWith('.1') ? installed : update, version)
    }
    const launcher = path.join(installed, 'Open Kept.sh')
    const originalLauncher = await readFile(launcher, 'utf8')
    await cp(path.join(update, 'App'), path.join(installed, 'App'), { recursive: true })
    assert.equal(await readFile(launcher, 'utf8'), originalLauncher)
    assert.equal(await readFile(marker, 'utf8'), 'existing library')
    const output = execFileSync(launcher, ['--profile', 'test profile'], { encoding: 'utf8' }).trim().split('\n')
    const relaunched = execFileSync(launcher, { encoding: 'utf8' }).trim().split('\n')
    assert.deepEqual(relaunched, [
      '1.0.0-preview.2',
      '--profile',
      'second profile',
      '--data-dir',
      path.join(installed, 'Data'),
    ])
    assert.deepEqual(output, [
      '1.0.0-preview.2',
      '--data-dir',
      path.join(installed, 'Data'),
      '--profile',
      'test profile',
    ])
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
