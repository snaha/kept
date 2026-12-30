import type { Collection, Track } from './music'
import { resolveTrackPlayback } from './playback-ref'

export const LOOKBACK = 15
export const STEP = 10
const MINUTE = 60
export const clock = (at: number) => Math.floor(at / MINUTE) + ':' + String(Math.floor(at % MINUTE)).padStart(2, '0')
export type Moment = { id: string; title: string; end: number }
export type Hit = Omit<Moment, 'end'> & {
  coverArt?: string
  occurrence?: string
  artist: string
  album: string
  albumId: string
  duration: number
  at: number
}
export type MatchRange = [number, number]
export const SOUND_SORTS = ['Best match', 'Most consistent', 'Best passage'] as const
export type SoundSort = (typeof SOUND_SORTS)[number]
export const MATCH_COLOR = '#67e5bc'
export const PERCENT = 100
export function coverage(ranges: MatchRange[], duration: number) {
  const seconds = ranges.reduce((sum, [from, to]) => sum + to - from, 0)
  return { seconds, percent: duration > 0 ? Math.round((seconds / duration) * PERCENT) : 0 }
}
export type SoundMatches = {
  consistentSongs?: Hit[]
  peakSongs?: Hit[]
  sustainedSections?: Hit[]
  consistentSections?: Hit[]
  songs: Hit[]
  sections: Hit[]
  durations?: Record<string, number>
  ranges: Record<string, MatchRange[]>
  albumMatches: Record<string, number>
}

const MIN_ALBUM_MATCHES = 4
export function matchedTracks(album: Collection, totals: Record<string, number>) {
  const ids = new Set([album.id, ...(album.aliases ?? [])])
  return Math.min(
    album.count,
    Array.from(ids).reduce((sum, id) => sum + (totals[id] ?? 0), 0),
  )
}
export function soundGrid(songs: Track[], totals: Record<string, number>) {
  const emitted = new Set<string>()
  const items: (Collection | Track)[] = []
  for (const song of songs) {
    const album = song.albumInfo
    if (album && album.count > 0 && !album.incomplete) {
      const count = matchedTracks(album, totals)
      if (count >= MIN_ALBUM_MATCHES && count > album.count / 2) {
        if (emitted.has(album.id)) continue
        emitted.add(album.id)
        items.push(album)
      }
    }
    items.push(song)
  }
  return items
}
export type Timeline = {
  duration: number
  wave: number[]
  points: number[]
  traits: number[][]
  apple: boolean
  bpm: number
}
export type Instruments = Record<string, boolean>
const STARTER_SONGS = 10
export type SoundIndexProgress = {
  starter?: boolean
  progress?: { completed: number; seconds: number; duration: number; etaSeconds?: number }
  state: 'waiting' | 'paused' | 'playback' | 'indexing' | 'ready' | 'retry' | 'partial' | 'failed'
  indexed: number
  total: number
}
export const soundMinimum = (total: number) => Math.min(total, STARTER_SONGS)
export function waitingForSound(index: SoundIndexProgress) {
  if (['ready', 'partial', 'failed'].includes(index.state)) return false
  // A paused worker cannot reach the starter threshold. Keep published results usable.
  if (index.state !== 'indexing' || index.starter === false) return !index.indexed
  return !index.total || index.indexed < soundMinimum(index.total)
}
export function soundEta(seconds?: number) {
  if (seconds === 0) return ''
  if (!seconds) return 'Estimating time…'
  if (seconds < MINUTE) return 'Under a minute left'
  const minutes = Math.ceil(seconds / MINUTE)
  const hours = Math.floor(minutes / MINUTE)
  const rest = minutes % MINUTE
  return 'About ' + [hours && hours + ' hr', rest && rest + ' min'].filter(Boolean).join(' ') + ' left'
}
export type MomentBridge = {
  native?: boolean
  progress?: () => Promise<SoundIndexProgress>
  mac?: () => import('./pi-link').PairState | undefined
  savedPrompts?: string[]
  assisted?: boolean
  status(): Promise<boolean>
  timeline(id: string): Promise<Timeline>
  search(text: string, id?: string, end?: number, weights?: number[], albumIds?: string[]): Promise<SoundMatches>
  analyze?(id: string, end: number): Promise<Instruments>
}
export function localSong(track?: Track) {
  if (track?.source !== 'local') return
  const ref = resolveTrackPlayback(track)
  if (ref?.kind === 'native-asset') return ref.assetId
  if (track.catalogRef?.kind === 'asset' && !ref && track.available) return track.catalogRef.id
  if (ref?.kind === 'navidrome-stream') return ref.songId
}
export function moment(track: Track | undefined, time: number): Moment | undefined {
  const id = localSong(track)
  if (!id || !track || !Number.isFinite(time) || time <= 0) return
  return { id, title: track.title, end: time }
}
export const rangeOf = (end: number) => clock(Math.max(0, end - LOOKBACK)) + ' – ' + clock(end)
