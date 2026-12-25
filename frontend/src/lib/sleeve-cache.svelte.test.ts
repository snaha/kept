import { expect, it, onTestFinished, vi } from 'vitest'
import { cachedSleeve } from './sleeve-cache'
import SleeveWorker from './sleeve-worker?worker'
import type { Sleeve } from './sleeves.svelte'

const print = (): Sleeve => ({
  id: 'local:album:' + crypto.randomUUID(),
  title: 'Test print',
  owner: ['desktop', crypto.randomUUID()],
  style: 'silk',
  version: 0,
  large: false,
})

// Wait for earlier writes before checking what another request can read.
async function flushWrites() {
  const request = indexedDB.open('kept-sleeves')
  await new Promise<void>((resolve, reject) => {
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      const transaction = db.transaction(['player', 'thumbnails'])
      transaction.oncomplete = () => resolve()
      transaction.onabort = () => reject(transaction.error)
      db.close()
    }
  })
}

async function render(sleeve: Sleeve) {
  const worker = new SleeveWorker()
  // The production worker stays alive after paint to finish background writes.
  onTestFinished(() => worker.terminate())
  return new Promise<Blob>((resolve, reject) => {
    worker.onmessage = ({ data }) => resolve(data)
    worker.onerror = reject
    worker.postMessage(sleeve)
  })
}

it('reuses a saved print in a new worker and writes newly painted editions back to disk', async () => {
  const sleeve = print()
  const canvas = new OffscreenCanvas(2, 2)
  canvas.getContext('2d')!.fillRect(0, 0, 2, 2)
  const sample = await canvas.convertToBlob({ type: 'image/jpeg' })
  await cachedSleeve(sleeve, async () => sample)
  await flushWrites()
  const hit = await render(sleeve)
  expect(await hit.arrayBuffer()).toEqual(await sample.arrayBuffer())
  const next = { ...sleeve, version: 1 }
  const painted = await render(next)
  expect(painted.size).toBeGreaterThan(sample.size)
  await flushWrites()
  const paint = vi.fn(async () => sample)
  expect((await cachedSleeve(next, paint)).size).toBe(painted.size)
  expect(paint).not.toHaveBeenCalled()
})

it('separates artwork inputs, keeps provider prints transient and tolerates blocked storage', async () => {
  const sleeve = print()
  const blob = new Blob(['fixture'], { type: 'image/jpeg' })
  const paint = vi.fn(async () => blob)
  await cachedSleeve(sleeve, paint)
  await flushWrites()
  for (const change of [
    { large: true },
    { title: 'Updated' },
    { style: 'jazz' as const },
    { hue: 0 },
    { owner: ['other'] },
  ]) {
    paint.mockClear()
    await cachedSleeve({ ...sleeve, ...change }, paint)
    await flushWrites()
    await cachedSleeve({ ...sleeve, ...change }, paint)
    expect(paint).toHaveBeenCalledTimes(1)
  }
  paint.mockClear()
  const provider = { ...sleeve, id: 'spotify:album:fixture' }
  await cachedSleeve(provider, paint)
  await cachedSleeve(provider, paint)
  expect(paint).toHaveBeenCalledTimes(2)
  const transaction = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(() => {
    throw new Error('Storage blocked')
  })
  try {
    expect(await cachedSleeve(sleeve, paint)).toBe(blob)
  } finally {
    transaction.mockRestore()
  }
})

it('delivers the painted sleeve before its write completes and recovers after a stalled read', async () => {
  const sleeve = print()
  const blob = new Blob(['fixture'], { type: 'image/jpeg' })
  const paint = vi.fn(async () => blob)
  const events: string[] = []
  const put = IDBObjectStore.prototype.put
  const saving = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(function (
    this: IDBObjectStore,
    ...args
  ) {
    this.transaction.addEventListener('complete', () => events.push('saved'))
    return put.apply(this, args)
  })
  try {
    await cachedSleeve(sleeve, paint)
    events.push('displayed')
    const lookup = vi.spyOn(IDBObjectStore.prototype, 'get')
    try {
      await cachedSleeve(print(), paint)
      expect(lookup).not.toHaveBeenCalled()
    } finally {
      lookup.mockRestore()
    }
    await vi.waitFor(() => expect(events).toEqual(['displayed', 'saved']))
  } finally {
    saving.mockRestore()
  }

  const get = IDBObjectStore.prototype.get
  let release: (() => void) | undefined
  const reading = vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementationOnce(function (
    this: IDBObjectStore,
    key,
  ) {
    const request = get.call(this, key)
    request.addEventListener('success', (event) => {
      event.stopImmediatePropagation()
      release = () => request.onsuccess?.(event)
    })
    return request
  })
  try {
    paint.mockClear()
    await cachedSleeve(sleeve, paint)
    expect(paint).toHaveBeenCalledOnce()
    release?.()
    await vi.waitFor(async () => expect(await cachedSleeve(sleeve, paint)).not.toBe(blob))
  } finally {
    reading.mockRestore()
  }
})
