import assert from 'node:assert/strict'
import test from 'node:test'
import { desktopPlan } from './scripts/desktop-plan.mjs'
import { previewPage, shouldUpdatePage } from './scripts/preview-page.mjs'

const checksOnly = { channel: 'preview', mac: false, linux: false, publish: false }
test('a build label requests one revision, never a public release', () => {
  const label = { name: 'build:all' }
  const opened = (labels) => desktopPlan('pull_request', { action: 'opened', pull_request: { labels } })
  assert.deepEqual(opened([]), checksOnly)
  assert.deepEqual(opened([label]), { ...checksOnly, mac: true, linux: true })
  for (const action of ['synchronize', 'reopened']) {
    assert.deepEqual(desktopPlan('pull_request', { action, pull_request: { labels: [label] } }), checksOnly)
  }
  const request = (name) => desktopPlan('pull_request', { action: 'labeled', label: { name } })
  assert.deepEqual(request('build:mac'), { ...checksOnly, mac: true })
  assert.deepEqual(request('build:linux'), { ...checksOnly, linux: true })
  assert.deepEqual(request('build:all'), { ...checksOnly, mac: true, linux: true })
  assert.deepEqual(request('bug'), checksOnly)
})

test('manual sharing requires explicit preview publication, version tags ship both platforms', () => {
  const manual = (publish, channel = 'preview', platforms = 'mac') =>
    desktopPlan('workflow_dispatch', { inputs: { channel, platforms, publish } })
  assert.deepEqual(manual('false'), { ...checksOnly, mac: true })
  assert.deepEqual(manual('true'), { ...checksOnly, mac: true, publish: true })
  assert.deepEqual(manual('true', 'preview', 'linux'), { ...checksOnly, linux: true, publish: true })
  assert.equal(manual('true', 'stable').publish, false)
  assert.deepEqual(desktopPlan('push', {}, 'refs/tags/v1.0.0'), {
    channel: 'stable',
    mac: true,
    linux: true,
    publish: true,
  })
})

const commit = 'abcdef0'
const options = { commit, run: '42', mac: true, linux: false, notarized: false }
const url = 'https://github.com/example/kept/releases/tag/preview-abcdef0-42'
const mac = ['Kept.Preview-arm64-not-notarized.dmg', 'Kept-preview-abcdef0-portable-mac-arm64-not-notarized.zip']
const linux = [
  'Kept.Preview.AppImage',
  'Kept.Preview-arm64.AppImage',
  'kept-preview_1_amd64.deb',
  'kept-preview_1_arm64.deb',
  'Kept-preview-abcdef0-portable-linux-x64.tar.gz',
  'Kept-preview-abcdef0-portable-linux-arm64.tar.gz',
]
const release = (files) => ({
  url,
  isPrerelease: true,
  isDraft: false,
  assets: [...files, 'SHA256SUMS.txt'].map((name) => ({
    name,
    state: 'uploaded',
    url: `${url.replace('/tag/', '/download/')}/${name}`,
  })),
})

test('the permanent page links only the selected desktop downloads and checksums', () => {
  const page = previewPage(release(mac), options)
  assert.match(page, /NOT NOTARIZED/)
  assert.doesNotMatch(page, /Linux/)
  assert.match(page, /example\/kept\/releases\/latest/)
  const linuxPage = previewPage(release(linux), { ...options, mac: false, linux: true })
  assert.doesNotMatch(linuxPage, /Mac|notarized/i)
  assert.match(linuxPage, /Linux · x64 .*Preview\.AppImage.*amd64\.deb.*x64\.tar\.gz/)
  assert.match(linuxPage, /Linux · ARM64 .*arm64\.AppImage.*arm64\.deb.*arm64\.tar\.gz/)
  const both = release([...linux, ...mac])
  const combined = previewPage(both, { ...options, linux: true })
  for (const asset of both.assets) assert.ok(combined.includes(asset.url))
})

test('an incomplete release, stale rerun or unrelated tag cannot replace the public page', () => {
  const partial = release(mac)
  partial.assets[0].state = 'starter'
  assert.throws(() => previewPage(partial, options), /uploaded/)
  assert.throws(() => previewPage(release(mac), { ...options, linux: true }), /uploaded/)
  assert.throws(() => previewPage({ ...release(mac), isDraft: true }, options), /published/)
  const current = { ...release([]), body: previewPage(release(mac), options) }
  assert.equal(shouldUpdatePage(undefined, '42'), true)
  assert.equal(shouldUpdatePage(current, '41'), false)
  assert.equal(shouldUpdatePage(current, '42'), true)
  assert.equal(shouldUpdatePage(current, '100'), true)
  assert.throws(() => shouldUpdatePage({ ...current, body: 'Unrelated release' }, '50'), /overwrite/)
})
