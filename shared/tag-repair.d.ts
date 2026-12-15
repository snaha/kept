export declare const REPAIR_SOURCE_ID: 'kept-rules'
export declare const REPAIR_LABEL: 'Kept rules'
export type RepairRule = 'website' | 'track-number' | 'artist-prefix' | 'split-title' | 'case-from-file'
export declare const REPAIR_CONFIDENCE: Readonly<Record<RepairRule, number>>
export declare const PATTERN_SHARE: number
export declare const PATTERN_FILES: number
export declare function isJunk(value: unknown): boolean
export declare function dashAmbiguous(stem: string, stems: string[]): boolean
export interface RepairInput { title?: string; artist?: string; track?: string | number; file?: string; siblings?: string[] }
export interface RepairCandidate { field: 'title' | 'artist'; value: string; rule: RepairRule; confidence: number }
export declare function repairCandidates(input: RepairInput): RepairCandidate[]
