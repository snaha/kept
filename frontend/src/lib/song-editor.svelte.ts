// The state behind Manage library: one query's list of songs, the selection in it, and the edits made from it. The list
// keeps its order while songs change; it is built again only when the query does. Owned by the view that opened it.
import { randomId } from './random-id'
import { addRange, hasPosition, rangesSize, togglePosition } from './song-ranges'
import type {
  EditKind,
  MissingField,
  SongChoice,
  SongCounts,
  SongEdit,
  SongEditChoice,
  SongEditProgress,
  SongField,
  SongQuery,
  SongRanges,
  SongRow,
  SongScope,
  SongSelection,
  SongSort,
} from '../../../shared/song-rows'

type Bridge = NonNullable<Window['musicCatalog']>
type Change = Pick<SongEdit, 'action' | 'values' | 'sameArtist' | 'scope' | 'token' | 'review'>
export type Drafts = Partial<Record<SongField, string | boolean>> & { sameArtist?: boolean }
type Notice = { text: string; batch?: string; failed?: boolean }
type PendingChoice = SongEditChoice & { change: Change; target: SongChoice }

export const SONG_PAGE = 100
const MAX_PAGES = 40
const REFRESH_DELAY_MS = 250
const LIST_EXPIRED = 'songs-list-expired'
const PERCENT = 100
const FAILED = 'The change could not be made.'

const songsText = (count: number) => (count === 1 ? '1 song' : `${count.toLocaleString()} songs`)

const ALL: Required<SongQuery> = { health: '', text: '', missing: [], edits: [], sort: 'path', descending: false }

export function createSongEditor(bridge: Bridge, first: Partial<SongQuery> = {}) {
  let query = $state.raw<Required<SongQuery>>({ ...ALL, ...first })
  let listId = $state(''),
    total = $state(0),
    matching = $state(0),
    counts = $state.raw<SongCounts>()
  let pages = $state.raw(new Map<number, SongRow[]>()),
    selected = $state.raw<SongRanges>([]),
    current = $state(0)
  let selection = $state.raw<SongSelection>(),
    drafts = $state.raw<Drafts>({}),
    choice = $state.raw<PendingChoice>(),
    notice = $state.raw<Notice>()
  // What the panel shows belongs to other songs than those selected, until the new selection is read.
  let stale = $state(false),
    querying = $state(false)
  const reviewing = () => query.edits.length === 1 && query.edits[0] === 'suggested'
  const isStale = () => stale || querying
  let progress = $state<{ percent: number; summary: string }>()
  let busy = $state(''),
    loading = $state(true),
    error = $state(''),
    waiting = $state.raw<() => void>()
  let anchor = 0,
    listRun = 0,
    selectionRun = 0,
    disposed = false,
    refreshTimer: ReturnType<typeof setTimeout> | undefined
  let work: Promise<unknown> = Promise.resolve()
  const loadingPages = new Set<number>(),
    wanted = { first: 0, last: 0 }

  const isExpired = (reason: unknown) => reason instanceof Error && reason.message.includes(LIST_EXPIRED)
  const fail = (reason: unknown) => {
    if (isExpired(reason)) void open()
    else error = reason instanceof Error ? reason.message : String(reason)
  }

  // Runs the query. The selection is found again in the new list.
  // Tidy links can carry reactive filter arrays. Both desktop calls need plain data.
  const transferableQuery = () => $state.snapshot(query) as SongQuery
  async function open(startReview = !listId && reviewing()) {
    const run = ++listRun,
      keep = listId && selected.length ? { listId, ranges: selected } : undefined
    // Nothing is typed for songs that the new list may not have.
    querying = true
    try {
      const list = await bridge.openSongs({ query: transferableQuery(), keep })
      if (disposed || run !== listRun) return
      listId = list.listId
      total = list.total
      matching = list.total
      counts = list.counts
      selected =
        startReview && list.total
          ? [[0, list.total - 1]]
          : list.ranges.length || !reviewing() || !list.total
            ? list.ranges
            : [[0, 0]]
      stale = true
      anchor = current = selected[0]?.[0] ?? 0
      pages = new Map()
      loadingPages.clear()
      error = ''
      await loadRows(0, SONG_PAGE - 1)
      if (disposed || run !== listRun) return
      loading = false
      await loadSelection()
    } catch (reason) {
      // A worker that started again knows no list: the query runs once more, without the selection.
      if (disposed || run !== listRun) return
      if (isExpired(reason) && keep) {
        selected = []
        return open(startReview)
      }
      loading = false
      error = reason instanceof Error ? reason.message : String(reason)
    } finally {
      if (run === listRun) querying = false
    }
  }
  async function loadPage(page: number) {
    const run = listRun,
      id = listId
    loadingPages.add(page)
    try {
      const { rows } = await bridge.songWindow({ listId: id, offset: page * SONG_PAGE, limit: SONG_PAGE })
      if (disposed || run !== listRun) return
      const next = new Map(pages)
      next.delete(page)
      next.set(page, rows)
      for (const old of [...next.keys()].slice(0, -MAX_PAGES)) next.delete(old)
      pages = next
    } catch (reason) {
      if (!disposed && run === listRun) fail(reason)
    } finally {
      if (run === listRun) loadingPages.delete(page)
    }
  }
  // Sees to it that the songs from one position to another are there.
  async function loadRows(first: number, last: number) {
    wanted.first = first
    wanted.last = last
    const from = Math.floor(Math.max(0, first) / SONG_PAGE),
      to = Math.floor(Math.min(total - 1, last) / SONG_PAGE),
      missing: number[] = []
    for (let page = from; page <= to; page++) if (!pages.has(page) && !loadingPages.has(page)) missing.push(page)
    await Promise.all(missing.map(loadPage))
  }
  const rowAt = (position: number): SongRow | undefined =>
    pages.get(Math.floor(position / SONG_PAGE))?.[position % SONG_PAGE]

  async function loadSelection() {
    const run = ++selectionRun
    if (!selected.length) {
      selection = undefined
      drafts = {}
      stale = false
      return
    }
    try {
      const found = await bridge.songSelection({ listId, ranges: selected })
      if (!disposed && run === selectionRun) {
        selection = found
        stale = false
      }
    } catch (reason) {
      if (disposed || run !== selectionRun) return
      if (stale) selection = undefined
      fail(reason)
    }
  }
  // The songs on screen, the panel and the numbers as they are now. The list itself stays.
  async function refresh() {
    if (disposed || !listId) return
    const run = listRun
    const visible: number[] = []
    for (
      let page = Math.floor(wanted.first / SONG_PAGE);
      page <= Math.floor(Math.max(0, Math.min(total - 1, wanted.last)) / SONG_PAGE);
      page++
    )
      visible.push(page)
    const kept = new Map([...pages].filter(([page]) => visible.includes(page)))
    pages = kept
    try {
      const [found] = await Promise.all([
        bridge.songCounts({ query: transferableQuery() }),
        loadSelection(),
        ...visible.map(loadPage),
      ])
      if (disposed || run !== listRun) return
      counts = found.counts
      matching = found.total
    } catch (reason) {
      if (!disposed && run === listRun) fail(reason)
    }
  }
  const unwatch = bridge.onChange(() => {
    clearTimeout(refreshTimer)
    refreshTimer = setTimeout(() => void refresh(), REFRESH_DELAY_MS)
  })

  const isDirty = () => Object.keys(drafts).length > 0
  // A draft for several songs is never applied by moving on: the user says first what becomes of it.
  const unlessDirty = (move: () => void) => {
    if (isDirty()) waiting = move
    else move()
  }
  function setQuery(change: Partial<SongQuery>) {
    unlessDirty(() => {
      const wasReviewing = reviewing()
      query = { ...query, ...change } as Required<SongQuery>
      if (wasReviewing && !reviewing()) selected = []
      void open(!wasReviewing && reviewing())
    })
  }
  function pick(next: SongRanges, position: number, keepAnchor = false) {
    unlessDirty(() => {
      selected = next
      stale = true
      current = position
      if (!keepAnchor) anchor = position
      void loadSelection()
    })
  }

  // Applies one change to some songs, step by step, and offers one Undo for all of it.
  function change(request: Change, chosen?: SongChoice) {
    if (!chosen && isStale()) return Promise.resolve()
    const target = chosen ?? { listId, ranges: selected }
    const step = work.then(async () => {
      if (disposed || !target.ranges.length) return
      const batch = `edit:${randomId()}`
      notice = undefined
      try {
        let outcome: SongEditProgress | SongEditChoice = await bridge.editSongs({ ...request, ...target, batch })
        if (outcome.status === 'choose') {
          choice = { ...outcome, change: request, target }
          return
        }
        while (outcome.status === 'running') {
          busy = `Changing ${songsText(outcome.songs)}`
          progress = {
            percent: (outcome.done / outcome.total) * PERCENT,
            summary: `Processed ${outcome.done.toLocaleString()} of ${outcome.total.toLocaleString()}.`,
          }
          outcome = await bridge.continueSongEdit({ batch })
        }
        const count = songsText(outcome.songs)
        const text = request.review
          ? request.action === 'confirm'
            ? 'Suggestions accepted'
            : 'Suggestions rejected'
          : request.action === 'confirm'
            ? `Confirmed ${count}`
            : request.action === 'revert'
              ? `Went back to the file data of ${count}`
              : `Changed ${count}`
        notice = outcome.changed ? { text, batch } : { text: 'Nothing to change' }
        if (
          request.review &&
          outcome.changed &&
          target.listId === listId &&
          target.ranges === selected &&
          reviewing() &&
          !isDirty() &&
          !disposed &&
          !querying
        )
          return open()
      } catch (reason) {
        if (isExpired(reason)) {
          notice = { text: 'The list was out of date. Try again.', failed: true }
          await open()
        }
        // What a long change did before it failed stays, and can be undone.
        else notice = { text: FAILED, batch: busy ? batch : undefined, failed: true }
      } finally {
        progress = undefined
        busy = ''
      }
      await refresh()
    })
    work = step.catch(() => undefined)
    return step
  }
  async function undo() {
    const batch = notice?.batch
    if (!batch) return
    notice = undefined
    const step = work.then(async () => {
      let skipped = 0
      try {
        busy = 'Undoing…'
        for (let before: number | undefined, remaining = true; remaining;) {
          const result = await bridge.undoSongEdit({ batch, before })
          skipped += result.skipped
          before = result.before
          remaining = result.remaining
        }
        notice = { text: skipped ? 'Undone, except what was changed since' : 'Undone' }
      } catch {
        notice = { text: 'The change could not be undone.', batch, failed: true }
      } finally {
        busy = ''
      }
      if (reviewing() && !isDirty() && !disposed && !querying) return open()
      await refresh()
    })
    work = step.catch(() => undefined)
    await step
  }

  return {
    get reviewing() {
      return reviewing()
    },
    get query() {
      return query
    },
    get listId() {
      return listId
    },
    get total() {
      return total
    },
    get matching() {
      return matching
    },
    get counts() {
      return counts
    },
    get loading() {
      return loading
    },
    get error() {
      return error
    },
    get selected() {
      return selected
    },
    get selectedCount() {
      return rangesSize(selected)
    },
    get current() {
      return current
    },
    get selection() {
      return selection
    },
    get drafts() {
      return drafts
    },
    get dirty() {
      return isDirty()
    },
    get choice() {
      return choice
    },
    get notice() {
      return notice
    },
    get progress() {
      return progress
    },
    get busy() {
      return busy
    },
    get stale() {
      return isStale()
    },
    get leaving() {
      return waiting !== undefined
    },
    open,
    loadRows,
    rowAt,
    refresh,
    change,
    undo,
    reportTitles(text: string, batch: string) {
      notice = { text, batch }
      void refresh()
    },
    setQuery,
    isSelected: (position: number) => hasPosition(selected, position),
    select: (position: number) => pick([[position, position]], position),
    toggle: (position: number) => pick(togglePosition(selected, position), position),
    extend: (position: number, add = false) => pick(addRange(add ? selected : [], anchor, position), position, true),
    selectAll: () => {
      if (total) pick([[0, total - 1]], current, true)
    },
    clearSelection: () => pick([], current),
    sortBy: (sort: SongSort) => setQuery({ sort, descending: query.sort === sort && !query.descending }),
    // The same query again, for songs that changed since.
    reopen: () => unlessDirty(() => void open()),
    search: (text: string) => setQuery({ text }),
    filterMissing: (missing: MissingField[]) => setQuery({ missing }),
    filterEdits: (edits: EditKind[]) => setQuery({ edits }),
    // The list for a link from elsewhere: only what it asks for.
    show(next: Partial<SongQuery>) {
      setQuery({ ...ALL, ...next })
    },
    setDraft(name: SongField | 'sameArtist', value: string | boolean | undefined) {
      const next = { ...drafts, [name]: value }
      if (value === undefined) delete next[name]
      drafts = next
    },
    // Shows the draft as done at once. What the catalog made of it follows with the refresh.
    applyDrafts() {
      if (!isDirty() || isStale()) return Promise.resolve()
      const { sameArtist, ...values } = drafts
      if (selection) {
        const fields = { ...selection.fields }
        for (const [name, value] of Object.entries(values))
          fields[name as SongField] = { value, mixed: false, state: 'confirmed', missing: 0 }
        selection = { ...selection, fields, sameArtist: sameArtist === true ? 'yes' : selection.sameArtist }
      }
      drafts = {}
      return change({ action: 'edit', values, sameArtist: sameArtist === true || undefined })
    },
    // Answers what becomes of a draft before the selection or the list moves on.
    async leave(answer: 'apply' | 'discard' | 'stay') {
      const move = waiting
      waiting = undefined
      if (answer === 'stay') return
      if (answer === 'apply') {
        await this.applyDrafts()
        if (choice) return
      }
      drafts = {}
      move?.()
    },
    answerChoice(scope?: SongScope) {
      const pending = choice
      choice = undefined
      if (scope && pending) return change({ ...pending.change, scope, token: pending.token }, pending.target)
      // Turned down: a draft for several songs is still there to be changed, a single song shows what it has.
      if (pending?.change.action === 'edit' && pending.songs > 1 && pending.target.ranges === selected)
        drafts = { ...pending.change.values, ...(pending.change.sameArtist ? { sameArtist: true } : {}) }
      void loadSelection()
    },
    discard() {
      drafts = {}
    },
    dismissNotice() {
      notice = undefined
    },
    dispose() {
      disposed = true
      clearTimeout(refreshTimer)
      unwatch()
    },
  }
}
export type SongEditorState = ReturnType<typeof createSongEditor>
