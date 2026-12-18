import type { CachePolicy, Retention, Song } from '../../../plugins/library-plugin'
import type { Collection, ProviderSource } from './music'

export type ListingPage = { collections: Collection[]; next?: number; validator?: string }
export type Listing = Record<string, ListingPage>
type Payload = { pages: Listing; visibility?: string } | { songs: Song[]; revision?: string }
type RecentKey = [source: string, saved: number, account: string, expires: number, count: number, version: string]
type Entry = Payload & { source: ProviderSource; account: string; saved: number; expires: number }
const STORE = 'metadata'
const MAX_LISTS = 40
const MAX_TRACKS = 5000
const SESSION_MS = 600_000
const NEVER = Number.MAX_SAFE_INTEGER
const deadline = (saved: number, limit?: Retention) => (limit === 'persistent' ? NEVER : saved + (limit ?? 0))
const keys = (source: ProviderSource) => IDBKeyRange.bound([source], [source, []])

// Queue all operations on one store, including sign-out and account changes.
// Version one contained snapshots without provider permission or page validators.
let database: Promise<IDBDatabase> | undefined
function open() {
  return (database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('kept-plugin-library', 2)
    // Keep deferred writes (especially logout deletes) ordered if another
    // window blocks the upgrade. The caller bounds every foreground read.
    request.onupgradeneeded = () => {
      const db = request.result
      if (db.objectStoreNames.contains('collections')) db.deleteObjectStore('collections')
      const store = db.createObjectStore(STORE)
      store.createIndex('expires', 'expires')
      store.createIndex('recent', ['source', 'saved', 'account', 'expires', 'count', 'version'])
    }
    request.onerror = () => {
      database = undefined
      reject(request.error)
    }
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => {
        db.close()
        database = undefined
      }
      db.onclose = () => {
        database = undefined
      }
      resolve(db)
    }
  }))
}

async function access<T>(action: (store: IDBObjectStore) => () => T) {
  try {
    const db = await open()
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, 'readwrite')
      transaction.onabort = () => reject(transaction.error)
      const result = action(transaction.objectStore(STORE))
      transaction.oncomplete = () => resolve(result())
    })
  } catch {
    // Storage unavailable or quota exhausted. Live reads remain usable.
    return undefined
  }
}

export function forgetCollections(source: ProviderSource) {
  return access((store) => {
    store.delete(keys(source))
    return () => undefined
  })
}

export function purgeExpired() {
  return access((store) => {
    const request = store.index('expires').openKeyCursor(IDBKeyRange.upperBound(Date.now()))
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) return
      store.delete(cursor.primaryKey)
      cursor.continue()
    }
    return () => undefined
  })
}

export function providerCache(
  source: ProviderSource,
  account: string,
  policy: CachePolicy,
  settingKeys: string[] = [],
) {
  const visibility = settingKeys.length ? JSON.stringify([...settingKeys].sort()) : undefined
  const readable = (entry: Entry, limit?: Retention) =>
    entry.account === account && !!account && Date.now() < Math.min(entry.expires, deadline(entry.saved, limit))

  function write(store: IDBObjectStore, id: string, payload: Payload, limit: Retention) {
    const saved = Date.now()
    const count = 'songs' in payload ? payload.songs.length : 0
    const version = 'songs' in payload ? (payload.revision ?? '') : ''
    store.put({ source, account, saved, count, version, expires: deadline(saved, limit), ...payload }, [source, id])
  }

  // Apply a tighter policy even to lists the user never opens again.
  function restore() {
    return access((store) => {
      const request = store.index('recent').openKeyCursor(keys(source))
      request.onsuccess = () => {
        const cursor = request.result
        if (!cursor) return
        const [, saved, owner, expires] = cursor.key as RecentKey
        const [, id] = cursor.primaryKey as [string, string]
        const limit = id ? policy.tracksMs : policy.collectionsMs
        if (!limit || owner !== account || expires <= Date.now() || expires > deadline(saved, limit)) {
          store.delete(cursor.primaryKey)
        }
        cursor.continue()
      }
      let pages: Listing | undefined
      const snapshot = store.get([source, ''])
      snapshot.onsuccess = () => {
        const entry: Entry | undefined = snapshot.result
        if (
          entry &&
          'pages' in entry &&
          entry.visibility === visibility &&
          readable(entry, policy.collectionsMs) &&
          entry.expires <= deadline(entry.saved, policy.collectionsMs)
        )
          pages = entry.pages
      }
      return () => pages
    })
  }

  // Collections without a reliable revision may be reused only in this
  // session, until the next sync. Never restore them across app launches.
  let recent: { id: string; expires: number; songs: Song[] } | undefined
  function commit(pages: Listing, items: Map<string, Collection>) {
    recent = undefined
    if (!account) return
    return access((store) => {
      const changed: Collection[] = []
      const request = store.index('recent').openKeyCursor(keys(source), 'prev')
      request.onsuccess = () => {
        const cursor = request.result
        if (!cursor) return
        const [, id] = cursor.primaryKey as [string, string]
        const [, , owner, expires, , version] = cursor.key as RecentKey
        const tile = items.get(id)
        if (id && (!version || tile?.revision !== version || owner !== account || expires <= Date.now())) {
          store.delete(cursor.primaryKey)
          if (version && tile?.revision && tile.available && owner === account && expires > Date.now())
            changed.push(tile)
        }
        cursor.continue()
      }
      if (policy.collectionsMs) write(store, '', { pages, visibility }, policy.collectionsMs)
      return () => changed
    })
  }

  function read(tile: Collection) {
    if (!account || !policy.tracksMs) return
    if (!tile.revision)
      return Promise.resolve(recent?.id === tile.id && recent.expires > Date.now() ? recent.songs : undefined)
    return access((store) => {
      const request = store.get([source, tile.id])
      let songs: Song[] | undefined
      request.onsuccess = () => {
        const entry: Entry | undefined = request.result
        if (!entry || !('songs' in entry)) return
        if (readable(entry, policy.tracksMs) && entry.revision === tile.revision) songs = entry.songs
        else store.delete([source, tile.id])
      }
      return () => songs
    })
  }

  function save(tile: Collection, songs: Song[]) {
    const limit = policy.tracksMs
    if (!account || !limit || songs.length > MAX_TRACKS) return
    if (!tile.revision) {
      const now = Date.now()
      recent = { id: tile.id, songs, expires: Math.min(now + SESSION_MS, deadline(now, limit)) }
      return
    }
    return access((store) => {
      write(store, tile.id, { songs, revision: tile.revision }, limit)
      const request = store.index('recent').openKeyCursor(keys(source), 'prev')
      let count = 0
      let total = 0
      request.onsuccess = () => {
        const cursor = request.result
        if (!cursor) return
        const key = cursor.primaryKey
        if (Array.isArray(key) && key[1] && Array.isArray(cursor.key)) {
          const [, , , , size] = cursor.key as RecentKey
          total += size
          if (++count > MAX_LISTS || total > MAX_TRACKS) store.delete(key)
        }
        cursor.continue()
      }
      return () => undefined
    })
  }

  return { restore, commit, read, save, maxTracks: MAX_TRACKS }
}
