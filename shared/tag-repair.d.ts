export declare const REPAIR_SOURCE_ID: 'kept-rules'
export declare const REPAIR_LABEL: 'Kept rules'
export type RepairRule =
  'website' | 'quality-tag' | 'track-number' | 'artist-prefix' | 'split-title' | 'split-title:act' | 'case-from-file'
export declare const REPAIR_CONFIDENCE: Readonly<Record<RepairRule, number>>
export declare const PATTERN_SHARE: number
export declare const PATTERN_FILES: number
export declare function isJunk(value: unknown): boolean
export declare function dashAmbiguous(stem: string, stems: string[]): boolean
// acts: the folder's other files' artists; stems: its other file names, numbers and extensions off.
export interface RepairInput {
  title?: string
  artist?: string
  albumartist?: string
  track?: string | number
  file?: string
  siblings?: string[]
  acts?: string[]
  stems?: string[]
}
export interface RepairCandidate {
  field: 'title' | 'artist'
  value: string
  rule: RepairRule
  confidence: number
  bulk?: false
}
export declare function repairCandidates(input: RepairInput): RepairCandidate[]
