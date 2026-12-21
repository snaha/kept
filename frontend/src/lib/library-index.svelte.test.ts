import { afterEach, expect, test, vi } from 'vitest'
import { libraryIndex, renewalAt } from './library-index'
import type { Collection } from './music'

const interval = 3_000
const retention = 60_000
const tile: Collection = {
  source: 'spotify',
  kind: 'album',
  id: 'spotify:album:a',
  rawId: 'a',
  title: 'Fixture',
  count: 1,
  sub: '',
  cover: '',
  available: true,
  revision: 'v1',
}
const page = { tracks: [{ id: 'entry', title: 'Fixture', duration: 1 }] }
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})
function fixture() {
  vi.useFakeTimers()
  const read = vi.fn().mockResolvedValue(page)
  const save = vi.fn().mockResolvedValue(true)
  const status = vi.fn()
  const index = libraryIndex({ interval, retention, maxTracks: 10, missing: () => [tile], read, save, status })
  return { index, read, save, status }
}
test('a late response cannot publish or restart work after suspension', async () => {
  const { index, read, save } = fixture()
  let resolve!: (p: typeof page) => void
  read.mockReturnValueOnce(
    new Promise<typeof page>((done) => {
      resolve = done
    }),
  )
  index.resume()
  await vi.advanceTimersByTimeAsync(interval)
  index.suspend()
  resolve(page)
  await vi.advanceTimersByTimeAsync(retention)
  expect(save).not.toHaveBeenCalled()
  expect(read).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})
test('a quota deadline survives pause, resume and repeated scheduling', async () => {
  const { index, read, save, status } = fixture()
  read.mockResolvedValueOnce({ quota: true, retryAfterMs: retention })
  index.resume()
  await vi.advanceTimersByTimeAsync(interval)
  expect(status).toHaveBeenLastCalledWith(expect.stringContaining('quota'))
  index.suspend()
  index.resume(true)
  index.resume()
  await vi.advanceTimersByTimeAsync(retention - 1)
  expect(read).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(1)
  expect(save).toHaveBeenCalledOnce()
  index.suspend()
})

const DAY_MS = 86_400_000
test('a day-long playlist quota lets albums proceed and resumes the blocked offset after playback', async () => {
  vi.useFakeTimers()
  const playlist: Collection = { ...tile, kind: 'playlist', id: 'spotify:playlist:b', rawId: 'b' }
  const read = vi
    .fn()
    .mockResolvedValueOnce({ ...page, next: 1 })
    .mockResolvedValueOnce({ quota: true, retryAfterMs: DAY_MS })
    .mockResolvedValue(page)
  const save = vi.fn().mockResolvedValue(true)
  let busy = 0
  const index = libraryIndex({
    interval,
    retention: DAY_MS * 2,
    maxTracks: 10,
    missing: () => [playlist, tile],
    read,
    save,
    status: vi.fn(),
    busyUntil: () => busy,
  })
  index.resume()
  await vi.advanceTimersByTimeAsync(interval * 2)
  await vi.advanceTimersByTimeAsync(DAY_MS - 1)
  expect(read.mock.calls).toEqual([
    [playlist, 0],
    [playlist, 1],
    [tile, 0],
  ])
  busy = Date.now() + interval
  await vi.advanceTimersByTimeAsync(1)
  expect(save).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(interval)
  expect(read).toHaveBeenLastCalledWith(playlist, 1)
  expect(save.mock.calls.at(-1)?.[1]).toHaveLength(2)
  index.suspend()
})

test('inaccessible collections do not consume the failure budget or block later work', async () => {
  vi.useFakeTimers()
  const denied = Array.from({ length: 4 }, (_, i) => ({ ...tile, id: 'blocked' + i }))
  const read = vi.fn(async (item: Collection) => (item === tile ? page : { unavailable: true }))
  const save = vi.fn().mockResolvedValue(true)
  const status = vi.fn()
  const index = libraryIndex({
    interval,
    retention,
    maxTracks: 10,
    missing: () => [...denied, tile],
    read,
    save,
    status,
  })
  index.resume()
  await vi.advanceTimersByTimeAsync(retention)
  expect(save).toHaveBeenCalledOnce()
  expect(status).toHaveBeenLastCalledWith(expect.stringContaining('unavailable'))
  index.suspend()
})

const fastInterval = 750
test('fast start prioritizes small lists and slows down after throttling without retrying early', async () => {
  vi.useFakeTimers()
  const large = { ...tile, id: 'large', count: 200 }
  const read = vi.fn().mockResolvedValueOnce({ retryAfterMs: retention }).mockResolvedValue(page)
  const save = vi.fn().mockResolvedValue(true)
  const index = libraryIndex({
    interval,
    fastInterval,
    retention: 'persistent',
    maxTracks: large.count + tile.count,
    missing: () => [large, tile],
    priority: (item) => item.count,
    read,
    save,
    status: vi.fn(),
  })
  index.resume()
  await vi.advanceTimersByTimeAsync(0)
  expect(read).toHaveBeenCalledWith(tile, 0)
  await vi.advanceTimersByTimeAsync(retention - 1)
  expect(read).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(1)
  expect(save).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(interval - 1)
  expect(read).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(1)
  expect(read).toHaveBeenLastCalledWith(large, 0)
  index.suspend()
})

test('ten single-page collections complete under ten seconds on an idle connection', async () => {
  vi.useFakeTimers()
  const count = 10
  const items = Array.from({ length: count }, (_, i) => ({ ...tile, id: String(i) }))
  const read = vi.fn().mockResolvedValue(page)
  const save = vi.fn().mockResolvedValue(true)
  const index = libraryIndex({
    interval,
    fastInterval,
    retention,
    maxTracks: count,
    missing: () => items,
    read,
    save,
    status: vi.fn(),
  })
  index.resume()
  await vi.advanceTimersByTimeAsync((count - 1) * fastInterval)
  expect(save).toHaveBeenCalledTimes(count)
  expect(read).toHaveBeenCalledTimes(count)
  index.suspend()
})

test('renewal dates spread a simultaneous expiry and leave a retry buffer', () => {
  const window = 10 * DAY_MS
  const expiry = 30 * DAY_MS
  const times = Array.from({ length: 500 }, (_, id) => renewalAt(String(id), expiry, window))
  expect(new Set(times.map((time) => Math.floor(time / DAY_MS))).size).toBe(8)
  expect(Math.min(...times)).toBeGreaterThanOrEqual(expiry - window)
  expect(Math.max(...times)).toBeLessThan(expiry - 2 * DAY_MS)
  expect(renewalAt('1', expiry, window)).toBe(times[1])
})

test('missing work wins, renewals are paced and partial exclusions survive a quota wait', async () => {
  vi.useFakeTimers()
  const fresh = { ...tile, id: 'other' }
  const read = vi
    .fn()
    .mockResolvedValueOnce(page)
    .mockResolvedValueOnce({ ...page, next: 2, exclusions: { local: 1 } })
    .mockResolvedValueOnce({ retryAfterMs: DAY_MS, quota: true })
    .mockResolvedValue({ ...page, exclusions: { local: 1, restricted: 1 } })
  const save = vi.fn().mockResolvedValue(true)
  const index = libraryIndex({
    interval,
    retention: DAY_MS * 2,
    maxTracks: 10,
    missing: () => [tile, fresh],
    renewal: (item) => item === tile,
    read,
    save,
    status: vi.fn(),
  })
  index.resume()
  await vi.advanceTimersByTimeAsync(interval * 2)
  expect(read.mock.calls).toEqual([
    [fresh, 0],
    [tile, 0],
  ])
  expect(index.inspect(tile).offset).toBe(2)
  await vi.advanceTimersByTimeAsync(retention - 1)
  expect(read).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(1)
  expect(index.inspect(tile).status).toBe('Waiting for quota')
  expect(save).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(DAY_MS)
  expect(read).toHaveBeenLastCalledWith(tile, 2)
  expect(save.mock.calls.at(-1)?.[3]).toEqual({ local: 2, restricted: 1 })
  index.suspend()
})

test('capacity skips oversized lists across syncs, fills gaps and resumes when space returns', async () => {
  vi.useFakeTimers()
  const large = { ...tile, count: 2 }
  const small = { ...tile, id: 'small' }
  const pending = new Set([large, small])
  let space = 1
  const read = vi.fn(async (item: Collection) => ({ tracks: Array(item.count).fill(page.tracks[0]) }))
  const status = vi.fn()
  const index = libraryIndex({
    interval,
    retention,
    maxTracks: 2,
    capacity: () => space,
    missing: () => [...pending],
    read,
    status,
    save: async (item, songs) => {
      space -= songs.length
      return pending.delete(item)
    },
  })
  index.resume()
  await vi.advanceTimersByTimeAsync(interval)
  index.resume(true)
  await vi.advanceTimersByTimeAsync(retention)
  expect(read).toHaveBeenCalledOnce()
  expect(index.inspect(large).status).toBe('Cache limit reached')
  expect(status).toHaveBeenLastCalledWith(expect.stringContaining('Cache limit'))
  space = 2
  index.resume(true)
  await vi.advanceTimersByTimeAsync(interval)
  expect(pending.size).toBe(0)
  index.suspend()
})

test('a late quota reply delays resumed work without publishing a stale page', async () => {
  const { index, read, save } = fixture()
  let finish!: (value: { retryAfterMs: number }) => void
  read.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    }),
  )
  index.resume()
  await vi.advanceTimersByTimeAsync(interval)
  index.suspend()
  index.resume(true)
  finish({ retryAfterMs: retention })
  await vi.advanceTimersByTimeAsync(retention - 1)
  expect(read).toHaveBeenCalledOnce()
  expect(save).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(save).toHaveBeenCalledOnce()
  index.suspend()
})
