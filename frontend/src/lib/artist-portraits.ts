import { coverUrl, ok, session } from './api.svelte'
import { isVirtualCollection } from './virtual-catalog'
import type { Collection } from './music'

const PORTRAIT_SIZE = 96
const FAILURE_RETRY_MS = 15000
const IDLE_TIMEOUT_MS = 1500
const idle = () =>
  new Promise<void>((resolve) => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(() => resolve(), { timeout: IDLE_TIMEOUT_MS })
    else setTimeout(resolve, 0)
  })
const REFRESH_MS = 5 * 60 * 1000
type Directory = { expires: number; ids: Promise<Map<string, string>> }
const directories = new WeakMap<object, Directory>()

// Virtual artist rows have a name, not a Navidrome ID. Share a single directory
// read across visible results. Only request artwork through the local server.
export async function portrait(artist: Collection) {
  const api = session.api
  if (artist.cover || !api?.getArtists || !isVirtualCollection(artist)) return artist.cover
  let directory = directories.get(api)
  if (!directory || directory.expires <= Date.now()) {
    const ids = idle()
      .then(async () => {
        if (session.api !== api) return new Map<string, string>()
        const response = await api.getArtists()
        const byName = new Map<string, string>()
        for (const group of ok(response).artists.index ?? []) {
          for (const item of group.artist ?? []) {
            byName.set(item.name, byName.has(item.name) ? '' : (item.coverArt ?? ''))
          }
        }
        return byName
      })
      .catch(() => {
        if (directory) directory.expires = Date.now() + FAILURE_RETRY_MS
        return new Map<string, string>()
      })
    directory = { ids, expires: Date.now() + REFRESH_MS }
    directories.set(api, directory)
  }
  const id = (await directory.ids).get(artist.title)
  return api === session.api ? coverUrl(id, PORTRAIT_SIZE) : ''
}
