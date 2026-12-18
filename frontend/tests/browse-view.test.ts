import assert from 'node:assert/strict'
import test from 'node:test'
import { selectBrowseCollections, type BrowseInput } from '../src/lib/browse-view.ts'

const tile = (id: string, kind: 'album' | 'playlist', cover: string) => ({
  id,
  rawId: id,
  source: 'local' as const,
  kind,
  title: id,
  sub: '',
  cover,
  count: 1,
  available: true,
})
const input = (coversOnly: boolean): BrowseInput => ({
  tiles: [tile('covered', 'album', 'cover.jpg'), tile('bare', 'album', ''), tile('mix', 'playlist', '')],
  source: 'all',
  key: '',
  query: '',
  artist: '',
  show: 'all',
  favoritesOnly: false,
  coversOnly,
  sort: 'title',
  direction: 1,
  randomSeed: 0,
  colorOrder: {},
  digActive: false,
  metadata: () => ({ favorite: false, genres: [] }),
  score: () => 1,
  tagged: () => false,
  plays: () => 0,
})

test('covers-only hides albums without cover art and is off by default', () => {
  assert.deepEqual(
    selectBrowseCollections(input(false)).map((t) => t.id),
    ['bare', 'covered', 'mix'],
  )
  assert.deepEqual(
    selectBrowseCollections(input(true)).map((t) => t.id),
    ['covered', 'mix'],
  )
})

test('a Spotify playlist view includes Liked Songs and filters out local and other provider playlists', () => {
  const view = input(true)
  view.source = 'spotify'
  view.tiles = [
    tile('mix', 'playlist', ''),
    { ...tile('other', 'playlist', ''), source: 'plugin:demo' },
    { ...tile('liked', 'playlist', ''), source: 'spotify', title: 'Liked Songs' },
    { ...tile('list', 'playlist', ''), source: 'spotify', title: 'Test list' },
  ]
  assert.deepEqual(
    selectBrowseCollections(view).map((item) => item.id),
    ['liked', 'list'],
  )
  view.query = 'liked'
  assert.deepEqual(
    selectBrowseCollections(view).map((item) => item.id),
    ['liked'],
  )
})

test('random order keeps Dig filters without grouping matches by score', () => {
  const view = input(false)
  view.sort = 'random'
  view.digActive = true
  const shuffled = selectBrowseCollections(view)
  view.score = (item) => (item === shuffled[1] ? 0 : item === shuffled[0] ? 1 : 2)
  assert.deepEqual(selectBrowseCollections(view), [shuffled[0], shuffled[2]])
})

test('date added and play count follow the indicated direction', () => {
  const view = input(false)
  const older = { ...view.tiles[0], addedAt: '2026-01-01' }
  const newer = { ...view.tiles[1], addedAt: '2026-02-01' }
  view.tiles = [newer, older]
  view.plays = (item) => (item === newer ? 2 : 1)
  for (const sort of ['recent', 'plays']) {
    assert.deepEqual(selectBrowseCollections({ ...view, sort, direction: 1 }), [older, newer])
    assert.deepEqual(selectBrowseCollections({ ...view, sort, direction: -1 }), [newer, older])
  }
})

test('newest and most played first keep library and title order for ties', () => {
  const view = input(false)
  view.direction = -1
  const [covered, bare, mix] = view.tiles
  assert.deepEqual(selectBrowseCollections({ ...view, sort: 'recent' }), view.tiles)
  assert.deepEqual(selectBrowseCollections({ ...view, sort: 'plays' }), [bare, covered, mix])
})
