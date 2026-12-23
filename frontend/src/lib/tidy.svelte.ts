// "Tidy up library": the run as the main process tells it, and which songs Manage library opens on. Shared, because the
// run goes on while the user listens and browses.
import type { SongCounts, SongQuery } from '../../../shared/song-rows'

export type TidyState = 'idle' | 'running' | 'stopped' | 'finished' | 'failed'
export type TidyStatus = {
  state: TidyState
  total: number
  checked: number
  edited: number
  undoable?: boolean
  selection?: boolean
  batch?: string
  grouping?: { songs: number; albums: number; batch: string }
}
export type TidyAlbum = {
  albumId: string
  name: string
  artist?: string
  fromFolder?: boolean
  items: {
    id: string
    assetId: string
    field: 'title' | 'artist'
    dismissed?: boolean
    filename: string
    before: string
    value: string
    reason: string
    tier: 'supported' | 'review'
  }[]
}
export type TitlePage = {
  pending?: number
  albums: TidyAlbum[]
  songs?: number
  missingTitles: number
  missingArtists: number
  more: boolean
  checked: number
  skipped: number
}
export type TitleReview = {
  (request: { action: 'scan' | 'continue'; token: string; readyOnly?: boolean }): Promise<TitlePage>
  (request: { action: 'commit'; token: string; ids: string[] }): Promise<{ batch: string; filled: number }>
  (request: { action: 'dismiss' | 'restore'; token: string; id: string }): Promise<void>
  (request: { action: 'close'; token: string }): Promise<void>
}
type HealthAction = 'automatic' | 'manual' | 'clear-recent' | 'pause' | 'resume' | 'retry' | 'dismiss'
export type LibraryCheck = {
  phase: 'idle' | 'checking' | 'paused' | 'done' | 'failed'
  checked: number
  ready: number
  automatic?: boolean
  recent?: { batch: string; filled: number }
  acknowledged?: string
  health?: {
    songs: number
    complete: number
    recommended: number
    review: number
    missing: number
    skipped: number
    at: number
    key: string
  }
}
export const check = $state<{ status?: LibraryCheck; openHistory?: boolean; openReview?: boolean; error?: string }>({})
export async function controlCheck(action: HealthAction) {
  check.error = undefined
  try {
    await window.musicTidy?.health?.(action)
  } catch {
    check.error = 'Could not update the library check. Try again.'
  }
}
export type TidyBridge = {
  updatedAlbums?: () => Promise<string[]>
  health?: (action?: HealthAction) => Promise<LibraryCheck>
  onHealth?: (listener: (value: LibraryCheck) => void) => () => void
  titles?: TitleReview
  status(): Promise<TidyStatus>
  start(request?: { listId: string; ranges: [number, number][] }): Promise<TidyStatus>
  stop(): Promise<TidyStatus>
  resume(): Promise<TidyStatus>
  close(): Promise<TidyStatus>
  closeGrouping(): Promise<TidyStatus>
  onChange(callback: (status: TidyStatus) => void): () => void
}
const IDLE: TidyStatus = { state: 'idle', total: 0, checked: 0, edited: 0 }
const FAILED = 'That did not work. Try again.'
const COUNTS_DELAY_MS = 1000

export const tidy = $state<{ status: TidyStatus; counts?: SongCounts; error: string; query?: Partial<SongQuery> }>({
  status: IDLE,
  error: '',
})
// Every answer carries the whole state, and a pushed change is newer than an answer that was on its way.
let pushed = 0
// Button requests can overlap. A progress tick supersedes a status snapshot, but
// only a different action, phase or batch supersedes an action error.
let action = 0

export async function ask(call: (bridge: TidyBridge) => Promise<TidyStatus>) {
  const bridge = window.musicTidy
  if (!bridge) return
  const mine = ++action
  const before = pushed
  tidy.error = ''
  try {
    const status = await call(bridge)
    if (mine === action && pushed === before) tidy.status = status
  } catch (reason) {
    if (mine !== action) return
    tidy.error = reason instanceof Error && reason.message ? reason.message : FAILED
  }
}

// Follows the run. Returns how to stop following.
export function watchTidy() {
  const bridge = window.musicTidy,
    catalog = window.musicCatalog
  if (!bridge) return () => {}
  let timer: ReturnType<typeof setTimeout> | undefined,
    stopped = false
  let countRequest = 0
  // What is still missing, while the card shows it.
  const count = async () => {
    const request = ++countRequest
    timer = undefined
    if (stopped || tidy.status.state === 'idle' || !catalog?.songCounts) return
    try {
      const { counts } = await catalog.songCounts({ query: {} })
      if (!stopped && request === countRequest) tidy.counts = counts
    } catch {
      /* the last numbers stay */
    }
  }
  const unwatch = bridge.onChange((status) => {
    const moved = status.state !== tidy.status.state
    if (moved || status.batch !== tidy.status.batch || status.grouping?.batch !== tidy.status.grouping?.batch) {
      action++
      tidy.error = ''
    }
    pushed++
    tidy.status = status
    if (moved) {
      clearTimeout(timer)
      void count()
    } else timer ??= setTimeout(() => void count(), COUNTS_DELAY_MS)
  })
  void ask((current) => current.status()).then(count)
  return () => {
    stopped = true
    action++
    clearTimeout(timer)
    unwatch()
  }
}
export async function undoBatch(batch: string) {
  const catalog = window.musicCatalog
  if (!catalog) return false
  const mine = ++action
  tidy.error = ''
  try {
    for (let before: number | undefined, remaining = true; remaining;)
      ({ before, remaining } = await catalog.undoSongEdit({ batch, before }))
    return mine === action
  } catch {
    if (mine === action) tidy.error = 'Not everything could be undone.'
    return false
  }
}

export function canStartTidy() {
  return tidy.status.state === 'idle' || tidy.status.state === 'finished'
}
