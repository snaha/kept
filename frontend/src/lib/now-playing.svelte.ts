import { session } from './api.svelte'
import { player, remote, canSeek, next, prev, pause, toggle, seek } from './player.svelte'

const ART_SIZE = 256
const ART_QUALITY = 0.8
const CLOCK_DRIFT_SECONDS = 1
const MS_PER_SECOND = 1000

// Pass a small local thumbnail, never the authenticated URL or provider artwork.
async function thumbnail(url: string, signal: AbortSignal) {
  const target = new URL(url, location.href)
  if (target.host !== location.host && target.host !== new URL(session.base).host) return
  const response = await fetch(url, { signal, redirect: 'error' })
  if (!response.ok || signal.aborted) return
  const image = await createImageBitmap(await response.blob())
  try {
    if (signal.aborted) return
    const canvas = document.createElement('canvas')
    const scale = ART_SIZE / Math.max(image.width, image.height)
    canvas.width = Math.max(1, Math.round(image.width * scale))
    canvas.height = Math.max(1, Math.round(image.height * scale))
    const context = canvas.getContext('2d')
    if (!context) return
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/jpeg', ART_QUALITY).split(',')[1]
  } finally {
    image.close()
  }
}

export function startNowPlaying() {
  const bridge = window.desktop?.nowPlaying
  if (!bridge) return () => {}
  const native = bridge
  let entry = 0
  let occurrence: string | undefined
  let art: AbortController | undefined
  let last:
    | {
        title: string
        artist?: string
        album?: string
        playing: boolean
        at: number
        position: number
        duration: number
        seekable: boolean
      }
    | undefined
  function clear() {
    art?.abort()
    if (last) native.update()
    occurrence = undefined
    last = undefined
  }
  function publish(artwork?: string) {
    const song = player.song
    if (!song || song.queueEntryId !== occurrence || player.suspension === 'released') return
    const { playing, time: position, duration } = player
    const { title, artist, album } = song
    const seekable = !player.suspended && canSeek()
    const at = performance.now()
    if (
      last &&
      !artwork &&
      last.title === title &&
      last.artist === artist &&
      last.album === album &&
      last.playing === playing &&
      last.duration === duration &&
      last.seekable === seekable
    ) {
      const expected = last.position + (playing ? (at - last.at) / MS_PER_SECOND : 0)
      if (Math.abs(position - expected) < CLOCK_DRIFT_SECONDS) return
    }
    last = { title, artist, album, playing, at, position, duration, seekable }
    native.update({
      entry,
      title,
      artist,
      album,
      playing,
      position,
      duration,
      seekable,
      artwork,
    })
  }
  // Both the Rust queue and the mixed Spotify/local queue update this state.
  const destroy = $effect.root(() => {
    $effect(() => {
      const song = player.song
      if (!song || player.suspension === 'released') return clear()
      // Only confirmed playback can claim a session. Once claimed, follow
      // queue changes immediately so Pause and a second skip work mid-start.
      if (!last && (!player.playing || player.pending)) return
      if (!last || occurrence !== song.queueEntryId) {
        art?.abort()
        entry++
        occurrence = song.queueEntryId
        last = undefined
        if (song.source === 'local' && song.cover) {
          const owner = new AbortController()
          art = owner
          void thumbnail(song.cover, owner.signal)
            .then((result) => {
              if (result && !owner.signal.aborted) publish(result)
            })
            .catch(() => {})
        }
      }
      publish()
    })
  })
  const stop = native.listen((id, action, seconds) => {
    if (
      !last ||
      id !== entry ||
      !player.song ||
      player.song.queueEntryId !== occurrence ||
      player.suspension === 'released'
    )
      return
    if (remote.setPlaying && (action === 'play' || action === 'pause')) return remote.setPlaying(action === 'play')
    if (action === 'next') next()
    else if (action === 'previous') void prev()
    else if (action === 'toggle' || (action === 'play' && !player.playing && !player.pending)) void toggle()
    else if (action === 'pause' && (player.playing || player.pending)) void pause()
    else if (action === 'seek' && !player.suspended && canSeek()) void seek(seconds / player.duration)
  })
  return () => {
    stop()
    destroy()
    clear()
  }
}
