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
