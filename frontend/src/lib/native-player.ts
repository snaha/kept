import type { Child } from 'subsonic-api'
import type { ControlCommand } from './control-host.svelte'
import { logout, session } from './api.svelte'
import { localTrack } from './local-catalog'
import { recordHistory, type ListeningContext } from './listening-history.svelte'
import { randomId } from './random-id'
import { player, remote, type Order } from './player.svelte'

const UNAUTHORIZED = 401
const UPDATE_MS = 250
const PAUSED_MS = 1000
const TIMEOUT_MS = 5000

type Snapshot = {
  revision: number
  listen?: number
  order?: Order
  avoidDuplicates?: boolean
  permutation?: number[]
  queue?: (Child & { entryId: string; missing?: boolean; occurrence?: string })[]
  index: number
  time: number
  volume: number
  playing: boolean
  error: string
}

function selection(items: Extract<ControlCommand, { name: 'displayed' }>['collections']) {
  const samples = items.map((item) => item.samplePosition)
  return {
    ids: items.map((item) => item.rawId),
    ...(samples.some((position) => position !== undefined) ? { samples } : {}),
  }
}

function commandBody(command: ControlCommand) {
  switch (command.name) {
    case 'play':
    case 'add':
      return { name: command.name === 'play' ? 'replace' : 'append', ...selection([command.collection]) }
    case 'displayed': {
      const items = command.collections
      return {
        name: 'replace',
        playView: command.playView,
        ...selection([...items.slice(command.index), ...items.slice(0, command.index)]),
      }
    }
    case 'queue':
    case 'tracks':
    case 'history':
      return {
        name: command.name === 'queue' ? 'append' : 'replace',
        ids: command.tracks.map((item) => item.rawId),
        index: 'index' in command ? command.index : 0,
        ...(command.name === 'tracks' && command.offset ? { offset: command.offset } : {}),
        ...(command.name === 'history' ? { order: command.order, permutation: command.permutation } : {}),
      }
    case 'order':
    case 'random':
      return {
        name: command.name,
        order: command.name === 'order' ? command.order : undefined,
        avoidDuplicates: command.name === 'order' ? command.avoidDuplicates : undefined,
        ...selection(command.collections),
      }
    default:
      return command
  }
}

// The engine owns playback across browser lifetimes. Serialize reads and writes so
// a slow snapshot cannot overwrite the acknowledgement of a later command.
export function startNativePlayer(credentials: string, base = '') {
  const owner = new AbortController()
  let revision: number | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let requests = Promise.resolve()
  let pending = 0
  let context: ListeningContext | undefined
  let listen: number | undefined
  let reported: boolean | undefined
  let permutation: number[] = []
  let pendingVolume: { command: ControlCommand } | undefined
  let volumesPending = 0

  function schedule(command?: ControlCommand | { name: 'play-current' }) {
    clearTimeout(timer)
    // Keep only the newest unsent slider value, without reordering transport commands.
    if (command?.name === 'volume') {
      player.volume = command.value
      if (pendingVolume) {
        pendingVolume.command = command
        return
      }
      volumesPending++
    }
    const slider = command?.name === 'volume' ? { command } : undefined
    pendingVolume = slider
    pending++
    requests = requests.then(async () => {
      if (owner.signal.aborted) return
      if (pendingVolume === slider) pendingVolume = undefined
      const next = slider?.command ?? command
      const body = !next ? { name: 'state' } : next.name === 'play-current' ? next : commandBody(next)
      try {
        const response = await fetch(base + '/player?' + credentials, {
          redirect: 'error',
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.any([owner.signal, AbortSignal.timeout(TIMEOUT_MS)]),
          body: JSON.stringify({ ...body, revision }),
        })
        if (owner.signal.aborted) return
        if (response.status === UNAUTHORIZED) {
          owner.abort()
          if (remote.send === schedule && session.nativeAudio && session.authQs === credentials) {
            logout()
            session.error = 'The player rejected your credentials. Sign in again.'
          }
          return
        }
        if (!response.ok) throw new Error('Native player unavailable')
        const state: Snapshot = await response.json()
        if (owner.signal.aborted) return
        if (state.queue) {
          player.queue = state.queue.map((song) => ({
            ...localTrack(song),
            ...(window.desktop?.rustEngine && song.occurrence
              ? { id: 'local:track:' + song.occurrence, catalogRef: { kind: 'asset' as const, id: song.id } }
              : {}),
            queueEntryId: song.entryId,
            available: !song.missing,
          }))
          revision = state.revision
          context = undefined
          permutation = state.permutation ?? []
        }
        player.order = state.order ?? 'normal'
        player.avoidDuplicates = state.avoidDuplicates === true
        player.index = state.index
        player.time = state.time
        player.duration = player.song?.duration ?? 0
        player.playing = state.playing
        if (volumesPending === (slider ? 1 : 0)) player.volume = state.volume
        player.error = state.error
        if (window.desktop?.rustEngine) {
          if (reported !== state.playing) {
            window.musicJobs?.reportPlayback({ kind: 'state', playing: state.playing, waiting: false })
            reported = state.playing
          }
          if (state.playing && state.listen !== undefined && state.listen !== listen && player.song) {
            listen = state.listen
            window.musicJobs?.reportPlayback({ kind: 'track-start' })
            context ??= {
              id: randomId(),
              queue: player.queue.map((track) => ({ ...track })),
              order: player.order,
              permutation: player.order === 'shuffle' ? permutation : [],
            }
            recordHistory(context, state.index, Math.max(0, permutation.indexOf(state.index)), 'rust-' + listen)
          }
        }
      } catch {
        if (!owner.signal.aborted) {
          player.error = 'Native player disconnected. Reconnecting…'
          revision = undefined
        }
      } finally {
        if (slider) volumesPending--
        pending--
        if (!pending && !owner.signal.aborted)
          timer = setTimeout(() => schedule(), player.playing ? UPDATE_MS : PAUSED_MS)
      }
    })
  }
  // A snapshot can lag several key presses. Let the engine apply the
  // requested state in order instead of guessing when to send a toggle.
  function setPlaying(playing: boolean) {
    schedule(playing ? { name: 'play-current' } : { type: 'command', name: 'pause' })
  }
  if (window.desktop?.rustEngine) remote.setPlaying = setPlaying
  remote.send = schedule
  schedule()
  return () => {
    owner.abort()
    clearTimeout(timer)
    if (remote.setPlaying === setPlaying) delete remote.setPlaying
    if (remote.send === schedule) delete remote.send
  }
}
