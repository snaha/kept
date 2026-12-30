export const releases: string
export const feed: string
export const marker: string
export const targets: string[]
export function stable(version: unknown): version is string
export function matchesPackage(version: string, target: string, file: string): boolean
export function releaseUrl(version: string, target: string, file?: string): string
