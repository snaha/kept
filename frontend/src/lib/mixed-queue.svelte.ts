import { untrack } from 'svelte'
import { isListeningContext } from '../../../shared/contracts'
import { session } from './api.svelte'
import type { Track } from './music'
import { player, queuePermutation, restorePausedQueue } from './player.svelte'
import { readJsonPreference, writePreference } from './preferences'
import { randomId } from './random-id'

// Keep only catalog references and display fields. Artwork URLs contain the old server's credentials.
function snapshot(track: Track): Track {
  const {
    id,
    rawId,
    source,
    title,
    artist,
    album,
    albumId,
    coverId,
    duration,
    disc,
    catalogRef,
    available,
    unavailableReason,
    playbackOrigin,
    playbackOriginIndex,
  } = track
  return {
    id,
    rawId,
    source,
    title,
    artist,
    album,
    albumId,
    coverId,
    duration,
    disc,
    catalogRef,
    available,
    unavailableReason,
    track: track.track,
    cover: '',
    playbackOriginIndex,
    playbackOrigin: playbackOrigin && {
      id: playbackOrigin.id,
      rawId: playbackOrigin.rawId,
      source: playbackOrigin.source,
      kind: playbackOrigin.kind,
      title: playbackOrigin.title,
      cover: '',
    },
  }
}

function restore(key: string) {
  const saved = readJsonPreference<unknown>(key, {})
  if (!isListeningContext(saved) || !('index' in saved) || typeof saved.index !== 'number') return
  const cursor = readJsonPreference<{ id?: string; index?: number }>(key + '.cursor', {})
  const index = cursor?.id === saved.id && Number.isInteger(cursor.index) ? cursor.index! : saved.index
  restorePausedQueue({ ...saved, queue: saved.queue.map(snapshot) }, index)
}

export function watchMixedQueue() {
  const lite = window.keptLite
  if (!lite?.spotify || !lite.library) return () => {}
  const key = `music.mixed.v1:${lite.library}`
  return $effect.root(() => {
    $effect(() => {
      if (!session.api || !session.mixedAudio || session.base !== lite.url) return
      untrack(() => restore(key))
      // A cursor update must never reserialize the entire queue or select a different revision.
      $effect(() => {
        const id = randomId()
        const queue = player.queue.map(snapshot)
        const order = player.order
        const permutation = queuePermutation()
        const index = untrack(() => player.index)
        writePreference(key, JSON.stringify({ id, queue, order, permutation, index }))
        $effect(() => {
          writePreference(key + '.cursor', JSON.stringify({ id, index: player.index }))
        })
      })
    })
  })
}
