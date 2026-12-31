import { useViewport } from './test-viewport'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, cleanup } from 'vitest-browser-svelte'
import { createRawSnippet, tick } from 'svelte'
import type { SubsonicAPI } from 'subsonic-api'
import { nextSleeve, sleeveChoice } from './sleeve-choice'
import { disposeSleeves } from './sleeves.svelte'
import QueueCover from './queue-cover.svelte'
import {
  coverEditions,
  printChoice,
  regenerateCover,
  selectEdition,
  syncChoices,
  canSaveCover,
} from './sleeve-preferences.svelte'
import { historyTrack, listeningHistory } from './listening-history.svelte'
import { session } from './api.svelte'
import {
  library,
  addCollection,
  grid,
  gridFor,
  playDisplayed,
  pick,
  setMode,
  watchScan,
  expectScan,
  requestScan,
} from './library.svelte'
import {
  catalogSearch,
  startCatalogSearch,
  moreCatalogSearch,
  disposeCatalogSearch,
  captureCatalogSearch,
  restoreCatalogSearch,
} from './catalog-search.svelte'
import { spotify } from './spotify.svelte'
import {
  player,
  play,
  jump,
  next,
  prev,
  setOrder,
  seek,
  pause,
  moveQueue,
  enqueue,
  disposePlayback,
  initPlayback,
  beginCollectionOperation,
} from './player.svelte'
import { readJsonPreference, writePreference, retryPreferences, subscribePreferences } from './preferences'
import { reconcileBrowseOrder, orderedBrowseCollections } from './browse-view'
import { browseItems, registerBrowseSource } from './browse-source'
import { isElementVisible } from './dom'
import { startRuntime } from './runtime'
import { ui, toolbar } from './ui-style.svelte'
import { dig, coverRevision } from './discovery.svelte'
import { artworkFocusScope, restoreFocusOnClose, wrapArtworkTab } from './artwork-focus'
import DigPanel from './DigPanel.svelte'
import { digWall, FULL_MIX } from './mixed-grid.svelte'
import Queue from './Queue.svelte'
import CollectionDetails from './CollectionDetails.svelte'
import Settings from './Settings.svelte'
import AssistantBar from './assistant-bar.svelte'
import { openAssistant } from './assistant.svelte'
import Bar from './Bar.svelte'
import Grid from './Grid.svelte'
import App from '../App.svelte'
import LibraryFolders from './library-folders.svelte'
import { desktop } from './desktop.svelte'
import { jobs, setAnalysisHidden } from './jobs.svelte'
import type { Collection, Track } from './music'

const tile: Collection = {
  id: 'local:album:a',
  rawId: 'a',
  source: 'local',
  kind: 'album',
  title: 'Album',
  sub: 'Artist',
  cover: '',
  count: 2,
  available: true,
}
const track: Track = {
  id: 'local:track:one',
  rawId: 'one',
  source: 'local',
  title: 'Song',
  cover: '',
  available: true,
  duration: 180,
}
const child = (id = 'one', title = 'Song') => ({
  id,
  title,
  albumId: 'a',
  album: 'Album',
  artist: 'Artist',
  duration: 180,
})
const ok = <T>(value: T) => ({ status: 'ok', ...value })
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}
const api = (overrides: Record<string, unknown> = {}) =>
  ({
    getPlaylists: vi.fn(async () => ok({ playlists: { playlist: [] } })),
    getAlbum: vi.fn(async () => ok({ album: { song: [child()] } })),
    getAlbumList2: vi.fn(async () => ok({ albumList2: { album: [] } })),
    search3: vi.fn(async () => ok({ searchResult3: { song: [child()] } })),
    scrobble: vi.fn(async () => ok({})),
    ...overrides,
  }) as unknown as SubsonicAPI
class TestAudio extends EventTarget {
  src = ''
  paused = true
  currentTime = 0
  duration = 180
  volume = 1
  async play() {
    this.paused = false
    this.dispatchEvent(new Event('play'))
  }
  pause() {
    this.paused = true
    this.dispatchEvent(new Event('pause'))
  }
  load() {}
  removeAttribute() {
    this.src = ''
  }
}
beforeEach(() => {
  vi.stubGlobal('Audio', TestAudio)
  session.api = api()
  session.username = crypto.randomUUID()
  session.base = 'http://localhost:1234'
  library.tiles = []
  library.details = undefined
  library.revision = 0
  player.queue = []
  player.index = -1
  player.order = 'normal'
  player.collectionOperations = []
  player.error = ''
  player.loadingCollectionId = ''
  player.queueTab = 'queue'
  player.queueOpen = false
  player.shortcutsOpen = false
})
afterEach(() => {
  cleanup()
  disposeSleeves()
  disposeCatalogSearch()
  disposePlayback()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('catalog generations and asynchronous intent', () => {
  it('reconciles unchanged-query refreshes, removing deleted results and preserving surviving order', async () => {
    startCatalogSearch('song', 'all')
    await vi.waitFor(() => expect(catalogSearch.loading).toBe(false))
    expect(catalogSearch.tracks.map((t) => t.rawId)).toEqual(['one'])
    const response = deferred<ReturnType<typeof ok>>()
    session.api = api({ search3: vi.fn(() => response.promise) })
    startCatalogSearch('song', 'all')
    expect(catalogSearch.tracks.map((t) => t.rawId)).toEqual(['one'])
    response.resolve(ok({ searchResult3: { song: [child('two')] } }))
    await vi.waitFor(() => expect(catalogSearch.loading).toBe(false))
    expect(catalogSearch.tracks.map((t) => t.rawId)).toEqual(['two'])
  })
  it('refreshes all previously loaded pages before pruning and retains their order', async () => {
    const all = Array.from({ length: 120 }, (_, i) => child(String(i), `Song ${i}`))
    let refreshing = false
    const lastPage = deferred<ReturnType<typeof ok>>()
    session.api = api({
      search3: vi.fn(async (request: { songOffset: number; songCount: number }) => {
        if (refreshing && request.songOffset === 50) return lastPage.promise
        return ok({ searchResult3: { song: all.slice(request.songOffset, request.songOffset + request.songCount) } })
      }),
    })
    startCatalogSearch('song', 'all')
    await vi.waitFor(() => expect(catalogSearch.loading).toBe(false))
    moreCatalogSearch()
    await vi.waitFor(() => expect(catalogSearch.loading).toBe(false))
    expect(catalogSearch.tracks).toHaveLength(100)
    const saved = captureCatalogSearch()
    startCatalogSearch('', 'all')
    expect(catalogSearch.tracks).toHaveLength(0)
    restoreCatalogSearch(saved)
    expect(catalogSearch.tracks).toHaveLength(100)
    refreshing = true
    startCatalogSearch('song', 'all') // Cancel a refresh before its debounce resolves.
    startCatalogSearch('song', 'all')
    await new Promise((resolve) => setTimeout(resolve, 180))
    expect(catalogSearch.tracks).toHaveLength(100)
    expect(catalogSearch.loading).toBe(true)
    lastPage.resolve(ok({ searchResult3: { song: all.slice(50, 100) } }))
    await vi.waitFor(() => expect(catalogSearch.loading).toBe(false))
    expect(catalogSearch.tracks.map((t) => t.rawId)).toEqual(all.slice(0, 100).map((t) => t.id))
  })
  it('plays only the filtered wall and scopes song playback to the visible search group', async () => {
    const TOTAL = 7
    const PREVIEW = 5
    const songs = Array.from({ length: TOTAL }, (_, index) => child(String(index), `Song ${index}`))
    session.api = api({ search3: async () => ok({ searchResult3: { song: songs } }) })
    library.mode = 'albums'
    render(Grid, { tiles: [tile, { ...tile, title: 'Other', id: 'other' }], onpick: pick, hidden: false })
    const search = document.querySelector<HTMLInputElement>('[aria-label="Search library"]')!
    search.value = 'Album'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    await tick()
    expect(grid().collections?.map((item) => item.id)).toEqual([tile.id])
    await playDisplayed()
    await vi.waitFor(() => expect(player.playing).toBe(true))
    expect(player.song?.playbackOrigin?.id).toBe(tile.id)
    await vi.waitFor(() => expect(browseItems()).toHaveLength(TOTAL + 1))
    expect(browseItems().map((item) => item.rawId)).toEqual([tile.rawId, ...songs.map((item) => item.id)])
    search.value = 'Song'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    await vi.waitFor(() => expect(document.querySelector('.grid .record-play')).toBeTruthy())
    await vi.waitFor(() => expect(grid().count).toBe(TOTAL))
    expect(player.song?.playbackOrigin?.id).toBe(tile.id)
    expect(document.querySelector('[aria-label="View all results"]')).toBeTruthy()
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await vi.waitFor(() => expect(document.querySelectorAll('.song-row')).toHaveLength(PREVIEW))
    // All results also shows the songs’ parent album.
    expect(grid().count).toBe(PREVIEW + 1)
    document.querySelectorAll<HTMLButtonElement>('.song-row .song')[1].click()
    const previewOrder = [...songs.slice(1, PREVIEW).map((song) => song.id), 'one', songs[0].id]
    await vi.waitFor(() => expect(player.queue.map((song) => song.rawId)).toEqual(previewOrder))
    document.querySelector<HTMLButtonElement>('[aria-label="Song results"] .browse-all')!.click()
    await tick()
    await vi.waitFor(() => expect(grid().count).toBe(TOTAL))
    expect(player.queue).toHaveLength(PREVIEW + 1)
  })

  it('skips a failed upcoming album and unready Spotify results without opening Settings', async () => {
    session.api = api({
      getAlbum: async () => {
        throw new Error('offline')
      },
    })
    const last = { ...track, id: 'later' }
    const unavailable = { ...track, id: 'spotify', source: 'spotify' as const }
    player.view = ''
    await playDisplayed(track, [track, tile, unavailable, last])
    await vi.waitFor(() => expect(player.queue.map((item) => item.id)).toEqual([track.id, last.id]))
    next()
    await vi.waitFor(() => expect(player.playing).toBe(true))
    expect(player.song?.id).toBe(last.id)
    expect(player.view).toBe('')
    await playDisplayed(tile, [tile, track])
    expect(player.error).toContain('offline')
    expect(player.song?.id).toBe(last.id)
  })

  it('mixes incoming song results in shuffle while retaining the played prefix', async () => {
    const second = { ...track, id: 'second' }
    const third = { ...track, id: 'third' }
    vi.spyOn(Math, 'random').mockReturnValue(0)
    setOrder('shuffle', grid)
    await playDisplayed(track, [track, second, third])
    await vi.waitFor(() => expect(player.queue.at(-1)?.id).toBe(third.id))
    next()
    expect(player.song?.id).toBe(third.id)
    prev()
    expect(player.song?.id).toBe(track.id)
    next()
    expect(player.song?.id).toBe(third.id)
  })

  it('keeps the actual song when switching from a blocked shuffle skip to Random', async () => {
    setOrder('shuffle', grid)
    play([track, { ...track, id: 'blocked', available: false }])
    await vi.waitFor(() => expect(player.playing).toBe(true))
    next()
    expect(player.blockedIndex).toBe(1)
    setOrder('random', () => gridFor([tile]))
    expect(player.song?.id).toBe(track.id)
    expect(player.blockedIndex).toBe(-1)
  })

  it.each(['album', 'playlist'] as const)(
    'cycles sort order and plays the shuffled %s wall from the clicked card',
    async (kind) => {
      const TOTAL = 8
      library.mode = kind === 'album' ? 'albums' : 'playlists'
      const tiles = Array.from({ length: TOTAL }, (_, index) => ({
        ...tile,
        kind,
        id: `local:${kind}:${index}`,
        rawId: String(index),
        title: `Item ${index}`,
        count: 1,
      }))
      session.api = api({
        getAlbum: async ({ id }: { id: string }) => ok({ album: { song: [child(id)] } }),
        getPlaylist: async ({ id }: { id: string }) => ok({ playlist: { entry: [child(id)] } }),
      })
      const wall = render(Grid, { tiles, onpick: pick, hidden: false })
      await tick()
      const field = document.querySelector<HTMLInputElement>('[aria-label="Sort library"]')!
      const button = document.querySelector<HTMLButtonElement>('.sort-direction')!
      const ids = () => grid().collections?.map((item) => item.id) ?? []
      const ascending = tiles.map((item) => item.id)
      expect(ids()).toEqual(ascending)
      button.click()
      await tick()
      expect(ids()).toEqual([...ascending].reverse())
      vi.spyOn(Math, 'random').mockReturnValueOnce(0)
      button.click()
      await tick()
      expect(field.value).toBe('Random order')
      const shuffled = ids()
      await wall.rerender({ tiles: [...tiles].reverse() })
      await tick()
      expect(ids()).toEqual(shuffled)
      expect(shuffled).not.toEqual(ascending)
      expect(shuffled).not.toEqual([...ascending].reverse())
      expect([...shuffled].sort()).toEqual(ascending)
      const card = document.querySelectorAll<HTMLElement>('.tile-wrap')[1]
      expect(card.querySelector('.tile')?.getAttribute('data-collection-id')).toBe(shuffled[1])
      card.querySelector<HTMLButtonElement>('.collection-play')!.click()
      const expected = [...shuffled.slice(1), shuffled[0]]
      const queued = () => player.queue.map((song) => song.playbackOrigin?.id)
      await vi.waitFor(() => expect(queued()).toEqual(expected))
      expect(ids()).toEqual(shuffled)
      button.click()
      await tick()
      expect(field.value).toBe('Artist name')
      expect(ids()).toEqual(ascending)
      expect(queued()).toEqual(expected)
    },
  )

  it('queues every displayed album before advancing, starting in the middle and wrapping once', async () => {
    const ALBUMS = 30
    const TRACKS = 10
    const START = 7
    const items = Array.from({ length: ALBUMS }, (_, index) => ({
      ...tile,
      id: `local:album:${index}`,
      rawId: String(index),
      count: TRACKS,
    }))
    session.api = api({
      getAlbum: async ({ id }: { id: string }) =>
        ok({
          album: {
            song: Array.from({ length: TRACKS }, (_, index) => child(`${id}-${index}`)),
          },
        }),
    })
    await playDisplayed(items[START], items)
    const expected = [...items.slice(START), ...items.slice(0, START)]
    items.length = 0
    await vi.waitFor(() => expect(player.queue).toHaveLength(ALBUMS * TRACKS))
    expect(player.index).toBe(0)
    expect(player.queue.map((song) => song.rawId)).toEqual(
      expected.flatMap((item) => Array.from({ length: TRACKS }, (_, index) => `${item.rawId}-${index}`)),
    )
    expect(new Set(player.queue.map((song) => song.queueEntryId)).size).toBe(ALBUMS * TRACKS)
  })

  it('loads the following result when skipping straight through the last buffered track', async () => {
    const LONG_ALBUM = 20
    const song = Array.from({ length: LONG_ALBUM }, (_, index) => child(String(index)))
    session.api = api({ getAlbum: async () => ok({ album: { song } }) })
    await playDisplayed(tile, [tile, track])
    await vi.waitFor(() => expect(player.playing).toBe(true))
    jump(LONG_ALBUM - 1)
    next()
    await vi.waitFor(() => expect(player.song?.id).toBe(track.id))
  })

  it('waits at a displayed album boundary and discards late tracks after replacement', async () => {
    const delayed = deferred<ReturnType<typeof ok>>()
    const getAlbum = vi.fn(() => delayed.promise)
    session.api = api({ getAlbum })
    await playDisplayed(track, [track, tile])
    await vi.waitFor(() => expect(getAlbum).toHaveBeenCalledOnce())
    next()
    play([{ ...track, id: 'replacement' }])
    delayed.resolve(ok({ album: { song: [child('stale')] } }))
    await vi.waitFor(() => expect(player.playing).toBe(true))
    expect(player.queue.map((song) => song.id)).toEqual(['replacement'])
    expect(player.index).toBe(0)
  })

  it('keeps the current song after a seek supersedes a waiting advance', async () => {
    const delayed = deferred<ReturnType<typeof ok>>()
    session.api = api({ getAlbum: () => delayed.promise })
    await playDisplayed(track, [track, tile])
    await vi.waitFor(() => expect(player.playing).toBe(true))
    next()
    await seek(0)
    delayed.resolve(ok({ album: { song: [child('two')] } }))
    await vi.waitFor(() => expect(player.queue).toHaveLength(2))
    expect(player.song?.id).toBe(track.id)
    expect(player.fillingQueue).toBe(false)
  })

  it('advances into a delayed album without losing the previous result', async () => {
    const delayed = deferred<ReturnType<typeof ok>>()
    session.api = api({ getAlbum: () => delayed.promise })
    await playDisplayed(track, [track, { ...tile, available: false }, tile])
    await vi.waitFor(() => expect(player.playing).toBe(true))
    next()
    delayed.resolve(ok({ album: { song: [child('two')] } }))
    await vi.waitFor(() => expect(player.song?.rawId).toBe('two'))
    expect(player.queue.map((song) => song.rawId)).toEqual(['one', 'two'])
  })

  it('a new play selection releases superseded collection loading immediately', async () => {
    const delayed = deferred<ReturnType<typeof ok>>()
    session.api = api({ getAlbum: vi.fn(() => delayed.promise) })
    const old = pick(tile)
    expect(player.requesting).toBe(true)
    play([track])
    expect(player.requesting).toBe(false)
    delayed.resolve(ok({ album: { song: [child('stale')] } }))
    await old
    expect(player.queue.map((t) => t.rawId)).toEqual(['one'])
  })
  it('keeps the successful snapshot on a failed refresh and ignores a superseded response', async () => {
    startCatalogSearch('song', 'all')
    await vi.waitFor(() => expect(catalogSearch.loading).toBe(false))
    const late = deferred<ReturnType<typeof ok>>()
    session.api = api({ search3: vi.fn(() => late.promise) })
    startCatalogSearch('song', 'all')
    await new Promise((resolve) => setTimeout(resolve, 170))
    session.api = api({
      search3: vi.fn(async () => {
        throw new Error('offline')
      }),
    })
    startCatalogSearch('song', 'all')
    await vi.waitFor(() => expect(catalogSearch.loading).toBe(false))
    late.resolve(ok({ searchResult3: { song: [child('stale')] } }))
    await tick()
    expect(catalogSearch.tracks.map((t) => t.rawId)).toEqual(['one'])
    expect(catalogSearch.errors['Local music']).toBe('offline')
  })
  it('keeps loading owned by both queued adds, even while playback is paused', async () => {
    const first = deferred<ReturnType<typeof ok>>(),
      second = deferred<ReturnType<typeof ok>>()
    const load = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    session.api = api({ getAlbum: load })
    const a = addCollection(tile),
      b = addCollection(tile)
    expect(player.collectionOperations).toHaveLength(2)
    await pause()
    expect(player.requesting).toBe(true)
    first.resolve(ok({ album: { song: [child()] } }))
    await a
    expect(player.requesting).toBe(true)
    expect(load).toHaveBeenCalledTimes(2)
    second.resolve(ok({ album: { song: [child('two')] } }))
    await b
    expect(player.requesting).toBe(false)
    expect(player.queue).toHaveLength(2)
    expect(player.playing).toBe(false)
  })
  it('does not append a delayed collection to a replacement queue', async () => {
    const response = deferred<ReturnType<typeof ok>>()
    session.api = api({ getAlbum: vi.fn(() => response.promise) })
    const add = addCollection(tile)
    await tick()
    play([{ ...track, rawId: 'replacement', id: 'local:track:replacement' }])
    response.resolve(ok({ album: { song: [child()] } }))
    await add
    expect(player.queue.map((t) => t.rawId)).toEqual(['replacement'])
    expect(player.requesting).toBe(false)
  })
  it('shows track loading until the last outstanding collection operation finishes', async () => {
    render(Bar, { hidden: false })
    const a = beginCollectionOperation('add', 'a')
    const b = beginCollectionOperation('add', 'b')
    a.finish()
    await tick()
    expect(player.requesting).toBe(true)
    expect(document.querySelector('.playback-status')?.textContent).toContain('Loading tracks')
    b.finish()
    await tick()
    expect(player.requesting).toBe(false)
    expect(document.querySelector('.playback-status')).toBeFalsy()
  })
  it('publishes a revision after a successful refresh even when the collection count stays constant', async () => {
    const before = library.revision
    await setMode('albums', true)
    expect(library.revision).toBeGreaterThan(before)
  })
})

describe('component integration and occurrence identity', () => {
  it('preserves a queue row and keyboard focus after moving a duplicate occurrence', async () => {
    play([track, { ...track, rawId: 'two', id: 'local:track:two' }, track])
    const ids = player.queue.map((t) => t.queueEntryId)
    expect(new Set(ids).size).toBe(3)
    const options = createRawSnippet(() => ({ render: () => '<span></span>' }))
    render(Queue, { onclose: () => {}, options })
    await tick()
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('.track-menu')]
    const selected = buttons[2]
    selected.focus()
    moveQueue(2, 1)
    await tick()
    expect([...document.querySelectorAll('.track-menu')][1]).toBe(selected)
    expect(document.activeElement).toBe(selected)
    expect(player.queue[1].queueEntryId).toBe(ids[2])
    enqueue([track])
    expect(new Set(player.queue.map((t) => t.queueEntryId)).size).toBe(4)
  })
  it('opens and closes queue actions when native popovers are unavailable', async () => {
    const show = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'showPopover')
    const hide = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'hidePopover')
    Object.defineProperty(HTMLElement.prototype, 'showPopover', { value: undefined, configurable: true })
    Object.defineProperty(HTMLElement.prototype, 'hidePopover', { value: undefined, configurable: true })
    try {
      play([track, track])
      const options = createRawSnippet(() => ({ render: () => '<span></span>' }))
      render(Queue, { onclose: () => {}, options })
      await tick()
      const trigger = document.querySelector<HTMLButtonElement>('.track-menu')!
      trigger.click()
      await tick()
      const menu = document.querySelector<HTMLElement>('[data-queue-actions]:not([hidden])')!
      expect(menu).not.toBeNull()
      expect(menu.contains(document.activeElement)).toBe(true)
      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await tick()
      expect(document.activeElement).toBe(trigger)
      expect(menu.hidden).toBe(true)
    } finally {
      if (show) Object.defineProperty(HTMLElement.prototype, 'showPopover', show)
      if (hide) Object.defineProperty(HTMLElement.prototype, 'hidePopover', hide)
    }
  })
  it('refreshes the saved rows when the history tab opens', async () => {
    const context = { id: 'saved', queue: [track], order: 'normal' as const, permutation: [] }
    const entry = { id: 'earlier', playedAt: Date.now(), index: 0, cursor: 0, context }
    let saved = false
    const list = vi.fn(async () => ({ entries: saved ? [entry] : [], total: saved ? 1 : 0, hasMore: false }))
    vi.stubGlobal('musicHistory', { list, write: async () => {}, clear: async () => {} })
    const options = createRawSnippet(() => ({ render: () => '<span></span>' }))
    render(Queue, { onclose: () => {}, options })
    await vi.waitFor(() => expect(list).toHaveBeenCalled())
    saved = true
    document.getElementById('player-tab-history')!.click()
    await vi.waitFor(() => expect(document.querySelector('.recent-song')?.textContent).toContain(track.title))
  })

  it('resolves a visible legacy history row when the native catalog finishes importing', async () => {
    const id = 'asset:fixture:1'
    let ready = false
    let changed: (() => void) | undefined
    const dispose = vi.fn()
    vi.stubGlobal('desktop', { rustEngine: true })
    vi.stubGlobal('musicCatalog', {
      catalogAlbums: vi.fn(),
      playbackLinks: async () => ({ links: { [id]: [{ sourceId: 'kept-native', externalId: id }] }, version: 1 }),
      onChange: (listener: () => void) => {
        changed = listener
        return dispose
      },
    })
    vi.stubGlobal('musicHistory', {
      write: async () => {},
      list: async () => {
        const song = ready ? { ...track, rawId: id, catalogRef: { kind: 'asset', id } } : { ...track, available: false }
        const context = { id: 'legacy', queue: [song], order: 'normal', permutation: [] }
        return {
          entries: [{ id: 'old', context, index: 0, cursor: 0, playedAt: Date.now() }],
          total: 1,
          hasMore: false,
        }
      },
    })
    const options = createRawSnippet(() => ({ render: () => '<span></span>' }))
    const view = render(Queue, { onclose: () => {}, options })
    document.getElementById('player-tab-history')!.click()
    await vi.waitFor(() => expect(listeningHistory.entries[0]?.context.queue[0].available).toBe(false))
    const context = listeningHistory.entries[0].context
    ready = true
    changed?.()
    await vi.waitFor(() => expect(historyTrack(context.queue[0]).available).toBe(true))
    expect(context.queue[0].rawId).toBe(id)
    expect(listeningHistory.entries[0].context).toBe(context)
    view.unmount()
    expect(dispose).toHaveBeenCalled()
  })

  it('windows a large queue and keeps keyboard jumps and removal tied to the real occurrence', async () => {
    const LENGTH = 4000
    const MAX_ROWS = 80
    player.queue = Array.from({ length: LENGTH }, (_, index) => ({
      ...track,
      title: 'Fixture ' + index,
      queueEntryId: 'entry-' + index,
    }))
    const options = createRawSnippet(() => ({ render: () => '<span></span>' }))
    render(Queue, { onclose: () => {}, options })
    await tick()
    const rows = () => document.querySelectorAll<HTMLButtonElement>('.now-playing .select-song')
    expect(rows().length).toBeLessThan(MAX_ROWS)
    const FOCUSED_ROW = 10
    const first = rows()[FOCUSED_ROW]
    first.focus()
    const list = first.closest('.list')!
    list.scrollTop = list.scrollHeight
    list.dispatchEvent(new Event('scroll'))
    await tick()
    player.queue = player.queue.slice(1)
    await tick()
    expect(document.activeElement).toBe(first)
    expect(rows().length).toBeLessThan(MAX_ROWS)
    first.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
    await vi.waitFor(() => expect(document.activeElement?.textContent).toContain('Fixture ' + (LENGTH - 1)))
    const last = rows()[rows().length - 1]
    expect(last).toBe(document.activeElement)
    const row = last.closest('.song')!
    row.querySelector<HTMLButtonElement>('.track-menu')!.click()
    await tick()
    row.querySelector<HTMLButtonElement>('[aria-label^="Remove "]')!.click()
    await tick()
    expect(player.queue.at(-1)?.queueEntryId).toBe('entry-' + (LENGTH - 2))
    expect(rows().length).toBeLessThan(MAX_ROWS)
    rows()[rows().length - 1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))
    await vi.waitFor(() => expect(document.activeElement?.textContent).toContain('Fixture 1'))
  })

  it('restores the queue scroll when enqueue switches away from history', async () => {
    const queueLength = 24
    const scrollPosition = 300
    play(Array.from({ length: queueLength }, () => ({ ...track })))
    const options = createRawSnippet(() => ({ render: () => '<span></span>' }))
    render(Queue, { onclose: () => {}, options })
    await tick()
    const list = document.querySelector<HTMLElement>('.now-playing .list')!
    list.scrollTop = scrollPosition
    expect(list.scrollTop).toBe(scrollPosition)
    document.getElementById('player-tab-history')!.click()
    await tick()
    expect(list.scrollTop).toBe(0)
    enqueue([track])
    await tick()
    await tick()
    expect(player.queueTab).toBe('queue')
    expect(list.scrollTop).toBe(scrollPosition)
  })

  it('shows a numbered fallback for a failed upcoming cover', async () => {
    play([track, { ...track, cover: '/missing-upcoming.png' }])
    const options = createRawSnippet(() => ({ render: () => '<span></span>' }))
    render(Queue, { onclose: () => {}, options })
    await tick()
    const row = document.querySelector('.now-playing .song:not(.current)')!
    row.querySelector('img')!.dispatchEvent(new Event('error'))
    await tick()
    expect(row.querySelector('.empty-art')?.textContent).toBe('2')
    expect(row.querySelector('.empty-art')?.getAttribute('aria-label')).toBe('Artwork unavailable for Song')
  })

  it('replaces failed queue artwork and retries when the cover URL changes', async () => {
    play([{ ...track, cover: '/invalid-queue-cover.png' }])
    const options = createRawSnippet(() => ({ render: () => '<span></span>' }))
    render(Queue, { onclose: () => {}, options })
    await tick()
    const image = document.querySelector<HTMLImageElement>('.now-playing img.detail-cover')!
    image.dispatchEvent(new Event('error'))
    await tick()
    expect(document.querySelector('.now-playing img.detail-cover')).toBeNull()
    expect(document.querySelector('.now-playing .empty-art')?.getAttribute('aria-label')).toBe(
      'Artwork unavailable for Song',
    )
    play([{ ...track, cover: '/replacement-queue-cover.png' }])
    await tick()
    expect(document.querySelector('.now-playing img.detail-cover')?.getAttribute('src')).toBe(
      '/replacement-queue-cover.png',
    )
  })
  it('keeps old five-style choices and cycles through all six sleeves', () => {
    const id = 'local:album:album-2'
    expect(sleeveChoice(id, '').style).toBe('silk')
    expect(sleeveChoice(id, '2:prism')).toEqual({ version: 2, style: 'silk' })
    let saved = '7'
    const cycle = ['press', 'jazz', 'exposure', 'silk', 'landscape', 'orbit', 'press']
    for (const style of cycle) {
      expect(sleeveChoice(id, saved).style).toBe(style)
      saved = nextSleeve(id, saved)
    }
  })

  it('shows album matches beyond the ranked hits and jumps from the filtered list with the album queue intact', async () => {
    session.api = api({
      getAlbum: async () => ok({ album: { song: [child(), child('two', 'Second'), child('three', 'Third')] } }),
    })
    render(CollectionDetails, {
      tile,
      onclose: () => {},
      matches: {
        songs: [],
        sections: [],
        albumMatches: {},
        ranges: {
          one: [],
          two: [
            [0, 60],
            [90, 150],
          ],
        },
      },
    })
    await vi.waitFor(() => expect(document.querySelectorAll('.track-row')).toHaveLength(3))
    expect(document.querySelector('.track-matches span')?.textContent).toBe('0%')
    expect(document.querySelector('.track-matches.strong span')?.textContent).toBe('67%')
    expect(document.querySelectorAll('.unindexed')).toHaveLength(1)
    document.querySelector<HTMLButtonElement>('.search-tracks')?.click()
    await tick()
    const field = document.querySelector<HTMLInputElement>('.track-search input')!
    field.value = 'Second'
    field.dispatchEvent(new Event('input', { bubbles: true }))
    await tick()
    expect(document.querySelectorAll('.track-row')).toHaveLength(1)
    document.querySelectorAll<HTMLButtonElement>('.track-matches button')[1].click()
    await vi.waitFor(() => expect(player.song?.rawId).toBe('two'))
    expect(player.time).toBe(90)
    expect(player.queue.map((t) => t.rawId)).toEqual(['one', 'two', 'three'])
  })
  it('shares generated album art, saves regeneration and keeps the playing occurrence', async () => {
    const alias = 'local:album:server-alias'
    const previous = library.albumIdentities
    library.albumIdentities = new Map([[alias, tile]])
    const song = historyTrack({ ...track, album: tile.title, albumId: alias })
    play([song])
    const occurrence = player.song?.queueEntryId
    const options = createRawSnippet(() => ({ render: () => '<span></span>' }))
    render(Queue, { onclose: () => {}, options })
    render(CollectionDetails, { tile, onclose: () => {} })
    const image = document.querySelector<HTMLImageElement>('.generated img')!
    const current = document.querySelector<HTMLImageElement>('.now-playing img.detail-cover')!
    const change = document.querySelector<HTMLButtonElement>('.regenerate')!
    // The first generated sleeve also pays the worker startup cost on busy runners.
    const SLEEVE_READY_MS = 5_000
    await vi.waitFor(() => expect(image.naturalWidth).toBeGreaterThan(0), { timeout: SLEEVE_READY_MS })
    const first = image.src
    await vi.waitFor(() => expect(current.naturalWidth).toBeGreaterThan(0), { timeout: SLEEVE_READY_MS })
    const small = current.src
    expect(image.naturalWidth).toBe(current.naturalWidth * 2)
    change.click()
    await tick()
    change.click()
    await vi.waitFor(() => expect(image.src).not.toBe(first))
    await vi.waitFor(() => expect(current.src).not.toBe(small))
    await image.decode()
    expect(player.song?.queueEntryId).toBe(occurrence)
    const chosen = image.src
    const bytes = await (await fetch(chosen)).arrayBuffer()
    const account = session.username
    const key = 'music.sleeve.v1:' + JSON.stringify([session.base, account, tile.id])
    expect(localStorage.getItem(key)).toMatch(/^2:[a-z]+$/)
    session.username = crypto.randomUUID()
    await vi.waitFor(() => expect(image.src).toBe(first))
    session.username = account
    await vi.waitFor(() => expect(image.src).toBe(chosen))
    cleanup()
    disposeSleeves()
    render(CollectionDetails, { tile, onclose: () => {} })
    const restored = document.querySelector<HTMLImageElement>('.generated img')!
    await vi.waitFor(() => expect(restored.naturalWidth).toBeGreaterThan(0))
    expect(restored.src).not.toBe(chosen)
    const restoredBytes = await (await fetch(restored.src)).arrayBuffer()
    expect(new Uint8Array(restoredBytes)).toEqual(new Uint8Array(bytes))
    localStorage.removeItem(key)
    library.albumIdentities = previous
  })

  it('drops a stale print when the worker fails and retries the next generation', async () => {
    render(CollectionDetails, { tile, onclose: () => {} })
    const image = document.querySelector<HTMLImageElement>('.generated img')!
    const change = document.querySelector<HTMLButtonElement>('.regenerate')!
    const label = image.alt
    await vi.waitFor(() => expect(image.naturalWidth).toBeGreaterThan(0))
    const first = image.src
    vi.spyOn(Worker.prototype, 'postMessage').mockImplementationOnce(() => {
      throw new Error('Unavailable')
    })
    change.click()
    await vi.waitFor(() => expect(image.alt).toBe(tile.title))
    expect(image.hasAttribute('src')).toBe(false)
    change.click()
    await vi.waitFor(() => expect(image.naturalWidth).toBeGreaterThan(0))
    expect(image.src).not.toBe(first)
    expect(image.alt).toBe(label)
    localStorage.removeItem('music.sleeve.v1:' + JSON.stringify([session.base, session.username, tile.id]))
  })

  it('regenerates a coverless playlist using its own title', async () => {
    const playlist: Collection = { ...tile, id: 'local:playlist:a', kind: 'playlist', title: 'Evening set' }
    render(CollectionDetails, { tile: playlist, onclose: () => {} })
    const image = document.querySelector<HTMLImageElement>('.generated img')!
    await vi.waitFor(() => expect(image.naturalWidth).toBeGreaterThan(0))
    expect(image.alt).toContain(playlist.title)
    const original = image.src
    document.querySelector<HTMLButtonElement>('[aria-label="Regenerate playlist cover"]')!.click()
    await vi.waitFor(() => expect(image.src).not.toBe(original))
    localStorage.removeItem('music.sleeve.v1:' + JSON.stringify([session.base, session.username, playlist.id]))
  })

  it('keeps the previous queue print visible as playback advances', async () => {
    const sleeve = { id: tile.id, title: tile.title }
    const view = render(QueueCover, { sleeve, position: 1, current: true, label: tile.title })
    const image = document.querySelector<HTMLImageElement>('img.detail-cover')!
    await vi.waitFor(() => expect(image.naturalWidth).toBeGreaterThan(0))
    const src = image.src
    await view.rerender({ current: false })
    expect(image.src).toBe(src)
    expect(image.naturalWidth).toBeGreaterThan(0)
  })

  it('resumes visible tiles after a worker failure without scrolling', async () => {
    const tiles = [tile, { ...tile, id: 'local:album:other', title: 'Second print' }]
    const jobs = vi.spyOn(Worker.prototype, 'postMessage').mockImplementationOnce(() => {
      throw new Error('Unavailable')
    })
    render(Grid, { tiles, onpick: pick, hidden: false })
    await vi.waitFor(() => expect(jobs).toHaveBeenCalledTimes(1))
    await new Promise(requestAnimationFrame)
    await new Promise(requestAnimationFrame)
    const titles = () => Array.from(document.querySelectorAll<HTMLImageElement>('.tile img'), (image) => image.alt)
    expect(titles()).toEqual(tiles.map((item) => item.title))
    render(CollectionDetails, { tile, onclose: () => {} })
    await vi.waitFor(() => {
      const images = document.querySelectorAll<HTMLImageElement>('.tile img')
      expect(images).toHaveLength(tiles.length)
      for (const image of images) expect(image.naturalWidth).toBeGreaterThan(0)
      expect(titles()).toEqual(['', ''])
    })
  })

  it('retains original covers and numbered queue placeholders without worker canvas', async () => {
    vi.stubGlobal('OffscreenCanvas', undefined)
    const album = { ...tile, cover: document.createElement('canvas').toDataURL() }
    selectEdition(album.id, 'new')
    try {
      render(CollectionDetails, { tile: album, onclose: () => {} })
      render(Grid, { tiles: [album], onpick: pick, hidden: false })
      const options = createRawSnippet(() => ({ render: () => '<span></span>' }))
      play([{ ...track, albumId: 'local:album:other', cover: '' }])
      render(Queue, { onclose: () => {}, options })
      await tick()
      expect(document.querySelector('.tile img')?.getAttribute('src')).toBe(album.cover)
      expect(document.querySelector('.editions')).toBeNull()
      expect(document.querySelector('.now-playing .empty-art')?.textContent).toBe('1')
    } finally {
      localStorage.removeItem('music.remixes.v1:' + JSON.stringify([session.base, session.username]))
    }
  })

  it('keeps a visible print through a refresh of the same library card', async () => {
    const view = render(Grid, { tiles: [tile], onpick: pick, hidden: false })
    const card = () => document.querySelector<HTMLImageElement>('.tile img')!
    await vi.waitFor(() => expect(card().naturalWidth).toBeGreaterThan(0))
    const src = card().src
    await view.rerender({ tiles: [{ ...tile, sub: 'Updated caption' }] })
    expect(card().src).toBe(src)
    expect(card().naturalWidth).toBeGreaterThan(0)
  })

  it('leaves a real cover alone and cancels an unmounted sleeve', async () => {
    render(CollectionDetails, { tile, onclose: () => {} })
    const stale = document.querySelector<HTMLImageElement>('.generated img')!
    cleanup()
    render(CollectionDetails, { tile: { ...tile, cover: '/cover.png' }, onclose: () => {} })
    await new Promise(requestAnimationFrame)
    expect(stale.hasAttribute('src')).toBe(false)
    expect(document.querySelector('.regenerate')).toBeNull()
  })

  it('restores real artwork when a remix fails to render', async () => {
    const album = { ...tile, cover: document.createElement('canvas').toDataURL() }
    try {
      render(CollectionDetails, { tile: album, onclose: () => {} })
      const job = vi.spyOn(Worker.prototype, 'postMessage')
      for (const attempt of [1, 2]) {
        job.mockImplementationOnce(() => {
          throw new Error('Unavailable')
        })
        document.querySelector<HTMLButtonElement>('.remix')!.click()
        await vi.waitFor(() => expect(job).toHaveBeenCalledTimes(attempt))
        expect(document.querySelector<HTMLImageElement>('.generated img')?.src).toBe(album.cover)
      }
    } finally {
      localStorage.removeItem('music.remixes.v1:' + JSON.stringify([session.base, session.username]))
      disposeSleeves()
    }
  })

  it('retains other tabs’ remixes and only tints editions created after sampling', () => {
    const key = 'music.remixes.v1:' + JSON.stringify([session.base, session.username])
    const other = 'local:album:other'
    try {
      coverEditions(tile.id)
      localStorage.setItem(key, JSON.stringify({ [other]: { latest: 1, current: 1 } }))
      selectEdition(tile.id, 'new')
      selectEdition(tile.id, 'new', 120)
      expect(coverEditions(other)?.current).toBe(1)
      expect(printChoice(tile.id, coverEditions(tile.id))).toMatchObject({ hue: 120 })
      selectEdition(tile.id, 1)
      expect(printChoice(tile.id, coverEditions(tile.id))).toMatchObject({ hue: undefined })
      const saved = JSON.parse(localStorage.getItem(key)!)
      expect(saved[other].current).toBe(1)
      saved[other].current = 0
      localStorage.setItem(key, JSON.stringify(saved))
      syncChoices(new StorageEvent('storage', { key }))
      expect(coverEditions(other)?.current).toBe(0)
    } finally {
      localStorage.removeItem(key)
      disposeSleeves()
    }
  })

  it('keeps unsaved editions when storage recovers on the next remix', () => {
    const key = 'music.remixes.v1:' + JSON.stringify([session.base, session.username])
    try {
      selectEdition(tile.id, 'new')
      vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
        throw new Error('Full')
      })
      selectEdition(tile.id, 'new')
      selectEdition(tile.id, 'new')
      expect(JSON.parse(localStorage.getItem(key)!)[tile.id].latest).toBe(3)
    } finally {
      localStorage.removeItem(key)
      disposeSleeves()
    }
  })

  it('merges another tab’s changes when retrying a failed remix save', () => {
    const key = 'music.remixes.v1:' + JSON.stringify([session.base, session.username])
    const other = 'local:album:other'
    try {
      vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
        throw new Error('Full')
      })
      selectEdition(tile.id, 'new')
      localStorage.setItem(key, JSON.stringify({ [other]: { current: 1, latest: 1 } }))
      syncChoices(new StorageEvent('storage', { key }))
      retryPreferences()
      expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({
        [tile.id]: { current: 1 },
        [other]: { current: 1 },
      })
      localStorage.setItem(key, JSON.stringify({ [tile.id]: { current: 0, latest: 1 } }))
      syncChoices(new StorageEvent('storage', { key }))
      expect(coverEditions(tile.id)?.current).toBe(0)
    } finally {
      localStorage.removeItem(key)
      disposeSleeves()
    }
  })

  it('does not retry a failed regeneration over a newer print from another tab', () => {
    const key = 'music.sleeve.v1:' + JSON.stringify([session.base, session.username, tile.id])
    const newer = '3:jazz'
    try {
      vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
        throw new Error('Full')
      })
      regenerateCover(tile.id)
      localStorage.setItem(key, newer)
      syncChoices(new StorageEvent('storage', { key, newValue: newer }))
      retryPreferences()
      expect(localStorage.getItem(key)).toBe(newer)
      expect(printChoice(tile.id)).toEqual(sleeveChoice(tile.id, newer))
    } finally {
      localStorage.removeItem(key)
      disposeSleeves()
    }
  })

  it('does not save a Spotify remix before the account resolves', () => {
    const previous = spotify.account
    const id = 'spotify:playlist:unresolved'
    try {
      spotify.account = ''
      expect(canSaveCover(id)).toBe(false)
      selectEdition(id, 'new')
      expect(coverEditions(id)).toBeUndefined()
    } finally {
      spotify.account = previous
    }
  })

  it('remixes a local cover with its hue and recalls every edition after reload', async () => {
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#f00'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    const album = { ...tile, cover: canvas.toDataURL() }
    const key = 'music.remixes.v1:' + JSON.stringify([session.base, session.username])
    const detail = () => document.querySelector<HTMLImageElement>('.album-art img.detail-cover, .generated img')!
    const click = async (selector: string) => {
      document.querySelector<HTMLButtonElement>(selector)!.click()
      await tick()
    }
    try {
      render(Grid, { tiles: [album], onpick: pick, hidden: false })
      render(CollectionDetails, { tile: album, onclose: () => {} })
      await detail().decode()
      await click('.remix')
      expect(coverEditions(album.id)?.hue).toBe(0)
      await vi.waitFor(() => expect(detail().naturalWidth).toBeGreaterThan(0))
      const first = detail().src
      await vi.waitFor(() => expect(document.querySelector<HTMLImageElement>('.tile img')?.src).toMatch(/^blob:/))
      await click('.remix')
      await vi.waitFor(() => expect(detail().src).not.toBe(first))
      await click('[aria-label="Previous cover"]')
      expect(detail().src).toBe(first)
      await click('[aria-label="Original cover"]')
      expect(detail().src).toBe(album.cover)
      expect(document.querySelector<HTMLImageElement>('.tile img')?.src).toBe(album.cover)
      cleanup()
      disposeSleeves()
      render(CollectionDetails, { tile: album, onclose: () => {} })
      expect(detail().src).toBe(album.cover)
      await click('[aria-label="Next cover"]')
      await vi.waitFor(() => expect(detail().naturalWidth).toBeGreaterThan(0))
      expect(coverEditions(album.id)).toEqual({ current: 1, latest: 2, hue: 0 })
      const before = await (await fetch(detail().src)).blob()
      cleanup()
      disposeSleeves()
      render(CollectionDetails, { tile: album, onclose: () => {} })
      await vi.waitFor(() => expect(detail().naturalWidth).toBeGreaterThan(0))
      const after = await (await fetch(detail().src)).blob()
      expect(new Uint8Array(await after.arrayBuffer())).toEqual(new Uint8Array(await before.arrayBuffer()))
      await click('.remix')
      const pending = detail()
      await click('[aria-label="Original cover"]')
      await new Promise(requestAnimationFrame)
      expect(pending.hasAttribute('src')).toBe(false)
      expect(detail().src).toBe(album.cover)
    } finally {
      localStorage.removeItem(key)
    }
  })

  it('keeps a Spotify playlist remix private to its account and restores track artwork', async () => {
    const playlist: Collection = {
      ...tile,
      id: 'spotify:playlist:test',
      source: 'spotify',
      kind: 'playlist',
      cover: '/fixture.png',
    }
    const previous = spotify.account
    const account = crypto.randomUUID()
    spotify.account = account
    spotify.connected = true
    vi.stubGlobal('musicProviders', { spotify: { library: async () => ({ tracks: [] }) } })
    try {
      const song = {
        ...track,
        source: 'spotify' as const,
        playbackOrigin: playlist,
        cover: document.createElement('canvas').toDataURL(),
      }
      player.queue = [song]
      player.index = 0
      render(Grid, { tiles: [playlist], onpick: pick, hidden: false })
      const card = () => document.querySelector<HTMLImageElement>('.playlist .tile img')!
      const original = card()
      render(Bar, { hidden: false })
      render(CollectionDetails, { tile: playlist, onclose: () => {} })
      const bar = () => document.querySelector<HTMLImageElement>('.bar .left img')?.getAttribute('src')
      document.querySelector<HTMLButtonElement>('.remix')!.click()
      await vi.waitFor(() => expect(bar()).toMatch(/^blob:/))
      const chosen = bar()
      await vi.waitFor(() => expect(card().getAttribute('src')).toBe(chosen))
      original.dispatchEvent(new Event('load'))
      original.dispatchEvent(new Event('error'))
      expect(card().checkVisibility()).toBe(true)
      expect(card().getAttribute('src')).toBe(chosen)
      spotify.account = crypto.randomUUID()
      await tick()
      expect(bar()).toBe(song.cover)
      expect(card().getAttribute('src')).toBe(playlist.cover)
      spotify.account = account
      await tick()
      expect(bar()).toBe(chosen)
      document.querySelector<HTMLButtonElement>('[aria-label="Original cover"]')!.click()
      await tick()
      expect(bar()).toBe(song.cover)
      expect(card().getAttribute('src')).toBe(playlist.cover)
    } finally {
      spotify.connected = false
      spotify.account = previous
      localStorage.removeItem('music.remixes.v1:' + JSON.stringify(['spotify', account]))
    }
  })

  it('replaces failed album artwork with an accessible placeholder', async () => {
    render(CollectionDetails, { tile: { ...tile, cover: '/invalid-album-cover.png' }, onclose: () => {} })
    await tick()
    const image = document.querySelector<HTMLImageElement>('.album-view img.detail-cover')!
    image.dispatchEvent(new Event('error'))
    await tick()
    expect(document.querySelector('.album-view img.detail-cover')).toBeNull()
    expect(document.querySelector('.album-view .no-art')?.getAttribute('aria-label')).toBe(
      'Artwork unavailable for Album',
    )
  })
  it('ignores late artwork errors after the player and album details close', async () => {
    play([{ ...track, cover: '/late-queue-cover.png' }])
    const options = createRawSnippet(() => ({ render: () => '<span></span>' }))
    render(Queue, { onclose: () => {}, options })
    await tick()
    const queueImage = document.querySelector<HTMLImageElement>('.now-playing img.detail-cover')!
    cleanup()
    render(CollectionDetails, { tile: { ...tile, cover: '/late-album-cover.png' }, onclose: () => {} })
    await tick()
    const albumImage = document.querySelector<HTMLImageElement>('.album-view img.detail-cover')!
    cleanup()
    const warn = vi.spyOn(console, 'warn')
    queueImage.dispatchEvent(new Event('error'))
    albumImage.dispatchEvent(new Event('error'))
    await tick()
    expect(warn).not.toHaveBeenCalled()
  })
  it('refreshes open album details after a revision with an unchanged song count', async () => {
    const getAlbum = vi
      .fn()
      .mockResolvedValueOnce(ok({ album: { song: [child('one', 'Old track')] } }))
      .mockResolvedValueOnce(ok({ album: { song: [child('two', 'Replacement track')] } }))
    session.api = api({ getAlbum })
    render(CollectionDetails, { tile, onclose: () => {} })
    await vi.waitFor(() => expect(document.querySelector('.track-list')?.textContent).toContain('Old track'))
    library.revision++
    await vi.waitFor(() => expect(document.querySelector('.track-list')?.textContent).toContain('Replacement track'))
    expect(document.querySelector('.track-list')?.textContent).not.toContain('Old track')
  })
  it('keeps background ordering stable and applies explicit sort changes', () => {
    const a = tile,
      b = { ...tile, id: 'b' },
      c = { ...tile, id: 'c' }
    const previous = { key: 'sort-a', ids: [a.id, b.id] }
    const next = reconcileBrowseOrder(previous, 'sort-a', [b, c, a])
    expect(orderedBrowseCollections([b, c, a], next).map((t) => t.id)).toEqual([a.id, b.id, c.id])
    const removed = reconcileBrowseOrder(next, 'sort-a', [c, b])
    expect(removed.ids).toEqual([b.id, c.id])
    expect(reconcileBrowseOrder(removed, 'sort-b', [c, b]).ids).toEqual([c.id, b.id])
  })
  it('reads the current browse source synchronously and disposes it', () => {
    let selected = [tile]
    const dispose = registerBrowseSource(() => selected)
    expect(browseItems([])).toEqual([tile])
    selected = []
    expect(browseItems([tile])).toEqual([])
    dispose()
    expect(browseItems([tile])).toEqual([tile])
  })
  it('supports settings focus checks without checkVisibility', () => {
    const button = document.createElement('button')
    document.body.append(button)
    Object.defineProperty(button, 'checkVisibility', { value: undefined })
    expect(isElementVisible(button)).toBe(true)
    button.style.display = 'none'
    expect(isElementVisible(button)).toBe(false)
    button.remove()
  })
})

describe('guarded preferences', () => {
  it('recovers malformed saved JSON and retries failed writes', () => {
    const key = `test:${crypto.randomUUID()}`
    localStorage.setItem(key, '{bad')
    expect(readJsonPreference(key, { enabled: true })).toEqual({ enabled: true })
    let status = ''
    const dispose = subscribePreferences((message) => {
      status = message
    })
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw new Error('quota')
    })
    expect(writePreference(key, 'saved')).toBe(false)
    expect(status).not.toBe('')
    write.mockRestore()
    retryPreferences()
    expect(localStorage.getItem(key)).toBe('saved')
    expect(status).toBe('')
    dispose()
    localStorage.removeItem(key)
  })
})

it('starts side effects once and disposes preference subscriptions and pending playback', async () => {
  const original = ui.components
  const write = vi.spyOn(Storage.prototype, 'setItem')
  const stop = startRuntime()
  expect(startRuntime()).toBe(stop)
  await tick()
  ui.components = original === 'classic' ? 'studio' : 'classic'
  await tick()
  expect(document.documentElement.dataset.components).toBe(ui.components)
  stop()
  const writes = write.mock.calls.length
  ui.components = original
  await tick()
  expect(write.mock.calls).toHaveLength(writes)
  expect(player.pending).toBe(false)
  expect(player.playing).toBe(false)
  stop()
})

describe('review regressions', () => {
  it('retains the cover fingerprint across auth salts and local port changes', () => {
    const cover = (id: string, port: number, salt: string) =>
      `http://127.0.0.1:${port}/rest/getCoverArt?id=${id}&size=512&s=${salt}&t=token`
    expect(coverRevision({ ...tile, cover: cover('album-one', 1234, 'old') })).toBe(
      coverRevision({ ...tile, cover: cover('album-one', 4321, 'new') }),
    )
    expect(coverRevision({ ...tile, cover: cover('album-one', 1234, 'old') })).not.toBe(
      coverRevision({ ...tile, cover: cover('album-two', 1234, 'old') }),
    )
    expect(coverRevision({ ...tile, cover: '/cover-v1.png' })).not.toBe(
      coverRevision({ ...tile, cover: '/cover-v2.png' }),
    )
    expect(coverRevision({ ...tile, cover: 'https://example.com/cover-v1.png' })).not.toBe(
      coverRevision({ ...tile, cover: 'https://example.com/cover-v2.png' }),
    )
  })
  it('appends late songs without removing an inline artist or stealing focus', async () => {
    session.api = api({ search3: async () => ok({ searchResult3: { artist: [{ id: 'one', name: 'Artist' }] } }) })
    render(Grid, { tiles: [], onpick: pick, hidden: false })
    const search = document.querySelector<HTMLInputElement>('[aria-label="Search library"]')!
    search.value = 'Artist'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    const artist = () => document.querySelector<HTMLButtonElement>('[aria-label="Artist results"] button')
    await vi.waitFor(() => expect(artist()).toBeTruthy())
    const original = artist()!
    original.focus()
    catalogSearch.tracks = [track]
    await tick()
    expect(document.querySelector('.song-row')).toBeTruthy()
    expect(document.activeElement).toBe(original)
  })
  it('shows the Spotify retry deadline beside album matches and disables a premature retry', async () => {
    const previous = { connected: spotify.connected, account: spotify.account }
    const retryAfterMs = 60_000
    try {
      Object.assign(spotify, { connected: true, account: 'fixture' })
      vi.stubGlobal('musicProviders', { spotify: { search: async () => ({ retryAfterMs }) } })
      render(Grid, { tiles: [tile], onpick: pick, hidden: false })
      const search = document.querySelector<HTMLInputElement>('[aria-label="Search library"]')!
      search.value = 'Album'
      search.dispatchEvent(new Event('input', { bubbles: true }))
      await vi.waitFor(() =>
        expect(document.querySelector('.search-error')?.textContent).toMatch(/Spotify live search paused.*Retry after/),
      )
      expect(document.querySelector<HTMLButtonElement>('.search-error button')?.disabled).toBe(true)
      expect(document.querySelector('[data-collection-id]')).toBeTruthy()
    } finally {
      Object.assign(spotify, previous)
    }
  })
  it('retries a failed inline song search without losing the matching album', async () => {
    const search3 = vi
      .fn()
      .mockRejectedValueOnce(new Error('Offline'))
      .mockResolvedValue(ok({ searchResult3: { song: [child()] } }))
    session.api = api({ search3 })
    render(Grid, { tiles: [tile], onpick: pick, hidden: false })
    const search = document.querySelector<HTMLInputElement>('[aria-label="Search library"]')!
    search.value = 'Album'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    const retry = () => document.querySelector<HTMLButtonElement>('.search-error button')
    await vi.waitFor(() => expect(retry()).toBeTruthy())
    const cover = document.querySelector('[data-collection-id]')
    expect(cover).toBeTruthy()
    retry()!.click()
    await vi.waitFor(() => expect(document.querySelector('[data-track-id]')).toBeTruthy())
    expect(document.querySelector('[data-collection-id]')).toBe(cover)
    expect(retry()).toBeFalsy()
  })
  it('finishes a slow Dig read when scan progress republishes the same albums', async () => {
    const pending = deferred<ReturnType<typeof ok>>()
    const getAlbum = vi.fn().mockReturnValueOnce(pending.promise).mockRejectedValue(new Error('Restarted'))
    session.api = api({ getAlbum })
    const scanning = library.scan.scanning
    library.scan.scanning = true
    let albums = $state.raw([tile])
    let wall!: ReturnType<typeof digWall>
    const stop = $effect.root(() => {
      wall = digWall(() => ({ albums, mix: FULL_MIX }))
    })
    try {
      await vi.waitFor(() => expect(getAlbum).toHaveBeenCalledOnce())
      library.revision++
      albums = [{ ...tile }]
      await tick()
      pending.resolve(ok({ album: { song: [child()] } }))
      await vi.waitFor(() => expect(wall.items[0]?.id).toBe(track.id))
      expect(getAlbum).toHaveBeenCalledOnce()
    } finally {
      stop()
      library.scan.scanning = scanning
    }
  })
  it('keeps Dig records playable and random scope stable through loading and failed refresh', async () => {
    const getAlbum = vi
      .fn()
      .mockResolvedValueOnce(ok({ album: { song: [child()] } }))
      .mockRejectedValue(new Error('Offline'))
    session.api = api({ getAlbum })
    let wall!: ReturnType<typeof digWall>
    const stop = $effect.root(() => {
      wall = digWall(() => ({ albums: [tile], mix: FULL_MIX }))
    })
    try {
      const key = gridFor(wall.items).key
      await vi.waitFor(() => expect(wall.items[0]?.id).toBe(track.id))
      expect(gridFor(wall.items).key).toBe(key)
      library.revision++
      await tick()
      expect(wall.items[0]?.id).toBe(track.id)
      await vi.waitFor(() => expect(wall.failed).toBe(true))
      expect(wall.items[0]?.id).toBe(track.id)
    } finally {
      stop()
    }
  })
  it('loads an entire wide Dig viewport and follows a jump without scrolling through earlier pages', async () => {
    const TOTAL = 160
    const VISIBLE = 48
    const albums = Array.from({ length: TOTAL }, (_, index) => ({
      ...tile,
      id: 'local:album:' + index,
      rawId: String(index),
    }))
    session.api = api({ getAlbum: async ({ id }: { id: string }) => ok({ album: { song: [child(id)] } }) })
    let wall!: ReturnType<typeof digWall>
    let mix = $state(0)
    const stop = $effect.root(() => {
      wall = digWall(() => ({ albums, mix }))
      wall.visit(0, VISIBLE)
    })
    try {
      await tick()
      mix = FULL_MIX
      await vi.waitFor(() => expect(wall.items[VISIBLE - 1]?.id).toBe('local:track:' + (VISIBLE - 1)))
      wall.visit(TOTAL - 1, TOTAL)
      await vi.waitFor(() => expect(wall.items.at(-1)?.id).toBe('local:track:' + (TOTAL - 1)))
      expect(wall.items[TOTAL / 2]?.id).toBe(albums[TOTAL / 2].id)
    } finally {
      stop()
    }
  })
  it('loads the visible Dig song after unavailable albums are omitted from a songs-only grid', async () => {
    const UNAVAILABLE = 80
    const albums = Array.from({ length: UNAVAILABLE }, (_, index) => ({
      ...tile,
      id: 'unavailable:' + index,
      available: false,
    }))
    albums.push(tile)
    session.api = api()
    let wall!: ReturnType<typeof digWall>
    const stop = $effect.root(() => {
      wall = digWall(() => ({ albums, mix: FULL_MIX }))
      wall.visit(0, 1)
    })
    try {
      await vi.waitFor(() => expect(wall.items.map((item) => item.id)).toEqual([track.id]))
    } finally {
      stop()
    }
  })
  it('keeps failed records in place without reading the whole library during an outage', async () => {
    const TOTAL = 120
    const albums = Array.from({ length: TOTAL }, (_, index) => ({
      ...tile,
      id: 'local:album:' + index,
      rawId: String(index),
    }))
    const getAlbum = vi.fn().mockRejectedValue(new Error('Offline'))
    session.api = api({ getAlbum })
    let wall!: ReturnType<typeof digWall>
    const stop = $effect.root(() => {
      wall = digWall(() => ({ albums, mix: FULL_MIX }))
      wall.visit(0, 1)
    })
    try {
      await vi.waitFor(() => expect(wall.failed).toBe(true))
      expect(wall.cells).toHaveLength(TOTAL)
      expect(wall.items).toHaveLength(TOTAL - getAlbum.mock.calls.length)
      expect(getAlbum.mock.calls.length).toBeLessThan(TOTAL)
      expect(wall.loading).toBe(false)
      getAlbum.mockImplementation(async ({ id }: { id: string }) => ok({ album: { song: [child(id)] } }))
      wall.retry()
      await vi.waitFor(() => expect(wall.items[0]?.id).toBe('local:track:0'))
      expect(wall.failed).toBe(false)
    } finally {
      stop()
    }
  })
  it('drops a delayed Dig song after leaving and retries a failed sample without starting playback', async () => {
    const saved = { ...dig }
    library.mode = 'albums'
    library.source = 'all'
    const second = { ...tile, id: 'local:album:b', rawId: 'b', title: 'Second' }
    const delayed = deferred<ReturnType<typeof ok>>()
    const getAlbum = vi
      .fn()
      .mockReturnValueOnce(delayed.promise)
      .mockRejectedValueOnce(new Error('Offline'))
      .mockResolvedValue(ok({ album: { song: [child('fresh')] } }))
    session.api = api({ getAlbum })
    try {
      dig.open = false
      render(Grid, { tiles: [tile, second], onpick: pick, hidden: false })
      const change = async (name: string) => {
        document.querySelector<HTMLButtonElement>(`.library-modes button[aria-label="${name}"]`)!.click()
        await tick()
      }
      await change('Dig into your music')
      await vi.waitFor(() => expect(getAlbum).toHaveBeenCalledOnce())
      await change('Albums')
      delayed.resolve(ok({ album: { song: [child('stale')] } }))
      await tick()
      expect(browseItems()).toEqual([tile, second])
      await change('Dig into your music')
      await vi.waitFor(() => expect(document.querySelector('.dig-count button')).toBeTruthy())
      expect(browseItems()).toEqual([tile, second])
      document.querySelector<HTMLButtonElement>('.dig-count button')!.click()
      await vi.waitFor(() => expect(browseItems().map((item) => item.rawId)).toEqual(['a', 'fresh']))
      expect(player.queue).toHaveLength(0)
    } finally {
      Object.assign(dig, saved)
    }
  })
  it('limits mood matching to Dig and restores the chosen mood when returning', async () => {
    const saved = { ...dig }
    library.mode = 'albums'
    library.source = 'all'
    library.loading = false
    dig.open = false
    try {
      render(Grid, { tiles: [tile], onpick: () => {}, hidden: false })
      await tick()
      const mode = async (label: string) => {
        document.querySelector<HTMLButtonElement>(`.library-modes [aria-label="${label}"]`)!.click()
        await tick()
      }
      await mode('Dig into your music')
      const trigger = document.querySelector<HTMLButtonElement>('.mood-trigger')!
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      await vi.waitFor(() => expect(document.querySelector('.mood-menu [role="option"]')).toBeTruthy())
      const first = document.querySelectorAll<HTMLElement>('.mood-menu [role="option"]')[1]
      first.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'mouse' }))
      await tick()
      expect(trigger.textContent?.trim()).toBe('Rainy afternoon')
      expect(browseItems()).toHaveLength(0)
      await mode('Albums')
      expect(document.querySelector('.dig-panel')).toBeNull()
      expect(browseItems()).toEqual([tile])
      await mode('Dig into your music')
      expect(document.querySelector('.mood-trigger')?.textContent?.trim()).toBe('Rainy afternoon')
      expect(browseItems()).toHaveLength(0)
    } finally {
      Object.assign(dig, saved)
    }
  })
  it('owns one Dig pointer, commits cancellation and discards an unmounted draft', async () => {
    dig.mood = 50
    dig.energy = 50
    dig.moodOn = false
    const view = render(DigPanel, { mobile: false, sheetOpen: true, fineTune: false, tagged: 1 })
    await tick()
    const map = document.querySelector<HTMLButtonElement>('.mood-map')!
    vi.spyOn(map, 'setPointerCapture').mockImplementation(() => {})
    const bounds = map.getBoundingClientRect()
    const event = (type: string, id: number, x: number) =>
      new PointerEvent(type, {
        bubbles: true,
        pointerId: id,
        button: 0,
        clientX: bounds.left + bounds.width * x,
        clientY: bounds.top + bounds.height * 0.2,
      })
    try {
      map.dispatchEvent(event('pointerdown', 1, 0.6))
      map.dispatchEvent(event('pointermove', 2, 0.9))
      map.dispatchEvent(event('pointerup', 2, 0.9))
      expect(dig.mood).toBe(50)
      map.dispatchEvent(event('pointercancel', 1, 0.6))
      await tick()
      expect(dig.mood).toBe(60)
      map.dispatchEvent(event('pointerdown', 3, 0.8))
      await view.unmount()
      await new Promise(requestAnimationFrame)
      await tick()
      expect(dig.mood).toBe(60)
    } finally {
      dig.mood = 50
      dig.energy = 50
      dig.moodOn = false
    }
  })
  it('isolates covered Grid containers including newly inserted empty-library controls', async () => {
    const grid = render(Grid, { tiles: [tile], onpick: () => {}, hidden: false })
    await tick()
    const opener = document.querySelector<HTMLButtonElement>('.tile')!
    opener.focus()
    opener.click()
    await tick()
    const background = document.querySelector<HTMLElement>('.scroll')!
    const toolbar = document.querySelector<HTMLElement>('.browse')!
    expect(background.inert).toBe(true)
    expect(toolbar.inert).toBe(true)
    expect(document.activeElement?.closest('.album-view')).not.toBeNull()
    // Background catalog changes can insert a whole new control container.
    await grid.rerender({ tiles: [] })
    await tick()
    const empty = document.querySelector<HTMLElement>('.empty-library')!
    expect(empty.inert).toBe(true)
    const reset = empty.querySelector<HTMLButtonElement>('button')!
    reset.focus()
    expect(document.activeElement).not.toBe(reset)
    document.querySelector<HTMLButtonElement>('[aria-label="Back to music"]')!.click()
    await tick()
    expect(background.inert).toBe(false)
    expect(toolbar.inert).toBe(false)
    expect(empty.inert).toBe(false)
    reset.focus()
    expect(document.activeElement).toBe(reset)
  })
  it('keeps analysis visible when the toolbar hides and respects manual minimize across toolbar changes', async () => {
    await useViewport('desktop')
    const previousStatus = jobs.status
    const wasHidden = jobs.analysisHidden
    jobs.status = { mode: 'idle', classes: { analyse: { queued: 1, running: 1, done: 0, failed: 0 } } }
    setAnalysisHidden(false)
    try {
      render(App)
      const card = () => document.querySelector<HTMLElement>('.notification[aria-label="Analyzing songs"]')!
      await vi.waitFor(() => expect(card()).toBeTruthy())
      const menuHidden = () => document.querySelector('.browse')?.classList.contains('hidden')
      const move = (clientY: number, target: EventTarget = window) =>
        target.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', clientY }))
      move(innerHeight / 2)
      await vi.waitFor(() => expect(menuHidden()).toBe(true))
      expect(getComputedStyle(card()).pointerEvents).toBe('auto')
      move(1, card())
      await tick()
      expect(menuHidden()).toBe(true)
      card().querySelector<HTMLButtonElement>('[aria-label="Minimize notifications"]')!.click()
      await tick()
      move(1)
      await tick()
      expect(menuHidden()).toBe(false)
      expect(card().checkVisibility()).toBe(false)
      move(innerHeight / 2)
      await vi.waitFor(() => expect(menuHidden()).toBe(true))
      jobs.status = { mode: 'idle', classes: { analyse: { queued: 0, running: 1, done: 1, failed: 0 } } }
      await tick()
      expect(card().checkVisibility()).toBe(false)
      document.querySelector<HTMLButtonElement>('.notifications .restore')!.click()
      await tick()
      expect(card().checkVisibility()).toBe(true)
      expect(card().textContent).toContain('50%')
    } finally {
      jobs.status = previousStatus
      setAnalysisHidden(wasHidden)
    }
  })

  it('isolates the jobs controls under Queue, artwork and Settings, and Hide leaves library search alone', async () => {
    const previousStatus = jobs.status
    const wasHidden = jobs.analysisHidden
    jobs.status = { mode: 'idle', classes: { analyse: { queued: 1, running: 0, done: 0, failed: 0 } } }
    setAnalysisHidden(false)
    try {
      render(Grid, { tiles: [tile], onpick: () => {}, hidden: false })
      await tick()
      document.querySelector<HTMLButtonElement>('.notification .head')!.click()
      await tick()
      const pause = document.querySelector<HTMLButtonElement>('[aria-label="Pause analysis"]')!
      const hide = document.querySelector<HTMLButtonElement>('[aria-label="Hide analysis progress"]')!
      const expectCovered = async () => {
        await tick()
        pause.focus()
        expect(document.activeElement).not.toBe(pause)
        hide.focus()
        expect(document.activeElement).not.toBe(hide)
      }
      player.queueOpen = true
      await expectCovered()
      player.queueOpen = false
      await tick()
      document.querySelector<HTMLButtonElement>('.tile')!.click()
      await expectCovered()
      library.details = undefined
      player.view = 'settings'
      await expectCovered()
      player.view = ''
      await tick()

      const search = document.querySelector<HTMLInputElement>('[aria-label="Search library"]')!
      const focus = vi.spyOn(search, 'focus')
      hide.focus()
      expect(document.activeElement).toBe(hide)
      hide.click()
      await tick()
      expect(focus).not.toHaveBeenCalled()
      expect(hide.isConnected).toBe(false)
    } finally {
      jobs.status = previousStatus
      setAnalysisHidden(wasHidden)
      player.queueOpen = false
      player.view = ''
      library.details = undefined
    }
  })
  it('keeps the library and details interactive while non-modal shortcuts are open', async () => {
    render(Grid, { tiles: [tile], onpick: () => {}, hidden: false })
    player.shortcutsOpen = true
    await tick()
    const opener = document.querySelector<HTMLButtonElement>('.tile')!
    expect(document.querySelector<HTMLElement>('.scroll')!.inert).toBe(false)
    expect(document.querySelector<HTMLElement>('.browse')!.inert).toBe(false)
    opener.focus()
    expect(document.activeElement).toBe(opener)
    opener.click()
    await tick()
    const details = document.querySelector<HTMLElement>('.album-view')!
    expect(details.inert).toBe(false)
    const back = details.querySelector<HTMLButtonElement>('[aria-label="Back to music"]')!
    back.focus()
    expect(document.activeElement).toBe(back)
    back.click()
    await tick()
    expect(document.querySelector('.album-view')).toBeNull()
    player.shortcutsOpen = false
  })
  it('restores playback focus when the artwork opener has been removed', async () => {
    const opener = document.createElement('button')
    const overlay = document.createElement('section')
    const close = document.createElement('button')
    overlay.append(close)
    const fallback = document.createElement('button')
    fallback.className = 'bar-toggle'
    document.body.append(opener, overlay, fallback)
    try {
      opener.focus()
      const dispose = artworkFocusScope(overlay)
      await tick()
      opener.remove()
      dispose()
      overlay.remove()
      await tick()
      expect(document.activeElement).toBe(fallback)
    } finally {
      opener.remove()
      overlay.remove()
      fallback.remove()
    }
  })
  it('restores playback focus when artwork mounts without a focused opener', async () => {
    const overlay = document.createElement('section')
    const close = document.createElement('button')
    overlay.append(close)
    const fallback = document.createElement('button')
    fallback.className = 'bar-toggle'
    document.body.append(overlay, fallback)
    try {
      ;(document.activeElement as HTMLElement)?.blur()
      expect(document.activeElement).toBe(document.body)
      const dispose = artworkFocusScope(overlay)
      await tick()
      expect(document.activeElement).toBe(close)
      dispose()
      overlay.remove()
      await tick()
      expect(document.activeElement).toBe(fallback)
    } finally {
      overlay.remove()
      fallback.remove()
    }
  })
  it('wraps artwork Tab boundaries without taking ownership from a native dialog', async () => {
    const background = document.createElement('div')
    background.inert = true
    background.append(document.createElement('button'))
    const overlay = document.createElement('section')
    overlay.className = 'artwork-view'
    const first = document.createElement('button')
    overlay.append(first)
    const last = document.createElement('button')
    const dialog = document.createElement('dialog')
    dialog.append(document.createElement('button'))
    document.body.append(background, overlay, last, dialog)
    try {
      last.focus()
      const forward = new KeyboardEvent('keydown', { key: 'Tab', cancelable: true })
      wrapArtworkTab(forward)
      expect(forward.defaultPrevented).toBe(true)
      expect(document.activeElement).toBe(first)
      const backward = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, cancelable: true })
      wrapArtworkTab(backward)
      expect(backward.defaultPrevented).toBe(true)
      expect(document.activeElement).toBe(last)
      dialog.showModal()
      const native = new KeyboardEvent('keydown', { key: 'Tab', cancelable: true })
      wrapArtworkTab(native)
      expect(native.defaultPrevented).toBe(false)
      expect(dialog.contains(document.activeElement)).toBe(true)
    } finally {
      dialog.close()
      dialog.remove()
      background.remove()
      overlay.remove()
      last.remove()
    }
  })
  it('restores the artwork opener without scrolling and yields to a competing focus owner', async () => {
    const opener = document.createElement('button')
    const overlay = document.createElement('section')
    const close = document.createElement('button')
    overlay.append(close)
    const next = document.createElement('button')
    document.body.append(opener, overlay, next)
    try {
      opener.focus()
      const restore = vi.spyOn(opener, 'focus')
      const dispose = artworkFocusScope(overlay)
      await tick()
      expect(document.activeElement).toBe(close)
      dispose()
      await tick()
      expect(document.activeElement).toBe(opener)
      expect(restore).toHaveBeenLastCalledWith({ preventScroll: true })
      const superseded = artworkFocusScope(overlay)
      next.focus()
      await tick()
      expect(document.activeElement).toBe(next)
      superseded()
      await tick()
      expect(document.activeElement).toBe(next)
      opener.focus()
      const canceled = artworkFocusScope(overlay)
      canceled()
      await tick()
      expect(document.activeElement).toBe(opener)
    } finally {
      opener.remove()
      overlay.remove()
      next.remove()
    }
  })
  it('restores a nested artwork opener and never takes focus from an already open native dialog', async () => {
    const lower = document.createElement('section')
    const lowerButton = document.createElement('button')
    lower.append(lowerButton)
    const upper = document.createElement('section')
    const upperButton = document.createElement('button')
    upper.append(upperButton)
    const dialog = document.createElement('dialog')
    const input = document.createElement('input')
    dialog.append(input)
    document.body.append(lower, upper, dialog)
    try {
      const disposeLower = artworkFocusScope(lower)
      await tick()
      expect(document.activeElement).toBe(lowerButton)
      const disposeUpper = artworkFocusScope(upper)
      await tick()
      expect(document.activeElement).toBe(upperButton)
      disposeUpper()
      upper.remove()
      await tick()
      expect(document.activeElement).toBe(lowerButton)
      dialog.showModal()
      input.focus()
      const disposeCovered = artworkFocusScope(lower)
      await tick()
      expect(document.activeElement).toBe(input)
      disposeCovered()
      disposeLower()
      await tick()
      expect(document.activeElement).toBe(input)
    } finally {
      dialog.close()
      dialog.remove()
      lower.remove()
      upper.remove()
    }
  })
  it('explains an empty playlist source and offers retry on failure', async () => {
    library.mode = 'playlists'
    library.error = ''
    library.loading = false
    try {
      render(Grid, { tiles: [], onpick: () => {}, hidden: false })
      await tick()
      const empty = document.querySelector('.empty-library')!
      expect(empty.textContent).toContain('No playlists yet')
      expect(empty.textContent).not.toContain('Reset filters')
      library.error = 'Offline'
      await tick()
      expect(empty.querySelector('button')?.textContent).toBe('Retry')
    } finally {
      library.mode = 'albums'
      library.error = ''
    }
  })
  it('keeps a playlist identifiable when its artwork fails and retries a replacement URL', async () => {
    localStorage.setItem('grid.details', '0')
    library.mode = 'playlists'
    const playlist: Collection = { ...tile, kind: 'playlist', id: 'local:playlist:a', cover: '/missing-art.png' }
    try {
      const view = render(Grid, { tiles: [playlist], onpick: () => {}, hidden: false })
      const caption = document.querySelector<HTMLElement>('.tile-info')!
      const failed = document.querySelector<HTMLImageElement>('.tile img')!
      failed.dispatchEvent(new Event('error'))
      await vi.waitFor(() => {
        expect(failed.checkVisibility()).toBe(false)
        expect(getComputedStyle(caption).opacity).toBe('1')
      })
      const cover = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>'
      await view.rerender({ tiles: [{ ...playlist, cover }] })
      const replacement = document.querySelector<HTMLImageElement>('.tile img')!
      await replacement.decode()
      failed.dispatchEvent(new Event('error'))
      expect(replacement.checkVisibility()).toBe(true)
    } finally {
      library.mode = 'albums'
      localStorage.removeItem('grid.details')
    }
  })
  it.each([
    ['album', '0'],
    ['album', '1'],
    ['playlist', '0'],
    ['playlist', '1'],
  ] as const)(
    'keeps the same horizontal and vertical gap for %s with caption preference %s',
    async (kind, preference) => {
      localStorage.setItem('grid.details', preference)
      library.mode = kind === 'album' ? 'albums' : 'playlists'
      const tiles = ['a', 'b', 'c'].map((rawId) => ({
        ...tile,
        kind,
        rawId,
        id: `local:${kind}:${rawId}`,
        title: 'A deliberately long collection title that exceeds the cover width',
      }))
      try {
        render(Grid, { tiles, onpick: () => {}, hidden: false })
        await tick()
        const wall = document.querySelector<HTMLElement>('.grid')!
        wall.style.setProperty('--cols', '2')
        wall.style.width = '390px'
        wall.style.minHeight = '844px'
        const [first, second, third] = Array.from(wall.querySelectorAll('.tile-wrap'), (card) =>
          card.getBoundingClientRect(),
        )
        const caption = wall.querySelector<HTMLElement>('.tile-info')!
        const title = caption.querySelector<HTMLElement>('.tile-title')!
        expect(title.firstChild?.textContent).toBe(tiles[0].title)
        expect(title.querySelector('small')?.textContent).toBe(tile.sub)
        expect(title.clientWidth).toBeGreaterThan(0)
        expect(caption.getBoundingClientRect().width).toBeLessThanOrEqual(first.width)
        expect(title.scrollWidth).toBeGreaterThan(title.clientWidth)
        expect(getComputedStyle(title).textOverflow).toBe('ellipsis')
        const labelled = preference === '1'
        expect(wall.classList.contains('captions')).toBe(labelled)
        if (labelled) expect(caption.getBoundingClientRect().top).toBeCloseTo(first.bottom)
        const bottom = labelled ? caption.getBoundingClientRect().bottom : first.bottom
        expect(Math.abs(third.top - bottom - (second.left - first.right))).toBeLessThan(1)
      } finally {
        library.mode = 'albums'
        localStorage.removeItem('grid.details')
      }
    },
  )
  function coverFixture() {
    class TestImage extends EventTarget {
      static started: TestImage[] = []
      onload?: () => void
      onerror?: () => void
      #src = ''
      get src() {
        return this.#src
      }
      set src(value: string) {
        this.#src = value
        if (value) TestImage.started.push(this)
      }
    }
    vi.stubGlobal('Image', TestImage)
    const many = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        ...tile,
        id: `local:album:${i}`,
        rawId: String(i),
        title: `Album ${i}`,
        cover: `/cover-${i}.png`,
      }))
    return { TestImage, many }
  }
  it.each(['pause', 'error'])('on a Pi, one cover warmer yields during underruns and resumes after %s', async (end) => {
    const { TestImage, many } = coverFixture()
    const COUNT = 240
    const outputs: PlaybackAudio[] = []
    class PlaybackAudio extends TestAudio {
      readyState: number = HTMLMediaElement.HAVE_FUTURE_DATA
      constructor() {
        super()
        outputs.push(this)
      }
    }
    vi.stubGlobal('desktop', { limitCoverWarming: true })
    vi.stubGlobal('Audio', PlaybackAudio)
    initPlayback()
    const audio = outputs[0]
    await audio.play()
    const view = render(Grid, { tiles: many(COUNT), onpick: () => {}, hidden: false })
    await tick()
    expect(TestImage.started).toHaveLength(1)
    // A buffered network stall can be followed by a real underrun without a new playing event.
    audio.dispatchEvent(new Event('stalled'))
    TestImage.started[0].onload!()
    await tick()
    expect(TestImage.started).toHaveLength(2)
    audio.readyState = HTMLMediaElement.HAVE_CURRENT_DATA
    audio.dispatchEvent(new Event('waiting'))
    TestImage.started[1].onload!()
    await tick()
    expect(TestImage.started).toHaveLength(2)
    const replacement = many(COUNT).map((item) => ({ ...item, cover: '/new' + item.cover }))
    await view.rerender({ tiles: replacement })
    await tick()
    expect(TestImage.started).toHaveLength(2)
    expect(document.querySelector<HTMLImageElement>('.tile img')?.src).toContain('/new/cover-')
    audio.readyState = HTMLMediaElement.HAVE_FUTURE_DATA
    audio.dispatchEvent(new Event('playing'))
    await tick()
    const AFTER_RECOVERY = 3
    expect(TestImage.started).toHaveLength(AFTER_RECOVERY)
    expect(TestImage.started[2].src).toContain('/new/cover-')
    audio.readyState = HTMLMediaElement.HAVE_CURRENT_DATA
    audio.dispatchEvent(new Event('stalled'))
    TestImage.started[2].onerror!()
    await tick()
    expect(TestImage.started).toHaveLength(AFTER_RECOVERY)
    if (end === 'pause') audio.pause()
    else audio.dispatchEvent(new Event('error'))
    await tick()
    expect(TestImage.started).toHaveLength(AFTER_RECOVERY + 1)
    await view.unmount()
    expect(TestImage.started.at(-1)?.src).toBe('')
  })
  it('on a Pi, lets the current cover finish during full search and resumes warming on return', async () => {
    const { TestImage, many } = coverFixture()
    const COUNT = 240
    vi.stubGlobal('desktop', { limitCoverWarming: true })
    session.api = api({ search3: async () => ok({ searchResult3: {} }) })
    render(Grid, { tiles: many(COUNT), onpick: () => {}, hidden: false })
    const search = document.querySelector<HTMLInputElement>('[aria-label="Search library"]')!
    search.value = 'Album'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    await tick()
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await tick()
    expect(document.querySelector('.grid')).toBeFalsy()
    TestImage.started[0].onload!()
    await tick()
    expect(TestImage.started).toHaveLength(1)
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await tick()
    expect(document.querySelector('.grid')).toBeTruthy()
    expect(TestImage.started).toHaveLength(2)
  })
  it('on a Pi, finishes warming the mounted rows and follows a jump without draining the library', async () => {
    const { TestImage, many } = coverFixture()
    const COUNT = 5000
    vi.stubGlobal('desktop', { limitCoverWarming: true })
    const view = render(Grid, { tiles: many(COUNT), onpick: () => {}, hidden: false })
    await tick()
    const mounted = document.querySelectorAll('.tile-wrap').length
    expect(mounted).toBeGreaterThan(0)
    expect(mounted).toBeLessThan(COUNT)
    for (let i = 0; i < mounted; i++) {
      TestImage.started[i].onload!()
      await tick()
    }
    expect(TestImage.started).toHaveLength(mounted)
    const scroller = document.querySelector<HTMLElement>('.scroll')!
    scroller.scrollTop = scroller.scrollHeight / 2
    scroller.dispatchEvent(new Event('scroll'))
    await tick()
    expect(TestImage.started).toHaveLength(mounted + 1)
    const next = TestImage.started[mounted].src
    const tile = scroller.querySelector<HTMLElement>(`.tile:has(img[src="${next}"])`)
    expect(tile).toBeTruthy()
    const bounds = tile!.getBoundingClientRect()
    expect(bounds.bottom).toBeGreaterThan(scroller.getBoundingClientRect().top)
    expect(bounds.top).toBeLessThan(scroller.getBoundingClientRect().bottom)
    await view.unmount()
    expect(TestImage.started[mounted].src).toBe('')
  })
  it('mounts a bounded window of a large library and warms covers through one deduplicated pool', async () => {
    const { TestImage, many } = coverFixture()
    const view = render(Grid, { tiles: many(5000), onpick: () => {}, hidden: false })
    await tick()
    expect(document.querySelectorAll('.tile-wrap').length).toBeGreaterThan(0)
    expect(document.querySelectorAll('.tile-wrap').length).toBeLessThan(400)
    expect(TestImage.started.length).toBe(6)
    await view.rerender({ tiles: many(4000) })
    await tick()
    await view.rerender({ tiles: many(3000) })
    await tick()
    expect(TestImage.started.length).toBe(6) // refreshed lists reuse the pool instead of starting six more loads each
    const index = (src: string) => Number(/cover-(\d+)\.png/.exec(src)![1])
    const scroller = document.querySelector<HTMLElement>('.scroll')!
    const covered = () => [...document.querySelectorAll<HTMLImageElement>('.tile img')].map((image) => index(image.src))
    expect(covered()).toContain(0) // tiles near the viewport show their cover before any warmer load finishes
    document.querySelector<HTMLImageElement>('.tile img')!.dispatchEvent(new Event('load'))
    scroller.scrollTop = scroller.clientHeight + 200
    scroller.dispatchEvent(new Event('scroll'))
    await tick()
    expect(covered()).toContain(0) // a cover that loaded through its tile stays once the tile leaves the near band
    const onScreen = [...document.querySelectorAll<HTMLElement>('.tile')]
      .filter((tile) => {
        const r = tile.getBoundingClientRect()
        return r.bottom > 0 && r.top < scroller.clientHeight
      })
      .map((tile) => index(tile.querySelector('img')!.src))
    expect(onScreen.length).toBeGreaterThan(0)
    expect(onScreen).not.toContain(0)
    TestImage.started[0].onload!()
    await tick()
    expect(TestImage.started.length).toBe(7)
    expect(new Set(TestImage.started.map((image) => image.src)).size).toBe(7)
    expect(onScreen).toContain(index(TestImage.started[6].src)) // the next warm is the nearest to the scroll position, not the next in library order
    await view.unmount()
    await tick()
    expect(TestImage.started.slice(1).every((image) => image.src === '')).toBe(true) // unmount releases the loads still in flight
  })
  it('reveals the playing album from a matching search and restores the previous query and Dig settings', async () => {
    const ALBUM_COUNT = 240
    const PLAYING_INDEX = 150
    const MOOD = 70
    const albums = Array.from({ length: ALBUM_COUNT }, (_, index) => ({
      ...tile,
      id: `local:album:${index}`,
      rawId: String(index),
      title: `Album ${index}`,
    }))
    library.mode = 'albums'
    library.loading = false
    const view = render(Grid, { tiles: albums, activeId: albums[PLAYING_INDEX].id, onpick: () => {}, hidden: false })
    await tick()
    const search = document.querySelector<HTMLInputElement>('[aria-label="Search library"]')!
    search.value = 'Album 150'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    dig.moodOn = true
    dig.mood = MOOD
    await tick()
    search.blur()
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true }))
    await vi.waitFor(() =>
      expect(document.activeElement?.getAttribute('data-collection-id')).toBe(albums[PLAYING_INDEX].id),
    )
    expect(search.value).toBe('')
    expect(dig.moodOn).toBe(false)
    const bounds = document.activeElement!.getBoundingClientRect()
    expect(bounds.top).toBeGreaterThanOrEqual(0)
    expect(bounds.bottom).toBeLessThanOrEqual(innerHeight)
    const back = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent === 'Return to previous view',
    )!
    back.click()
    await vi.waitFor(() => expect(search.value).toBe('Album 150'))
    expect(dig.moodOn).toBe(true)
    expect(dig.mood).toBe(MOOD)
    expect(document.activeElement).toBe(search)
    await view.unmount()
    dig.moodOn = false
  })
  it.each(['wheel', 'keyboard', 'album'])(
    'cancels a pending reveal on competing %s intent before albums arrive',
    async (intent) => {
      const ALBUM_COUNT = 240
      const result = deferred<ReturnType<typeof ok>>()
      session.api = api({ getAlbumList2: vi.fn(() => result.promise) })
      const playlist = { ...tile, id: 'local:playlist:p', kind: 'playlist' as const }
      const target = { ...tile, id: 'local:album:z', title: 'Z album' }
      const albums = [
        ...Array.from({ length: ALBUM_COUNT }, (_, index) => ({ ...tile, id: `local:album:${index}` })),
        target,
      ]
      library.mode = 'playlists'
      library.loading = false
      const view = render(Grid, { tiles: [playlist], activeId: target.id, onpick: () => {}, hidden: false })
      await tick()
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true }))
      await tick()
      const scroller = document.querySelector<HTMLElement>('.scroll')!
      if (intent === 'wheel') scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: 1 }))
      else if (intent === 'keyboard')
        scroller.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
      else {
        library.details = playlist
        await tick()
      }
      // Publish the destination while the fetch is still pending: settling the fetch cannot cancel this test's reveal.
      await view.rerender({ tiles: albums })
      expect(library.loading).toBe(true)
      await new Promise(requestAnimationFrame)
      await new Promise(requestAnimationFrame)
      expect(scroller.scrollTop).toBe(0)
      expect(document.activeElement?.getAttribute('data-collection-id')).not.toBe(target.id)
      result.resolve(ok({ albumList2: { album: [] } }))
      await vi.waitFor(() => expect(library.loading).toBe(false))
      await view.unmount()
      library.details = undefined
    },
  )
  it('syncs a phone favorite once and retains it locally on failure', async () => {
    await useViewport('phone')
    const request = deferred<ReturnType<typeof ok>>()
    const star = vi.fn(() => request.promise)
    const unstar = vi.fn()
    session.api = api({ star, unstar })
    render(Bar, { hidden: false })
    play([{ ...track, playbackOrigin: tile }])
    await tick()
    document.querySelector<HTMLButtonElement>('.bar-toggle')!.click()
    await tick()
    const button = document.querySelector<HTMLButtonElement>('#mobile-song [aria-label="Add to favorites"]')!
    button.click()
    await tick()
    expect(button.getAttribute('aria-busy')).toBe('true')
    button.click()
    expect(star).toHaveBeenCalledExactlyOnceWith({ albumId: tile.rawId })
    expect(unstar).not.toHaveBeenCalled()
    request.reject(new Error('offline'))
    await vi.waitFor(() =>
      expect(document.querySelector('#mobile-song [role="status"]')?.textContent).toContain('retry syncing'),
    )
    expect(button.getAttribute('aria-pressed')).toBe('true')
    expect(button.getAttribute('aria-busy')).toBe('false')
    document.querySelector<HTMLButtonElement>('.bar-toggle')!.click()
    await tick()
  })
  it('shows the selected remix and restores the original in phone Now Playing', async () => {
    await useViewport('phone')
    const cover = document.createElement('canvas').toDataURL()
    const album = { ...tile, cover }
    const image = (selector: string) => document.querySelector<HTMLImageElement>(selector)?.src
    const key = 'music.remixes.v1:' + JSON.stringify([session.base, session.username])
    try {
      render(Bar, { hidden: false })
      play([{ ...track, cover, playbackOrigin: album }])
      await tick()
      document.querySelector<HTMLButtonElement>('.bar-toggle')!.click()
      await tick()
      expect(image('#mobile-song img')).toBe(cover)
      selectEdition(album.id, 'new')
      await vi.waitFor(() => expect(image('#mobile-song img')).toMatch(/^blob:/))
      await vi.waitFor(() => expect(image('.bar .left img')).toMatch(/^blob:/))
      selectEdition(album.id, 0)
      await tick()
      expect(image('#mobile-song img')).toBe(cover)
      expect(image('.bar .left img')).toBe(cover)
    } finally {
      cleanup()
      disposeSleeves()
      localStorage.removeItem(key)
    }
  })
  it('keeps phone transport usable without album metadata and follows the current queue entry', async () => {
    await useViewport('phone')
    render(Grid, { tiles: [], onpick: () => {}, hidden: true })
    render(Bar, { hidden: true })
    play([track, { ...track, title: 'Second song', id: 'local:track:second' }])
    await tick()
    document.querySelector<HTMLButtonElement>('.bar-toggle')!.click()
    await tick()
    expect(document.querySelector('#mobile-song h1')?.textContent).toBe(track.title)
    expect(document.querySelector('#mobile-song .album')).toBeNull()
    expect(document.querySelector<HTMLElement>('.scroll')!.inert).toBe(true)
    document.querySelector<HTMLButtonElement>('.bar [aria-label="Next track"]')!.click()
    await vi.waitFor(() => expect(document.querySelector('#mobile-song h1')?.textContent).toBe('Second song'))
    const previous = document.querySelector<HTMLButtonElement>('.bar [aria-label="Previous track"]')!
    expect(previous.offsetWidth).toBeGreaterThan(0)
    previous.click()
    await vi.waitFor(() => expect(document.querySelector('#mobile-song h1')?.textContent).toBe(track.title))
    document.querySelector<HTMLButtonElement>('.bar .key')!.click()
    await tick()
    expect(document.querySelector('#mobile-song')).toBeNull()
    expect(document.querySelector('.now-playing')).toBeTruthy()
  })

  it('follows playback only in details opened from the bar, ignoring late tracks and preserving transport focus', async () => {
    await useViewport('desktop')
    const second = { ...tile, id: 'local:album:b', rawId: 'b', title: 'Second album' }
    const delayed = deferred<ReturnType<typeof ok>>()
    session.api = api({
      getAlbum: ({ id }: { id: string }) =>
        id === tile.rawId ? delayed.promise : Promise.resolve(ok({ album: { song: [child('two', 'Second song')] } })),
    })
    const firstSong = { ...track, playbackOrigin: tile }
    const secondSong = { ...track, id: 'local:track:two', rawId: 'two', playbackOrigin: second }
    const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!
    const details = () => document.querySelector('.album-view')
    render(Grid, { tiles: [tile, second], onpick: () => {}, hidden: false })
    render(Bar, { hidden: false })
    play([firstSong, secondSong])
    await tick()
    const bar = button('.bar-toggle')
    bar.click()
    await tick()
    expect(details()?.getAttribute('aria-label')).toBe('Album details')
    const next = button('.bar [aria-label="Next track"]')
    next.focus()
    next.click()
    await vi.waitFor(() => expect(details()?.textContent).toContain('Second song'))
    delayed.resolve(ok({ album: { song: [child('one', 'Late song')] } }))
    await new Promise(requestAnimationFrame)
    expect(details()?.textContent).not.toContain('Late song')
    expect(details()?.getAttribute('aria-label')).toBe('Second album details')
    expect(document.activeElement).toBe(next)
    expect(bar.getAttribute('aria-expanded')).toBe('true')
    bar.click()
    await tick()
    play([firstSong])
    await tick()
    expect(details()).toBeNull()
    button(`[data-collection-id="${tile.id}"]`).click()
    await tick()
    play([secondSong])
    await tick()
    expect(details()?.getAttribute('aria-label')).toBe('Album details')
    expect(bar.getAttribute('aria-expanded')).toBe('false')
    bar.click()
    await tick()
    expect(details()?.getAttribute('aria-label')).toBe('Second album details')
    play([track])
    await tick()
    expect(details()?.getAttribute('aria-label')).toBe('Second album details')
    play([firstSong])
    await tick()
    expect(details()?.getAttribute('aria-label')).toBe('Album details')
    bar.click()
    await tick()
  })

  it('keeps focus inside successive album replacements until the user closes details', async () => {
    await useViewport('desktop')
    render(Grid, { tiles: [tile], onpick: () => {}, hidden: false })
    render(Bar, { hidden: false })
    const first = { ...track, playbackOrigin: tile }
    const second = { ...track, albumId: 'local:album:other', album: 'Other album' }
    play([first])
    await tick()
    const bar = document.querySelector<HTMLButtonElement>('.bar-toggle')!
    bar.focus()
    bar.click()
    await tick()
    for (const song of [second, first]) {
      play([song])
      await new Promise(requestAnimationFrame)
      expect(document.activeElement).toBe(document.querySelector('.album-view .back'))
    }
    document.querySelector<HTMLButtonElement>('.album-view .back')!.click()
    await new Promise(requestAnimationFrame)
    expect(document.activeElement).toBe(bar)
  })

  it('leaves outside focus alone during automatic playback changes', async () => {
    await useViewport('desktop')
    render(Grid, { tiles: [tile], onpick: () => {}, hidden: false })
    render(Bar, { hidden: false })
    const first = { ...track, playbackOrigin: tile }
    const second = { ...track, albumId: 'local:album:other', album: 'Other album' }
    play([first])
    await tick()
    const bar = document.querySelector<HTMLButtonElement>('.bar-toggle')!
    bar.click()
    await tick()
    const outside = document.createElement('button')
    document.body.append(outside)
    try {
      outside.focus()
      play([second])
      await new Promise(requestAnimationFrame)
      expect(document.activeElement).toBe(outside)
      bar.focus()
      play([first])
      await new Promise(requestAnimationFrame)
      expect(document.activeElement).toBe(bar)
      bar.blur()
      play([second])
      await new Promise(requestAnimationFrame)
      expect(document.activeElement).toBe(document.body)
      outside.focus()
      play([first])
      await new Promise(requestAnimationFrame)
      const back = document.querySelector<HTMLButtonElement>('.album-view .back')!
      back.focus()
      back.click()
      await new Promise(requestAnimationFrame)
      expect(document.activeElement).toBe(bar)
    } finally {
      outside.remove()
      library.details = undefined
    }
  })

  it.each(['settings', 'assistant'])(
    'restores focus when the %s dialog loses its opener to an album change',
    async (kind) => {
      await useViewport('desktop')
      render(Grid, { tiles: [tile], onpick: () => {}, hidden: false })
      render(Bar, { hidden: false })
      play([{ ...track, playbackOrigin: tile }])
      await tick()
      document.querySelector<HTMLButtonElement>('.bar-toggle')!.click()
      await tick()
      const back = () => document.querySelector<HTMLButtonElement>('.album-view .back')!
      back().focus()
      if (kind === 'settings') player.view = 'settings'
      else {
        vi.stubGlobal('musicAssistant', { ask: vi.fn(), status: async () => ({ enabled: true, hasKey: true }) })
        render(AssistantBar)
        openAssistant(back())
      }
      await tick()
      const dialog = document.querySelector<HTMLDialogElement>('dialog[open]')!
      play([{ ...track, albumId: 'local:album:other', album: 'Other album' }])
      await new Promise(requestAnimationFrame)
      expect(document.querySelector('.album-view')?.getAttribute('aria-label')).toBe('Other album details')
      expect(dialog.contains(document.activeElement)).toBe(true)
      dialog.close()
      await vi.waitFor(() => expect(document.activeElement).toBe(back()))
      library.details = undefined
    },
  )

  it.each(['settings', 'assistant'])('returns to an unfocused page after closing %s', async (kind) => {
    await useViewport('desktop')
    render(Grid, { tiles: [tile], onpick: () => {}, hidden: false })
    render(Bar, { hidden: false })
    if (kind === 'assistant') {
      vi.stubGlobal('musicAssistant', { ask: vi.fn(), status: async () => ({ enabled: true, hasKey: true }) })
      render(AssistantBar)
    }
    play([{ ...track, playbackOrigin: tile }])
    await tick()
    for (const withAlbum of [false, true]) {
      if (withAlbum) document.querySelector<HTMLButtonElement>('.bar-toggle')!.click()
      await new Promise(requestAnimationFrame)
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
      expect(document.activeElement).toBe(document.body)
      if (kind === 'settings') player.view = 'settings'
      else openAssistant(document.activeElement)
      await tick()
      const dialog = document.querySelector<HTMLDialogElement>('dialog[open]')!
      const closed = new Promise<void>((resolve) => dialog.addEventListener('close', () => resolve(), { once: true }))
      dialog.close()
      await closed
      await new Promise(requestAnimationFrame)
      expect(document.activeElement).toBe(document.body)
    }
    library.details = undefined
  })

  it('keeps cover editions in place while playback moves on', async () => {
    await useViewport('desktop')
    const album = { ...tile, cover: document.createElement('canvas').toDataURL() }
    const key = 'music.remixes.v1:' + JSON.stringify([session.base, session.username])
    try {
      render(Grid, { tiles: [album], onpick: () => {}, hidden: false })
      render(Bar, { hidden: false })
      play([{ ...track, playbackOrigin: album }])
      await tick()
      document.querySelector<HTMLButtonElement>('.bar-toggle')!.click()
      await tick()
      document.querySelector<HTMLButtonElement>('.album-view .remix')!.click()
      await tick()
      play([{ ...track, albumId: 'local:album:other', album: 'Other album' }])
      await tick()
      expect(document.querySelector('.album-view')?.getAttribute('aria-label')).toBe('Album details')
      expect(document.querySelector('[aria-label="Original cover"]')).toBeTruthy()
    } finally {
      library.details = undefined
      localStorage.removeItem(key)
    }
  })

  it('keeps the menu and pending album suggestions open through playback changes', async () => {
    await useViewport('desktop')
    const seed = { ...tile, rawId: 'album:seed', id: 'local:album:album:seed' }
    const result = deferred<{ albumIds: string[]; analysed: boolean }>()
    vi.stubGlobal('musicCatalog', { similarAlbums: () => result.promise })
    render(Grid, { tiles: [seed], onpick: () => {}, hidden: false })
    render(Bar, { hidden: false })
    play([{ ...track, playbackOrigin: seed }])
    await tick()
    document.querySelector<HTMLButtonElement>('.bar-toggle')!.click()
    await tick()
    document.querySelector<HTMLButtonElement>('[aria-label="Album menu"]')!.click()
    await tick()
    play([{ ...track, playbackOrigin: tile }])
    await tick()
    const more = [...document.querySelectorAll<HTMLButtonElement>('#album-actions button')].find(
      (button) => button.textContent?.trim() === 'More like this',
    )
    expect(more).toBeTruthy()
    more!.click()
    await tick()
    play([{ ...track, albumId: 'local:album:other', album: 'Other album' }])
    await tick()
    expect(document.querySelector('.similar')?.getAttribute('aria-busy')).toBe('true')
    result.resolve({ albumIds: [], analysed: true })
    await vi.waitFor(() => expect(document.querySelector('.similar')?.textContent).toContain('No similar albums'))
    library.details = undefined
  })

  it('leaves Dig tagging behind when the bar follows playback back to that album', async () => {
    await useViewport('desktop')
    const saved = { ...dig }
    library.mode = 'albums'
    library.source = 'all'
    dig.open = true
    try {
      render(Grid, { tiles: [tile], onpick: () => {}, hidden: false })
      render(Bar, { hidden: false })
      play([{ ...track, albumId: 'local:album:other', album: 'Other album' }])
      await tick()
      document.querySelector<HTMLInputElement>('[aria-label="Tag an album"]')!.click()
      await vi.waitFor(() => expect(document.querySelector('.library-select-item')).toBeTruthy())
      document
        .querySelector<HTMLElement>('.library-select-item')!
        .dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'mouse' }))
      await tick()
      expect(document.querySelector('.tag-panel')).toBeTruthy()
      document.querySelector<HTMLButtonElement>('.bar-toggle')!.click()
      await tick()
      expect(document.querySelector('.album-view')?.getAttribute('aria-label')).toBe('Other album details')
      play([{ ...track, playbackOrigin: tile }])
      await tick()
      expect(document.querySelector('.album-view')?.getAttribute('aria-label')).toBe('Album details')
      expect(document.querySelector('.tag-panel')).toBeNull()
    } finally {
      library.details = undefined
      Object.assign(dig, saved)
    }
  })

  it('keeps a track search in place when playback leaves a bar-opened album', async () => {
    await useViewport('desktop')
    render(Grid, { tiles: [tile], onpick: () => {}, hidden: false })
    render(Bar, { hidden: false })
    play([{ ...track, playbackOrigin: tile }])
    await tick()
    document.querySelector<HTMLButtonElement>('.bar-toggle')!.click()
    await tick()
    const search = document.querySelector<HTMLInputElement>('[aria-label="Search tracks"]')!
    search.focus()
    play([{ ...track, albumId: 'local:album:other', album: 'Other album' }])
    await tick()
    expect(document.activeElement).toBe(search)
    search.value = 'Song'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    play([{ ...track, albumId: 'local:album:next', album: 'Next album' }])
    await tick()
    expect(document.querySelector('.album-view')?.getAttribute('aria-label')).toBe('Album details')
    expect(document.querySelector('[aria-label="Search tracks"]')).toBe(search)
    expect(search.value).toBe('Song')
    library.details = undefined
  })

  it('opens the playing collection from the bar body and the expanded player from the Menu key', async () => {
    await useViewport('desktop')
    const origin = { ...tile, id: 'local:album:bar', rawId: 'bar', title: 'Bar Album' }
    render(Grid, { tiles: [origin], onpick: () => {}, hidden: false })
    render(Bar, { hidden: false })
    await tick()
    const bar = () => document.querySelector<HTMLButtonElement>('.bar-toggle')!
    bar().click()
    await tick()
    expect(document.querySelector('.album-view')).toBeNull()
    expect(player.queueOpen).toBe(false)
    expect(bar().getAttribute('aria-disabled')).toBe('true')
    play([track])
    await tick()
    bar().click()
    await tick()
    expect(player.queueOpen).toBe(false)
    expect(library.details).toBeUndefined()
    play([{ ...track, albumInfo: origin }])
    await tick()
    bar().click()
    await tick()
    expect(library.details?.id).toBe(origin.id)
    bar().click()
    await tick()
    play([{ ...track, playbackOrigin: origin }])
    await tick()
    bar().click()
    await tick()
    expect(document.querySelector('.album-view')?.getAttribute('aria-label')).toBe('Bar Album details')
    expect(document.querySelector('.now-playing')).toBeNull()
    expect(bar().getAttribute('aria-expanded')).toBe('true')
    bar().click()
    await tick()
    expect(document.querySelector('.album-view')).toBeNull()
    document.querySelector<HTMLButtonElement>('.bar [aria-label="Queue and history"]')!.click()
    await tick()
    expect(document.querySelector('.now-playing')).not.toBeNull()
    expect(document.querySelector('.album-view')).toBeNull()
    bar().click()
    await tick() // the bar body swaps the expanded player for the album
    expect(document.querySelector('.now-playing')).toBeNull()
    expect(document.querySelector('.album-view')).not.toBeNull()
    library.details = undefined
    player.queueOpen = false
  })
  it('isolates the album under Share and Visualizer and restores the album menu after Share closes', async () => {
    session.admin = true
    const onclose = vi.fn()
    render(CollectionDetails, { tile, onclose })
    render(Bar, { hidden: false })
    await tick()
    const menu = document.querySelector<HTMLButtonElement>('[aria-label="Album menu"]')!
    menu.click()
    await tick()
    const share = [...document.querySelectorAll<HTMLButtonElement>('#album-actions button')].find(
      (button) => button.textContent === 'Share',
    )!
    share.click()
    await tick()
    expect(document.querySelector<HTMLElement>('.album-view')!.inert).toBe(true)
    await vi.waitFor(() => expect(document.activeElement?.closest('.panel')).toBeTruthy())
    document.querySelector<HTMLButtonElement>('.panel .handle')!.click()
    await vi.waitFor(() => expect(document.querySelector('.panel')).toBeNull())
    await vi.waitFor(() => expect(document.activeElement).toBe(menu))
    expect(document.querySelector<HTMLElement>('.album-view')!.inert).toBe(false)
    menu.click()
    await tick()
    const visualizer = [...document.querySelectorAll<HTMLButtonElement>('#album-actions button')].find(
      (button) => button.textContent === 'Visualizer',
    )!
    visualizer.click()
    await tick()
    expect(document.querySelector<HTMLElement>('.album-view')!.inert).toBe(true)
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    menu.dispatchEvent(escape)
    expect(onclose).not.toHaveBeenCalled()
    expect(escape.defaultPrevented).toBe(false)
    player.visOpen = false
    session.admin = false
  })
  it('opens a searched track album outside the current library mode and keeps direct favorite and Add actions', async () => {
    await useViewport('desktop')
    library.mode = 'playlists'
    const playlist = { ...tile, id: 'local:playlist:list', rawId: 'list', kind: 'playlist' as const }
    library.tiles = [playlist]
    render(Grid, { tiles: [playlist], onpick: () => {}, hidden: false })
    render(Bar, { hidden: false })
    play([{ ...track, albumId: 'local:album:searched', album: 'Searched album' }])
    await pause()
    library.details = playlist
    await tick()
    document.querySelector<HTMLButtonElement>('.bar-toggle')!.click()
    await vi.waitFor(() => expect(document.querySelector('.album-view h1')?.textContent).toBe('Searched album'))
    await vi.waitFor(() => expect(document.querySelector('.album-view .track-add')).toBeTruthy())
    const favorite = document.querySelector<HTMLButtonElement>('.album-view [aria-label="Add to favorites"]')!
    favorite.click()
    await tick()
    expect(
      document.querySelector('.album-view [aria-label="Remove from favorites"]')?.getAttribute('aria-pressed'),
    ).toBe('true')
    document.querySelector<HTMLButtonElement>('.album-view .track-add')!.click()
    await tick()
    expect(player.queue).toHaveLength(2)
    expect(player.playing).toBe(false)
    library.details = undefined
    library.mode = 'albums'
  })
  it('moves the album title into the top row once the heading scrolls away, and counts hours', async () => {
    session.api = api({
      getAlbum: vi.fn(async () =>
        ok({ album: { song: Array.from({ length: 40 }, (_, i) => child(`song-${i}`, `Song ${i}`)) } }),
      ),
    })
    render(CollectionDetails, { tile: { ...tile, title: 'Long Album' }, onclose: () => {} })
    await tick()
    await vi.waitFor(() => expect(document.querySelectorAll('.album-view .track-row').length).toBe(40))
    expect(document.querySelector('.album-count')?.textContent).toContain('40 songs • 2 hr 0 min')
    expect(document.querySelector('.compact-title')).toBeNull()
    // the list scrolls on desktop and the whole view on phone; the test viewport may be either
    const content = [...document.querySelectorAll<HTMLElement>('.album-view, .album-content')].find(
      (element) => element.scrollHeight > element.clientHeight,
    )!
    content.scrollTop = 600
    content.dispatchEvent(new Event('scroll'))
    await tick()
    expect(content.scrollTop).toBeGreaterThan(0)
    expect(document.querySelector('.compact-title')?.textContent).toBe('Long Album')
    content.scrollTop = 0
    content.dispatchEvent(new Event('scroll'))
    await tick()
    await vi.waitFor(() => expect(document.querySelector('.compact-title')).toBeNull()) // it drops back out of the row
  })
  it('lets the real Settings modal own focus above Queue and restores the queue control', async () => {
    play([track])
    render(Queue, { onclose: () => {}, options: createRawSnippet(() => ({ render: () => '<div></div>' })) })
    await tick()
    const opener = document.querySelector<HTMLButtonElement>('.now-playing button')!
    opener.focus()
    const onclose = vi.fn()
    const settings = render(Settings, { coversOnly: false, motion: false, onclose })
    await tick()
    const dialog = document.querySelector<HTMLDialogElement>('dialog.settings-dialog')!
    expect(dialog.open).toBe(true)
    expect(dialog.contains(document.activeElement)).toBe(true)
    const close = dialog.querySelector<HTMLButtonElement>('[aria-label="Close settings"]')!
    close.focus()
    expect(document.activeElement).toBe(close)
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await vi.waitFor(() => expect(onclose).toHaveBeenCalledOnce())
    await settings.unmount()
    await tick()
    expect(document.activeElement).toBe(opener)
  })
  it('backs off idle scan requests and wakes for folder changes, indexing, retry and completion', async () => {
    const SECOND = 1000
    const STARTUP_POLLS = 5
    const IDLE = STARTUP_POLLS * SECOND
    vi.useFakeTimers()
    const status = (scanning: boolean, lastScan: string) => ok({ scanStatus: { scanning, count: 1, lastScan } })
    const getScanStatus = vi.fn(async () => status(false, 'first'))
    session.api = api({ getScanStatus })
    const stop = watchScan()
    try {
      await vi.advanceTimersByTimeAsync(IDLE)
      expect(getScanStatus).toHaveBeenCalledTimes(STARTUP_POLLS)
      getScanStatus.mockClear()
      await vi.advanceTimersByTimeAsync(IDLE - 1)
      expect(getScanStatus).not.toHaveBeenCalled()
      const revision = library.revision
      getScanStatus.mockResolvedValueOnce(status(false, 'short'))
      await vi.advanceTimersByTimeAsync(1)
      expect(getScanStatus).toHaveBeenCalledOnce()
      expect(library.revision).toBeGreaterThan(revision)
      expectScan()
      getScanStatus.mockResolvedValueOnce(status(false, 'short')).mockResolvedValueOnce(status(true, 'short'))
      await vi.advanceTimersByTimeAsync(2 * SECOND)
      expect(library.scan.scanning).toBe(true)
      getScanStatus.mockResolvedValue(status(true, 'short'))
      await vi.advanceTimersByTimeAsync(IDLE)
      getScanStatus.mockRejectedValueOnce(new Error('offline'))
      await vi.advanceTimersByTimeAsync(SECOND)
      expect(library.scan.error).toContain('offline')
      getScanStatus.mockResolvedValue(status(false, 'done'))
      await vi.advanceTimersByTimeAsync(SECOND)
      expect(library.scan.scanning).toBe(false)
      expect(library.scan.error).toBe('')
      getScanStatus.mockClear()
      await vi.advanceTimersByTimeAsync(IDLE)
      expect(getScanStatus).toHaveBeenCalledOnce()
      stop()
      await vi.advanceTimersByTimeAsync(IDLE)
      expect(getScanStatus).toHaveBeenCalledOnce()
    } finally {
      stop()
      vi.useRealTimers()
    }
  })
  it('checks a new idle account on the next tick and waits for a slow scan start before backing off', async () => {
    const SECOND = 1000
    const STARTUP = 5 * SECOND
    const SLOW_START = 7 * SECOND
    vi.useFakeTimers()
    const idle = () => ok({ scanStatus: { scanning: false, count: 0, lastScan: '1' } })
    const start = deferred<ReturnType<typeof ok>>()
    const getScanStatus = vi.fn(async () => idle())
    session.api = api({ getScanStatus: vi.fn(async () => idle()) })
    const stop = watchScan()
    try {
      await vi.advanceTimersByTimeAsync(STARTUP)
      session.api = api({ getScanStatus, startScan: vi.fn(() => start.promise) })
      await vi.advanceTimersByTimeAsync(SECOND)
      expect(getScanStatus).toHaveBeenCalledOnce()
      const request = requestScan(false)
      await vi.advanceTimersByTimeAsync(SLOW_START)
      expect(library.scan.pending).toBe(true)
      start.resolve(ok({}))
      await request
      getScanStatus.mockClear()
      await vi.advanceTimersByTimeAsync(2 * SECOND)
      expect(getScanStatus).toHaveBeenCalledTimes(2)
    } finally {
      stop()
      vi.useRealTimers()
    }
  })
  it('keeps the scan buttons owned by a pending start until a poll that began after it answers, and a failed start releases them', async () => {
    vi.useFakeTimers()
    try {
      const statuses: ReturnType<typeof deferred<ReturnType<typeof ok>>>[] = []
      const start = deferred<ReturnType<typeof ok>>(),
        failing = deferred<ReturnType<typeof ok>>()
      const startScan = vi.fn((args: { fullScan: boolean }) => (args.fullScan ? failing : start).promise)
      session.api = api({
        startScan,
        getScanStatus: vi.fn(() => {
          const poll = deferred<ReturnType<typeof ok>>()
          statuses.push(poll)
          return poll.promise
        }),
      })
      library.scan = { scanning: false, count: 0, checked: false, error: '', pending: false, startError: '' }
      desktop.status = {
        phase: 'ready',
        error: '',
        onboarding: false,
        url: '',
        username: '',
        password: '',
        frame: true,
        build: { version: '0', channel: '', commit: '', branch: '', builtAt: '', runUrl: '' },
        profile: { name: 'default', label: 'Default', directory: '/data', existing: false } as DesktopStatus['profile'],
        musicFolder: '/music',
        musicFolders: ['/music'],
        defaultMusicFolder: '/music',
        defaultMusicFolderAvailable: true,
        source: 'folder',
        canCopy: false,
      }
      vi.stubGlobal('desktop', { profiles: vi.fn(async () => []) })
      const idle = (poll: (typeof statuses)[number], count = 0) => {
        poll.resolve(ok({ scanStatus: { scanning: false, count, lastScan: '1' } }))
      }
      const stop = watchScan()
      await vi.advanceTimersByTimeAsync(1000)
      idle(statuses[0])
      await tick()
      let view = render(LibraryFolders, {})
      await tick()
      const button = (label: string) =>
        [...document.querySelectorAll<HTMLButtonElement>('.library-folders button')].find(
          (b) => b.textContent?.trim() === label,
        )!
      const blocked = () => [
        button('Scan for changes').getAttribute('aria-disabled'),
        button('Full rescan').getAttribute('aria-disabled'),
      ]
      expect(blocked()).toEqual(['false', 'false'])
      button('Scan for changes').focus()
      button('Scan for changes').click()
      await tick()
      expect(startScan).toHaveBeenCalledWith({ fullScan: false })
      expect(blocked()).toEqual(['true', 'true'])
      expect(document.activeElement).toBe(button('Scan for changes')) // owned, and focus stays
      button('Full rescan').click()
      await tick()
      expect(startScan).toHaveBeenCalledOnce() // no second start while one is pending
      await vi.advanceTimersByTimeAsync(1000) // a poll begins while the start is still pending
      start.resolve(ok({}))
      await tick()
      idle(statuses[1])
      await tick() // that poll answers idle after the start resolved: it began before, so it proves nothing
      expect(blocked()).toEqual(['true', 'true'])
      await view.unmount()
      view = render(LibraryFolders, {})
      await tick() // closing and reopening Settings keeps the ownership
      expect(blocked()).toEqual(['true', 'true'])
      const status = () => document.querySelector('.library-folders .setting-state')!
      expect(status().textContent).toBe('Starting a scan…')
      expect(status().getBoundingClientRect().height).toBeGreaterThan(0) // the line is reserved, so the sections below never move
      await vi.advanceTimersByTimeAsync(1000)
      statuses[2].reject(new Error('boom'))
      await tick() // a failing poll says why the wait goes on
      expect(status().textContent).toBe('Cannot check music indexing: boom')
      expect(status().getAttribute('role')).toBe('alert')
      await vi.advanceTimersByTimeAsync(1000)
      idle(statuses[3], 3)
      await tick() // the first poll that began after the start answers: a quick scan already finished
      expect(status().textContent).toBe('')
      expect(blocked()).toEqual(['false', 'false'])
      button('Full rescan').click()
      await tick()
      expect(startScan).toHaveBeenLastCalledWith({ fullScan: true })
      expect(blocked()).toEqual(['true', 'true'])
      failing.reject(new Error('start timed out'))
      await tick()
      await tick()
      expect(status().textContent).toBe('The scan could not start: start timed out')
      expect(blocked()).toEqual(['false', 'false']) // a failed start releases the buttons without waiting for a poll
      await view.unmount()
      view = render(LibraryFolders, {})
      await tick() // the reason survives closing Settings, like the ownership
      expect(status().textContent).toBe('The scan could not start: start timed out')
      await vi.advanceTimersByTimeAsync(1000)
      statuses[4].resolve(ok({ scanStatus: { scanning: true, count: 3, lastScan: '3' } }))
      await tick()
      expect(status().textContent).toBe('Indexing…')
      expect(status().getAttribute('role')).toBe('status')
      expect(library.scan.startError).toBe('')
      await vi.advanceTimersByTimeAsync(1000)
      idle(statuses[5], 4)
      await tick()
      expect(status().textContent).toBe('')
      await view.unmount()
      stop()
      desktop.status = null
    } finally {
      vi.useRealTimers()
    }
  })
  it('keeps a new account scan requested before the watcher notices the account change', async () => {
    const POLL_MS = 1000
    vi.useFakeTimers()
    let stop = () => {}
    try {
      const getScanStatus = vi.fn(async () => ok({ scanStatus: { scanning: false, count: 0, lastScan: '1' } }))
      session.api = api({ getScanStatus })
      library.scan = { scanning: false, count: 0, checked: false, error: '', pending: false, startError: '' }
      stop = watchScan()
      await vi.advanceTimersByTimeAsync(POLL_MS)
      expect(library.scan.pending).toBe(false)
      const started = deferred<ReturnType<typeof ok>>()
      const startScan = vi.fn(() => started.promise)
      session.api = api({ startScan, getScanStatus })
      void requestScan(false)
      expect(startScan).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(POLL_MS)
      expect(library.scan.pending).toBe(true)
      void requestScan(true)
      expect(startScan).toHaveBeenCalledOnce()
      started.resolve(ok({}))
      await tick()
      await vi.advanceTimersByTimeAsync(POLL_MS)
      expect(library.scan.pending).toBe(false)
    } finally {
      stop()
      vi.useRealTimers()
    }
  })
  it('drops an old account scan and ignores its late failure while a new account owns the buttons', async () => {
    const POLL_MS = 1000
    vi.useFakeTimers()
    let stop = () => {}
    try {
      const getScanStatus = vi.fn(async () => ok({ scanStatus: { scanning: false, count: 0, lastScan: '1' } }))
      const oldStart = deferred<ReturnType<typeof ok>>()
      const newStart = deferred<ReturnType<typeof ok>>()
      session.api = api({ startScan: vi.fn(() => oldStart.promise), getScanStatus })
      library.scan = { scanning: false, count: 0, checked: false, error: '', pending: false, startError: '' }
      stop = watchScan()
      await vi.advanceTimersByTimeAsync(POLL_MS)
      void requestScan(false)
      session.api = api({ startScan: vi.fn(() => newStart.promise), getScanStatus })
      await vi.advanceTimersByTimeAsync(POLL_MS)
      expect(library.scan.pending).toBe(false)
      void requestScan(false)
      oldStart.reject(new Error('old account failed'))
      await tick()
      expect(library.scan.pending).toBe(true)
      expect(library.scan.startError).toBe('')
      newStart.resolve(ok({}))
      await tick()
      await vi.advanceTimersByTimeAsync(POLL_MS)
      expect(library.scan.pending).toBe(false)
    } finally {
      stop()
      vi.useRealTimers()
    }
  })
  it('previews a Dig drag without reranking until release and keeps keyboard control immediate', async () => {
    dig.mood = 50
    dig.energy = 50
    dig.moodOn = false
    render(DigPanel, { mobile: false, sheetOpen: true, fineTune: false, tagged: 1 })
    await tick()
    const map = document.querySelector<HTMLButtonElement>('.mood-map')!
    vi.spyOn(map, 'setPointerCapture').mockImplementation(() => {})
    const bounds = map.getBoundingClientRect()
    const event = (type: string, x: number) =>
      new PointerEvent(type, {
        bubbles: true,
        pointerId: 1,
        button: 0,
        clientX: bounds.left + bounds.width * x,
        clientY: bounds.top + bounds.height * 0.2,
      })
    map.dispatchEvent(event('pointerdown', 0.6))
    map.dispatchEvent(event('pointermove', 0.8))
    await new Promise(requestAnimationFrame)
    await tick()
    expect(dig.mood).toBe(50)
    expect(dig.energy).toBe(50)
    expect((map.querySelector('.point') as HTMLElement).style.left).toBe('80%')
    map.dispatchEvent(event('pointerup', 0.8))
    await tick()
    expect(dig.mood).toBe(80)
    expect(dig.energy).toBe(80)
    map.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    await tick()
    expect(dig.mood).toBe(75)
    dig.mood = 50
    dig.energy = 50
    dig.moodOn = false
  })
  it('restores shortcut focus to the still-interactive Queue', async () => {
    render(Queue, { onclose: () => {}, options: createRawSnippet(() => ({ render: () => '<div></div>' })) })
    await tick()
    const opener = document.querySelector<HTMLButtonElement>('.now-playing button')!
    opener.focus()
    const help = document.createElement('button')
    document.body.append(help)
    try {
      const restore = restoreFocusOnClose(help, opener)
      player.shortcutsOpen = true
      await tick()
      expect(document.querySelector<HTMLElement>('.now-playing')!.inert).toBe(false)
      help.focus()
      player.shortcutsOpen = false
      restore()
      help.remove()
      await tick()
      expect(document.querySelector<HTMLElement>('.now-playing')!.inert).toBe(false)
      expect(document.activeElement).toBe(opener)
    } finally {
      player.shortcutsOpen = false
      help.remove()
    }
  })
  it('leaves playback and Queue controls available under non-modal shortcuts', async () => {
    const bar = document.createElement('div')
    const playback = document.createElement('button')
    bar.append(playback)
    document.body.append(bar)
    try {
      render(Queue, { onclose: () => {}, options: createRawSnippet(() => ({ render: () => '<div></div>' })) })
      await tick()
      const overlay = document.querySelector<HTMLElement>('.now-playing')!
      playback.focus()
      expect(document.activeElement).toBe(playback)
      player.shortcutsOpen = true
      await tick()
      expect(overlay.inert).toBe(false)
      const close = overlay.querySelector<HTMLButtonElement>('button')!
      close.focus()
      expect(document.activeElement).toBe(close)
      player.shortcutsOpen = false
      await tick()
      expect(overlay.inert).toBe(false)
      close.focus()
      expect(document.activeElement).toBe(close)
    } finally {
      player.shortcutsOpen = false
      bar.remove()
    }
  })
  for (const viewport of ['desktop', 'phone'] as const)
    for (const finish of ['tap', 'cancel'] as const) {
      it(`keeps an idle album Play target uncovered through a touch ${finish} on ${viewport}`, async () => {
        await useViewport(viewport)
        const IDLE_TIMEOUT_MS = 2500
        const ALBUM_COUNT = 40
        session.api = api({
          getAlbumList2: vi.fn(async () =>
            ok({
              albumList2: {
                album: Array.from({ length: ALBUM_COUNT }, (_, index) => ({
                  id: String(index),
                  name: `Album ${index}`,
                  artist: 'Artist',
                  songCount: 1,
                })),
              },
            }),
          ),
        })
        toolbar.mode = 'library'
        toolbar.selecting = false
        player.view = ''
        render(App)
        await vi.waitFor(() => expect(document.querySelector('.tile-play button')).toBeTruthy())
        const button = document.querySelector<HTMLButtonElement>('.tile-play button')!
        const browse = document.querySelector<HTMLElement>('.browse')!
        const scroller = document.querySelector<HTMLElement>('.scroll')!
        button.focus()
        button.dispatchEvent(new TouchEvent('touchstart', { bubbles: true }))
        await tick()
        const targetY =
          viewport === 'phone'
            ? browse.getBoundingClientRect().bottom + button.offsetHeight / 2 + 1
            : browse.getBoundingClientRect().height / 2
        scroller.scrollTop += button.getBoundingClientRect().top + button.offsetHeight / 2 - targetY
        await new Promise(requestAnimationFrame)
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        try {
          window.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'mouse' }))
          await vi.advanceTimersByTimeAsync(IDLE_TIMEOUT_MS + 1)
          await tick()
          expect(browse.classList.contains('hidden')).toBe(viewport === 'desktop')
          const bounds = button.getBoundingClientRect()
          const point = { clientX: bounds.left + bounds.width / 2, clientY: bounds.top + bounds.height / 2 }
          expect(button.contains(document.elementFromPoint(point.clientX, point.clientY))).toBe(true)
          const pointer = (type: string) =>
            new PointerEvent(type, { ...point, bubbles: true, pointerType: 'touch', pointerId: 1, isPrimary: true })
          button.dispatchEvent(pointer('pointerdown'))
          button.dispatchEvent(pointer('pointermove'))
          await tick()
          expect(browse.classList.contains('hidden')).toBe(viewport === 'desktop')
          expect(button.contains(document.elementFromPoint(point.clientX, point.clientY))).toBe(true)
          expect(player.queue).toHaveLength(0)
          button.dispatchEvent(pointer(finish === 'tap' ? 'pointerup' : 'pointercancel'))
          if (finish === 'tap') {
            button.click()
            await vi.waitFor(() => expect(player.playing).toBe(true))
            expect(player.index).toBe(0)
            expect(player.queue.slice(0, 2).map((track) => track.playbackOrigin?.id)).toEqual(
              [...document.querySelectorAll('.tile[data-collection-id]')]
                .slice(0, 2)
                .map((tile) => tile.getAttribute('data-collection-id')),
            )
            expect(browse.classList.contains('hidden')).toBe(false)
          } else {
            await tick()
            expect(player.queue).toHaveLength(0)
            expect(browse.classList.contains('hidden')).toBe(viewport === 'desktop')
          }
        } finally {
          cleanup()
          vi.useRealTimers()
        }
      })
    }
  for (const [shortcut, init] of [
    ['/', {}],
    ['k', { ctrlKey: true }],
  ] as const) {
    it(`returns Escape from search opened with ${shortcut} in details to the opening tile`, async () => {
      session.api = api({
        getAlbumList2: vi.fn(async () =>
          ok({ albumList2: { album: [{ id: 'a', name: 'Album', artist: 'Artist', songCount: 1 }] } }),
        ),
      })
      render(App)
      await vi.waitFor(() => expect(document.querySelector('.tile')).not.toBeNull())
      const opener = document.querySelector<HTMLButtonElement>('.tile')!
      opener.focus()
      opener.click()
      await vi.waitFor(() => expect(document.activeElement?.closest('.album-view')).not.toBeNull())
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key: shortcut, bubbles: true, cancelable: true, ...init }),
      )
      await vi.waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('Search library'))
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      )
      await tick()
      expect(document.activeElement).toBe(document.querySelector('.tile'))
    })
  }
  it('keeps the queue and the playing track when a spotify track cannot start yet', () => {
    play([track], 0)
    const before = player.queue.map((t) => t.queueEntryId)
    spotify.connected = true
    spotify.deviceId = ''
    const spotifyTrack: Track = {
      id: 'spotify:track:abc',
      rawId: 'abc',
      source: 'spotify',
      title: 'S',
      cover: '',
      available: true,
      catalogRef: { kind: 'spotify', id: 'abc' },
    } as Track
    expect(play([spotifyTrack], 0)).toBe(-1)
    expect(player.queue.map((t) => t.queueEntryId)).toEqual(before)
    expect(player.error).toMatch(/Spotify/)
    spotify.connected = false
  })
})

it('unifies playlists and scopes the wall by source until disconnect', async () => {
  const local = { ...tile, id: 'local:playlist:list', kind: 'playlist' as const }
  const remote = { ...local, id: 'spotify:playlist:liked', source: 'spotify' as const, title: 'Liked Songs' }
  library.mode = 'playlists'
  library.source = 'all'
  library.loading = false
  spotify.connected = true
  const options = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')]
  async function open(label: string) {
    document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!.click()
    await vi.waitFor(() => expect(options().length).toBeGreaterThan(0))
  }
  async function choose(label: string) {
    await open('Show music')
    const option = options().find((item) => item.textContent?.includes(label))!
    option.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'mouse' }))
    await vi.waitFor(() => expect(options()).toHaveLength(0))
  }
  try {
    render(Grid, { tiles: [local, remote], onpick: () => {}, hidden: false })
    await tick()
    const modes = [...document.querySelectorAll<HTMLButtonElement>('.library-modes button')]
    expect(modes.map((button) => button.textContent?.trim())).toEqual(['Albums', 'Playlists', 'Dig'])
    expect(modes.find((button) => button.ariaPressed === 'true')?.textContent?.trim()).toBe('Playlists')
    const summary = () => document.querySelector<HTMLInputElement>('[aria-label="Show music"]')!.value
    const ids = () => browseItems().map((item) => item.id)
    await choose('Spotify')
    expect(ids()).toEqual([remote.id])
    expect(summary()).toBe('Spotify')
    await choose('Favorites')
    expect(summary()).toBe('Spotify · Favorites')
    await choose('All music')
    expect(ids()).toEqual([remote.id])
    await choose('Kept')
    expect(ids()).toEqual([local.id])
    library.source = 'all'
    await tick()
    await choose('Kept')
    expect(ids()).toEqual([local.id])
    await choose('All sources')
    expect(ids()).toHaveLength(2)
    await choose('Spotify')
    spotify.connected = false
    await vi.waitFor(() => expect(library.source).toBe('all'))
    expect(ids()).toContain(local.id)
  } finally {
    spotify.connected = false
    toolbar.mode = 'library'
    library.mode = 'albums'
    library.source = 'all'
  }
})

it('cancels the scrub preview when the queue occurrence changes', async () => {
  play([track, track])
  await vi.waitFor(() => expect(player.playing && !player.pending).toBe(true))
  render(Bar, { hidden: false })
  await tick()
  const slider = document.querySelector<HTMLElement>('[aria-label="Seek"]')!
  vi.spyOn(slider, 'setPointerCapture').mockImplementation(() => {})
  const bounds = slider.getBoundingClientRect()
  const pointer = { bubbles: true, button: 0, isPrimary: true, pointerId: 1, clientX: bounds.left + bounds.width / 2 }
  slider.dispatchEvent(new PointerEvent('pointerdown', pointer))
  await tick()
  expect(Number(slider.getAttribute('aria-valuenow'))).toBeGreaterThan(0)
  next()
  await vi.waitFor(() => expect(player.index === 1 && !player.pending).toBe(true))
  expect(slider.getAttribute('aria-valuenow')).toBe('0')
  slider.dispatchEvent(new PointerEvent('pointerup', pointer))
  expect(player.time).toBe(0)
})

it('scopes a generated Spotify playlist sleeve to the connected account and shares it with unillustrated tracks', async () => {
  const playlist: Collection = {
    ...tile,
    id: 'spotify:playlist:liked',
    rawId: 'liked',
    source: 'spotify',
    kind: 'playlist',
    title: 'Liked Songs',
  }
  const account = crypto.randomUUID()
  const previous = spotify.account
  spotify.connected = true
  spotify.account = account
  vi.stubGlobal('musicProviders', { spotify: { library: async () => ({ tracks: [] }) } })
  try {
    player.queue = [{ ...track, source: 'spotify', playbackOrigin: playlist }]
    player.index = 0
    render(Bar, { hidden: false })
    render(CollectionDetails, { tile: playlist, onclose: () => {} })
    const bar = document.querySelector<HTMLImageElement>('.bar .left img')!
    const detail = document.querySelector<HTMLImageElement>('.generated img')!
    await vi.waitFor(() => expect(detail.naturalWidth).toBeGreaterThan(0))
    await vi.waitFor(() => expect(bar.naturalWidth).toBeGreaterThan(0))
    const initial = bar.src
    const original = detail.src
    document.querySelector<HTMLButtonElement>('.regenerate')!.click()
    await vi.waitFor(() => expect(bar.src).not.toBe(initial))
    await vi.waitFor(() => expect(detail.src).not.toBe(original))
    const chosen = detail.src
    spotify.account = crypto.randomUUID()
    await vi.waitFor(() => expect(detail.src).toBe(original))
    spotify.account = account
    await vi.waitFor(() => expect(detail.src).toBe(chosen))
  } finally {
    spotify.connected = false
    spotify.account = previous
    localStorage.removeItem('music.sleeve.v1:' + JSON.stringify(['spotify', account, playlist.id]))
  }
})

const fixtureCover = (width: number) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${width}"/>`)}`

it('restores the upgraded Spotify image after a failed remix', async () => {
  const thumb = fixtureCover(30)
  const cover = fixtureCover(240)
  const playlist = {
    ...tile,
    source: 'spotify' as const,
    kind: 'playlist' as const,
    id: 'spotify:playlist:upgrade',
    cover: thumb,
  }
  const previous = spotify.account
  spotify.account = crypto.randomUUID()
  spotify.connected = true
  vi.stubGlobal('musicProviders', {
    spotify: { library: async () => ({ tracks: [{ ...track, cover, coverVariants: [thumb] }] }) },
  })
  try {
    render(CollectionDetails, { tile: playlist, onclose: () => {} })
    await vi.waitFor(() => expect(document.querySelector<HTMLImageElement>('img.detail-cover')?.src).toBe(cover))
    vi.spyOn(Worker.prototype, 'postMessage').mockImplementationOnce(() => {
      throw new Error('Unavailable')
    })
    document.querySelector<HTMLButtonElement>('.remix')!.click()
    const art = () => document.querySelector<HTMLImageElement>('.generated img')!
    await vi.waitFor(() => expect(art()?.src).toBe(cover))
    art().dispatchEvent(new Event('error'))
    expect(art().src).toBe(thumb)
  } finally {
    localStorage.removeItem('music.remixes.v1:' + JSON.stringify(['spotify', spotify.account]))
    spotify.account = previous
    spotify.connected = false
    disposeSleeves()
  }
})

it('upgrades only matching playlist art and shows the playing album in the mini player', async () => {
  const thumb = fixtureCover(30)
  const cover = fixtureCover(240)
  const custom = fixtureCover(120)
  const playlist = {
    ...tile,
    source: 'spotify' as const,
    kind: 'playlist' as const,
    id: 'spotify:playlist:a',
    cover: thumb,
  }
  const song = { ...track, album: 'Fixture album', cover, coverVariants: [thumb] }
  spotify.connected = true
  vi.stubGlobal('musicProviders', { spotify: { library: async () => ({ tracks: [song] }) } })
  try {
    const view = render(CollectionDetails, { tile: playlist, onclose: () => {} })
    const art = () => document.querySelector<HTMLImageElement>('img.detail-cover')
    await vi.waitFor(() => expect(art()?.src).toBe(cover))
    art()!.dispatchEvent(new Event('error'))
    await tick()
    expect(art()?.src).toBe(thumb)
    await view.rerender({ tile: { ...playlist, cover: custom } })
    expect(art()?.src).toBe(custom)
    await view.rerender({ tile: { ...playlist, count: 1, title: 'Fixture – Fixture album', cover: custom } })
    await vi.waitFor(() => expect(art()?.src).toBe(cover))
    player.queue = [{ ...song, source: 'spotify', playbackOrigin: playlist }]
    player.index = 0
    render(Bar, { hidden: false })
    await tick()
    expect(document.querySelector<HTMLImageElement>('.bar .left img')?.src).toBe(cover)
    player.queue = [{ ...song, source: 'spotify', playbackOrigin: playlist, cover: '' }]
    await tick()
    expect(document.querySelector<HTMLImageElement>('.bar .left img')?.src).toBe(thumb)
  } finally {
    spotify.connected = false
  }
})
