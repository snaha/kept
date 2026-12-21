import type { Track } from '../../../shared/music'
export type { Source, ProviderSource, Track, Collection, CatalogRef } from '../../../shared/music'
export function unavailableLabel(track: Pick<Track, 'unavailableReason'>) {
  if (track.unavailableReason === 'market') return 'Unavailable in your region'
  return track.unavailableReason === 'restricted' ? 'Restricted by provider' : 'Unavailable'
}
export const localId = (kind: string, id: string) => `local:${kind}:${id}`
