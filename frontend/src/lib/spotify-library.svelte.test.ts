import { expect, test, vi } from 'vitest'
import { library, mountCollections, setMode, songsOf, trackPages } from './library.svelte'
import { initSpotify, refreshSpotifyLibrary, spotify, type SpotifyStatus } from './spotify.svelte'
import type { Collection } from './music'

const album: Collection = {
  source: 'spotify', kind: 'album', id: 'spotify:album:a', rawId: 'a', title: 'Fixture',
  count: 2, sub: '', cover: '', available: true,
}
const song = { id: 'a', title: 'Fixture', album: '', artist: '', duration: 1 }

test('a mounted library pages tracks, retains a failed refresh and drops late results on disconnect', async () => {
  const status = { connected: true, account: 'fixture', deviceId: '', deviceName: '', clientId: '', error: '' }
  let change!: (next: SpotifyStatus) => void
  const page = vi.fn(async ({ kind, offset }: { kind: string; offset: number }) => {
    if (kind === 'album') return { tracks: [song], next: offset ? undefined : 1 }
    if (kind === 'playlists') return { collections: [{ ...album, id: 'spotify:playlist:liked', kind: 'playlist', title: 'Liked Songs' }] }
    return { collections: kind === 'albums' ? [album] : [] }
  })
  vi.stubGlobal('musicSpotify', {
    status: async () => status, library: page,
    onChange: (listener: typeof change) => { change = listener; return () => {} },
  })
  const dispose = initSpotify(mountCollections)
  try {
    await vi.waitFor(() => expect(spotify.collectionCount).toBe(2))
    expect(library.tiles).toEqual([album])
    expect((await songsOf(album)).map(track => track.albumId)).toEqual([album.id, album.id])
    page.mockRejectedValueOnce(new Error('offline'))
    await refreshSpotifyLibrary()
    expect(spotify.libraryError).toBe('offline')
    expect(library.tiles).toEqual([album])
    await setMode('playlists')
    expect(library.tiles[0].title).toBe('Liked Songs')
    library.details = library.tiles[0]
    const pending = refreshSpotifyLibrary()
    change({ ...status, connected: false, account: '' })
    await pending
    expect(library.tiles).toEqual([])
    expect(library.details).toBeUndefined()
    expect(spotify.refreshing).toBe(false)
  } finally {
    dispose()
    vi.unstubAllGlobals()
    await setMode('albums')
  }
})

test('retry the exact provider page after cooldown unless the queue changed', async () => {
  const status = { connected: true, account: 'fixture', deviceId: '', deviceName: '', clientId: '', error: '' }
  const delay = 1500
  const page = vi.fn(async ({ kind }: { kind: string }): Promise<{ tracks?: typeof song[], collections?: Collection[], retryAfterMs?: number }> => kind === 'album' ? { tracks: [song] } : { collections: [] })
  vi.stubGlobal('musicSpotify', { status: async () => status, library: page, onChange: () => () => {} })
  const dispose = initSpotify()
  try {
    await vi.waitFor(() => expect(spotify.connected && !spotify.refreshing).toBe(true))
    vi.useFakeTimers()
    const limited = async () => ({ retryAfterMs: delay })
    page.mockClear().mockImplementationOnce(limited)
    const pending = trackPages(album, () => true, true).next()
    await vi.advanceTimersByTimeAsync(delay - 1)
    expect(page).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1)
    expect((await pending).value).toHaveLength(1)
    expect(page.mock.calls[0]).toEqual(page.mock.calls[1])
    let current = true
    page.mockClear().mockImplementationOnce(limited)
    const cancelled = trackPages(album, () => current, true).next()
    await vi.advanceTimersByTimeAsync(1)
    current = false
    await vi.advanceTimersByTimeAsync(delay)
    expect((await cancelled).done).toBe(true)
    expect(page).toHaveBeenCalledOnce()
    page.mockImplementationOnce(limited)
    await expect(songsOf(album)).rejects.toThrow('rate-limiting')
  } finally {
    dispose()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})
