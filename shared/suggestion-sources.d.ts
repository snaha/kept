import type { SoundMatch } from './sound-match'
import type { TrackReviewField } from './catalog-bridge'

export type SuggestionSourceId = string
export type SuggestionCandidate = { field: TrackReviewField; value: string; confidence: number; basis?: string }
export type SuggestionEntry = {
  sourceId: SuggestionSourceId
  query: string
  candidates: SuggestionCandidate[]
  fetchedAt: number
}
export type SuggestionSource = {
  id: SuggestionSourceId
  label: string
  ttlMs: number
  online: boolean
  sound?: boolean
}
export type RecordingMatch = { score: number; title: string; artist: string; length: number }
export type TagsmithChange = { field: string; from: string; to: string; source: string }

export const TAGSMITH_SOURCE_ID: string
export const SUGGESTION_SOURCES: readonly SuggestionSource[]
export const MUSICBRAINZ_TTL_DAYS: number
export const TAGSMITH_TTL_DAYS: number
export const ACOUSTID_TTL_DAYS: number
export const SOUND_CONFIDENCE_CEILING: number
export const SOUND_MIN_AGREEMENT: number
export const MB_MIN_SCORE: number
export const MB_MAX_RECORDINGS: number
export const MB_CONFIDENCE_CEILING: number
export const MB_DURATION_EXACT_MS: number
export const MB_DURATION_FAR_MS: number
export const MB_FAR_FACTOR: number
export const MB_UNKNOWN_LENGTH_FACTOR: number
export const TAGSMITH_RULE_CONFIDENCE: Readonly<Record<string, number>>
export const TAGSMITH_OVERRIDE_FACTOR: number
export const TAGSMITH_AMBIGUOUS_FACTOR: number
export const TAGSMITH_BASIS: string
export function suggestionQuery(fields: Partial<Record<TrackReviewField, string>> | undefined): string
export function sourceById(id: string): SuggestionSource | undefined
export function durationFactor(trackSeconds: number | undefined, recordingMs: number | undefined): number
export function musicbrainzCandidates(
  matches: RecordingMatch[] | undefined,
  options?: { duration?: number },
): SuggestionCandidate[]
export function tagsmithCandidates(changes: TagsmithChange[] | undefined): SuggestionCandidate[]
export function isStale(entry: Pick<SuggestionEntry, 'sourceId' | 'fetchedAt'>, now: number): boolean
export function planSuggestions(request: {
  entries: SuggestionEntry[]
  fields: Partial<Record<TrackReviewField, string>>
  now: number
  online: boolean
  sound?: boolean
}): { served: (SuggestionCandidate & { sourceId: string; label: string })[]; due: SuggestionSourceId[]; query: string }
export function soundCandidates(
  matches: SoundMatch[] | undefined,
  track?: { duration?: number },
): { field: 'title' | 'artist'; value: string; confidence: number }[]
