import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { login, logout } from './api.svelte'
import { metadata } from './discovery.svelte'
import {
  favoriteStatus,
  serverFavorite,
  refreshFavorites,
  setFavorite,
  useServerFavorite,
} from './server-favorites.svelte'
import type { Collection } from './music'

const tile: Collection = {
  source: 'local',
  kind: 'album',
  id: 'local:album:album:test',
  rawId: 'album:test',
  aliases: ['local:album:linked'],
  title: 'Test',
  sub: '',
  count: 1,
  available: true,
  cover: '',
}
const reply = (payload: object = {}) =>
  Response.json({
    'subsonic-response': {
      status: 'ok',
      version: '1.16.1',
      user: { adminRole: false },
      ...payload,
    },
  })
const connect = () => login({ url: 'https://server.example', username: 'test', password: 'fixture' })

function deferredResponse() {
  let resolve!: (response: Response) => void
  const promise = new Promise<Response>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

beforeEach(async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => reply()),
  )
  await connect()
})
afterEach(() => {
  logout()
  localStorage.clear()
  vi.unstubAllGlobals()
})

it('uses the linked server album and lets a later snapshot supersede local edits', async () => {
  const save = vi.fn()
  const old = deferredResponse()
  vi.mocked(fetch).mockReturnValueOnce(old.promise)
  const read = refreshFavorites()
  vi.mocked(fetch)
    .mockResolvedValueOnce(reply())
    .mockResolvedValueOnce(
      reply({
        starred2: { album: [{ id: 'linked' }, { id: 'other' }] },
      }),
    )
  await setFavorite(tile, true, save)
  expect(String(vi.mocked(fetch).mock.calls.at(-2)?.[0])).toMatch(/star.*albumId=linked/)
  await vi.waitFor(() => expect(serverFavorite({ ...tile, rawId: 'other' })).toBe(true))
  old.resolve(reply({ starred2: {} }))
  await read
  expect(metadata(tile).favorite).toBe(true)
  await setFavorite(tile, false, save)
  expect(String(vi.mocked(fetch).mock.calls.at(-1)?.[0])).toMatch(/unstar.*albumId=linked/)
  expect(metadata(tile).favorite).toBe(false)
  vi.mocked(fetch).mockResolvedValueOnce(reply({ starred2: { album: [{ id: 'linked' }] } }))
  await refreshFavorites()
  expect(metadata(tile).favorite).toBe(true)
  expect(save).toHaveBeenCalledTimes(2)
})

it('keeps an offline star and isolates a late retry from another account', async () => {
  const save = vi.fn()
  vi.mocked(fetch).mockResolvedValueOnce(reply({ status: 'failed', error: { message: 'offline' } }))
  await setFavorite(tile, true, save)
  expect(metadata(tile).favorite).toBe(true)
  expect(favoriteStatus(tile)).toBe('failed')
  const pending = deferredResponse()
  vi.mocked(fetch).mockReturnValueOnce(pending.promise)
  const retry = setFavorite(tile, true, save)
  expect(metadata(tile).favorite).toBe(true)
  await login({ url: 'https://other.example', username: 'other', password: 'fixture' })
  pending.resolve(reply())
  await retry
  expect(save).toHaveBeenCalledTimes(2)
  expect(metadata(tile).favorite).toBe(false)
})

it('keeps unlinked favorites on the device', async () => {
  const save = vi.fn()
  vi.mocked(fetch).mockClear()
  await setFavorite({ ...tile, aliases: [] }, true, save)
  expect(save).toHaveBeenCalledOnce()
  expect(fetch).not.toHaveBeenCalled()
})

it('preserves a legacy favorite until its owner elects to sync', async () => {
  vi.mocked(fetch).mockResolvedValueOnce(reply({ starred2: {} }))
  await refreshFavorites()
  expect(serverFavorite(tile, true)).toBe(true)
  expect(favoriteStatus(tile, true)).toBe('local')
  await setFavorite(tile, true, vi.fn())
  vi.mocked(fetch).mockResolvedValueOnce(reply({ starred2: {} }))
  await refreshFavorites()
  expect(serverFavorite(tile, true)).toBe(false)
})

it('can adopt the server choice without overwriting another client', async () => {
  const save = vi.fn()
  vi.mocked(fetch).mockResolvedValueOnce(reply({ starred2: {} }))
  await refreshFavorites()
  vi.mocked(fetch).mockClear()
  const legacy = { ...tile, favorite: true }
  expect(metadata(legacy).favorite).toBe(true)
  useServerFavorite(legacy, save)
  expect(save).toHaveBeenCalledWith(false)
  expect(metadata(legacy).favorite).toBe(false)
  expect(fetch).not.toHaveBeenCalled()
})

it('prefers fresh server tiles to synced device metadata before the snapshot arrives', async () => {
  await setFavorite(tile, true, vi.fn())
  await connect()
  const listed = { ...tile, id: 'local:album:linked', rawId: 'linked', favorite: false }
  expect(serverFavorite(listed, true)).toBe(false)
})

it('restarts a refresh deferred by a pending save', async () => {
  const pending = deferredResponse()
  vi.mocked(fetch)
    .mockClear()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(reply({ starred2: {} }))
  const save = setFavorite(tile, true, vi.fn())
  await refreshFavorites()
  expect(fetch).toHaveBeenCalledOnce()
  pending.resolve(reply())
  await save
  await vi.waitFor(() => expect(metadata(tile).favorite).toBe(false))
  expect(fetch).toHaveBeenCalledTimes(2)
})
