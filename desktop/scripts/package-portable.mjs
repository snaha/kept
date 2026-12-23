import { createHash } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { stageLinuxPortable } from './portable-linux.mjs'
import { verifyMacApp, macNotarizationRequired, macDownloadNotice } from './mac-distribution.mjs'

const root = path.resolve(import.meta.dirname, '..')
const info = JSON.parse(await readFile(path.join(root, 'build-info.json'), 'utf8'))
const release = path.join(root, 'release')
const platform = process.platform === 'darwin' ? 'mac-arm64' : `linux-${process.arch}`
const notarized = macNotarizationRequired(info)
const name = `Kept-${info.channel}-${info.commit.slice(0, 7)}-portable-${platform}${process.platform === 'darwin' && !notarized ? '-not-notarized' : ''}`
const staging = path.join(root, '.portable-build', name)
await rm(path.dirname(staging), { recursive: true, force: true })
await mkdir(path.join(staging, 'Data'), { recursive: true, mode: 0o700 })
await writeFile(path.join(staging, 'Data', '.keep'), '')
if (process.platform === 'darwin') {
  const bundle = `${info.productName}.app`
  verifyMacApp(path.join(release, 'mac-arm64', bundle), notarized)
  // Preserve macOS metadata, including the stapled ticket, in the shipped copy.
  execFileSync('/usr/bin/ditto', [path.join(release, 'mac-arm64', bundle), path.join(staging, bundle)], {
    stdio: 'inherit',
  })
  verifyMacApp(path.join(staging, bundle), notarized)
  const executable = execFileSync(
    '/usr/libexec/PlistBuddy',
    ['-c', 'Print :CFBundleExecutable', path.join(staging, bundle, 'Contents', 'Info.plist')],
    { encoding: 'utf8' },
  ).trim()
  await writeFile(
    path.join(staging, 'Open Kept.command'),
    `#!/bin/zsh\nset -eu\nmusic_preview_dir="$(cd -- "$(dirname -- "$0")" && pwd)"\nexec "$music_preview_dir/${bundle}/Contents/MacOS/${executable}" --data-dir "$music_preview_dir/Data" "$@"\n`,
    { mode: 0o755 },
  )
} else {
  await stageLinuxPortable(release, staging, info.version)
}
const readme = `# ${info.productName} ${info.version}

Build: ${info.commit}
Branch: ${info.branch}

## Open this portable app

Extract this entire folder to a writable location. ${process.platform === 'darwin' ? 'Double-click Open Kept.command. Open the launcher, rather than the app inside it, to use the adjacent Data folder.' : 'Run ./Open\\ Kept.sh. The launcher extracts the AppImage at runtime, so FUSE is not required.'}

The launcher keeps library indexes, history, preferences in Data/profiles/. Audio files remain in the music folder you choose.

Choose Open my library to use the suggested Music folder or Change to pick a different one. Use Add another folder for additional locations. More options lets you start empty or copy a profile. If Kept already exists on this computer, quit it before choosing Copy existing profile.

Settings → About shows the build and data folder and lets you create or switch profiles. Music folders are under Settings → Library.

## Compare builds or update

When upgrading from Music, replace the old app and launcher with Kept and Open Kept from this download, keeping Data. Remove the old launcher so it cannot start the previous version.

For an update, quit the app and replace only the app${process.platform === 'darwin' ? ' bundle' : ' image'}, keeping Data and the launcher. To compare versions, duplicate the whole folder before replacing the app in one copy. Each copied Data folder is independent. Never point two running versions at the same profile.

${process.platform === 'darwin' ? '' : 'On Linux, replace Kept.AppImage with the file of the same name from the new portable download. When updating an older portable folder with a versioned AppImage filename, replace Open Kept.sh as well, keeping Data.\n'}

## What stays on this computer

Moving this folder to another computer requires choosing accessible music-folder paths. Folder permissions may need granting again.

${process.platform === 'darwin' ? macDownloadNotice(notarized, { portable: true, productName: info.productName }) : ''}
No personal library or login is included in this download.
`
await writeFile(path.join(staging, 'README.md'), readme)
await writeFile(path.join(release, `Kept-${info.channel}-${info.commit.slice(0, 7)}-${platform}-README.md`), readme)
const archive = path.join(release, name + (process.platform === 'darwin' ? '.zip' : '.tar.gz'))
if (process.platform === 'darwin')
  execFileSync('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', staging, archive], { stdio: 'inherit' })
else execFileSync('tar', ['-czf', archive, '-C', path.dirname(staging), name], { stdio: 'inherit' })
const checksum = createHash('sha256')
  .update(await readFile(archive))
  .digest('hex')
console.log(`${checksum}  ${path.basename(archive)}`)
await rm(path.dirname(staging), { recursive: true, force: true })
