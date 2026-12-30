import assert from 'node:assert/strict'
import test from 'node:test'
import { updateChangelog } from './scripts/update-changelog.mjs'

import { updateManifest } from './scripts/update-manifest.mjs'
import { releaseUrl, targets } from '../shared/updates.js'

const release = (tag) => ({
  tag_name: tag,
  html_url: `https://example.org/releases/tag/${tag}`,
  published_at: '2026-01-03T23:15:00Z',
})
const original = '# Changelog\n\n## [v1.9.0](old) · 2026-01-01\n\nEdited summary.\n'

test('reconcile missing releases in numeric order and keep curated entries on retries', () => {
  const releases = ['v1.8.9', 'v1.10.0', 'v1.9.0', 'v2.0.0', 'v1.10.0'].map(release)
  const reads = []
  const updated = updateChangelog(
    original,
    releases,
    (tag) => {
      reads.push(tag)
      return "## What's new\n\n- New feature\n\n## Upgrading\n\nKeep this.\n"
    },
    'v2.0.0',
  )
  assert.deepEqual(reads, ['v1.8.9', 'v1.10.0', 'v2.0.0'])
  assert.deepEqual(
    [...updated.matchAll(/^## \[(.*?)\]/gm)].map((match) => match[1]),
    ['v2.0.0', 'v1.10.0', 'v1.9.0', 'v1.8.9'],
  )
  assert.ok(updated.includes(original.slice(original.indexOf('## '))))
  assert.ok(updated.includes("## [v1.10.0](https://example.org/releases/tag/v1.10.0) · 2026-01-03\n\n### What's new"))
  assert.ok(updated.endsWith('### Upgrading\n\nKeep this.\n'))
  assert.equal(updateChangelog(updated, releases, assert.fail), updated)
})

test('ignore drafts, previews and unpublished tags and report incomplete publication', () => {
  const releases = [
    { ...release('v2.0.0'), draft: true },
    { ...release('v2.0.1'), prerelease: true },
    { ...release('v2.0.2'), published_at: undefined },
    release('preview-123'),
    release('v2.1.0-beta'),
  ]
  assert.equal(updateChangelog(original, releases, assert.fail), original)
  assert.throws(() => updateChangelog(original, releases, assert.fail, 'v2.0.0'), /Expected published/)
  assert.throws(() => updateChangelog(original, [release('v2.0.0')], () => '  '), /Missing release highlights/)
})

test('stable releases include one verified manual download per installation', () => {
  const version = '1.2.3'
  const history = [{ version, category: 'Playback', text: 'Good --> better' }]
  const files = [
    'Kept-1.2.3-arm64-not-notarized.dmg',
    'Kept-1.2.3.AppImage',
    'Kept-1.2.3-arm64.AppImage',
    'kept-desktop_1.2.3_amd64.deb',
    'kept-desktop_1.2.3_arm64.deb',
    'Kept-stable-abc1234-portable-mac-arm64.zip',
    'Kept-stable-abc1234-portable-linux-arm64.tar.gz',
    'Kept-stable-abc1234-portable-linux-x64.tar.gz',
    'Kept-1.2.3-pi-arm64.tar.gz',
    'Kept-1.2.3-pi-armv6.tar.gz',
  ]
  assert.equal(updateManifest(version, history, files).indexOf('Good -->'), -1)
  assert.throws(() => updateManifest(version, history, files.slice(1)))
  assert.throws(() => updateManifest(version, history, [...files, files[0]]))
  assert.throws(() => updateManifest(version, [], files))
  assert.throws(() => updateManifest(version, [{ ...history[0], text: {} }], files))
  targets.forEach((target, i) =>
    assert.equal(
      releaseUrl(version, target, files[i]),
      'https://github.com/snaha/kept/releases/download/v1.2.3/' + files[i],
    ),
  )
  assert.throws(() => releaseUrl(version, 'mac', files[1]))
  assert.throws(() => releaseUrl(version, 'mac', 'https://example.org'))
  assert.throws(() => releaseUrl('../main', 'mac'))
})
