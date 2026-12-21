import { afterEach, expect, test, vi } from 'vitest'
import { libraryIndex } from './library-index'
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
    maxTracks: 10,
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
