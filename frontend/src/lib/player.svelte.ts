import { songIdentity, type QueuePlan } from './queue-plan'
import type { ControlCommand } from './control-host.svelte'
import { mixedOutput, type LocalEntry, type NativePosition } from './mixed-output'
import { randomId } from './random-id'
import { logPlayback } from './playback-log'
import { readPreference, writePreference } from './preferences'
import { session, streamUrl } from './api.svelte'
import { PlaybackController, type PlaybackAdapter } from './playback-controller'
import { moveTo, shuffle } from './shuffle'
import { resolveTrackPlayback, type PlaybackRef } from './playback-ref'
import { createProviderAdapter } from './provider-adapter'
import { providerFor, providers, type Provider } from './providers.svelte'
import type { Track, Collection } from './music'
import { watchPlaybackActivity } from './playback-activity'
import {
  recordHistory,
  saveHistory,
  historyTrack,
  prepareBrowserHistoryPlayback,
  type ListeningContext,
  type HistoryEntry,
} from './listening-history.svelte'

export type Order = 'normal' | 'shuffle' | 'random'
export type Grid = {
  count: number
  key: string
  collections?: (Collection | Track)[]
  find(albumId: string): number
  occurrence?(track: Track): number
  song(n: number): Promise<Track | undefined>
}
// Provider rows are immutable snapshots. Keep the array shallow and only
// observe individual fields for editable local catalog entries.
function queueRow(row: Track) {
  if (row.source !== 'local') return row
  const editable = $state(row)
  return editable
}
let activeQueue = $state.raw<Track[]>([])
export const player = $state({
  get queue() {
    return activeQueue
  },
  set queue(rows: Track[]) {
    activeQueue = rows.map(queueRow)
  },
  avoidDuplicates: readPreference('music.avoidDuplicates') === '1',
  remoteTotal: 0,
  get queueTotal() {
    return Math.max(this.remoteTotal, this.queue.length + outstanding)
  },
  index: -1,
  blockedIndex: -1,
  playing: false,
  audioWaiting: false,
  checking: '',
  transportNotice: '',
  pending: false,
  collectionOperations: [] as { id: string; kind: 'play' | 'add'; collectionId: string }[],
  get requesting() {
    return this.collectionOperations.length > 0
  },
  randomRequesting: false,
  requestRevision: 0,
  suspension: undefined as 'failed' | 'released' | undefined,
  get suspended() {
    return this.suspension !== undefined
  },
  error: '',
  time: 0,
  duration: 0,
  order: 'normal' as Order,
  queueOpen: false,
  queueTab: 'queue' as 'queue' | 'history',
  shortcutsOpen: false,
  topHidden: false,
  visOpen: false,
  loadingCollectionId: '',
  volume: 100,
  view: '' as '' | 'now-playing' | 'share' | 'settings' | 'songs',
  viewFrom: 'bottom' as 'bottom' | 'right',
  get incompleteQueue() {
    return !!continuation || this.queueTotal > this.queue.length || incomplete
  },
  get canLoadRemaining() {
    return !!continuation && waitingForPlayback && !remote.send
  },
  get partialQueue() {
    return incomplete && !continuation
  },
  get fillingQueue() {
    return !!continuation && !waitingForPlayback
  },
  get song() {
    return this.queue[this.index] as Track | undefined
  },
})

// a phone in Control mode drives the player of the computer that shared the link: while `remote.send` is set, the
// entry points below hand their request over instead of playing here, and the computer's state comes back into `player`
export const remote: { send?: (command: ControlCommand) => void; setPlaying?: (playing: boolean) => void } = {}
let audio: HTMLAudioElement, warmAudio: HTMLAudioElement
let playbackListeners: AbortController | undefined
const savedVolume = Number(readPreference('music.volume', '100'))
player.volume = Number.isFinite(savedVolume) ? Math.max(0, Math.min(100, savedVolume)) : 100
export function beginCollectionOperation(kind: 'play' | 'add', collectionId: string) {
  if (kind === 'play') cancelPlayOperations()
  const id = randomId()
  player.collectionOperations.push({ id, kind, collectionId })
  return {
    id,
    fail(error: unknown) {
      if (player.collectionOperations.some((op) => op.id === id))
        player.error = error instanceof Error ? error.message : String(error)
    },
    finish() {
      player.collectionOperations = player.collectionOperations.filter((op) => op.id !== id)
    },
  }
}
function cancelPlayOperations(except?: string) {
  player.collectionOperations = player.collectionOperations.filter((op) => op.kind !== 'play' || op.id === except)
}
const queueEntry = (track: Track): Track => ({ ...track, queueEntryId: randomId() })
let localTrack: Track | undefined,
  scrobbled = false
let intent = 0,
  perm: Uint32Array = new Uint32Array(0),
  cursor = -1
let randomGrid: Grid | undefined,
  randomDraw = 0
function cancelRandomLookup() {
  randomDraw++
  player.randomRequesting = false
}
let queueVersion = 0

// Start the selected track immediately, then stream the view in order. Publish in
// batches so the UI, history store and remote controls don't copy the queue per album.
const QUEUE_UPDATE_MS = 150
const QUEUE_BATCH_SIZE = 256
const REFILL_AT = 32
function remainingTracks() {
  const position = player.order === 'shuffle' ? cursor : Math.max(player.index, player.blockedIndex)
  return player.queue.length - position - 1 - (player.order === 'shuffle' ? deferredDuplicates : 0)
}
type Continuation = {
  version: number
  drain?: boolean
  retryAt?: string
  buffer: Track[]
  timer?: ReturnType<typeof setTimeout>
  pending?: Promise<unknown>
  resume?: () => void
}
let continuation = $state.raw<Continuation>()
let waitingForPlayback = $state(false)

function stopFilling() {
  if (continuation?.drain) planned?.setDraining(false)
  planned = undefined
  outstanding = 0
  continuation?.resume?.()
  clearTimeout(continuation?.timer)
  waitingForPlayback = false
  continuation = undefined
}

function publishTracks(owner: Continuation) {
  if (owner !== continuation) return
  clearTimeout(owner.timer)
  owner.timer = undefined
  if (planned) outstanding = planned.remaining
  if (owner.buffer.length) appendToSession(owner.buffer.splice(0), owner.version, !planned, !!planned)
}

const SHUFFLE_AHEAD = 24
const SHUFFLE_LOW = 6
let planned: QueuePlan | undefined
let outstanding = $state(0)
let incomplete = $state(false)

export function loadRemainingQueue() {
  if (!continuation || remote.send) return
  planned?.setDraining(true)
  clearTimeout(continuation.timer)
  continuation.timer = undefined
  continuation.drain = true
  continuation.resume?.()
}

function fillPlan(plan: QueuePlan) {
  planned = plan
  outstanding = plan.remaining
  void continueQueue(plan, queueVersion, true)
}

export async function playPlan(plan: QueuePlan, selected: boolean, current: () => boolean, operationId: string) {
  const shuffled = player.order === 'shuffle'
  const unique = player.avoidDuplicates
  if (!selected && shuffled) plan.reset(true, unique, [], [])
  const first = await plan.take(current, randomId, selected)
  if (!current()) return
  if (!first) throw new Error(plan.warning || 'This collection contains no music tracks.')
  if (play([first], 0, operationId, 0, true) < 0) return
  if ((selected && shuffled) || shuffled !== (player.order === 'shuffle') || unique !== player.avoidDuplicates)
    plan.reset(player.order === 'shuffle', player.avoidDuplicates, [first], [])
  if (plan.warning) {
    player.error = plan.warning
    incomplete = true
  }
  fillPlan(plan)
}

function reorderPlan(plan: QueuePlan, visited: Track[], upcoming: Track[]) {
  stopFilling()
  freshHistoryContext()
  player.queue = visited
  player.index = visited.length - 1
  player.blockedIndex = -1
  deferredDuplicates = 0
  perm = Uint32Array.from(visited, (_, index) => index)
  cursor = player.index
  plan.reset(player.order === 'shuffle', player.avoidDuplicates, visited, upcoming)
  fillPlan(plan)
  prepareNext()
}

function changePlanOrder(plan: QueuePlan) {
  if (player.order !== 'shuffle')
    return {
      plan,
      visited: player.song ? [player.song] : [],
      upcoming: [...player.queue.filter((_, index) => index !== player.index), ...(continuation?.buffer ?? [])],
    }
  const order = Array.from(perm, (index) => player.queue[index])
  const split = order.indexOf(player.song!) + 1
  return { plan, visited: order.slice(0, split), upcoming: [...order.slice(split), ...(continuation?.buffer ?? [])] }
}

export function setAvoidDuplicates(value: boolean) {
  if (remote.send)
    return remote.send({ type: 'command', name: 'order', order: 'shuffle', collections: [], avoidDuplicates: value })
  if (player.avoidDuplicates === value) return
  player.avoidDuplicates = value
  writePreference('music.avoidDuplicates', value ? '1' : '0')
  if (player.order !== 'shuffle') return
  if (planned) {
    const { plan, visited, upcoming } = changePlanOrder(planned)
    reorderPlan(plan, visited, upcoming)
  } else {
    freshHistoryContext()
    applyDuplicatePolicy(true)
    prepareNext()
  }
}

export async function continueQueue(pages: AsyncGenerator<Track[]> | QueuePlan, version: number, limitAhead = false) {
  if (version !== queueVersion || player.order === 'random') return
  const owner: Continuation = { version, buffer: [] }
  continuation = owner
  const current = () => continuation === owner && owner.version === queueVersion
  const limit = planned && player.order === 'shuffle' ? SHUFFLE_AHEAD : QUEUE_BATCH_SIZE
  const park = async () => {
    publishTracks(owner)
    waitingForPlayback = true
    owner.pending = new Promise<void>((resolve) => {
      owner.resume = resolve
    })
    await owner.pending
    owner.resume = undefined
    if (current()) waitingForPlayback = false
  }
  try {
    while (current() && (!planned || planned.remaining)) {
      // Large playlist walls can contain tens of thousands of cached tracks.
      // Park the iterator instead of repeatedly copying the growing queue into history and IPC.
      if (limitAhead && !owner.drain && remainingTracks() + owner.buffer.length >= limit) {
        await park()
        if (!current()) break
      }
      if ('take' in pages) {
        const pending = pages.take(current, randomId)
        owner.pending = pending
        let track: Track | undefined
        try {
          track = await pending
        } catch (error) {
          if (!current()) break
          const warning = (error instanceof Error ? error.message : String(error)) + ' Press Next to retry.'
          player.error = warning
          if (owner.drain) planned?.setDraining(false)
          owner.drain = false
          owner.retryAt = player.song?.queueEntryId
          await park()
          owner.retryAt = undefined
          if (current() && player.error === warning) player.error = ''
          continue
        }
        if (!current()) break
        if (pages.warning) {
          player.error = pages.warning
          incomplete = true
          pages.warning = ''
        }
        if (!track) break
        owner.buffer.push(track)
      } else {
        const pending = pages.next()
        owner.pending = pending
        const page = await pending
        if (!current() || page.done) break
        owner.buffer.push(...page.value)
      }
      const atBoundary = remainingTracks() <= 0
      if (owner.drain) {
        // Stage the full import off-screen. Next can consume the buffer at
        // any time, without serializing every partial queue into history.
        if (atBoundary || !('take' in pages) || owner.buffer.length % QUEUE_BATCH_SIZE === 0) {
          if (atBoundary) publishTracks(owner)
          else if (planned) outstanding = planned.remaining + owner.buffer.length
          owner.pending = new Promise<void>((resolve) => setTimeout(resolve, 0))
          await owner.pending
        }
      } else if (atBoundary || owner.buffer.length >= QUEUE_BATCH_SIZE) {
        publishTracks(owner)
      } else {
        owner.timer ??= setTimeout(() => publishTracks(owner), QUEUE_UPDATE_MS)
      }
    }
  } catch (error) {
    if (owner === continuation) {
      incomplete = true
      player.error = error instanceof Error ? error.message : String(error)
    }
  } finally {
    if (owner === continuation) {
      const changed = historyContext && !!historyContext.incomplete !== incomplete
      if (historyContext) historyContext.incomplete = incomplete
      if (changed && !owner.buffer.length) saveHistory(historyContext)
      publishTracks(owner)
      // Retain omitted occurrences so turning duplicate avoidance off can restore them.
      const finished = planned && player.order === 'shuffle' && !planned.remaining ? planned : undefined
      stopFilling()
      planned = finished
    }
  }
}

let historyContext: ListeningContext | undefined
let lastRecordedIndex = -1
function freshHistoryContext() {
  historyContext = undefined
  lastRecordedIndex = -1
}
function remember(index: number) {
  if (!historyContext) {
    let rows = $state.raw(player.queue.map((track) => ({ ...track })))
    let sequence = $state.raw<number[]>(player.order === 'shuffle' ? [...perm] : [])
    const context = $state<ListeningContext>({
      id: randomId(),
      incomplete: player.incompleteQueue,
      get queue() {
        return rows
      },
      set queue(value: Track[]) {
        rows = value
      },
      origin: player.queue[index]?.playbackOrigin,
      order: player.order,
      get permutation() {
        return sequence
      },
      set permutation(value: number[]) {
        sequence = value
      },
    })
    historyContext = context
  }
  lastRecordedIndex = Math.max(lastRecordedIndex, index)
  recordHistory(historyContext, index, cursor)
}

const streamOf = (ref: PlaybackRef | undefined) =>
  ref?.kind === 'native-asset'
    ? streamUrl(ref.assetId)
    : ref?.kind === 'navidrome-stream'
      ? streamUrl(ref.songId)
      : undefined
function clearWarm() {
  if (!warmAudio) return
  warmAudio.removeAttribute('src')
  warmAudio.load()
}
function scrobble(track: Track, submission: boolean) {
  const ref = resolveTrackPlayback(track)
  if (ref?.kind === 'navidrome-stream') session.api?.scrobble({ id: ref.songId, submission }).catch(() => {})
}
const LOCAL_WINDOW = 16
let native: ReturnType<typeof mixedOutput> | undefined
function localWindow() {
  const entries: LocalEntry[] = []
  for (let offset = 0; offset < LOCAL_WINDOW; offset++) {
    if (offset && player.order === 'random') break
    const index = player.order === 'shuffle' ? shuffleAt(cursor + offset) : player.index + offset
    const track = player.queue[index]
    if (!track?.available || track.source !== 'local' || !track.queueEntryId) break
    const ref = resolveTrackPlayback(track)
    if (ref?.kind === 'native-asset') entries.push([ref.assetId, track.queueEntryId])
    else if (ref?.kind === 'navidrome-stream') entries.push([ref.songId, track.queueEntryId])
    else break
  }
  return entries
}
function nativeActivity(value: boolean) {
  window.musicJobs?.reportPlayback({ kind: 'state', playing: value, waiting: false })
}
function nativeProgress(state: NativePosition) {
  if (controller.active !== 'local' || player.pending || player.song?.source !== 'local') return
  if (state.entryId !== player.song.queueEntryId) {
    const index = player.queue.findIndex((track) => track.queueEntryId === state.entryId)
    if (index < 0) {
      // The removed successor crossed the mixer boundary before the edit arrived.
      playing(false)
      nativeActivity(false)
      void native?.pause().catch(() => {})
      next()
      return
    }
    // The Rust mixer has already crossed this boundary. Adopt the occurrence
    // without issuing another play command or re-opening the decoder.
    player.index = index
    if (player.order === 'shuffle') cursor = perm.indexOf(index)
    const track = player.queue[index]
    controller.current = track
    player.duration = track.duration ?? 0
    metadata(track)
    remember(index)
    window.musicJobs?.reportPlayback({ kind: 'track-start' })
    prepareNext()
  }
  player.time = state.ended ? player.duration : state.time
  if (state.ended) {
    playing(false)
    nativeActivity(false)
    next()
  }
}
function releaseNative() {
  native?.stop()
  native = undefined
}

let startOffset = 0
const localAdapter: PlaybackAdapter = {
  available(track) {
    initPlayback()
    if (track.source !== 'local') throw new Error('This build plays local music only.')
    if (!session.api || !track.available || !resolveTrackPlayback(track))
      throw new Error('Local track unavailable. Check your music library.')
  },
  async prepare(track) {
    if (session.mixedAudio && import.meta.env?.VITE_KEPT_PI !== '1') {
      native ??= mixedOutput(session.base + '/player?' + session.authQs, nativeProgress, (error) => {
        nativeActivity(false)
        fail(error)
      })
      return
    }
    graph?.ctx.resume()
    const ref = resolveTrackPlayback(track)
    if (!ref) throw new Error('Local track unavailable. Check your music library.')
    const url = streamOf(ref)
    if (!url) throw new Error('Local track unavailable. Check your music library.')
    if (audio.src !== url) {
      audio.src = url
      audio.load()
    }
    // The desktop keeps this song's folder reachable, also when it is taken out of the library meanwhile.
    if (ref.kind === 'navidrome-stream') window.musicJobs?.reportPlayback({ kind: 'track', songId: ref.songId })
  },
  async start(track, offset = 0) {
    if (native) {
      await native.start(localWindow(), player.volume, offset)
      nativeActivity(true)
      window.musicJobs?.reportPlayback({ kind: 'track-start' })
      return
    }
    localTrack = track
    scrobbled = false
    startOffset = offset
    audio.currentTime = offset
    await audio.play()
    scrobble(track, false)
  },
  stop: releaseNative,
  async pause() {
    if (native) {
      await native.pause()
      nativeActivity(false)
      return
    }
    audio.pause()
  },
  async resume() {
    if (native) {
      await native.resume()
      nativeActivity(true)
      return
    }
    graph?.ctx.resume()
    await audio.play()
  },
  async seek(seconds) {
    if (native) return native.seek(player.song?.queueEntryId ?? '', seconds / player.duration)
    audio.currentTime = seconds
    startOffset = Math.min(startOffset, seconds)
  },
}
function playbackFor(provider: Provider) {
  const { source, state, ready } = provider
  function bridge() {
    const api = provider.bridge()
    if (!api) throw new Error(`${state.info.name} is not installed.`)
    return api
  }
  function syncPlaying(trackId: string, value: boolean) {
    if (
      controller.active !== source ||
      player.pending ||
      player.song?.source !== source ||
      player.song.rawId !== trackId
    )
      return
    if (player.suspended) player.error = ''
    player.suspension = undefined
    playing(value)
  }
  // Only an active remote session needs a display clock. Wall time detects sleep
  // even where the monotonic clock stops while the machine is suspended.
  const DISPLAY_MS = 250
  const WAKE_GAP_MS = 4000
  let displaySession: AbortController | undefined
  function display(active: boolean) {
    if (!active) {
      displaySession?.abort()
      displaySession = undefined
    } else if (!displaySession) {
      displaySession = new AbortController()
      const { signal } = displaySession
      const refreshRemote = () => adapter.recheck(true)
      window.addEventListener('focus', refreshRemote, { signal })
      window.addEventListener('online', refreshRemote, { signal })
      window.addEventListener('pageshow', refreshRemote, { signal })
      document.addEventListener('visibilitychange', refreshRemote, { signal })
      let previous = Date.now()
      const displayTimer = setInterval(() => {
        const now = Date.now()
        if (now - previous > WAKE_GAP_MS) adapter.recheck()
        else adapter.tick()
        previous = now
      }, DISPLAY_MS)
      signal.addEventListener('abort', () => clearInterval(displayTimer), { once: true })
    }
  }
  const adapter = createProviderAdapter({
    requestId: () => intent,
    trace: provider.trace,
    hidden: () => document.hidden,
    report: (stats) => {
      display(stats.mode !== 'Idle')
      state.playbackStats = stats
    },
    replaceOn: (device) => !!state.info.replace && (!state.info.devices || state.deviceId === device),
    name: () => state.info.name,
    commands: {
      command: (action, value) => bridge().command(action, value),
      playback: (purpose) => bridge().playback(purpose),
      deviceAvailable: async (id) =>
        state.info.devices ? (await bridge().devices(true)).some((device) => device.id === id) : undefined,
      release: async () => provider.bridge()?.release?.(),
    },
    ready,
    connected: () => state.connected,
    resolve: (track) =>
      track.catalogRef?.kind === source && track.catalogRef.id === track.rawId
        ? resolveTrackPlayback(track)
        : undefined,
    observer: {
      notice(message) {
        if (controller.active === source && !player.pending) player.transportNotice = message
      },
      checking(value) {
        if (controller.active === source && !player.pending)
          player.checking = value ? 'Checking ' + state.info.name + ' playback…' : ''
      },
      confirmed(trackId) {
        if (controller.active !== source || player.pending || player.song?.rawId !== trackId) return
        logPlayback('start-confirmed', { source, trackId: player.song.id, intent })
        remember(player.index)
      },
      progress(trackId, seconds, duration) {
        if (controller.active === source && !player.pending && player.song?.rawId === trackId) {
          player.time = seconds
          if (duration) player.duration = duration
        }
      },
      ended(trackId) {
        if (controller.active !== source) return
        controller.releaseSource(source)
        if (!player.pending && player.song?.rawId === trackId) {
          playing(false)
          next()
        }
      },
      lost(message) {
        if (controller.active !== source) return
        controller.releaseSource(source)
        if (!player.pending) fail(new Error(message), 'released')
      },
      paused(trackId) {
        syncPlaying(trackId, false)
      },
      resumed(trackId) {
        syncPlaying(trackId, true)
      },
    },
  })
  provider.onSignOut(async () => {
    const selected = player.song?.source === source
    if (controller.active !== source && !selected) return
    const mine = selected ? ++intent : undefined
    await controller.retire(source).catch(() => {})
    adapter.stop()
    if (mine === undefined || mine !== intent) return
    player.pending = false
    player.suspension = 'released'
    player.checking = ''
    playing(false)
  })
  return adapter
}

const remoteAdapters = new Map(providers.map((provider) => [provider.source, playbackFor(provider)]))
export function checkPlayback() {
  const source = player.song?.source
  if (source && source !== 'local' && controller.active === source) remoteAdapters.get(source)?.recheck()
}

export function leavePlayback() {
  const source = player.song?.source
  if (!player.checking || player.pending || !source || source === 'local' || controller.active !== source) return
  controller.releaseSource(source)
  player.checking = ''
  player.suspension = 'released'
  playing(false)
}

const controller = new PlaybackController({ local: localAdapter, ...Object.fromEntries(remoteAdapters) }, (source) => {
  const name = providerFor(source)?.state.info.name ?? 'The previous device'
  player.transportNotice = name + ' may still be playing. Check the device before turning up the volume.'
})

function playing(value: boolean) {
  player.playing = value
  if (!window.desktop?.nowPlaying && 'mediaSession' in navigator)
    navigator.mediaSession.playbackState = value ? 'playing' : 'paused'
}
function fail(error: unknown, reason: 'failed' | 'released' = 'failed') {
  player.checking = ''
  player.error = error instanceof Error ? error.message : String(error)
  player.pending = false
  player.suspension = reason
  playing(false)
}
function metadata(track: Track) {
  if (window.desktop?.nowPlaying || !('mediaSession' in navigator)) return
  navigator.mediaSession.metadata = new MediaMetadata({
    title: track.title,
    artist: track.artist,
    album: track.album,
    artwork: track.cover ? [{ src: track.cover, sizes: '512x512' }] : [],
  })
}
export function setVolume(value: number) {
  if (!Number.isFinite(value)) return
  const volume = Math.max(0, Math.min(100, Math.round(value)))
  if (remote.send) return remote.send({ type: 'command', name: 'volume', value: volume })
  player.volume = volume
  native?.volume(volume)
  if (audio) audio.volume = player.volume / 100
  writePreference('music.volume', String(player.volume))
}
export function collectionPlayback(collection: Pick<Collection, 'id' | 'aliases'>) {
  // A track queued from the music server's catalog names its album by the server's ID.
  const origin = player.song?.playbackOrigin?.id || player.song?.albumId
  const current = origin === collection.id || (!!origin && !!collection.aliases?.includes(origin))
  const loading = player.loadingCollectionId === collection.id || (current && player.pending)
  return { current, loading, listening: current && player.playing && !player.suspended && !player.pending }
}
export function collectionTrackIsCurrent(collection: Pick<Collection, 'id'>, tracks: Track[], index: number) {
  const track = tracks[index],
    current = player.song
  if (!track || current?.id !== track.id || current.playbackOrigin?.id !== collection.id) return false
  return current.playbackOriginIndex === undefined
    ? tracks.filter((song) => song.id === track.id).length === 1
    : current.playbackOriginIndex === index
}
function prepareNext() {
  if (continuation && remainingTracks() <= (planned && player.order === 'shuffle' ? SHUFFLE_LOW : REFILL_AT)) {
    // A provider read may be stalled. Publish already fetched successors
    // while there is still time to warm them. Appending calls prepareNext again.
    if (continuation.drain && continuation.buffer.length) return publishTracks(continuation)
    if (!continuation.retryAt || continuation.retryAt !== player.song?.queueEntryId) continuation.resume?.()
  }
  if (remote.send || !playbackListeners) return
  if (session.mixedAudio) {
    if (!player.pending && native) native.follow(localWindow())
    return
  }
  const i = player.order === 'shuffle' ? shuffleAt(cursor + 1) : player.index + 1
  const track = player.queue[i]
  const url = track?.source === 'local' ? streamOf(resolveTrackPlayback(track)) : undefined
  if (!url) clearWarm()
  else if (warmAudio.src !== url) warmAudio.src = url
}
function blocked(track: Track | undefined) {
  // A missing provider is known now: refuse before the queue is replaced, so the playing track and the queue stay as they were.
  if (track && track.source !== 'local') {
    try {
      controller.available(track)
    } catch (error) {
      player.error = (error as Error).message
      player.view = 'settings'
      return true
    }
  }
  if (track && !controller.supports(track.source)) {
    player.error = 'This build cannot play this music source.'
    return true
  }
  if (track && !track.available) {
    player.error = 'This track is unavailable. Check its music folder or skip it.'
    return true
  }
  return false
}
async function start(index: number, offset = 0) {
  if (remote.send) return
  const track = player.queue[index]
  if (!track) return
  if (blocked(track)) {
    player.blockedIndex = index
    return
  }
  try {
    initPlayback()
    controller.available(track)
  } catch (error) {
    player.error = (error as Error).message
    player.view = 'settings'
    return
  }
  player.blockedIndex = -1
  const mine = ++intent
  logPlayback('start-request', { source: track.source, trackId: track.id, queueLength: player.queue.length, index })
  player.index = index
  player.pending = true
  player.suspension = undefined
  player.checking = ''
  player.transportNotice = ''
  player.error = ''
  player.time = offset
  player.duration = track.duration ?? 0
  playing(false)
  const startedAt = performance.now()
  try {
    await controller.play(track, offset)
    if (mine !== intent) {
      logPlayback('start-superseded', { intent: mine })
      return
    }
    if (track.source === 'local') {
      logPlayback('start-confirmed', { source: track.source, trackId: track.id, intent: mine })
      remember(player.index)
    }
    player.pending = false
    playing(true)
    metadata(track)
    prepareNext()
    performance.measure('music-playback-handoff', {
      start: startedAt,
      end: performance.now(),
      detail: { source: track.source },
    })
  } catch (error) {
    if (mine === intent) {
      logPlayback('start-failed', {
        source: track.source,
        trackId: track.id,
        message: error instanceof Error ? error.message : String(error),
      })
      fail(error)
    }
  }
}

// Keep a complete permutation for replay and queue edits. Only the first
// occurrence of each identity is eligible for automatic advance.
let deferredDuplicates = 0
function applyDuplicatePolicy(remix = false) {
  deferredDuplicates = 0
  if (!player.avoidDuplicates || player.order !== 'shuffle') return
  const seen = new Set<string>()
  const duplicates: number[] = []
  let end = 0
  for (const [position, index] of perm.entries()) {
    const key = songIdentity(player.queue[index])
    if (position > cursor && seen.has(key)) duplicates.push(index)
    else {
      seen.add(key)
      perm[end++] = index
    }
  }
  if (remix && end > cursor + 1) {
    const tail = perm.slice(cursor + 1, end)
    perm.set(
      shuffle(tail.length).map((index) => tail[index]),
      cursor + 1,
    )
  }
  perm.set(duplicates, end)
  deferredDuplicates = duplicates.length
}
function shuffleAt(position: number) {
  return position >= perm.length - deferredDuplicates ? -1 : perm[position]
}
function rebuildShuffle() {
  if (player.order === 'shuffle') {
    perm = shuffle(player.queue.length, player.index)
    cursor = 0
    applyDuplicatePolicy(true)
  }
}
export function play(queue: Track[], index = 0, operationId?: string, offset = 0, prepared = false) {
  if (remote.send) {
    remote.send({ type: 'command', name: 'tracks', tracks: queue, index, ...(offset ? { offset } : {}) })
    return queueVersion
  }
  if (blocked(queue[Math.max(0, index)])) return -1
  player.requestRevision++
  cancelPlayOperations(operationId)
  if (!operationId) player.loadingCollectionId = ''
  stopFilling()
  incomplete = false
  queueVersion++
  freshHistoryContext()
  cancelRandomLookup()
  randomGrid = undefined
  player.queue = prepared ? queue : queue.map(queueEntry)
  player.index = Math.max(0, index)
  if (player.order === 'random') player.order = 'normal'
  rebuildShuffle()
  if (player.queue.length) void start(player.order === 'shuffle' ? perm[0] : player.index, offset)
  return queueVersion
}
export function appendToSession(tracks: Track[], version: number, mixUpcoming = false, prepared = false) {
  if (remote.send || version !== queueVersion) return false
  const offset = player.queue.length
  const entries = prepared ? tracks : tracks.map(queueEntry)
  // Explicit adds follow already prepared songs without reordering them.
  if (!prepared) planned?.reserve(entries)
  activeQueue = activeQueue.concat(entries.map(queueRow))
  if (historyContext) historyContext.queue = historyContext.queue.concat(entries.map((t) => ({ ...t })))
  if (player.order === 'shuffle') {
    // Insert fetched results among unplayed tracks without disturbing the visited prefix.
    const sequence = [...perm]
    for (const index of prepared || planned ? entries.keys() : shuffle(entries.length)) {
      const end = sequence.length
      sequence.push(offset + index)
      if (mixUpcoming) {
        const first = cursor + 1
        const slot = first + Math.floor(Math.random() * (end - first + 1))
        sequence[end] = sequence[slot]
        sequence[slot] = offset + index
      }
    }
    perm = Uint32Array.from(sequence)
    applyDuplicatePolicy()
  }
  if (historyContext) {
    historyContext.permutation = player.order === 'shuffle' ? [...perm] : []
    saveHistory(historyContext)
  }
  prepareNext()
  return true
}
export const queueSession = () => queueVersion
export function enqueue(tracks: Track[], { revealQueue = true } = {}) {
  if (remote.send) {
    remote.send({ type: 'command', name: 'queue', tracks })
    return queueVersion
  }
  if (player.order === 'random') {
    randomGrid = undefined
    cancelRandomLookup()
    player.order = 'normal'
  }
  appendToSession(tracks, queueVersion)
  if (revealQueue) {
    player.queueTab = 'queue'
    player.queueOpen = true
  }
  return queueVersion
}
function shuffleEntries() {
  return player.order === 'shuffle' ? [...perm].map((index) => player.queue[index]?.queueEntryId) : []
}
function reconcileShuffle(entries: (string | undefined)[], current: Track | undefined) {
  if (player.order !== 'shuffle') return
  const positions = new Map(player.queue.map((track, index) => [track.queueEntryId, index]))
  perm = Uint32Array.from(entries.flatMap((id) => (positions.has(id) ? [positions.get(id)!] : [])))
  cursor = current ? [...perm].indexOf(player.queue.indexOf(current)) : -1
  applyDuplicatePolicy()
}
export function moveQueue(from: number, to: number) {
  if (remote.send)
    return remote.send({
      type: 'command',
      name: 'move',
      entryId: player.queue[from]?.queueEntryId ?? '',
      targetId: player.queue[to]?.queueEntryId ?? '',
    })
  if (from < 0 || to < 0 || from >= player.queue.length || to >= player.queue.length || from === to) return
  const sequence = shuffleEntries()
  const current = player.song
  freshHistoryContext()
  player.blockedIndex = -1
  if (player.order === 'normal') planned?.move(player.queue, from, to)
  if (planned && player.order === 'shuffle') {
    const source = perm.indexOf(from)
    const target = perm.indexOf(to)
    if (source > cursor && target > cursor) {
      const anchor = sequence[target]
      const [moved] = sequence.splice(source, 1)
      sequence.splice(sequence.indexOf(anchor) + (from < to ? 1 : 0), 0, moved)
    }
  }
  const reordered = player.queue.slice()
  const [entry] = reordered.splice(from, 1)
  reordered.splice(to, 0, entry)
  activeQueue = reordered
  player.index = current ? player.queue.indexOf(current) : -1
  reconcileShuffle(sequence, current)
  prepareNext()
}
export function removeQueue(index: number) {
  if (remote.send)
    return remote.send({ type: 'command', name: 'remove', entryId: player.queue[index]?.queueEntryId ?? '' })
  if (index < 0 || index >= player.queue.length) return
  const sequence = shuffleEntries()
  const current = player.song
  const removingCurrent = index === player.index
  const restored =
    player.order === 'shuffle' && perm.indexOf(index) > cursor
      ? planned?.release(player.queue[index], randomId)
      : undefined
  const successorId = sequence[shuffleAt(cursor + 1) < 0 ? cursor - 1 : cursor + 1]
  freshHistoryContext()
  activeQueue = activeQueue.toSpliced(index, 1)
  player.blockedIndex = -1
  const successor =
    player.order === 'shuffle'
      ? (player.queue.find((track) => track.queueEntryId === successorId) ?? player.queue[0])
      : player.queue[Math.min(index, player.queue.length - 1)]
  const selected = removingCurrent ? successor : current
  player.index = selected ? player.queue.indexOf(selected) : -1
  reconcileShuffle(sequence, selected)
  if (restored) appendToSession([restored], queueVersion, false, true)
  if (removingCurrent) {
    if (selected) void start(player.index)
    else {
      stopFilling()
      incomplete = false
      queueVersion++
      void pause()
    }
  }
  prepareNext()
}

function useRandomScope(grid: Grid) {
  randomGrid = grid
  perm = shuffle(grid.count)
  cursor = -1
  const current = player.song && grid.occurrence?.(player.song)
  if (current !== undefined && current >= 0 && current < grid.count) {
    moveTo(perm, current, 0)
    cursor = 0
  }
}
export function setOrder(order: Order, source: () => Grid) {
  if (remote.send)
    return remote.send({
      type: 'command',
      name: 'order',
      order,
      collections: order === 'random' ? (source().collections ?? []) : [],
    })
  const scope = order === 'random' ? source() : undefined
  if (scope && !scope.count) {
    player.error = 'No playable music in this view.'
    return
  }
  if (order === player.order) {
    if (scope) refreshRandomScope(scope)
    return
  }
  const visited =
    order === 'random' && player.order === 'shuffle'
      ? Array.from(perm.slice(0, perm.indexOf(player.index) + 1), (index) => player.queue[index])
      : undefined
  // Keep the path into Random replayable. Never trim a track that a history entry references.
  if (scope && historyContext && player.order === 'normal' && lastRecordedIndex <= player.index) {
    historyContext.queue = historyContext.queue.slice(0, player.index + 1)
    historyContext.order = 'random'
    historyContext.incomplete = false
    saveHistory(historyContext)
  } else freshHistoryContext()
  const pendingOrder = planned && !scope ? changePlanOrder(planned) : undefined
  player.order = order
  cancelRandomLookup()
  if (pendingOrder) {
    const { plan, visited, upcoming } = pendingOrder
    reorderPlan(plan, visited, upcoming)
    return
  }
  if (scope) {
    stopFilling()
    incomplete = false
    queueVersion++
    player.requestRevision++
    cancelPlayOperations()
    player.loadingCollectionId = ''
    useRandomScope(scope)
    const current = player.song
    player.queue = visited ?? player.queue.slice(0, player.index + 1)
    player.index = player.queue.length - 1
    player.blockedIndex = -1
    if (!current) void nextRandom()
  } else {
    randomGrid = undefined
    rebuildShuffle()
  }
  prepareNext()
}
async function nextRandom() {
  const grid = randomGrid
  if (!grid?.count) return
  if (player.index < player.queue.length - 1) {
    void start(player.index + 1)
    return
  }
  const mine = ++randomDraw
  player.randomRequesting = true
  try {
    // An occurrence at the end of one cycle can also be near the start of the next.
    const missing = new Set<number>()
    while (missing.size < grid.count) {
      if (++cursor >= perm.length) {
        perm = shuffle(grid.count)
        cursor = 0
      }
      const occurrence = perm[cursor]
      if (missing.has(occurrence)) continue
      const track = await grid.song(occurrence)
      if (mine !== randomDraw) return
      if (!track?.available) {
        missing.add(occurrence)
        continue
      }
      if (blocked(track)) return
      const entry = queueEntry(track)
      activeQueue = activeQueue.concat(queueRow(entry))
      if (historyContext) {
        historyContext.queue = historyContext.queue.concat({ ...entry })
        saveHistory(historyContext)
      }
      void start(player.queue.length - 1)
      return
    }
    throw new Error('This collection has no playable music tracks. Skip to continue.')
  } catch (error) {
    if (mine === randomDraw) fail(error)
  } finally {
    if (mine === randomDraw) player.randomRequesting = false
  }
}
function refreshRandomScope(scope: Grid) {
  if (scope.key === randomGrid?.key) return
  cancelRandomLookup()
  useRandomScope(scope)
  if (player.index < player.queue.length - 1) {
    freshHistoryContext()
    player.queue = player.queue.slice(0, player.index + 1)
  }
}
export function jumpRandom(source: () => Grid, { replaceScope = false } = {}) {
  if (remote.send) return remote.send({ type: 'command', name: 'random', collections: source().collections ?? [] })
  const hadSong = !!player.song
  if (player.order !== 'random') {
    setOrder('random', source)
    if (hadSong && randomGrid) void nextRandom()
  } else {
    const scope = replaceScope ? source() : undefined
    if (scope && !scope.count) {
      player.error = 'No playable music in this view.'
      return
    }
    if (scope) refreshRandomScope(scope)
    void nextRandom()
  }
}
export function replayHistory(entry: HistoryEntry) {
  const { context, index } = entry
  const tracks = context.queue.map(historyTrack)
  const { order, permutation } = context
  if (remote.send) {
    const sequence = order === 'shuffle' ? historyShuffle(permutation, tracks.length, index) : []
    return remote.send({
      type: 'command',
      name: 'history',
      tracks,
      index,
      order,
      permutation: sequence,
      ...(context.incomplete ? { incomplete: true } : {}),
    })
  }
  logPlayback('history-selected', { entryId: entry.id, contextId: context.id, index: entry.index })
  const selected = context.queue[entry.index]
  if (!window.desktop && selected?.catalogRef?.kind === 'asset' && !resolveTrackPlayback(selected)) {
    const api = session.api
    const selection = ++player.requestRevision
    const transport = intent
    void prepareBrowserHistoryPlayback(context.queue).then(() => {
      if (api !== session.api || selection !== player.requestRevision || transport !== intent) return
      if (resolveTrackPlayback(selected)) replayPreparedHistory(entry)
      else player.error = 'Local track unavailable. Check your music library.'
    })
    return
  }
  replayPreparedHistory(entry)
}
function replayPreparedHistory({ context, index }: HistoryEntry) {
  if (replayQueue(context.queue.map(historyTrack), index, context.order, context.permutation, context.incomplete))
    player.queueTab = 'queue'
}
export function isQueuePermutation(value: unknown, length: number): value is number[] {
  return (
    Array.isArray(value) &&
    value.length === length &&
    new Set(value).size === length &&
    value.every((index) => Number.isInteger(index) && index >= 0 && index < length)
  )
}
function historyShuffle(permutation: number[], length: number, index: number) {
  return isQueuePermutation(permutation, length) ? permutation : [...shuffle(length, index)]
}
export function replayQueue(queue: Track[], index: number, order: Order, permutation: number[], partial = false) {
  if (blocked(queue[index])) return false
  // Start the chosen occurrence, then restore the exact shuffle permutation.
  const previousOrder = player.order
  player.order = 'normal'
  if (play(queue, index) < 0) {
    player.order = previousOrder
    return false
  }
  incomplete = partial
  player.order = order === 'random' ? 'normal' : order
  if (player.order === 'shuffle') {
    perm = Uint32Array.from(historyShuffle(permutation, queue.length, index))
    cursor = perm.indexOf(index)
    applyDuplicatePolicy()
  }
  return true
}
export function jump(index: number) {
  if (remote.send)
    return remote.send({ type: 'command', name: 'jump', entryId: player.queue[index]?.queueEntryId ?? '' })
  player.requestRevision++
  cancelPlayOperations()
  player.loadingCollectionId = ''
  cancelRandomLookup()
  if (blocked(player.queue[index])) return
  if (player.order === 'shuffle') {
    freshHistoryContext()
    player.index = index
    if (planned || player.avoidDuplicates) {
      const target = perm.indexOf(index)
      if (target > cursor) {
        perm.copyWithin(cursor + 2, cursor + 1, target)
        perm[++cursor] = index
      } else cursor = target
      applyDuplicatePolicy()
    } else rebuildShuffle()
  }
  void start(index)
}
export function next() {
  if (remote.send) return remote.send({ type: 'command', name: 'next' })
  player.requestRevision++
  cancelPlayOperations()
  player.loadingCollectionId = ''
  if (player.order === 'random') return void nextRandom()
  const index =
    player.order === 'shuffle'
      ? shuffleAt(cursor + 1)
      : (player.blockedIndex >= 0 ? player.blockedIndex : player.index) + 1
  if (index >= 0 && index < player.queue.length) {
    if (blocked(player.queue[index])) {
      player.blockedIndex = index
      if (player.order === 'shuffle') cursor++
      return
    }
    if (player.order === 'shuffle') cursor++
    void start(index)
  } else if (continuation) {
    if (continuation.buffer.length) {
      publishTracks(continuation)
      return next()
    }
    const revision = player.requestRevision
    const transport = intent
    const version = queueVersion
    const waiting = beginCollectionOperation('play', player.song?.playbackOrigin?.id ?? '')
    const advance = () => {
      waiting.finish()
      if (revision === player.requestRevision && version === queueVersion && transport === intent) next()
    }
    continuation.resume?.()
    void continuation.pending?.then(advance, () => waiting.finish())
  } else {
    void pause()
    player.time = player.duration
  }
}
export function prev() {
  if (remote.send) return remote.send({ type: 'command', name: 'prev' })
  player.requestRevision++
  cancelPlayOperations()
  player.loadingCollectionId = ''
  cancelRandomLookup()
  if (player.time > 3 && canSeek()) return seek(0)
  if (player.order === 'shuffle') {
    if (cursor > 0 && !blocked(player.queue[perm[cursor - 1]])) void start(perm[--cursor])
  } else if (player.index > 0) void start(player.index - 1)
}
let pauseIntent = -1
export async function pause() {
  if (remote.send) return remote.send({ type: 'command', name: 'pause' })
  player.requestRevision++
  player.loadingCollectionId = ''

  const mine = ++intent
  pauseIntent = mine
  cancelRandomLookup()
  cancelPlayOperations()
  player.pending = true
  try {
    await controller.pause()
    if (mine === intent) {
      player.checking = ''
      if (!native && controller.active === 'local' && localTrack?.queueEntryId === player.song?.queueEntryId)
        player.time = audio.currentTime
      playing(false)
      player.pending = false
    }
  } catch (error) {
    if (mine === intent) fail(error)
  }
}
// The provider can still report playing while a pause is in flight. Resolve
// explicit commands against the latest intent, then use the same serial lane.
export function mediaPlayback(action: 'play' | 'pause' | 'toggle') {
  if (remote.setPlaying && action !== 'toggle') return remote.setPlaying(action === 'play')
  const pausing = player.pending && pauseIntent === intent
  if (action === 'pause') {
    const unconfirmed = player.suspension === 'failed' && controller.active !== undefined
    if (remote.send || (!pausing && (player.playing || player.pending || unconfirmed))) return pause()
    // An album request or Random lookup can start audio even while paused.
    cancelRandomLookup()
    cancelCollectionLoading()
    return
  }
  if (pausing && !remote.send) return resumeSelected()
  if (action === 'toggle' || (!player.playing && !player.pending)) return toggle()
}

export async function toggle() {
  if (remote.send) return remote.send({ type: 'command', name: 'toggle' })
  if (player.loadingCollectionId && !player.pending && !player.song) {
    cancelCollectionLoading()
    return
  }
  if (player.blockedIndex >= 0) return start(player.blockedIndex)
  if (player.playing || player.pending) return pause()
  return resumeSelected()
}
async function resumeSelected() {
  if (!player.song && player.queue.length) return start(0)
  if (!player.song || blocked(player.song)) return
  if (
    player.suspended ||
    controller.current?.queueEntryId !== player.song.queueEntryId ||
    player.time >= player.duration - 0.2
  )
    return start(player.index)
  const mine = ++intent
  player.transportNotice = ''
  player.pending = true
  try {
    await controller.resume()
    if (mine === intent) {
      player.pending = false
      player.error = ''
      playing(true)
    }
  } catch (error) {
    if (mine === intent) fail(error)
  }
}
export function cancelCollectionLoading() {
  if (remote.send) return remote.send({ type: 'command', name: 'cancel' })
  player.requestRevision++
  cancelPlayOperations()
  player.loadingCollectionId = ''
}
export function canSeek() {
  return (
    !!player.song && !!player.duration && !player.pending && providerFor(player.song.source)?.state.info.seek !== false
  )
}
export async function seek(fraction: number) {
  if (remote.send)
    return remote.send({ type: 'command', name: 'seek', value: fraction, entryId: player.song?.queueEntryId ?? '' })
  if (!canSeek() || !Number.isFinite(fraction)) return
  const seconds = Math.max(0, Math.min(1, fraction)) * player.duration
  const previous = player.time
  player.transportNotice = ''
  player.time = seconds
  const mine = ++intent

  try {
    await controller.seek(seconds)
  } catch (error) {
    if (mine !== intent) return
    if (player.time === seconds) player.time = previous
    player.transportNotice = error instanceof Error ? error.message : 'Could not seek.'
  }
}

export function initPlayback() {
  if (playbackListeners) return
  audio = new Audio()
  warmAudio = new Audio()
  audio.volume = player.volume / 100
  audio.crossOrigin = warmAudio.crossOrigin = 'anonymous'
  audio.preload = 'auto'
  warmAudio.preload = 'metadata'
  playbackListeners = new AbortController()
  const listen = (name: string, listener: EventListener) =>
    audio.addEventListener(name, listener, { signal: playbackListeners!.signal })
  listen('timeupdate', () => {
    if (controller.active !== 'local' || player.pending || player.song?.id !== localTrack?.id) return
    player.time = audio.currentTime
    player.duration = audio.duration || localTrack?.duration || 0
    if (
      !scrobbled &&
      localTrack &&
      (player.time - startOffset > player.duration / 2 || player.time - startOffset > 240)
    ) {
      scrobbled = true
      scrobble(localTrack, true)
    }
  })
  listen('ended', () => {
    if (controller.active === 'local' && !player.pending) {
      playing(false)
      next()
    }
  })
  listen('error', () => {
    // A fatal media error can end an underrun without a pause or playing event.
    player.audioWaiting = false
    if (controller.active === 'local')
      fail(new Error('Local audio could not be loaded. Check the file and retry or skip.'))
  })
  // Native media events can arrive after a newer pause/resume intention.
  // Read the element's current state instead of trusting the queued event name.
  const syncPlaying = () => {
    if (controller.active === 'local' && !player.pending) playing(!audio.paused)
  }
  listen('pause', syncPlaying)
  listen('play', syncPlaying)
  // Background work on the desktop yields to this element.
  const jobsBridge = window.musicJobs
  const limitCoverWarming = window.desktop?.limitCoverWarming
  if (jobsBridge || limitCoverWarming) {
    watchPlaybackActivity(
      audio,
      (report) => {
        if (limitCoverWarming) {
          // A network stall with buffered audio may never fire another playing event.
          // Check every stall because state reports deduplicate consecutive waits.
          if (report.kind === 'stall') player.audioWaiting = audio.readyState < HTMLMediaElement.HAVE_FUTURE_DATA
          if (report.kind === 'state' && !report.waiting) player.audioWaiting = false
        }
        jobsBridge?.reportPlayback(report)
      },
      playbackListeners.signal,
    )
  }

  if (!window.desktop?.nowPlaying) initMediaSession()
}
export function disposePlayback() {
  incomplete = false
  stopFilling()
  intent++
  queueVersion++
  player.requestRevision++
  cancelRandomLookup()
  cancelPlayOperations()
  for (const adapter of remoteAdapters.values()) adapter.stop()
  if (native) {
    void native.pause().catch(() => {})
    releaseNative()
    nativeActivity(false)
  }
  controller.release()
  player.checking = ''
  player.transportNotice = ''
  playbackListeners?.abort()
  playbackListeners = undefined
  if (audio) {
    audio.pause()
    audio.removeAttribute('src')
    audio.load()
  }
  clearWarm()
  localTrack = undefined
  void graph?.ctx.close().catch(() => {})
  graph = null
  player.pending = false
  player.playing = false
  if (!window.desktop?.nowPlaying && 'mediaSession' in navigator) {
    for (const action of ['play', 'pause', 'nexttrack', 'previoustrack', 'seekto'] as const)
      navigator.mediaSession.setActionHandler(action, null)
    navigator.mediaSession.metadata = null
    navigator.mediaSession.playbackState = 'none'
  }
}

let graph: { ctx: AudioContext; node: GainNode; localAnalysis: GainNode } | null = null
export function audioGraph() {
  initPlayback()
  if (!graph) {
    const ctx = new AudioContext(),
      node = ctx.createGain()
    const local = ctx.createMediaElementSource(audio),
      silent = ctx.createGain(),
      localAnalysis = ctx.createGain()
    local.connect(ctx.destination)
    local.connect(localAnalysis)
    localAnalysis.connect(node)
    silent.gain.value = 0
    node.connect(silent)
    silent.connect(ctx.destination)
    graph = { ctx, node, localAnalysis }
  }
  graph.ctx.resume()
  return graph
}
function initMediaSession() {
  if ('mediaSession' in navigator) {
    const ms = navigator.mediaSession
    ms.setActionHandler('play', () => {
      if (!player.playing) void toggle()
    })
    ms.setActionHandler('pause', () => void pause())
    ms.setActionHandler('nexttrack', next)
    ms.setActionHandler('previoustrack', prev)
    ms.setActionHandler('seekto', (d) => {
      if (d.seekTime != null) void seek(d.seekTime / player.duration)
    })
  }
}
