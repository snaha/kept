import { macDownloadNotice } from './mac-distribution.mjs'

export const PAGE_TAG = 'preview'
const MARKER = /^<!-- kept-preview-run: (\d+) -->/

// The release job serializes writers. A slower, older build can still finish last.
export function shouldUpdatePage(current, run) {
  if (!current) return true
  const marker = current.body?.match(MARKER)
  if (!marker || !current.isPrerelease || current.isDraft) {
    throw new Error('Refusing to overwrite an unrelated preview release')
  }
  return Number(marker[1]) <= Number(run)
}

export function previewPage(release, { run, commit, mac, linux, notarized }) {
  if (!release.isPrerelease || release.isDraft || (!mac && !linux)) {
    throw new Error('Expected a published preview with desktop downloads')
  }
  const link = (label, pattern) => {
    const matches = release.assets.filter((asset) => asset.state === 'uploaded' && pattern.test(asset.name))
    if (matches.length !== 1) throw new Error(`Expected one uploaded ${label} download matching ${pattern}`)
    return `[${label}](${matches[0].url})`
  }
  const rows = []
  if (mac) {
    const dmg = link('Download DMG', /\.dmg$/)
    const portable = link('Portable ZIP', /-portable-mac-arm64.*\.zip$/)
    rows.push(`| Mac · Apple Silicon | ${dmg} | ${portable} |`)
  }
  if (linux) {
    const intel = link('AppImage', /^(?!.*-arm64\.).*\.AppImage$/)
    const arm = link('AppImage', /-arm64\.AppImage$/)
    rows.push(
      `| Linux · x64 | ${intel} · ${link('Debian', /_amd64\.deb$/)} | ${link('Portable archive', /-portable-linux-x64\.tar\.gz$/)} |`,
    )
    rows.push(
      `| Linux · ARM64 | ${arm} · ${link('Debian', /_arm64\.deb$/)} | ${link('Portable archive', /-portable-linux-arm64\.tar\.gz$/)} |`,
    )
  }
  const stable = new URL('../latest', release.url).href
  const details = `[Build ${run} · ${commit.slice(0, 7)}](${release.url})`
  const sums = link('SHA-256 checksums', /^SHA256SUMS\.txt$/)
  return `<!-- kept-preview-run: ${run} -->
Try the latest shared build alongside Kept. **Kept Preview** keeps its own library and preferences.

| Your computer | Install | Portable |
| --- | --- | --- |
${rows.join('\n')}

${details} · ${sums} · [Stable Kept](${stable})

For a portable copy, extract the whole archive and use the **Open Kept** launcher. Keep the Data folder with the app.

${mac ? macDownloadNotice(notarized, { productName: 'Kept Preview' }) : ''}

Use the links above for the apps. GitHub’s source archives below belong to this directory page.
`
}
