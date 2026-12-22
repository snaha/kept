export type Plugin = {
  id: string
  name: string
  repo?: string
  sha?: string
  enabled: boolean
  verified: boolean
  failed?: boolean
  extras?: boolean
  previousSha?: string
  error?: string
}
export type Installation = { plugins: Plugin[]; restart: boolean; clearCache?: boolean }
export type Review = {
  id: string
  name: string
  repo: string
  sha: string
  mode: 'Install' | 'Link' | 'Update' | 'Current'
  token: string
}
export type Change = 'enable' | 'disable' | 'remove' | 'restore' | 'apply'
export interface PluginManager {
  (action: 'list' | Change, id?: string): Promise<Installation>
  (action: 'review' | 'update', value: string): Promise<Review>
  (action: 'code', token: string): Promise<void>
}
