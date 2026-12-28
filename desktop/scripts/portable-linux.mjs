import { execFileSync } from 'node:child_process'
import { access, constants, rename, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

export async function stageLinuxPortable(release, staging, version) {
  const files = await readdir(release)
  const images = files.filter((file) => file.endsWith('.AppImage') && file.includes(version))
  if (images.length !== 1)
    throw new Error('Build exactly one AppImage for the current version before making a portable package.')
  // Keep the generated AppRun environment and startup checks. Unpack only at build time.
  execFileSync(path.resolve(release, images[0]), ['--appimage-extract'], {
    cwd: staging,
    stdio: ['ignore', 'ignore', 'inherit'],
  })
  await rename(path.join(staging, 'squashfs-root'), path.join(staging, 'App'))
  await access(path.join(staging, 'App', 'AppRun'), constants.X_OK)
  await writeFile(
    path.join(staging, 'Open Kept.sh'),
    `#!/bin/sh
set -eu
music_preview_dir="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
export APPDIR="$music_preview_dir/App"
export APPIMAGE="$APPDIR/AppRun"
exec "$APPIMAGE" --data-dir "$music_preview_dir/Data" "$@"
`,
    { mode: 0o755 },
  )
}
