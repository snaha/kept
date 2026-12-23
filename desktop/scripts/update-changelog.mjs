import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const stableTag = /^v\d+\.\d+\.\d+$/
const byVersion = new Intl.Collator('en', { numeric: true })

export function updateChangelog(markdown, releases, readHighlights, expectedTag) {
  const stable = releases.filter(
    ({ tag_name, draft, prerelease, published_at }) =>
      stableTag.test(tag_name) && !draft && !prerelease && published_at,
  )
  if (expectedTag && !stable.some((release) => release.tag_name === expectedTag)) {
    throw new Error(`Expected published stable release ${expectedTag}. Retry after publication.`)
  }

  for (const { tag_name: tag, html_url: url, published_at: date } of stable) {
    const headings = [...markdown.matchAll(/^## \[(v\d+\.\d+\.\d+)\]\(/gm)]
    if (headings.some(([, version]) => version === tag)) continue
    const highlights = readHighlights(tag).trim()
    if (!highlights) throw new Error(`Missing release highlights for ${tag}`)
    // Nest release-note sections under their version heading.
    const notes = highlights.replace(/^(#{1,5}) /gm, '#$1 ')
    const entry = `## [${tag}](${url}) · ${date.split('T')[0]}\n\n${notes}\n`
    const next = headings.find(([, version]) => byVersion.compare(version, tag) < 0)
    const index = next?.index ?? markdown.length
    markdown = markdown.slice(0, index).trimEnd() + '\n\n' + entry + (next ? '\n' + markdown.slice(index) : '')
  }
  return markdown
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const repo = process.env.GITHUB_REPOSITORY
  const api = (...args) => execFileSync('gh', ['api', ...args], { encoding: 'utf8' })
  const releases = api(
    `repos/${repo}/releases?per_page=100`,
    '--paginate',
    '--jq',
    '.[] | {tag_name, html_url, published_at, draft, prerelease}',
  )
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
  const readHighlights = (tag) =>
    api(
      '-H',
      'Accept: application/vnd.github.raw+json',
      `repos/${repo}/contents/docs/releases/${tag.slice(1)}.md?ref=${tag}`,
    )
  const file = 'CHANGELOG.md'
  const original = readFileSync(file, 'utf8')
  const updated = updateChangelog(original, releases, readHighlights, process.env.EXPECTED_TAG)
  if (updated !== original) writeFileSync(file, updated)
}
