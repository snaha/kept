// One source's value for a field. confidence is 0 to 1. basis names what the source read: sources
// that share one are a single witness.
// bulk: false keeps the candidate out of album-wide accept, however sure it is.
export type FieldCandidate = {
  value: string
  sourceId: string
  label: string
  confidence: number
  basis?: string
  bulk?: boolean
  blank?: boolean
  checked?: boolean
}
export type FieldOptionSource = { id: string; label: string; confidence: number; basis?: string }
// One distinct value, with every source that gives it. witnesses counts independent sources.
export type FieldOption = {
  value: string
  sources: FieldOptionSource[]
  witnesses: number
  confidence: number
  current: boolean
}
// 'agree': several witnesses, one value. 'single': one witness. 'disagree': more than one value.
export type FieldAgreement = 'agree' | 'single' | 'disagree' | 'none'
// suggested: the best option, when it is not what is shown and it is sure enough.
// confident: suggested, and its witnesses that may decide an album are sure enough together (SUGGEST_FROM).
export type FieldComparison = {
  options: FieldOption[]
  agreement: FieldAgreement
  suggested?: string
  confident: boolean
}

export const SUGGEST_FROM: number
export const SUGGEST_OVER_JUNK: number
export function candidateText(value: unknown): string
export function compareField(candidates: FieldCandidate[], current?: string | number): FieldComparison
