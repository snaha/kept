export declare const ALBUM_CONFIDENCE: Readonly<Record<'album-artist' | 'album-consensus', number>>
export declare const FOLDER_BACKING: number
export declare function consensusArtist(others: unknown[]): string | undefined
export interface AlbumCandidate {
  field: 'artist'
  value: string
  rule: string
  confidence: number
  bulk: false
}
export declare function albumCandidates(info: {
  artist: unknown
  albumartist?: string
  dir?: string
  others?: unknown[]
  file?: string
  title?: string
}): AlbumCandidate[]
