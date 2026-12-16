export const COVER_PATH: string
export function uploadedCover(hash: string): string
export function isUploadedCover(id: unknown): id is string
export function uploadedCoverPath(id: string): string
export function coverHash(pathname: string): string | undefined
