import { desktop } from './desktop.svelte'
import { coverHash, uploadedCover } from '../../../shared/covers.js'
import { coverUrl, session } from './api.svelte'
import { primePlayback } from './catalog-source.svelte'
import { resolveTrackPlayback } from './playback-ref'
import { isTrackSource as isSource } from '../../../shared/contracts.js'
import { isSpotifyTrackId } from '../../../shared/spotify-source.js'
import {
  player,
  enqueue,
  next,
  play,
  prev,
  toggle,
  pause,
  setVolume,
  seek,
  setOrder,
  setAvoidDuplicates,
  jumpRandom,
  jump,
  moveQueue,
  removeQueue,
  cancelCollectionLoading,
  isQueuePermutation,
  replayQueue,
  type Order,
} from './player.svelte'
import { playDisplayed, pick, addCollection, gridFor, type Tile } from './library.svelte'
import type { BrowseItem } from './browse-source'
import type { CatalogRef, Source, Track } from './music'

type Origin = NonNullable<Track['playbackOrigin']>
export type ControlTrack = Omit<Track, 'cover' | 'playbackOrigin' | 'albumInfo' | 'origins'> & {
  origin?: Omit<Origin, 'cover'> & { coverId?: string }
}
type PlaybackState = {
  playing: boolean
  pending: boolean
  time: number
  duration: number
  volume: number
  index: number
  entryId?: string
  queueLength: number
  queueTotal?: number
  order: Order
  avoidDuplicates?: boolean
  error: string
  loadingCollectionId: string
}
export type ControlState = PlaybackState & { queueRevision: number }
export type ControlCommand =
  | { type: 'command'; name: 'toggle' | 'next' | 'prev' | 'pause' | 'cancel' }
  | { type: 'command'; name: 'volume'; value: number }
  | { type: 'command'; name: 'seek'; value: number; entryId: string }
  | { type: 'command'; name: 'play' | 'add'; collection: Tile }
  | { type: 'command'; name: 'queue'; tracks: Track[] }
  | { type: 'command'; name: 'tracks'; tracks: Track[]; index: number; offset?: number }
  | {
      type: 'command'
      name: 'history'
      tracks: Track[]
      index: number
      order: Order
      permutation: number[]
      incomplete?: boolean
    }
  | { type: 'command'; name: 'jump' | 'remove'; entryId: string }
  | { type: 'command'; name: 'move'; entryId: string; targetId: string }
  | { type: 'command'; name: 'order'; order: Order; collections: BrowseItem[]; avoidDuplicates?: boolean }
  | { type: 'command'; name: 'displayed'; collections: BrowseItem[]; index: number; playView?: boolean }
  | { type: 'command'; name: 'random'; collections: BrowseItem[] }

const RETRY_MS = 3000
// JSON escaping takes at most six bytes per UTF-16 code unit. Leave room for the envelope.
const QUEUE_PART_LENGTH = 32 * 1024
const HOST_REPLACED_CODE = 4000
export const MAX_COMMAND_ITEMS = 10000
const MAX_RANDOM_TRACKS = 1000000
const TRACK_COVER_SIZE = 512
export const TRACK_LIMIT_ERROR = `The computer accepts up to ${MAX_COMMAND_ITEMS} tracks at a time. Choose fewer tracks.`
const text = (value: unknown) => typeof value === 'string' && value.length > 0
const optionalText = (value: unknown) => (typeof value === 'string' ? value : undefined)
const optionalNumber = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)
const occurrenceIndex = (value: unknown) =>
  Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : undefined
const isOrder = (value: unknown): value is Order => value === 'normal' || value === 'shuffle' || value === 'random'

// The catalog ref and the source must name the same provider.
function readCatalogRef(value: unknown, source: Source): CatalogRef | undefined | false {
  if (value === undefined) return source === 'local' ? undefined : false
  const ref = value as CatalogRef
  if (!ref || typeof ref !== 'object' || !text(ref.id)) return false
  if (source.startsWith('plugin:')) return ref.kind === source && ref.id ? { kind: ref.kind, id: ref.id } : false
  if (source === 'spotify')
    return ref.kind === 'spotify' && isSpotifyTrackId(ref.id) ? { kind: 'spotify', id: ref.id } : false
  return ref.kind === 'navidrome' || ref.kind === 'asset' ? { kind: ref.kind, id: ref.id } : false
}

function coverIdFromUrl(value: unknown) {
  if (typeof value !== 'string' || !value) return undefined
  try {
    const url = new URL(value, location.href),
      hash = coverHash(url.pathname)
    if (hash) return uploadedCover(hash)
    return url.pathname === '/rest/getCoverArt' ? (url.searchParams.get('id') ?? undefined) : undefined
  } catch {
    return undefined
  }
}
function readOrigin(value: unknown): Origin | undefined {
  const origin = value as Origin
  if (
    !origin ||
    typeof origin !== 'object' ||
    !text(origin.id) ||
    !text(origin.rawId) ||
    !isSource(origin.source) ||
    typeof origin.title !== 'string'
  )
    return undefined
  if (origin.kind !== 'album' && origin.kind !== 'artist' && origin.kind !== 'playlist') return undefined
  return {
    id: origin.id,
    rawId: origin.rawId,
    source: origin.source,
    kind: origin.kind,
    title: origin.title,
    cover: coverUrl(coverIdFromUrl(origin.cover)),
  }
}
function readCollection(value: unknown): Tile | undefined {
  const origin = readOrigin(value)
  const c = value as Tile
  if (
    !origin ||
    !Number.isSafeInteger(c.count) ||
    c.count < 0 ||
    c.count > MAX_RANDOM_TRACKS ||
    typeof c.available !== 'boolean'
  )
    return undefined
  return {
    ...origin,
    count: c.count,
    available: c.available,
    sub: optionalText(c.sub) ?? '',
    indexing: c.indexing === true,
  }
}
function readBrowseItem(value: unknown): BrowseItem | undefined {
  if (!value || typeof value !== 'object') return
  const item = 'kind' in value ? readCollection(value) : readTrack(value)
  if (!item || !('samplePosition' in value) || value.samplePosition === undefined) return item
  const position = optionalNumber(value.samplePosition)
  const origin = 'kind' in item ? item : item.playbackOrigin
  if (origin?.kind !== 'album' || position === undefined || position < 0 || position >= 1) return
  return { ...item, samplePosition: position }
}
function readTrack(value: unknown): Track | undefined {
  const t = value as Track
  if (
    !t ||
    typeof t !== 'object' ||
    !text(t.id) ||
    !text(t.rawId) ||
    !isSource(t.source) ||
    typeof t.title !== 'string' ||
    typeof t.available !== 'boolean'
  )
    return undefined
  const catalogRef = readCatalogRef(t.catalogRef, t.source)
  // Remote playback reports the provider's raw ID.
  if (
    catalogRef === false ||
    (t.source !== 'local' && catalogRef?.id !== t.rawId) ||
    (t.source.startsWith('plugin:') && t.id !== `${t.source}:track:${t.rawId}`)
  )
    return undefined
  const coverId = optionalText(t.coverId)
  return {
    id: t.id,
    rawId: t.rawId,
    source: t.source,
    title: t.title,
    available: t.available,
    catalogRef,
    artist: optionalText(t.artist),
    album: optionalText(t.album),
    albumId: optionalText(t.albumId),
    coverId,
    cover: coverUrl(coverId, TRACK_COVER_SIZE),
    duration: optionalNumber(t.duration),
    track: optionalNumber(t.track),
    disc: optionalNumber(t.disc),
    playbackOrigin: readOrigin(t.playbackOrigin),
    playbackOriginIndex: occurrenceIndex(t.playbackOriginIndex),
  }
}
function readItems<T>(value: unknown, readItem: (item: unknown) => T | undefined): T[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_COMMAND_ITEMS) return undefined
  const items: T[] = []
  for (const item of value) {
    const parsed = readItem(item)
    if (!parsed) return undefined
    items.push(parsed)
  }
  return items
}
function playableScope(collections: BrowseItem[]) {
  const count = collections
    .filter((tile) => tile.available)
    .reduce((sum, tile) => sum + ('kind' in tile && tile.samplePosition === undefined ? Math.max(1, tile.count) : 1), 0)
  if (!count) {
    player.error = 'No playable music matches the phone’s view.'
    return false
  }
  if (count > MAX_RANDOM_TRACKS) {
    player.error = 'This selection is too large for random playback. Narrow the phone’s filters.'
    return false
  }
  return true
}
function wireTrack(track: Track): ControlTrack {
  const origin = track.playbackOrigin
  return {
    id: track.id,
    rawId: track.rawId,
    source: track.source,
    title: track.title,
    artist: track.artist,
    album: track.album,
    albumId: track.albumId,
    coverId: track.coverId,
    duration: track.duration,
    track: track.track,
    disc: track.disc,
    available: track.available,
    catalogRef: track.catalogRef,
    queueEntryId: track.queueEntryId,
    playbackOriginIndex: track.playbackOriginIndex,
    origin: origin
      ? {
          id: origin.id,
          rawId: origin.rawId,
          source: origin.source,
          kind: origin.kind,
          title: origin.title,
          coverId: coverIdFromUrl(origin.cover),
        }
      : undefined,
  }
}
function controlState(time = Math.floor(player.time)): PlaybackState {
  return {
    playing: player.playing,
    pending: player.pending || player.randomRequesting,
    time,
    duration: Math.round(player.duration),
    volume: player.volume,
    index: player.index,
    entryId: player.song?.queueEntryId,
    queueLength: player.queue.length,
    queueTotal: player.queueTotal,
    order: player.order,
    avoidDuplicates: player.avoidDuplicates,
    error: player.error,
    loadingCollectionId: player.loadingCollectionId,
  }
}
// Track commands apply in the order they arrived. A catalog track the computer has not listed yet is resolved to
// its stream first; tracks it already knows apply at once, with no await before playing. Whether a catalog track
// can play is the computer's call, not the phone's.
let trackCommands = Promise.resolve()
let waitingTrackCommands = 0
let hostGeneration = 0
// A phone play yields to any selection made after it arrived, except the phone's own earlier commands landing first.
let selections = 0
let observedRevision = 0
const UNRESOLVED_ERROR = 'Local track unavailable. Check your music library.'
function noteSelections() {
  if (player.requestRevision === observedRevision) return
  selections++
  observedRevision = player.requestRevision
}
const knownTracks = (tracks: Track[]) =>
  tracks.every((track) => track.catalogRef?.kind !== 'asset' || resolveTrackPlayback(track))
const onComputer = (tracks: Track[]) =>
  tracks.map((track) =>
    track.catalogRef?.kind === 'asset' ? { ...track, available: !!resolveTrackPlayback(track) } : track,
  )
function applyTracks(tracks: Track[], replacesPlayback: boolean, apply: (tracks: Track[]) => void) {
  if (!waitingTrackCommands && knownTracks(tracks)) return apply(onComputer(tracks))
  waitingTrackCommands++
  const api = session.api,
    generation = hostGeneration
  noteSelections()
  const arrived = selections
  const current = () => {
    if (api !== session.api || generation !== hostGeneration) return false
    noteSelections()
    return !replacesPlayback || arrived === selections
  }
  trackCommands = trackCommands
    .then(async () => {
      if (!current()) return
      if (!knownTracks(tracks) && !(await primePlayback(tracks, current))) {
        if (current()) player.error = UNRESOLVED_ERROR
        return
      }
      if (!current()) return
      apply(onComputer(tracks))
      observedRevision = player.requestRevision
    })
    .catch(() => {
      player.error = 'The remote command could not be applied. Please try again.'
    })
    .finally(() => {
      waitingTrackCommands--
    })
}
export function applyCommand(command: unknown) {
  const c = command as ControlCommand
  if (!c || typeof c !== 'object' || c.type !== 'command') return
  const position = (id: string) => (text(id) ? player.queue.findIndex((track) => track.queueEntryId === id) : -1)
  switch (c.name) {
    case 'toggle':
      return void toggle()
    case 'pause':
      return void pause()
    case 'cancel':
      return cancelCollectionLoading()
    case 'next':
      return next()
    case 'prev':
      return prev()
    case 'volume':
      return Number.isFinite(c.value) ? setVolume(c.value) : undefined
    case 'seek':
      return Number.isFinite(c.value) && c.entryId === player.song?.queueEntryId ? void seek(c.value) : undefined
    case 'play':
    case 'add': {
      const collection = readCollection(c.collection)
      if (!collection) return
      if (c.name === 'add') return void addCollection(collection, { revealQueue: false })
      if (collection.kind !== 'artist') void pick(collection)
      return
    }
    case 'queue':
    case 'tracks':
    case 'history': {
      if (Array.isArray(c.tracks) && c.tracks.length > MAX_COMMAND_ITEMS) {
        player.error = TRACK_LIMIT_ERROR
        return
      }
      const tracks = readItems(c.tracks, readTrack)
      if (!tracks) return
      if (c.name !== 'queue' && (!Number.isInteger(c.index) || c.index < 0 || c.index >= tracks.length)) return
      if (
        c.name === 'history' &&
        (!isOrder(c.order) || !isQueuePermutation(c.permutation, c.order === 'shuffle' ? tracks.length : 0))
      )
        return
      if (player.error === TRACK_LIMIT_ERROR) player.error = ''
      if (c.name === 'queue')
        return applyTracks(tracks, false, (playable) => {
          enqueue(playable, { revealQueue: false })
        })
      if (c.name === 'history')
        return applyTracks(tracks, true, (playable) => {
          replayQueue(playable, c.index, c.order, c.permutation, c.incomplete === true)
        })
      return applyTracks(tracks, true, (playable) => {
        if (c.offset !== undefined && (!Number.isFinite(c.offset) || c.offset < 0)) return
        play(playable, c.index, undefined, c.offset)
      })
    }
    case 'jump': {
      const index = position(c.entryId)
      if (index >= 0) jump(index)
      return
    }
    case 'remove': {
      const index = position(c.entryId)
      if (index >= 0) removeQueue(index)
      return
    }
    case 'move': {
      const from = position(c.entryId),
        to = position(c.targetId)
      if (from >= 0 && to >= 0) moveQueue(from, to)
      return
    }
    case 'displayed':
    case 'order':
    case 'random': {
      if (c.name === 'order' && !isOrder(c.order)) return
      const collections = readItems(c.collections, readBrowseItem)
      if (!collections) return
      if (c.name === 'displayed' && (!Number.isInteger(c.index) || !collections[c.index])) return
      if ((c.name !== 'order' || c.order === 'random') && !playableScope(collections)) return
      const tracks = collections.filter((item): item is Track => !('kind' in item))
      return applyTracks(tracks, true, (resolved) => {
        let index = 0
        const items = collections.map((item) => ('kind' in item ? item : resolved[index++]))
        if (c.name === 'displayed') {
          if (c.playView === true) {
            if (items.some((item) => item.available)) void playDisplayed(undefined, items)
            else player.error = UNRESOLVED_ERROR
          } else if (items[c.index].available) void playDisplayed(items[c.index], items)
          else player.error = UNRESOLVED_ERROR
          return
        }
        const grid = () => gridFor(items)
        if (c.name === 'order' && c.order === 'shuffle' && typeof c.avoidDuplicates === 'boolean')
          setAvoidDuplicates(c.avoidDuplicates)
        return c.name === 'order' ? setOrder(c.order, grid) : jumpRandom(grid, { replaceScope: true })
      })
    }
  }
}

export function startControlHost(socket: (url: string) => WebSocket = (url) => new WebSocket(url)) {
  if (!window.desktop) return () => {}
  let ws: WebSocket | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let url = ''
  let listening = $state(false)
  let lastQueue: ControlTrack[] | undefined
  let queueRevision = 0

  const close = () => {
    clearTimeout(retry)
    retry = undefined
    listening = false
    lastQueue = undefined
    const old = ws
    ws = undefined
    old?.close()
  }
  const publish = (state: PlaybackState, queue: ControlTrack[]) => {
    if (ws?.readyState !== WebSocket.OPEN) return
    const queueChanged = queue !== lastQueue
    if (queueChanged) queueRevision++
    // The relay and phone establish the new revision before receiving its chunks.
    ws.send(JSON.stringify({ type: 'state', state: { ...state, queueRevision } }))
    if (!queueChanged) return
    lastQueue = queue
    const serialized = JSON.stringify(queue)
    for (let offset = 0; offset < serialized.length; offset += QUEUE_PART_LENGTH) {
      const end = offset + QUEUE_PART_LENGTH
      ws.send(
        JSON.stringify({
          type: 'queue',
          queueRevision,
          first: offset === 0,
          complete: end >= serialized.length,
          part: serialized.slice(offset, end),
        }),
      )
    }
  }
  const connect = () => {
    if (!url) return
    const mine = socket(url)
    ws = mine
    lastQueue = undefined
    mine.onmessage = (event) => {
      if (ws !== mine) return
      try {
        const message = JSON.parse(String(event.data))
        if (message?.type === 'listeners') {
          listening = message.active === true
          if (!listening) lastQueue = undefined
          return
        }
        applyCommand(message)
      } catch {
        player.error = 'The remote command could not be applied. Please try again.'
      }
    }
    mine.onclose = (event) => {
      if (ws !== mine) return
      ws = undefined
      listening = false
      lastQueue = undefined
      if (event?.code !== HOST_REPLACED_CODE) retry = setTimeout(connect, RETRY_MS)
    }
  }
  const stop = $effect.root(() => {
    const queue = $derived(listening ? player.queue.map(wireTrack) : [])
    const time = $derived(Math.floor(player.time))
    const state = $derived(controlState(time))
    $effect(() => {
      const status = desktop.status
      const next =
        status?.phase === 'ready' && (status.engine !== 'rust' || status.capabilities?.mixedQueue) && status.share
          ? `ws://127.0.0.1:${status.share.webPort}/control?h=${encodeURIComponent(status.password)}&demand=1`
          : ''
      if (next === url) return
      url = next
      close()
      connect()
    })
    $effect(() => {
      if (listening) publish(state, queue)
    })
  })
  return () => {
    stop()
    url = ''
    close()
    hostGeneration++
  }
}
