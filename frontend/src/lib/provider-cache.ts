import type { Progress } from './library-index'
import type { CachePolicy, Exclusions, Retention, Song } from '../../../plugins/library-plugin'
import type { Collection, ProviderSource } from './music'

export type ListingPage = {
  checked?: number
  due?: number
  fetched?: number
  expires?: number
  collections: Collection[]
  next?: number
  validator?: string
}
export type Listing = Record<string, ListingPage>
export type CachedList = { exclusions?: Exclusions; id: string; revision?: string; songs: Song[]; expires: number }
type Payload = { pages: Listing; visibility?: string } | { songs: Song[]; revision?: string; exclusions?: Exclusions }
type RecentKey = [source: string, saved: number, account: string, expires: number, count: number, version: string]
type Entry = Payload & { source: ProviderSource; account: string; saved: number; expires: number }
const PARTIAL = 1
const POSITION = 2
const STORE = 'metadata'
// Shared by collection browsing and the searchable library. A loading batch
// is a network budget, independent of how much completed work we retain.
export const excludedCount = (counts?: Exclusions) => Object.values(counts ?? {}).reduce((a, b) => a + b, 0)
const MAX_LISTS = 2_000
const MAX_TRACKS = 50_000
const SESSION_MS = 600_000
const NEVER = Number.MAX_SAFE_INTEGER
const deadline = (saved: number, limit?: Retention) => (limit === 'persistent' ? NEVER : saved + (limit ?? 0))
const keys = (source: string) => IDBKeyRange.bound([source], [source, []])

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

// Keep only the source ID outside IndexedDB. A quit or aborted transaction
// must not turn a requested sign-out into a warm cache on the next launch.
const ERASE_PREFIX = 'kept:erase-library:'
const pendingErasures = new Map<string, symbol>()
try {
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith(ERASE_PREFIX)) pendingErasures.set(key.slice(ERASE_PREFIX.length), Symbol())
  }
} catch {
  // With local storage disabled the in-memory retry still works.
}

// Serialize across the commit callback as well as the database write. Two
// queued operations must not both replay the same pending deletion.
let committed = Promise.resolve()
function access<T>(action: (store: IDBObjectStore) => () => T) {
  // An older queued write must never claim a later sign-out's erase.
  const requested = [...pendingErasures]
  const result = committed.then(() => transact(action, requested))
  committed = result.then(() => undefined)
  return result
}

async function transact<T>(action: (store: IDBObjectStore) => () => T, requested: [string, symbol][]) {
  try {
    const db = await open()
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, 'readwrite')
      transaction.onabort = () => reject(transaction.error)
      const store = transaction.objectStore(STORE)
      // Queue erasures before reads in the same transaction. An aborted erase
      // also aborts the read, so it cannot expose a signed-out collection.
      const erasing = requested.filter(([source, token]) => pendingErasures.get(source) === token)
      for (const [source] of erasing) store.delete(keys(source))
      const result = action(store)
      transaction.oncomplete = () => {
        for (const [source, token] of erasing) {
          if (pendingErasures.get(source) !== token) continue
          pendingErasures.delete(source)
          try {
            localStorage.removeItem(ERASE_PREFIX + source)
          } catch {
            // Repeating an erase on restart is safe.
          }
        }
        resolve(result())
      }
    })
  } catch {
    // Storage unavailable or quota exhausted. Live reads remain usable.
    return undefined
  }
}

export function forgetCollections(source: ProviderSource) {
  pendingErasures.set(source, Symbol())
  try {
    localStorage.setItem(ERASE_PREFIX + source, '1')
  } catch {
    // Deletion itself does not depend on local storage.
  }
  return access(() => () => true)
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
  changed?: (id: string, list?: CachedList) => void,
) {
  const visibility = settingKeys.length ? JSON.stringify([...settingKeys].sort()) : undefined
  const readable = (entry: Entry, limit?: Retention) =>
    entry.account === account && !!account && Date.now() < Math.min(entry.expires, deadline(entry.saved, limit))

  function write(store: IDBObjectStore, id: string, payload: Payload, limit: Retention, saved = Date.now()) {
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
          pages = Object.fromEntries(
            Object.entries(entry.pages).filter(([, page]) => !page.expires || page.expires > Date.now()),
          )
        if (entry && pages && policy.indexIntervalMs) {
          for (const page of Object.values(pages)) {
            page.expires ??= entry.expires
            // A failed refresh can save old pages alongside new ones. The
            // enclosing record's save time is not their original fetch time.
            if (page.fetched === undefined && policy.legacyListingMaxMs && typeof policy.collectionsMs === 'number') {
              page.fetched = page.expires - policy.legacyListingMaxMs
              page.expires = Math.max(page.expires, page.fetched + policy.collectionsMs)
            }
          }
        }
      }
      return () => pages
    })
  }

  // Collections without a reliable revision may be reused only in this
  // session, until the next sync. Never restore them across app launches.
  const recent = new Map<string, CachedList>()
  type Checkpoint = Progress & { revision: string; account: string; expires: number }
  const partial = new Map<string, Checkpoint>()
  const positions = new Map<string, number>()
  function checkpoint(tile: Collection, progress: Progress) {
    if (!account || !tile.revision || !policy.tracksMs) return
    const { songs, offset, pages, started, exclusions } = progress
    const entry = {
      account,
      revision: tile.revision,
      exclusions,
      songs: songs.slice(),
      offset,
      pages,
      started,
      expires: deadline(started, policy.tracksMs),
    }
    partial.set(tile.id, entry)
    return access((store) => {
      store.put(entry, [source, PARTIAL, tile.id])
      return () => undefined
    })
  }
  function resume(tile: Collection) {
    const entry = partial.get(tile.id)
    if (entry && entry.revision === tile.revision && entry.expires > Date.now()) return entry
  }
  // An ordinal contains no track or collection metadata. Keep it across expiry
  // so even a library larger than one quota window gets a fair rotation.
  function advance(key: string, position: number) {
    positions.set(key, position)
    return access((store) => {
      store.put({ account, position }, [source, POSITION, key])
      return () => undefined
    })
  }
  function commit(pages: Listing, items: Map<string, Collection>, failed = new Set<string>()) {
    for (const id of recent.keys()) {
      if (failed.has(items.get(id)?.kind + 's')) continue
      changed?.(id)
      recent.delete(id)
    }
    if (!account) return
    return access((store) => {
      for (const [id, entry] of partial) {
        if (entry.expires <= Date.now() || (items.get(id)?.revision !== entry.revision && !failed.size)) {
          partial.delete(id)
          store.delete([source, PARTIAL, id])
        }
      }
      const changed: Collection[] = []
      const request = store.index('recent').openKeyCursor(keys(source), 'prev')
      request.onsuccess = () => {
        const cursor = request.result
        if (!cursor) return
        const [, id] = cursor.primaryKey as [string, string]
        const [, , owner, expires, , version] = cursor.key as RecentKey
        const tile = items.get(id)
        if (
          id &&
          (tile || !failed.size) &&
          (!version || tile?.revision !== version || owner !== account || expires <= Date.now())
        ) {
          store.delete(cursor.primaryKey)
          if (version && tile?.revision && tile.available && owner === account && expires > Date.now())
            changed.push(tile)
        }
        cursor.continue()
      }
      if (policy.collectionsMs && (Object.keys(pages).length || !failed.size)) {
        const expires = Math.min(
          deadline(Date.now(), policy.collectionsMs),
          ...Object.values(pages).map((page) => page.expires ?? NEVER),
        )
        write(store, '', { pages, visibility }, expires === NEVER ? 'persistent' : Math.max(0, expires - Date.now()))
      }
      return () => changed
    })
  }

  function read(tile: Collection) {
    if (!account || !policy.tracksMs) return
    if (!tile.revision) {
      const entry = recent.get(tile.id)
      return Promise.resolve(entry && entry.expires > Date.now() ? entry.songs : undefined)
    }
    return access((store) => {
      const request = store.get([source, tile.id])
      let songs: Song[] | undefined
      request.onsuccess = () => {
        const entry: Entry | undefined = request.result
        if (!entry || !('songs' in entry)) return
        if (
          readable(entry, policy.tracksMs) &&
          entry.revision === tile.revision &&
          (entry.songs.length || !tile.count || excludedCount(entry.exclusions) === tile.count)
        )
          songs = entry.songs
        else store.delete([source, tile.id])
      }
      return () => songs
    })
  }

  function save(tile: Collection, songs: Song[], started = Date.now(), exclusions?: Exclusions) {
    const limit = policy.tracksMs
    if (!account || !limit || songs.length > MAX_TRACKS || deadline(started, limit) <= Date.now()) return
    if (!songs.length && tile.count && excludedCount(exclusions) !== tile.count) {
      changed?.(tile.id)
      recent.delete(tile.id)
      return access((store) => {
        store.delete([source, tile.id])
        return () => undefined
      })
    }
    if (!tile.revision) {
      const now = Date.now()
      const entry = {
        id: tile.id,
        exclusions,
        songs,
        expires: Math.min(now + (policy.sessionTracksMs ?? SESSION_MS), deadline(started, limit)),
      }
      recent.delete(tile.id)
      recent.set(tile.id, entry)
      let total = 0
      let count = 0
      for (const [id, list] of [...recent].reverse()) {
        total += list.songs.length
        if (++count > MAX_LISTS || total > MAX_TRACKS || list.expires <= now) {
          recent.delete(id)
          changed?.(id)
        }
      }
      changed?.(tile.id, entry)
      return
    }
    const expires = deadline(started, limit)
    partial.delete(tile.id)
    return access((store) => {
      const evicted: string[] = []
      store.delete([source, PARTIAL, tile.id])
      write(store, tile.id, { songs, revision: tile.revision, exclusions }, limit, started)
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
          if (++count > MAX_LISTS || total > MAX_TRACKS) {
            store.delete(key)
            evicted.push(String(key[1]))
          }
        }
        cursor.continue()
      }
      return () => {
        changed?.(tile.id, { id: tile.id, revision: tile.revision, songs, expires, exclusions })
        for (const id of evicted) changed?.(id)
      }
    })
  }

  // A longer finite policy applies only to still-valid versioned data.
  // Never start the clock over at sign-in, on a cache hit or on a snapshot check.
  function trackDeadline(start: number, expires: number) {
    const limit = deadline(start, policy.tracksMs)
    return typeof policy.tracksMs === 'number' && expires > Date.now() ? limit : Math.min(expires, limit)
  }

  // Read once on account activation, never issue a transaction per keystroke.
  function hydrate() {
    if (!account || !policy.tracksMs) return
    return access((store) => {
      const request = store.openCursor(keys(source))
      const lists: CachedList[] = []
      request.onsuccess = () => {
        const cursor = request.result
        if (!cursor) return
        const [, slot, key] = cursor.key as [string, string | number, string]
        if (typeof slot === 'number') {
          const value = cursor.value
          if (value.account !== account) cursor.delete()
          else if (slot === POSITION) positions.set(key, value.position)
          else if (
            slot === PARTIAL &&
            value.expires > Date.now() &&
            value.expires <= deadline(value.started, policy.tracksMs)
          ) {
            const expires = trackDeadline(value.started, value.expires)
            if (expires !== value.expires) cursor.update({ ...value, expires })
            partial.set(key, { ...value, expires })
          } else cursor.delete()
          cursor.continue()
          return
        }
        const entry: Entry = cursor.value
        const [, id] = cursor.key as [string, string]
        if ('songs' in entry && entry.revision && readable(entry, policy.tracksMs)) {
          const expires = trackDeadline(entry.saved, entry.expires)
          if (expires > entry.expires) cursor.update({ ...entry, expires })
          lists.push({
            id,
            revision: entry.revision,
            ...(entry.exclusions ? { exclusions: entry.exclusions } : {}),
            songs: entry.songs,
            expires,
          })
        }
        cursor.continue()
      }
      return () => {
        for (const list of lists) changed?.(list.id, list)
      }
    })
  }

  return {
    checkpoint,
    resume,
    advance,
    positions,
    restore,
    hydrate,
    commit,
    read,
    save,
    maxTracks: MAX_TRACKS,
    maxLists: MAX_LISTS,
  }
}
