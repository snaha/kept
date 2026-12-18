import { player } from './player.svelte'
import type { Track } from './music'

// A title or artist the user corrected (or took back) in the library's catalog is shown by the queue
// and the now-playing display too, in place. Only the text of the entry changes: the queue order, the
// current occurrence, the queue-entry IDs and the audio are untouched. Catalog IDs stay distinct: the
// asset in the entry's catalogRef is matched with the asset the catalog lists, never the entry ID.
const REFRESH_DELAY = 300
const ALBUM_PREFIX = 'local:album:'

const albumOf = (track: Track) =>
  track.catalogRef?.kind === 'asset' && track.albumId?.startsWith(ALBUM_PREFIX)
    ? track.albumId.slice(ALBUM_PREFIX.length)
    : undefined

// Every catalog change starts a new generation: a read begun before it may hold the old text, so it
// writes nothing.
let generation = 0

// Reads the albums of the queued catalog tracks again (all of them, or only those named) and writes what
// changed. An album that cannot be read keeps the text the queue has.
export async function refreshQueueMetadata(bridge = window.musicCatalog, only?: Iterable<string>) {
  const mine = generation
  if (!bridge) return
  // The queued catalog tracks by album, in one pass over the queue. An entry added while the albums are
  // read joins the queue after this pass and is read for on its own (watchQueueMetadata).
  const byAlbum = new Map<string, Track[]>()
  for (const entry of player.queue) {
    const albumId = albumOf(entry)
    if (!albumId) continue
    const group = byAlbum.get(albumId)
    if (group) group.push(entry)
    else byAlbum.set(albumId, [entry])
  }
  const albumIds = only ? [...new Set(only)].filter((albumId) => byAlbum.has(albumId)) : [...byAlbum.keys()]
  for (const albumId of albumIds) {
    if (mine !== generation) return
    let listed
    try {
      listed = (await bridge.catalogAlbum({ albumId })).album
    } catch {
      continue
    }
    if (mine !== generation) return
    if (!listed) continue
    const byAsset = new Map(listed.tracks.map((item) => [item.assetId, item]))
    // Entries removed while the album was read are no longer shown, so writing to them changes nothing on screen.
    for (const entry of byAlbum.get(albumId) ?? []) {
      if (entry.catalogRef?.kind !== 'asset') continue
      const item = byAsset.get(entry.catalogRef.id)
      if (!item) continue
      const title = item.title ?? 'Unknown track',
        artist = item.artist ?? listed.artist
      if (entry.title !== title) entry.title = title
      if (entry.artist !== artist) entry.artist = artist
    }
  }
}

// A catalog change refreshes the whole queue. A catalog track that joins the queue later (from a phone
// whose album view is older than the correction, or from history) is read once for its album, so two
// occurrences of one track never show different titles.
export function watchQueueMetadata() {
  // Only the desktop app has the library's own catalog: a browser or a phone has nothing to refresh from.
  if (!window.musicCatalog) return () => {}
  let timer: ReturnType<typeof setTimeout> | undefined,
    everything = false
  const joined = new Set<string>(),
    checked = new Set<string>()
  const run = () => {
    timer = undefined
    const only = everything ? undefined : [...joined]
    everything = false
    joined.clear()
    void refreshQueueMetadata(window.musicCatalog, only)
  }
  const schedule = () => {
    if (timer === undefined) timer = setTimeout(run, REFRESH_DELAY)
  }
  const unwatch = window.musicCatalog?.onChange(() => {
    generation++
    everything = true
    schedule()
  })
  const stopJoins = $effect.root(() => {
    $effect(() => {
      // Only which entries are queued is read here, never their text, so a refresh does not start another.
      const entries = player.queue.flatMap((entry) => {
        const albumId = albumOf(entry)
        return albumId && entry.queueEntryId ? [[entry.queueEntryId, albumId] as const] : []
      })
      const now = new Set<string>()
      for (const [entryId, albumId] of entries) {
        now.add(entryId)
        if (!checked.has(entryId)) joined.add(albumId)
      }
      checked.clear()
      for (const entryId of now) checked.add(entryId)
      if (joined.size) schedule()
    })
  })
  return () => {
    unwatch?.()
    stopJoins()
    clearTimeout(timer)
    timer = undefined
    generation++
  }
}
