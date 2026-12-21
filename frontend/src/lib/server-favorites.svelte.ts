import { readJsonPreference, writePreference } from './preferences'
import { SvelteMap, SvelteSet } from 'svelte/reactivity'
import { ok, session } from './api.svelte'
import { localId, type Collection } from './music'
import { isVirtualCollection } from './virtual-catalog'

const PREFIX = localId('album', '')
const serverId = (tile: Collection) => {
  if (window.desktop?.rustEngine) return
  if (tile.source !== 'local' || tile.kind !== 'album') return
  if (!isVirtualCollection(tile)) return tile.rawId
  // As with playback and artwork, prefer the newest Navidrome link.
  const alias = tile.aliases?.[0]
  return alias?.startsWith(PREFIX) ? alias.slice(PREFIX.length) : undefined
}

class Favorites {
  values = new SvelteMap<string, boolean>()
  pending = new SvelteSet<string>()
  // An absent entry is a pre-sync device choice. Don't silently upload or discard it.
  key = JSON.stringify(['kept.album-stars.v1', window.desktop ? 'desktop' : session.base, session.username])
  choices = new SvelteMap<string, boolean | 'synced'>()
  constructor() {
    const saved = readJsonPreference<unknown>(this.key, {})
    if (!saved || typeof saved !== 'object') return
    for (const [id, value] of Object.entries(saved)) {
      if (typeof value === 'boolean' || value === 'synced') this.choices.set(id, value)
    }
  }

  persist() {
    writePreference(this.key, JSON.stringify(Object.fromEntries(this.choices)))
  }

  snapshot = $state.raw<Set<string>>()
  revision = 0
  lastRead = 0
  deferred = false
  reading = false
}

const accounts = new WeakMap<object, Favorites>()
function state(api: object) {
  let favorites = accounts.get(api)
  if (!favorites) {
    favorites = new Favorites()
    accounts.set(api, favorites)
  }
  return favorites
}

const FOCUS_INTERVAL_MS = 15000
export function refreshOnFocus() {
  if (session.api && Date.now() - state(session.api).lastRead >= FOCUS_INTERVAL_MS) void refreshFavorites()
}

export async function refreshFavorites() {
  if (window.desktop?.rustEngine) return
  const api = session.api
  if (!api?.getStarred2) return
  const favorites = state(api)
  if (favorites.pending.size) {
    favorites.deferred = true
    return
  }
  favorites.reading = true
  favorites.deferred = false
  favorites.lastRead = Date.now()
  const mine = ++favorites.revision
  try {
    const { starred2 } = ok(await api.getStarred2())
    if (!starred2 || mine !== favorites.revision || session.api !== api) return
    const snapshot = new Set(starred2.album?.map((album) => album.id))
    const previous = favorites.snapshot
    if (!previous || previous.size !== snapshot.size || [...snapshot].some((id) => !previous.has(id))) {
      favorites.snapshot = snapshot
    }
    favorites.values.clear()
    let changed = false
    for (const [id, choice] of favorites.choices) {
      if (choice === snapshot.has(id)) {
        favorites.choices.set(id, 'synced')
        changed = true
      }
    }
    if (changed) favorites.persist()
  } catch {
    // Keep the last snapshot, or the device decisions while offline.
  } finally {
    if (mine === favorites.revision) favorites.reading = false
  }
}

export function serverFavorite(tile: Collection, local?: boolean) {
  const id = serverId(tile)
  if (!session.api || !id) return
  const favorites = state(session.api)
  const choice = favorites.choices.get(id)
  if (typeof choice === 'boolean') return choice
  if (!choice && local !== undefined) return local
  const listed = isVirtualCollection(tile) ? undefined : tile.favorite
  return favorites.values.get(id) ?? favorites.snapshot?.has(id) ?? listed
}

export function favoriteStatus(tile: Collection, local?: boolean) {
  const id = serverId(tile)
  if (!session.api || !id) return
  const favorites = state(session.api)
  if (favorites.pending.has(id)) return 'pending'
  const choice = favorites.choices.get(id)
  if (typeof choice === 'boolean') return 'failed'
  if (!choice && local !== undefined && favorites.snapshot && local !== favorites.snapshot.has(id)) return 'local'
}

export function canAdoptFavorite(tile: Collection) {
  return !!(session.api && serverId(tile) && state(session.api).snapshot)
}

export function useServerFavorite(tile: Collection, save: (value: boolean) => void) {
  const id = serverId(tile)
  if (!session.api || !id) return
  const favorites = state(session.api)
  if (favorites.pending.has(id) || !favorites.snapshot) return
  const value = favorites.snapshot.has(id)
  favorites.choices.set(id, 'synced')
  favorites.persist()
  save(value)
}

export async function setFavorite(tile: Collection, value: boolean, save: () => void) {
  const api = session.api
  const id = serverId(tile)
  if (!api?.star || !api.unstar || !id) {
    save()
    return
  }
  const favorites = state(api)
  if (favorites.pending.has(id)) return
  if (favorites.reading) {
    favorites.deferred = true
    favorites.reading = false
  }
  favorites.revision++
  favorites.pending.add(id)
  favorites.choices.set(id, value)
  favorites.persist()
  save()
  try {
    ok(await api[value ? 'star' : 'unstar']({ albumId: id }))
    if (session.api !== api) return
    favorites.values.set(id, value)
    favorites.choices.set(id, 'synced')
    favorites.persist()
  } catch {
    // Keep the device intent for an explicit retry, including after restart.
  } finally {
    favorites.pending.delete(id)
    if (favorites.deferred && !favorites.pending.size && session.api === api) void refreshFavorites()
  }
}
