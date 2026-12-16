import type { Collection } from './music';

let source: (() => Collection[]) | undefined;
export function registerBrowseSource(read: () => Collection[]): () => void {
  source = read;
  return () => { if (source === read) source = undefined; };
}
export function browseCollections(fallback: Collection[] = []): Collection[] {
  return source ? source() : fallback;
}

// Whether the albums on screen can be swapped for another list without the user losing their place.
let atRest = () => true
export function registerWallRest(read: () => boolean): () => void {
  atRest = read
  return () => { if (atRest === read) atRest = () => true }
}
export const wallAtRest = () => atRest()
