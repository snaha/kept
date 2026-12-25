import type { Sleeve } from './sleeves.svelte'

// Bump when the drawing or encoding changes. Keep large player images from
// displacing the thumbnails that make scrolling a large collection cheap.
const PRINT_REVISION = 1
const THUMBNAILS = 'thumbnails'
const PLAYER = 'player'
const THUMBNAIL_LIMIT = 4096
const PLAYER_LIMIT = 256
const STORAGE_TIMEOUT_MS = 250
// Bypass a stalled read until it settles. Never build a backlog of writes.
let stalled = false
const writes = new Map<string, { key: string; blob: Blob }>()
let database: Promise<IDBDatabase> | undefined

function open() {
  return (database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('kept-sleeves', 1)
    request.onupgradeneeded = () => {
      for (const name of [THUMBNAILS, PLAYER]) request.result.createObjectStore(name).createIndex('saved', 'saved')
    }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = db.onclose = () => {
        db.close()
        database = undefined
      }
      resolve(db)
    }
  }))
}

// Storage can be blocked, full or slow. Leave the worker free to paint.
async function bounded<T>(operation: Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      operation,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => {
          stalled = true
          const resume = () => {
            stalled = false
          }
          void operation.then(resume, resume)
          resolve(undefined)
        }, STORAGE_TIMEOUT_MS)
      }),
    ])
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
  }
}

async function read(name: string, key: string) {
  const db = await open()
  return new Promise<Blob | undefined>((resolve, reject) => {
    const request = db.transaction(name).objectStore(name).get(key)
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const blob: unknown = request.result?.blob
      resolve(blob instanceof Blob && blob.size && blob.type.startsWith('image/') ? blob : undefined)
    }
  })
}

async function save(name: string, key: string, blob: Blob) {
  const db = await open()
  return new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(name, 'readwrite')
    transaction.onabort = () => reject(transaction.error)
    transaction.oncomplete = () => resolve()
    const store = transaction.objectStore(name)
    store.put({ blob, saved: Date.now() }, key)
    const count = store.count()
    count.onsuccess = () => {
      let excess = count.result - (name === PLAYER ? PLAYER_LIMIT : THUMBNAIL_LIMIT)
      if (excess <= 0) return
      const oldest = store.index('saved').openKeyCursor()
      oldest.onsuccess = () => {
        const cursor = oldest.result
        if (!cursor) return
        store.delete(cursor.primaryKey)
        if (--excess > 0) cursor.continue()
      }
    }
  })
}

export async function cachedSleeve(sleeve: Sleeve, paint: (sleeve: Sleeve) => Promise<Blob>) {
  // Provider titles follow their own retention policies. Keep them in memory only.
  if (stalled || !sleeve.id.startsWith('local:') || !sleeve.owner) return paint(sleeve)
  const { owner, id, title, version, style, hue, large } = sleeve
  const name = large ? PLAYER : THUMBNAILS
  const key = JSON.stringify([PRINT_REVISION, owner, id, title, version, style, hue])
  // IndexedDB serializes reads behind writes to the same store. Let the
  // next visible tile paint immediately while that store is busy.
  const saving = writes.get(name)
  if (saving) return saving.key === key ? saving.blob : paint(sleeve)
  const cached = await bounded(read(name, key))
  if (cached) return cached
  const blob = await paint(sleeve)
  if (!stalled && !writes.has(name)) {
    writes.set(name, { key, blob })
    void save(name, key, blob)
      .catch(() => {})
      .finally(() => writes.delete(name))
  }
  return blob
}
