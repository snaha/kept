export declare const TEMPLATE_CONFIDENCE: number
export type FileTemplate = { numbered: boolean; kind: 'title' } | { numbered: boolean; kind: 'act-title'; act: string }
export declare function folderTemplate(files: string[]): FileTemplate | undefined
export interface TemplateCandidate { field: 'title' | 'artist'; value: string; rule: string; confidence: number; bulk: false }
export declare function templateCandidates(info: { title: unknown; artist: unknown; track?: string; file: string; others?: string[] }): TemplateCandidate[]
