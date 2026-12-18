export declare const RELEASE_LOOKUPS: number
export declare const RELEASE_BASIS: 'musicbrainz-release'
export interface AlbumTrack {
  id: string
  title?: string
  artist?: string
  duration?: number
  track?: number
  disc?: number
}
export interface AlbumContext {
  title?: string
  artist?: string
  tracks: AlbumTrack[]
}
export interface ReleaseCandidate {
  field: 'title' | 'artist'
  value: string
  confidence: number
  basis: 'musicbrainz-release'
  bulk: false
}
export interface ReleaseProvider {
  searchReleases(query: { title: string; artist?: string }): Promise<string[]>
  release(id: string): Promise<unknown>
}
export declare function wantsRelease(album: AlbumContext | undefined, own: AlbumTrack): boolean
export declare function releaseCandidates(album: AlbumContext, own: AlbumTrack, releases: unknown[]): ReleaseCandidate[]
export declare function albumReleases(provider: ReleaseProvider, album: AlbumContext): Promise<unknown[]>
export declare function albumQuery(album: AlbumContext): string
export declare function albumKey(album: AlbumContext): string
export declare function albumReleaseCandidates(
  provider: ReleaseProvider,
  album: AlbumContext,
  own: AlbumTrack,
): Promise<ReleaseCandidate[]>
