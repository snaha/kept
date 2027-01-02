import { updateManifest } from './update-manifest.mjs'
import { createHash } from 'node:crypto'
import { appendFile, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { PAGE_TAG, previewPage, shouldUpdatePage } from './preview-page.mjs'
import { macDownloadNotice } from './mac-distribution.mjs'

const release = path.resolve(process.env.MUSIC_RELEASE_DIR || 'release')
const preview = process.env.MUSIC_CHANNEL === 'preview'
const commit = process.env.GITHUB_SHA
const tag = preview ? `preview-${commit.slice(0, 7)}-${process.env.GITHUB_RUN_NUMBER}` : process.env.GITHUB_REF_NAME
const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
if (!preview && tag !== `v${pkg.version}`) throw new Error('Release tag must match the desktop package version')
const highlights = preview
  ? ''
  : await readFile(new URL(`../../docs/releases/${pkg.version}.md`, import.meta.url), 'utf8')
const assets = (await readdir(release)).filter((file) => /\.(zip|patch|dmg|AppImage|deb|tar\.gz|md)$/.test(file)).sort()
if (!assets.some((file) => /\.(zip|AppImage)$/.test(file))) throw new Error('No desktop download was produced.')
const piDownloads = []
if (!preview) {
  for (const arch of ['arm64', 'armv6']) {
    const file = `Kept-${pkg.version}-pi-${arch}.tar.gz`
    if (!assets.includes(file)) throw new Error(`Missing standalone Pi download: ${file}`)
    piDownloads.push(`[${arch}](https://github.com/${process.env.GITHUB_REPOSITORY}/releases/download/${tag}/${file})`)
  }
}
// Normalize spaces before hashing: GitHub changes them to dots when uploading,
// so checksum entries must use the same names that people actually download.
for (const [index, file] of assets.entries()) {
  const normalized = file.replace(/\s+/g, '.')
  if (normalized === file) continue
  if (assets.includes(normalized)) throw new Error(`Download filenames collide: ${normalized}`)
  await rename(path.join(release, file), path.join(release, normalized))
  assets[index] = normalized
}
const checksums = await Promise.all(
  assets.map(
    async (file) =>
      `${createHash('sha256')
        .update(await readFile(path.join(release, file)))
        .digest('hex')}  ${file}`,
  ),
)
await writeFile(path.join(release, 'SHA256SUMS.txt'), checksums.join('\n') + '\n')
assets.push('SHA256SUMS.txt')
const manifest = preview
  ? ''
  : updateManifest(
      pkg.version,
      JSON.parse(await readFile(new URL('../../docs/releases/updates.json', import.meta.url), 'utf8')),
      assets,
    )
const notes = `## ${preview ? 'Kept Preview' : 'Kept'}

Commit: ${commit}
Workflow: https://github.com/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}

${highlights}

Choose the download matching your computer:
- **Mac Apple Silicon:** ZIP/app or DMG. Intel Macs are not included.
- **Linux x64 or arm64 (such as a Raspberry Pi with a 64-bit system):** AppImage or deb, when present.
- **Portable:** extract the complete portable folder and use its Open Kept launcher. Its Data folder keeps this build’s profiles separate.
${
  preview
    ? ''
    : `- **Standalone Raspberry Pi player:** ${piDownloads.join(' for 64-bit or ')} for 32-bit Raspberry Pi OS (Bookworm or newer). Extract and follow README.md. Includes the web interface and an optional user service.
`
}
Regular previews use their own profile outside the app. Choose Open my library to use the suggested Music folder or Change to pick a different one. Use Add another folder for additional locations. More options lets you start empty or copy a profile. To copy an existing Kept profile, quit Kept first. Files are scanned where they are; audio is not copied. Settings → Library shows the selected folders, and Settings → About the active profile and build.

${process.env.MUSIC_MAC_INCLUDED === 'true' ? macDownloadNotice(process.env.MUSIC_NOTARIZED === 'true', { productName: preview ? 'Kept Preview' : 'Kept' }) : 'This release does not include Mac downloads.'}

Profiles and personal credentials are not included in these downloads.

${manifest}
`
const notesFile = path.join(path.dirname(release), 'release-notes.md')
await writeFile(notesFile, notes)
const gh = (args) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
function findRelease(name) {
  try {
    return JSON.parse(gh(['release', 'view', name, '--json', 'url,assets,body,isDraft,isPrerelease']))
  } catch (error) {
    if (!String(error.stderr).includes('release not found')) throw error
    return undefined
  }
}
const existing = findRelease(tag)
let url
if (existing) {
  // A rerun resumes a partially uploaded release without replacing existing assets.
  const ref = JSON.parse(gh(['api', `repos/${process.env.GITHUB_REPOSITORY}/git/ref/tags/${tag}`]))
  const actual =
    ref.object.type === 'tag'
      ? JSON.parse(gh(['api', `repos/${process.env.GITHUB_REPOSITORY}/git/tags/${ref.object.sha}`])).object.sha
      : ref.object.sha
  if (actual !== commit) throw new Error(`Release ${tag} points to a different commit.`)
  const present = new Set(existing.assets.map((asset) => asset.name))
  const missing = assets.filter((file) => !present.has(file))
  if (missing.length) gh(['release', 'upload', tag, ...missing.map((file) => path.join(release, file))])
  url = existing.url
} else {
  url = gh([
    'release',
    'create',
    tag,
    ...assets.map((file) => path.join(release, file)),
    '--target',
    commit,
    '--title',
    preview ? `Kept Preview · ${commit.slice(0, 7)}` : `Kept ${tag}`,
    '--notes-file',
    notesFile,
    ...(preview ? ['--prerelease', '--latest=false'] : ['--verify-tag']),
  ])
}
console.log(url)
if (process.env.GITHUB_STEP_SUMMARY)
  await appendFile(process.env.GITHUB_STEP_SUMMARY, `## Download\n\n[${preview ? 'Kept Preview' : 'Kept'}](${url})\n`)

if (preview) {
  const run = process.env.GITHUB_RUN_NUMBER
  const current = findRelease(PAGE_TAG)
  if (shouldUpdatePage(current, run)) {
    const published = findRelease(tag)
    if (
      !published ||
      !assets.every((name) => published.assets.some((asset) => asset.name === name && asset.state === 'uploaded'))
    ) {
      throw new Error('Preview upload incomplete. Keeping the previous download page.')
    }
    const page = previewPage(published, {
      run,
      commit,
      mac: process.env.MUSIC_MAC_INCLUDED === 'true',
      linux: process.env.MUSIC_LINUX_INCLUDED === 'true',
      notarized: process.env.MUSIC_NOTARIZED === 'true',
    })
    const pageFile = path.join(path.dirname(release), 'preview-page.md')
    await writeFile(pageFile, page)
    const command = current ? ['edit', PAGE_TAG] : ['create', PAGE_TAG, '--target', commit]
    gh(['release', ...command, '--prerelease', '--latest=false', '--title', 'Kept Preview', '--notes-file', pageFile])
    const pageUrl = `https://github.com/${process.env.GITHUB_REPOSITORY}/releases/tag/${PAGE_TAG}`
    console.log(pageUrl)
    if (process.env.GITHUB_STEP_SUMMARY)
      await appendFile(process.env.GITHUB_STEP_SUMMARY, `[Share Kept Preview](${pageUrl})\n`)
  }
}
