import { expect, test, vi } from 'vitest'
import { initProviders, installedProviders, providerFor } from './providers.svelte'
import { library, mountCollections, songsOf } from './library.svelte'
import { catalogSearch, disposeCatalogSearch, startCatalogSearch } from './catalog-search.svelte'
import { disposePlayback, play, player } from './player.svelte'
import { disposeHistory } from './listening-history.svelte'
import type { Collection } from './music'

const fixtures = vi.hoisted(() => {
  const events: string[] = []
  function fixture(id: string) {
    const status = (connected: boolean) => ({
      connected,
      account: id,
      error: '',
      clientId: '',
      deviceName: '',
      deviceId: '',
      info: { name: id, devices: false, search: true, open: false },
    })
    const album: Collection = {
      id: `plugin:${id}:album:shared`,
      rawId: 'shared',
      kind: 'album',
      source: `plugin:${id}`,
      title: 'Test album',
      count: 1,
      sub: '',
      cover: '',
      available: true,
    }
    const song = { id: 'song', title: 'Test song', artist: '', album: '', duration: 1 }
    return {
      status: async () => status(true),
      disconnect: async () => status(false),
      onChange: () => () => {},
      library: async ({ kind }: { kind: string }) =>
        kind === 'album' ? { tracks: [song] } : { collections: kind === 'albums' ? [album] : [] },
      search: vi.fn(async () => ({ tracks: [song] })),
      command: async (action: string) => {
        events.push(`${id}:${action}`)
        return id
      },
      playback: async () => ({ deviceId: id, playing: true, trackId: 'song', progress: 0, duration: 1 }),
    }
  }
  const first = fixture('first')
  const second = fixture('second')
  vi.stubGlobal('musicProviders', { first, second })
  return { events, first, second }
})

test('equal IDs stay independent in search, playback handoff and disconnect', async () => {
  const dispose = initProviders(mountCollections)
  try {
    await vi.waitFor(() => expect(library.tiles).toHaveLength(2))
    const [first, second] = library.tiles
    expect(first.id).not.toBe(second.id)
    const [a] = await songsOf(first)
    const [b] = await songsOf(second)
    expect(a.id).not.toBe(b.id)
    startCatalogSearch('Test', 'all')
    await vi.waitFor(() => expect(catalogSearch.providerCount).toBe(2))
    play([a])
    await vi.waitFor(() => expect(player.playing).toBe(true))
    play([b])
    await vi.waitFor(() => expect(player.playing).toBe(true))
    expect(fixtures.events).toEqual(['first:play', 'first:pause', 'second:play'])
    library.details = second
    await providerFor(first.source)!.disconnect()
    expect(library.tiles).toEqual([second])
    expect(library.details?.id).toBe(second.id)
    expect(player.playing).toBe(true)
    startCatalogSearch('Test', 'all')
    expect(catalogSearch.providerCount).toBe(1)
    expect(fixtures.second.search).toHaveBeenCalledOnce()
    await providerFor(second.source)!.disconnect()
    expect(fixtures.events.at(-1)).toBe('second:pause')
    expect(player.playing).toBe(false)
    expect(library.tiles).toEqual([])
    expect(library.details).toBeUndefined()
  } finally {
    dispose()
    disposePlayback()
    disposeCatalogSearch()
    disposeHistory()
    vi.unstubAllGlobals()
  }
})

test('the opt-in trace is bounded, omits metadata and clears when disabled', () => {
  const provider = providerFor('plugin:first')!
  const limit = 50
  provider.trace('play', 1)
  expect(provider.state.timeline).toEqual([])
  provider.setTracing(true)
  try {
    for (let generation = 0; generation <= limit; generation++) provider.trace('confirmed', generation)
    expect(provider.state.timeline).toHaveLength(limit)
    expect(provider.state.timeline[0]).toMatch(/^\d+ ms · 1 · confirmed$/)
  } finally {
    provider.setTracing(false)
  }
  expect(provider.state.timeline).toEqual([])
})

test('confirmed removal retires active playback and hides only the removed provider', async () => {
  vi.stubGlobal('musicProviders', { first: fixtures.first, second: fixtures.second })
  const dispose = initProviders(mountCollections)
  try {
    await vi.waitFor(() => expect(library.tiles).toHaveLength(2))
    const first = library.tiles.find((tile) => tile.source === 'plugin:first')!
    const provider = providerFor(first.source)!
    play(await songsOf(first))
    await vi.waitFor(() => expect(player.playing).toBe(true))
    await provider.removePlugin()
    expect(fixtures.events.at(-1)).toBe('first:pause')
    expect(player.playing).toBe(false)
    expect(installedProviders()).not.toContain(provider)
    expect(library.tiles.map((tile) => tile.source)).toEqual(['plugin:second'])
  } finally {
    dispose()
    disposePlayback()
    disposeHistory()
    vi.unstubAllGlobals()
  }
})
