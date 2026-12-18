export type SoundRecording = {
  id: string
  title?: string
  artist?: string
  length?: number
  sources: number
  releases: string[]
}
export type SoundMatch = { score: number; recordings: SoundRecording[] }
export const SOUND_MIN_SCORE: number
export const SOUND_MAX_RECORDINGS: number
export const SOUND_MAX_RELEASES: number
export function reduceSoundMatches(body: unknown): SoundMatch[]
export function heardRecordings(matches: SoundMatch[] | undefined): SoundRecording[]
export function heardRecording(matches: SoundMatch[] | undefined): string | undefined
export function heardReleases(matches: SoundMatch[] | undefined): string[]
