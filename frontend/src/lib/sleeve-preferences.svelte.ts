import { SvelteMap } from 'svelte/reactivity'
import { session } from './api.svelte'
import { tileIdOf } from './library.svelte'
import { cancelPreferenceRetry, readJsonPreference, readPreference, writePreference } from './preferences'
import { providers } from './providers.svelte'
import { nextSleeve, sleeveChoice, sleeveStyles } from './sleeve-choice'

const REMIX = 'music.remixes.v1:'
const PRINT = 'music.sleeve.v1:'
const MONOCHROME = 360
type Editions = { current: number, latest: number, hue?: number, tintedFrom?: number }
type Index = Map<string, Editions>
const unsaved = new Map<string, Index>()
const initial = new Map<string, Index>()
const updates = new SvelteMap<string, Index>()
const versions = new SvelteMap<string, string>()

function owner(id: string) {
  const provider = providers.find(item => id.startsWith(item.source + ':'))
  if (provider) return provider.state.account ? [provider.source, provider.state.account] : undefined
  if (!id.startsWith('local:') || !session.username) return
  return [window.desktop ? 'desktop' : session.base, session.username]
}

export function canSaveCover(id: string) {
  return !!owner(id)
}

function readIndex(key: string, edits = unsaved.get(key)) {
  const index: Index = new Map()
  const saved = readJsonPreference<Record<string, Editions>>(key, {})
  for (const [name, entry] of Object.entries(saved ?? {})) {
    if (!entry || !Number.isSafeInteger(entry.latest) || !Number.isSafeInteger(entry.current)
      || entry.current < 0 || entry.current > entry.latest) continue
    const { current, latest, hue, tintedFrom } = entry
    index.set(name, {
      current, latest,
      hue: hue !== undefined && Number.isFinite(hue) && hue >= 0 && hue <= MONOCHROME ? hue : undefined,
      ...(Number.isSafeInteger(tintedFrom) ? { tintedFrom } : {}),
    })
  }
  if (edits) for (const [id, entry] of edits) index.set(id, entry)
  return index
}

// Retry only our edits against the latest stored index. Another tab may
// have saved unrelated covers while the storage error was visible.
function saveIndex(key: string, edits: Index, index = readIndex(key, edits)) {
  updates.set(key, index)
  initial.delete(key)
  const saved = writePreference(key, JSON.stringify(Object.fromEntries(index)), () => saveIndex(key, edits))
  if (saved) unsaved.delete(key)
  else unsaved.set(key, edits)
}

// A sparse index avoids reading localStorage for every original on scroll.
export function coverEditions(albumId: string) {
  const id = tileIdOf(albumId) ?? albumId
  const account = owner(id)
  if (!account) return
  const key = REMIX + JSON.stringify(account)
  let index = updates.get(key) ?? initial.get(key)
  if (!index) {
    index = readIndex(key)
    initial.set(key, index)
  }
  return index.get(id)
}

export function hasRemix(albumId: string) {
  return !!coverEditions(albumId)?.current
}

export function selectEdition(albumId: string, selection: number | 'new', hue?: number) {
  const id = tileIdOf(albumId) ?? albumId
  const account = owner(id)
  if (!account) return
  const key = REMIX + JSON.stringify(account)
  const index = readIndex(key)
  const previous = index.get(id) ?? { current: 0, latest: 0 }
  const latest = previous.latest + (selection === 'new' ? 1 : 0)
  const current = selection === 'new' ? latest : selection
  if (!Number.isSafeInteger(current) || current < 0 || current > latest) return
  const edition = { ...previous, current, latest }
  if (selection === 'new' && previous.hue === undefined && hue !== undefined && hue >= 0 && hue <= MONOCHROME) {
    edition.hue = hue
    if (current > 1) edition.tintedFrom = current
  }
  const edits = unsaved.get(key) ?? new Map<string, Editions>()
  edits.set(id, edition)
  index.set(id, edition)
  saveIndex(key, edits, index)
}

function savedChoice(key: string) {
  return versions.get(key) ?? readPreference(key)
}

export function printChoice(id: string, edition?: Editions) {
  if (!edition?.current) {
    const account = owner(id)
    return sleeveChoice(id, account ? savedChoice(PRINT + JSON.stringify([...account, id])) : '')
  }
  const start = sleeveStyles.indexOf(sleeveChoice(id, '').style)
  const style = sleeveStyles[(start + edition.current - 1) % sleeveStyles.length]
  const hue = edition.current >= (edition.tintedFrom ?? 1) ? edition.hue : undefined
  return { version: edition.current, style, hue }
}

export function regenerateCover(albumId: string) {
  const id = tileIdOf(albumId) ?? albumId
  const account = owner(id)
  if (!account) return
  const key = PRINT + JSON.stringify([...account, id])
  const next = nextSleeve(id, savedChoice(key))
  versions.set(key, next)
  writePreference(key, next)
}

export function syncChoices(event: StorageEvent) {
  const key = event.key
  if (key?.startsWith(PRINT)) {
    // A newer selection now owns this print, including any pending retry.
    cancelPreferenceRetry(key)
    versions.set(key, readPreference(key))
  }
  if (key?.startsWith(REMIX) && (initial.has(key) || updates.has(key))) updates.set(key, readIndex(key))
}

export function disposeChoices() {
  unsaved.clear()
  versions.clear()
  initial.clear()
  updates.clear()
}
