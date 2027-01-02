import { randomId } from './random-id'
import { HISTORY_SCHEMA_VERSION, isListeningContext, restoreListeningContext } from '../../../shared/contracts'
import { readJsonPreference, writePreference } from './preferences'
import { coverUrl, session } from './api.svelte'
import type { Collection, Track } from './music'
import { primePlayback } from './catalog-source.svelte'
import { resolveTrackPlayback } from './playback-ref'

import type { PlaybackOrigin, ListeningContext, HistoryEntry } from '../../../shared/contracts'
export type { PlaybackOrigin, ListeningContext, HistoryEntry } from '../../../shared/contracts'
export type ListeningStats = Record<string, { plays: number; lastPlayed: number }>
const browserStats = $state({ values: {} as ListeningStats })
export const listeningHistory = $state({
  persistedRevision: 0,
  skipped: false,
  entries: [] as HistoryEntry[],
  total: 0,
  hasMore: false,
  loading: false,
  query: '',
  error: '',
})
let account = ''
let browserPriming: { api: typeof session.api; pending: Promise<boolean> } | undefined
let persistenceTimer: ReturnType<typeof setTimeout> | undefined
let operations: Promise<unknown> = Promise.resolve()
let queryRevision = 0
const PAGE_SIZE = 50
let requestedWindow = PAGE_SIZE
let filteredDirty = false
// One durable snapshot per account. Only an acknowledged new play increments
// it. Retries keep the same pending write, even after a lost acknowledgement.
const durable = $state<{ stats?: ListeningStats }>({})
const pendingClears = new Set<string>()
const queuedContexts = new Map<string, Set<string>>()
const unsaved = new Map<string, ReturnType<typeof snapshot>[]>()
const scope = () => (window.desktop ? `desktop:${session.username}` : key())
const key = () => `music.history.v1:${window.desktop ? 'desktop' : session.base}:${session.username}`

// Keep signed local artwork URLs out of persisted history. Recreate them on use.
function storedContext(context: ListeningContext): ListeningContext {
  // History crosses the desktop bridge. Copy the nested fields once here
  // instead of asking Svelte to structuredClone every scalar in the queue.
  const origins = new Map<PlaybackOrigin, PlaybackOrigin>()
  function storedOrigin(origin?: PlaybackOrigin) {
    if (!origin) return
    const saved = origins.get(origin)
    if (saved) return saved
    const { id, rawId, source, kind, title, cover } = origin
    const copy = { id, rawId, source, kind, title, cover: source === 'local' ? '' : cover }
    origins.set(origin, copy)
    return copy
  }
  return {
    ...context,
    origin: storedOrigin(context.origin),
    permutation: context.permutation.slice(),
    queue: context.queue.map(({ albumInfo: _albumInfo, ...track }) => ({
      ...track,
      playbackOrigin: storedOrigin(track.playbackOrigin),
      cover: track.source === 'local' ? '' : track.cover,
      ...(track.catalogRef && { catalogRef: { ...track.catalogRef } }),
      ...(track.coverVariants && { coverVariants: track.coverVariants.slice() }),
      ...(track.origins && { origins: track.origins.map((origin) => ({ ...origin })) }),
    })),
  }
}
export function historyTrack(track: Track): Track {
  if (track.source !== 'local') return track
  // A track of the library's catalog was stored with the cover ID the music server knows; its other IDs are not the server's.
  // An album without a cover ID should keep its sleeve on replay, even if the server
  // would return its stock placeholder when asked for artwork by album ID.
  const standalone = !track.albumId && (track.catalogRef?.kind ?? 'navidrome') === 'navidrome'
  const id = track.coverId || (standalone ? track.rawId : undefined)
  const available = track.catalogRef?.kind === 'asset' ? resolveTrackPlayback(track) !== undefined : track.available
  return { ...track, available, cover: id ? coverUrl(id, 512) : track.cover }
}
export function loadHistory() {
  const next = key()
  if (next === account) return
  clearTimeout(persistenceTimer)
  if (account && !window.musicHistory) void persist()
  browserStats.values = {}
  listeningHistory.skipped = false
  durable.stats = undefined
  filteredDirty = false
  account = next
  listeningHistory.entries = []
  listeningHistory.query = ''
  listeningHistory.total = 0
  listeningHistory.hasMore = false
  listeningHistory.error = ''
  queryRevision++
  requestedWindow = PAGE_SIZE
  try {
    const data = readJsonPreference<{ contexts?: unknown; entries?: unknown; stats?: unknown } | null>(account, null)
    if (!data || !Array.isArray(data.contexts) || !Array.isArray(data.entries)) throw new Error('No legacy history')
    const contexts = new Map<string, ListeningContext>()
    for (const saved of data.contexts) {
      const context = restoreListeningContext(saved)
      if (context) contexts.set(context.id, context)
    }
    listeningHistory.entries = data.entries
      .flatMap((e: HistoryEntry & { contextId: string }) => {
        const context = contexts.get(e.contextId)
        return context &&
          Number.isInteger(e.index) &&
          context.queue[e.index] &&
          typeof e.id === 'string' &&
          Number.isSafeInteger(e.playedAt) &&
          e.playedAt > 0 &&
          e.playedAt <= 8640000000000000
          ? [
              {
                id: e.id,
                context,
                index: e.index,
                cursor: Number.isInteger(e.cursor) ? e.cursor : 0,
                playedAt: e.playedAt,
              },
            ]
          : []
      })
      .slice(0, 100)
    if (data.stats && typeof data.stats === 'object')
      browserStats.values = Object.fromEntries(
        Object.entries(data.stats).filter(([, value]) => {
          const stat = value as ListeningStats[string]
          return stat && Number.isInteger(stat.plays) && stat.plays >= 0 && Number.isFinite(stat.lastPlayed)
        }),
      ) as ListeningStats
    else for (const entry of listeningHistory.entries) countEntry(entry, browserStats.values)
  } catch {
    /* Missing or corrupt history must never block playback. */
  }
  listeningHistory.total = listeningHistory.entries.length
  if (window.musicHistory) {
    const batch = snapshot()
    const bridge = window.musicHistory
    const importKey = account
    unsaved.set(batch.scope, [...(unsaved.get(batch.scope) || []), batch])
    enqueue(() => writePending(bridge, [batch], importKey))
    void searchHistory('')
  } else if (session.api && listeningHistory.entries.length) {
    const contexts = new Map(listeningHistory.entries.map(({ context }) => [context.id, context]))
    const pending = primePlayback([...contexts.values()].flatMap((context) => context.queue))
    browserPriming = { api: session.api, pending }
    void pending.finally(() => {
      if (browserPriming?.pending === pending) browserPriming = undefined
    })
  }
}

export function prepareBrowserHistoryPlayback(queue: Track[]) {
  if (browserPriming && browserPriming.api === session.api) return browserPriming.pending
  return primePlayback(queue)
}
function snapshot(entries = listeningHistory.entries, changedContext?: ListeningContext, onlyNew = false) {
  const contexts = new Map(entries.map((e) => [e.context.id, e.context]))
  if (onlyNew) for (const id of contexts.keys()) if (queuedContexts.get(scope())?.has(id)) contexts.delete(id)
  if (changedContext) contexts.set(changedContext.id, changedContext)
  return {
    version: HISTORY_SCHEMA_VERSION,
    scope: scope(),
    contexts: Array.from(contexts.values(), storedContext),
    entries: entries.map(({ context, ...e }) => ({ ...e, contextId: context.id })),
  }
}
function enqueue<T>(task: () => Promise<T>, reportFailure = true) {
  const activeAccount = account
  const result = operations.then(task)
  operations = result.catch(() => {})
  if (reportFailure)
    void result.catch(() => {
      if (activeAccount === account)
        listeningHistory.error =
          'History could not be saved or loaded. Your current session is still available. Try again.'
    })
  return result
}
type PendingWrite = ReturnType<typeof snapshot>
// Keep just the live reference while queued. Copy the full context only if
// the store lost it or rejected an earlier write that introduced it.
const newPlays = new WeakMap<PendingWrite, HistoryEntry>()
type HistoryBridge = NonNullable<Window['musicHistory']>

function forgetWrites(key: string, completed: PendingWrite[]) {
  const done = new Set(completed)
  unsaved.set(
    key,
    (unsaved.get(key) ?? []).filter((item) => !done.has(item)),
  )
}

// Only the worker's deterministic validation failures are permanent. Electron
// adds an invocation prefix to errors crossing the preload boundary.
function invalidWrite(error: unknown) {
  return (
    error instanceof Error &&
    /(?:^|Error: )Invalid (history batch|listening event|playback context)$/.test(error.message)
  )
}

async function writePending(bridge: HistoryBridge, pending: PendingWrite[], importKey?: string): Promise<void> {
  const batch = pending[0]
  if (!batch) return
  const contexts = new Map(pending.flatMap((item) => item.contexts).map((context) => [context.id, context]))
  const entries = new Map(pending.flatMap((item) => item.entries).map((entry) => [entry.id, entry]))
  const rows = [...entries.values()]
  try {
    const receipt = await bridge.write({
      version: HISTORY_SCHEMA_VERSION,
      scope: batch.scope,
      contexts: [...contexts.values()],
      entries: importKey ? rows.reverse() : rows,
      importKey,
    })
    if (receipt?.refreshStats && batch.scope === scope()) durable.stats = undefined
  } catch (error) {
    if (!invalidWrite(error)) throw error
    // A rejected transaction wrote nothing. Isolate the bad play without
    // discarding coalesced neighbours or retrying an invalid batch forever.
    if (pending.length > 1) {
      for (const item of pending) await writePending(bridge, [item])
      return
    }
    const known = queuedContexts.get(batch.scope)
    for (const id of contexts.keys()) known?.delete(id)
    for (const row of rows) known?.delete(row.contextId)
    const play = newPlays.get(batch)
    if (play && !contexts.size && batch.scope === scope() && !pendingClears.has(batch.scope)) {
      // Retry once with the actual queue. Subsequent failures are definitive.
      batch.contexts = snapshot([play]).contexts
      return writePending(bridge, pending)
    }
    forgetWrites(batch.scope, pending)
    if (batch.scope === scope() && !pendingClears.has(batch.scope)) {
      listeningHistory.skipped = true
      const before = listeningHistory.entries.length
      listeningHistory.entries = listeningHistory.entries.filter((entry) => !entries.has(entry.id))
      listeningHistory.total -= before - listeningHistory.entries.length
    }
    return
  }
  forgetWrites(batch.scope, pending)
  if (batch.scope === scope()) {
    if (durable.stats) {
      for (const item of pending) {
        const play = newPlays.get(item)
        if (play) countEntry(play, durable.stats)
      }
    }
    listeningHistory.persistedRevision++
  }
}

function persist(entries = listeningHistory.entries, changedContext?: ListeningContext, onlyNew = false) {
  const batch = snapshot(entries, changedContext, onlyNew)
  if (window.musicHistory) {
    const bridge = window.musicHistory
    if (onlyNew && entries[0]) newPlays.set(batch, entries[0])
    const known = queuedContexts.get(batch.scope) || new Set<string>()
    for (const context of batch.contexts) known.add(context.id)
    queuedContexts.set(batch.scope, known)
    unsaved.set(batch.scope, [...(unsaved.get(batch.scope) || []), batch])
    return enqueue(() => writePending(bridge, unsaved.get(batch.scope) ?? []))
  }
  if (writePreference(account, JSON.stringify({ ...batch, stats: $state.snapshot(browserStats.values) }))) {
    listeningHistory.persistedRevision++
    listeningHistory.error = ''
  } else listeningHistory.error = 'Browser storage is full. Your current session is still available.'
}
export async function searchHistory(query = listeningHistory.query, more = false, retainLoaded = false) {
  loadHistory()
  const revision = ++queryRevision
  const activeAccount = account
  const sameQuery = query === listeningHistory.query
  // A filtered play may have shifted every older page. Reconcile that window
  // on demand using SQLite's search semantics rather than guessing in the UI.
  const offset = more && sameQuery && !filteredDirty ? listeningHistory.entries.length : 0
  if (!sameQuery || (!more && !retainLoaded)) requestedWindow = PAGE_SIZE
  else requestedWindow = Math.max(requestedWindow, listeningHistory.entries.length) + (more ? PAGE_SIZE : 0)
  const target = requestedWindow
  listeningHistory.query = query
  const bridge = window.musicHistory
  const activeScope = scope()
  if (!bridge) return
  listeningHistory.loading = true
  try {
    const result = (await enqueue(async () => {
      if (revision !== queryRevision || activeAccount !== account) return
      if (pendingClears.has(activeScope) || unsaved.get(activeScope)?.length)
        throw new Error('Unsaved listening events')
      const entries: HistoryEntry[] = []
      let total = 0,
        hasMore = false
      do {
        const page = await bridge.list({
          scope: activeScope,
          query,
          offset: offset + entries.length,
          limit: Math.min(PAGE_SIZE, target - offset - entries.length),
        })
        if (revision !== queryRevision || activeAccount !== account) return
        if (
          !Array.isArray(page.entries) ||
          !page.entries.every(
            (entry) =>
              isListeningContext(entry.context) && Number.isInteger(entry.index) && !!entry.context.queue[entry.index],
          ) ||
          !Number.isInteger(page.total) ||
          page.total < 0
        )
          throw new Error('Invalid history response')
        entries.push(...page.entries)
        total = page.total
        hasMore = page.hasMore
        if (!page.entries.length) break
      } while (hasMore && offset + entries.length < target)
      return { entries, total, hasMore }
    })) as { entries: HistoryEntry[]; total: number; hasMore: boolean } | undefined
    if (!result || revision !== queryRevision || activeAccount !== account) return
    // Refresh the saved tracks' streams before publishing the history window.
    const primed = await primePlayback(
      result.entries.flatMap((entry) => entry.context.queue),
      () => revision === queryRevision && activeAccount === account,
    )
    if (revision !== queryRevision || activeAccount !== account) return
    if (!primed) {
      listeningHistory.error = 'History could not be loaded. Try again.'
      return
    }
    const contexts = new Map(listeningHistory.entries.map((entry) => [entry.context.id, entry.context]))
    const refreshed = new Set<string>()
    const entries = result.entries.map((entry) => {
      const context = contexts.get(entry.context.id) ?? entry.context
      // An upgrade can resolve old server IDs after the first page was loaded.
      // Keep the live context and any appended occurrences owned by the queue.
      if (window.desktop?.rustEngine && context !== entry.context && !refreshed.has(context.id)) {
        refreshed.add(context.id)
        entry.context.queue.forEach((track, index) => {
          const saved = context.queue[index]
          if (saved?.source !== 'local' || saved.id !== track.id || track.catalogRef?.kind !== 'asset') return
          saved.rawId = track.rawId
          saved.catalogRef = track.catalogRef
          saved.available = track.available
        })
      }
      return { ...entry, context }
    })
    const existingIds = new Set(listeningHistory.entries.map((entry) => entry.id))
    filteredDirty = false
    listeningHistory.entries = offset
      ? [...listeningHistory.entries, ...entries.filter((entry) => !existingIds.has(entry.id))]
      : entries
    listeningHistory.total = result.total
    listeningHistory.hasMore = result.hasMore
    listeningHistory.error = ''
  } catch {
    /* enqueue reports a recoverable error; keep the visible list. */
  } finally {
    if (revision === queryRevision) listeningHistory.loading = false
  }
}
export function recordHistory(context: ListeningContext, index: number, cursor: number, id = randomId()) {
  loadHistory()
  if (listeningHistory.entries.some((entry) => entry.id === id)) return
  const entry = { id, context, index, cursor, playedAt: Date.now() }
  // Only unfiltered history can optimistically include a new listening event.
  if (!window.musicHistory || !listeningHistory.query.trim()) {
    listeningHistory.entries.unshift(entry)
    listeningHistory.total++
  }
  if (window.musicHistory) {
    void persist([entry], undefined, true)
    if (listeningHistory.query.trim()) filteredDirty = true
    // Preserve an explicitly requested read if this play overtook it. With
    // no read in flight the play does no paging or stream resolution.
    if (listeningHistory.loading) void searchHistory(listeningHistory.query, false, true)
  } else {
    countEntry(entry, browserStats.values)
    saveHistory()
    listeningHistory.entries = listeningHistory.entries.slice(0, 100)
  }
}
export function saveHistory(context?: ListeningContext) {
  // Storage work follows the immediate playback response.
  clearTimeout(persistenceTimer)
  if (window.musicHistory) {
    void persist(context ? [] : listeningHistory.entries, context)
    return
  }
  persistenceTimer = setTimeout(() => {
    void persist()
  }, 250)
}
export function retryHistory() {
  if (pendingClears.has(scope())) clearHistory()
  else if (window.musicHistory) {
    const bridge = window.musicHistory
    const activeScope = scope()
    void enqueue(() => writePending(bridge, unsaved.get(activeScope) ?? []))
  } else void persist()
  void searchHistory(listeningHistory.query, false, true)
}
export function clearHistory() {
  loadHistory()
  clearTimeout(persistenceTimer)
  queryRevision++
  requestedWindow = PAGE_SIZE
  browserStats.values = {}
  listeningHistory.skipped = false
  listeningHistory.entries = []
  listeningHistory.total = 0
  listeningHistory.hasMore = false
  listeningHistory.loading = false
  if (window.musicHistory) {
    const bridge = window.musicHistory
    const activeScope = scope()
    const activeAccount = account
    const discarded = unsaved.get(activeScope) || []
    queuedContexts.delete(activeScope)
    pendingClears.add(activeScope)
    void enqueue(async () => {
      await bridge.clear(activeScope)
      unsaved.set(
        activeScope,
        (unsaved.get(activeScope) || []).filter((item) => !discarded.includes(item)),
      )
      pendingClears.delete(activeScope)
      if (account === activeAccount) durable.stats = {}
      if (account === activeAccount) {
        listeningHistory.error = ''
        listeningHistory.persistedRevision++
      }
    })
  } else persist()
}

function countEntry(entry: HistoryEntry, stats: ListeningStats) {
  const track = entry.context.queue[entry.index]
  for (const id of new Set(
    [track?.playbackOrigin?.id || entry.context.origin?.id, track?.albumId].filter(Boolean) as string[],
  )) {
    const old = stats[id]
    stats[id] = { plays: (old?.plays || 0) + 1, lastPlayed: Math.max(old?.lastPlayed || 0, entry.playedAt) }
  }
}
// Desktop consumers share these reactive counts. Treat the result as read-only.
export async function historyStats(): Promise<ListeningStats | undefined> {
  loadHistory()
  const activeAccount = account,
    activeScope = scope()
  // Read only after the serial persistence lane settles, including legacy import.
  await operations
  if (account !== activeAccount) return
  const bridge = window.musicHistory
  if (!bridge) return $state.snapshot(browserStats.values)
  if (pendingClears.has(activeScope) || unsaved.get(activeScope)?.length) throw new Error('Unsaved listening events')
  if (durable.stats) return durable.stats
  if (bridge.stats) {
    // Serialize the initial snapshot with writes so a play cannot be counted
    // both by SQLite and the incremental update, or missed between the two.
    return enqueue(async () => {
      if (activeAccount !== account) return
      if (!durable.stats) {
        const stats = await bridge.stats!({ scope: activeScope })
        if (activeAccount !== account) return
        durable.stats = stats
      }
      return durable.stats
    }, false)
  }
  // Older desktop bridges still expose the complete durable history through pages.
  const stats: ListeningStats = {}
  for (let offset = 0; ;) {
    const page = await bridge.list({ scope: activeScope, query: '', offset })
    if (account !== activeAccount) return
    for (const entry of page.entries) countEntry(entry, stats)
    if (!page.hasMore || !page.entries.length) break
    offset += page.entries.length
  }
  return stats
}

export function disposeHistory() {
  clearTimeout(persistenceTimer)
  queryRevision++
  if (account) void persist()
}
