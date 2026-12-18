import type { Collection, Track } from './music'

export type BrowseItem = Collection | Track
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
