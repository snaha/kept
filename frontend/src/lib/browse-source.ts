import type { Collection, Track } from './music'

// A Dig record outside the loaded window still occupies one queue position.
// Keep the draw with its album so both the wall and player choose the same track.
export type BrowseCollection = Collection & { samplePosition?: number }
export type BrowseItem = BrowseCollection | (Track & { samplePosition?: number })
let source: (() => BrowseItem[]) | undefined

export function registerBrowseSource(read: () => BrowseItem[]): () => void {
  source = read
  return () => {
    if (source === read) source = undefined
  }
}

export function browseItems(fallback: Collection[] = []): BrowseItem[] {
  return source ? source() : fallback
}

// Whether the albums on screen can be swapped for another list without the user losing their place.
let atRest = () => true
export function registerWallRest(read: () => boolean): () => void {
  atRest = read
  return () => {
    if (atRest === read) atRest = () => true
  }
}
export const wallAtRest = () => atRest()
