import type { Track } from './music'
import { albumIdentity } from './library.svelte'
import type { SleeveStyle } from './sleeve-choice'
import { coverEditions, disposeChoices, printChoice, sleeveOwner } from './sleeve-preferences.svelte'
import SleeveWorker from './sleeve-worker?worker'

export type Sleeve = {
  id: string
  title: string
  version: number
  style: SleeveStyle
  large: boolean
  hue?: number
  owner?: string[]
}
type Job = { sleeve: Sleeve; viewers: Set<HTMLImageElement>; priority: boolean; retried?: boolean }
type Cached = { url: string; viewers: Set<HTMLImageElement> }
const SCROLL_SETTLE_MS = 90
const FAST_SCROLL_FRACTION = 0.12
let resumeAt = 0

export function noteCoverScroll(distance: number, step: number) {
  if (Math.abs(distance) > step * FAST_SCROLL_FRACTION) resumeAt = performance.now() + SCROLL_SETTLE_MS
}

const CACHE_LIMIT = 96
const PLAYER_CACHE_LIMIT = 6
const IDLE_MS = 15_000
const JOB_TIMEOUT_MS = 10_000
const pending = new Map<string, Job>()
const thumbnails = new Map<string, Cached>()
const largeCovers = new Map<string, Cached>()
let worker: Worker | undefined
let retryAt = 0
let active: string | undefined
let timer: ReturnType<typeof setTimeout> | undefined
let frame: number | undefined

export function canGenerate() {
  return typeof Worker === 'function' && typeof OffscreenCanvas === 'function'
}

export function hasRemix(albumId: string) {
  return canGenerate() && !!coverEditions(albumId)?.current
}

// Some plugin tracks have no album reference. In that case the collection
// that supplied the track owns its generated artwork, including Liked Songs.
export function trackSleeve(track: Track) {
  if (!canGenerate()) return
  const origin = track.playbackOrigin ?? track.albumInfo
  if (origin && origin.kind !== 'artist' && hasRemix(origin.id)) return { id: origin.id, title: origin.title }
  if (track.albumId && (!track.cover || hasRemix(track.albumId))) {
    return albumIdentity(track.albumId) ?? { id: track.albumId, title: track.album || 'Album' }
  }
  if (!track.cover && origin && !origin.cover && origin.kind !== 'artist') return { id: origin.id, title: origin.title }
}

function stop() {
  clearTimeout(timer)
  if (worker) {
    worker.onmessage = null
    worker.onerror = null
    worker.terminate()
  }
  worker = undefined
}

export function disposeSleeves() {
  stop()
  if (frame !== undefined) cancelAnimationFrame(frame)
  frame = undefined
  active = undefined
  resumeAt = 0
  retryAt = 0
  observer.disconnect()
  pending.clear()
  for (const cache of [thumbnails, largeCovers]) {
    for (const { url } of cache.values()) URL.revokeObjectURL(url)
    cache.clear()
  }
  disposeChoices()
}

function retireWhenIdle() {
  if (worker && !active && !pending.size) {
    clearTimeout(timer)
    timer = setTimeout(stop, IDLE_MS)
  }
}

function schedule() {
  if (active || frame !== undefined || !pending.size) return
  frame = requestAnimationFrame(start)
}

// Only submit one job at a time. A scroll can drop pending work before it reaches the worker.
function nextJob() {
  for (const entry of pending) if (entry[1].priority) return entry
  return pending.entries().next().value
}

function start() {
  frame = undefined
  const first = nextJob()
  if (!first) return
  const [key, job] = first
  if (!job.priority && performance.now() < resumeAt) {
    schedule()
    return
  }
  clearTimeout(timer)
  // Leave visible jobs queued during backoff. A priority request can
  // start immediately and wake the remaining tiles on success.
  const delay = retryAt - performance.now()
  if (!job.priority && delay > 0) {
    timer = setTimeout(schedule, delay)
    return
  }
  active = key
  try {
    worker ??= new SleeveWorker()
    worker.onmessage = (event: MessageEvent<Blob | undefined>) => finish(event.data)
    worker.onerror = () => finish()
    timer = setTimeout(() => finish(), JOB_TIMEOUT_MS)
    worker.postMessage(job.sleeve)
  } catch {
    finish()
  }
}

function finish(blob?: Blob) {
  if (!active) return
  clearTimeout(timer)
  const job = pending.get(active)
  pending.delete(active)
  if (blob) retryAt = 0
  if (blob && job) {
    const url = URL.createObjectURL(blob)
    const cache = job.sleeve.large ? largeCovers : thumbnails
    cache.set(active, { url, viewers: job.viewers })
    for (const image of job.viewers) {
      image.alt = originals.get(image)?.originalAlt ?? ''
      image.src = url
    }
    trimCache(cache)
  } else if (!blob) {
    if (performance.now() >= retryAt) retryAt = performance.now() + IDLE_MS
    // A second edition may be replacing a decoded first edition in-place.
    // A failed request must never present the old print as the new selection.
    if (job) for (const image of job.viewers) showFallback(image, job.sleeve.title)
    // A blocked worker affects the whole visible queue. Keep the original
    // image or title on screen while the queued jobs wait for recovery.
    for (const waiting of pending.values()) {
      for (const image of waiting.viewers) showFallback(image, waiting.sleeve.title)
    }
    if (job && !job.priority && !job.retried) {
      job.retried = true
      pending.set(active, job)
    }
    stop()
  }
  active = undefined
  if (pending.size) schedule()
  else retireWhenIdle()
}

// Small covers share a URL. Keep a separate cache for the larger player artwork.
function trimCache(cache: Map<string, Cached>) {
  const limit = cache === largeCovers ? PLAYER_CACHE_LIMIT : CACHE_LIMIT
  if (cache.size <= limit) return
  for (const [key, entry] of cache) {
    if (entry.viewers.size) continue
    URL.revokeObjectURL(entry.url)
    cache.delete(key)
    if (cache.size <= limit) break
  }
}

function request(image: HTMLImageElement, sleeve: Sleeve, priority: boolean, fallback: string, thumbnail: string) {
  const originalAlt = image.alt
  originals.set(image, { fallback, thumbnail, originalAlt })
  const failed = () => showFallback(image, sleeve.title, true)
  image.addEventListener('error', failed)
  const key = JSON.stringify(sleeve)
  const cache = sleeve.large ? largeCovers : thumbnails
  const cached = cache.get(key)
  if (cached) {
    cache.delete(key)
    cache.set(key, cached)
    cached.viewers.add(image)
    if (image.src !== cached.url) image.src = cached.url
  } else {
    const job = pending.get(key) ?? {
      sleeve: { ...sleeve, owner: sleeveOwner(sleeve.id) },
      viewers: new Set<HTMLImageElement>(),
      priority,
    }
    job.viewers.add(image)
    pending.set(key, job)
    job.priority ||= priority
    if (performance.now() < retryAt) showFallback(image, sleeve.title)
    schedule()
  }
  return () => {
    image.removeEventListener('error', failed)
    originals.delete(image)
    if (image.alt !== originalAlt) image.alt = originalAlt
    const job = pending.get(key)
    job?.viewers.delete(image)
    if (!job?.viewers.size) pending.delete(key)
    if (!pending.size && !active) {
      clearTimeout(timer)
      if (frame !== undefined) cancelAnimationFrame(frame)
      frame = undefined
      retireWhenIdle()
    }
    cache.get(key)?.viewers.delete(image)
    trimCache(cache)
  }
}

const originals = new WeakMap<HTMLImageElement, { fallback: string; thumbnail: string; originalAlt: string }>()
function showFallback(image: HTMLImageElement, title: string, decodeFailed = false) {
  const sources = originals.get(image)
  const current = image.getAttribute('src')
  if (!decodeFailed && current && (current === sources?.fallback || current === sources?.thumbnail)) return
  const failed = decodeFailed ? current : undefined
  if (sources?.fallback && failed !== sources.fallback && failed !== sources.thumbnail) {
    image.src = sources.fallback
  } else if (sources?.thumbnail && failed !== sources.thumbnail) {
    image.src = sources.thumbnail
  } else {
    image.removeAttribute('src')
    image.alt = title
  }
}

// Svelte may replace the attachment on a still-mounted card when only
// its metadata changes. Reuse its visibility without waiting another frame.
const visibleTiles = new WeakMap<Element, string>()
const visibility = new WeakMap<Element, (visible: boolean) => void>()
const observer = new IntersectionObserver((entries) => {
  for (const entry of entries) visibility.get(entry.target)?.(entry.isIntersecting)
})

export function generatedCover(
  albumId: string,
  title: string,
  surface: 'tile' | 'bar' | 'player' = 'tile',
  fallback = '',
  thumbnail = '',
) {
  const priority = surface !== 'tile'
  const large = surface === 'player'
  return (image: HTMLImageElement) => {
    // Playlist tracks can use the music server's alias for a desktop album.
    const alias = $derived(albumIdentity(albumId))
    const id = $derived(alias?.id ?? albumId)
    const retained = visibleTiles.get(image) === albumId
    if (priority) visibleTiles.set(image, albumId)
    if (!retained) image.removeAttribute('src')
    let visible = $state(priority || retained)
    const edition = $derived(visible ? coverEditions(id) : undefined)
    const saved = $derived(visible ? printChoice(id, edition) : undefined)
    if (!priority) {
      visibility.set(image, (value) => {
        visible = value
        if (value) visibleTiles.set(image, albumId)
        else visibleTiles.delete(image)
      })
      observer.observe(image)
    }
    $effect(() => {
      if (saved !== undefined)
        return request(image, { id, title: alias?.title ?? title, large, ...saved }, priority, fallback, thumbnail)
    })
    return () => {
      visibility.delete(image)
      observer.unobserve(image)
      if (!image.isConnected) image.removeAttribute('src')
    }
  }
}
