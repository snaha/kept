import { untrack } from 'svelte'
import { SvelteMap, SvelteSet } from 'svelte/reactivity'
import { session } from './api.svelte'
import { library, albumSample } from './library.svelte'
import type { BrowseItem } from './browse-source'
import type { Collection, Track } from './music'

export const HALF_MIX = 50
export const FULL_MIX = 100
const PAGE = 32
const CONCURRENCY = 2
const SETTLE_MS = 140
const LOOKAHEAD = 8
type PendingSong = { id: string; pending: true; failed: boolean; cover: string; album: Collection; position: number }

export function interleave(collections: Collection[], tracks: Track[]): BrowseItem[] {
  if (!tracks.length) return collections
  const items: BrowseItem[] = []
  for (let index = 0; index < Math.max(collections.length, tracks.length); index++) {
    if (collections[index]) items.push(collections[index])
    if (tracks[index]) items.push(tracks[index])
  }
  return items
}

export function digWall(read: () => { albums: Collection[]; mix: number }) {
  // Scope cached samples to this view, account and catalog revision.
  const account = $derived.by(() => {
    session.api
    session.username
    session.base
    const positions = new Map<string, number>()
    return (id: string) => {
      const position = positions.get(id) ?? Math.random()
      positions.set(id, position)
      return position
    }
  })
  const cache = $derived.by(() => {
    account
    return {
      songs: new SvelteMap<string, Track & { samplePosition: number }>(),
      failed: new SvelteSet<string>(),
      revisions: new Map<string, number>(),
    }
  })
  // During indexing the catalog revision advances on every progress poll.
  // Refresh once the scan settles, keeping playable records mounted meanwhile.
  const revision = $derived(library.scan.scanning ? -1 : library.revision)
  let retry = $state(0)
  let start = $state(0)
  let end = $state(PAGE)
  let loading = $state(false)
  const input = $derived.by(read)
  const slots = $derived.by(() => {
    const { albums, mix } = input
    if (!mix) return []
    return albums.filter(
      (album, index) =>
        album.available &&
        !album.indexing &&
        Math.floor(((index + 1) * mix) / FULL_MIX) > Math.floor((index * mix) / FULL_MIX),
    )
  })
  const wanted = $derived(new Map(slots.map((album) => [album.id, album])))
  const cells = $derived.by(() => {
    const { albums, mix } = input
    if (!mix) return albums
    const result: (BrowseItem | PendingSong)[] = []
    const seen = new Set<string>()
    for (const album of albums) {
      const song = wanted.has(album.id) ? cache.songs.get(album.id) : undefined
      if (song && !seen.has(song.id)) {
        result.push(song)
        seen.add(song.id)
      } else if (wanted.has(album.id) && !song && (mix === FULL_MIX || !cache.failed.has(album.id))) {
        result.push({
          id: 'pending:' + album.id,
          pending: true,
          failed: cache.failed.has(album.id),
          cover: album.cover,
          album,
          position: account(album.id),
        })
      } else if (mix !== FULL_MIX) result.push(album)
    }
    return result
  })
  const items = $derived(
    cells.flatMap((cell): BrowseItem[] => {
      if (!('pending' in cell)) return [cell]
      return cell.failed ? [] : [{ ...cell.album, samplePosition: cell.position }]
    }),
  )
  const windowAlbums = $derived.by(() => {
    if (!wanted.size) return []
    return cells.slice(start, end).flatMap((cell) => {
      const id = 'pending' in cell ? cell.album.id : 'kind' in cell ? cell.id : cell.albumInfo?.id
      const album = id && wanted.get(id)
      return album ? [album] : []
    })
  })
  // Keep the workers alive when a scan republishes the same albums or
  // a pending record resolves in place. Only membership and order matter.
  const windowKey = $derived(JSON.stringify(windowAlbums.map((album) => album.id)))
  $effect(() => {
    const position = account
    const owner = cache
    const version = revision
    retry
    windowKey
    const missing = untrack(() => windowAlbums).filter((album) => owner.revisions.get(album.id) !== version)
    loading = !!missing.length
    if (!missing.length) return
    let canceled = false
    const current = () => !canceled
    const timer = setTimeout(async () => {
      let next = 0

      const worker = async () => {
        while (current() && next < missing.length) {
          const album = missing[next++]
          try {
            const track = await albumSample(album, position(album.id), current)
            if (!current()) return
            if (track) {
              owner.songs.set(album.id, { ...track, samplePosition: position(album.id) })
              owner.failed.delete(album.id)
            } else {
              owner.songs.delete(album.id)
              owner.failed.add(album.id)
            }
          } catch {
            if (!current()) return
            owner.failed.add(album.id)
          }
          owner.revisions.set(album.id, version)
        }
      }
      await Promise.all(Array.from({ length: CONCURRENCY }, worker))
      if (current()) loading = false
    }, SETTLE_MS)
    return () => {
      canceled = true
      clearTimeout(timer)
    }
  })
  return {
    get cells() {
      return cells
    },
    get items() {
      return items
    },
    get loading() {
      return loading
    },
    get failed() {
      return slots.some((album) => cache.failed.has(album.id))
    },
    retry() {
      for (const id of cache.failed) cache.revisions.delete(id)
      cache.failed.clear()
      retry++
    },
    visit(first: number, last: number) {
      start = Math.max(0, Math.floor((first - LOOKAHEAD) / PAGE) * PAGE)
      end = Math.max(PAGE, Math.ceil((last + LOOKAHEAD) / PAGE) * PAGE)
    },
  }
}
