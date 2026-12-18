import { randomUUID } from 'node:crypto'
import { createCatalogBridge } from '../shared/catalog-bridge.js'
import { compareField } from '../shared/field-comparison.js'

// "Tidy up library": goes through the songs with missing information, asks every source the user allows, and fills
// what is empty where they are sure. Values a song already has, and fields the user confirmed, are never touched. All of a
// run is one batch, so one Undo takes it back. Runs in the main process; the asking and the reading are background jobs,
// which give way to playback (job queue). One run at a time, kept in memory: a new launch starts over, from kept answers.

const SUGGESTED_FIELDS = ['title', 'artist']
// Albums worked on at the same time. The jobs themselves are paced by the queue.
export const ALBUMS_AT_ONCE = 4
// Songs whose questions failed one after another before the run stops and says so.
export const TROUBLE_LIMIT = 6
const PROGRESS_INTERVAL_MS = 250
export const TIDY_IDLE = Object.freeze({ state: 'idle', total: 0, checked: 0, edited: 0 })

// store, service: the catalog. library: the library service (worker, reconstruct). suggestions: createTrackSuggestions.
// onChange(status): what the window shows. onCatalogChange(): songs changed.
export function createTidyUp({
  store,
  service,
  library,
  suggestions,
  folders = () => [],
  onChange,
  onCatalogChange,
  onError,
  now = Date.now,
}) {
  // Reads kept answers only: the run asks by itself, and waits.
  const bridge = createCatalogBridge(service, { suggestions: suggestions.kept })
  let status = TIDY_IDLE,
    run,
    sentAt = 0,
    timer
  const troubled = new Map()

  const send = () => {
    clearTimeout(timer)
    timer = undefined
    sentAt = now()
    onChange?.(status)
  }
  // At once when the state changes, else a few times a second.
  function update(change) {
    const moved = change.state !== undefined && change.state !== status.state
    status = { ...status, ...change }
    if (moved || now() - sentAt >= PROGRESS_INTERVAL_MS) send()
    else timer ??= setTimeout(send, PROGRESS_INTERVAL_MS)
  }

  // Waits for a job to end, or to fail once: the queue retries it later by itself, and its answer is kept for the next run.
  async function settled(id, signal) {
    let failed
    const trouble = new Promise((resolve) => {
      failed = () => resolve(false)
    })
    troubled.set(id, failed)
    const ended = new AbortController()
    const stop = () => ended.abort()
    signal.addEventListener('abort', stop, { once: true })
    if (signal.aborted) stop()
    try {
      return await Promise.race([
        library.worker.waitFor(id, ended.signal).then(
          () => true,
          () => false,
        ),
        trouble,
      ])
    } finally {
      ended.abort()
      signal.removeEventListener('abort', stop)
      troubled.delete(id)
    }
  }
  async function finished(current, ids) {
    const results = await Promise.all(ids.map((id) => settled(id, current.controller.signal)))
    if (current.controller.signal.aborted) return
    for (const done of results) current.trouble = done ? 0 : current.trouble + 1
    if (current.trouble >= TROUBLE_LIMIT) throw new Error('lookups-failing')
  }

  async function fillSongs(current, songs) {
    const { signal } = current.controller
    const ids = []
    for (const { assetId } of songs) {
      const { asset } = await service.getAsset({ assetId })
      if (!asset || signal.aborted) continue
      const fields = Object.fromEntries(
        SUGGESTED_FIELDS.map((field) => [
          field,
          typeof asset.fields[field]?.value === 'string' ? asset.fields[field].value : undefined,
        ]),
      )
      ids.push(...(await suggestions.refresh({ assetId, fields })))
    }
    await finished(current, ids)
    const items = []
    for (const { assetId } of songs) {
      if (signal.aborted) return
      for (const row of (await bridge.trackReview({ assetId })).fields) {
        if (row.origin === 'user') continue
        const { suggested, confident, options } = compareField(row.candidates, row.value)
        // Where the sources name different things, the user decides: the answers are offered in the editor.
        if (confident && options.filter((option) => !option.current && option.witnesses > 0).length === 1)
          items.push({
            assetId,
            field: row.field,
            value: suggested,
            sourceIds: options.find((option) => option.value === suggested).sources.map((source) => source.id),
          })
      }
    }
    if (items.length && !signal.aborted) await store.fillSongs({ items, batch: current.batch, now: now() })
  }

  async function album(current, entry) {
    // From the start: a repair that was on its way for this album is the run's as well, and its Undo's.
    // An album of which only some songs were chosen is not the run's to repair.
    if (current.only && !current.only[entry.albumId]) return tidyAlbum(current, entry)
    const claim = library.reconstruct.claim(entry.albumId, {
      folders: folders(),
      batch: current.batch,
      only: current.only?.[entry.albumId],
      signal: current.controller.signal,
    })
    try {
      await tidyAlbum(current, entry, claim)
    } finally {
      await claim.release()
    }
  }
  async function tidyAlbum(current, { albumId, songs }, claim) {
    const { signal } = current.controller
    const ids = songs.map((song) => song.assetId)
    const before = await store.songValues({ assetIds: ids })
    const asking = songs.filter((song) => song.asks)
    if (asking.length) await fillSongs(current, asking)
    // The songs first: what they are called is how an album is found.
    if (claim && !signal.aborted && songs.some((song) => song.albumAsks)) await finished(current, await claim.repair())
    await claim?.release()
    const after = await store.songValues({ assetIds: ids })
    const changed = ids.filter((_, at) => before.values[at] !== after.values[at]).length
    if (changed) onCatalogChange?.()
    if (run !== current) return
    // A repair can also change songs that lacked nothing.
    if (changed || claim?.changed()) update({ undoable: true })
    // What was already being written when the run was stopped counts too: Undo takes it back.
    if (changed) update({ edited: status.edited + changed })
    if (signal.aborted) return
    current.left.delete(albumId)
    update({ checked: status.checked + songs.length })
  }

  // The songs to go through, once per run.
  async function list(current) {
    const { songs, only } = await store.tidyTargets(current.request)
    const left = new Map()
    for (const song of songs) {
      if (!left.has(song.albumId)) left.set(song.albumId, { albumId: song.albumId, songs: [] })
      left.get(song.albumId).songs.push(song)
    }
    Object.assign(current, { left, only })
    if (run === current) update({ total: songs.length })
  }
  async function work(current) {
    const { signal } = current.controller
    try {
      if (!current.left) await (current.listed = list(current))
      const queue = [...current.left.values()]
      let at = 0
      await Promise.all(
        Array.from({ length: Math.min(ALBUMS_AT_ONCE, queue.length) }, async () => {
          while (at < queue.length && !signal.aborted) await album(current, queue[at++])
        }),
      )
      if (run === current && !signal.aborted) update({ state: 'finished' })
    } catch (error) {
      current.controller.abort()
      if (run !== current || status.state !== 'running') return
      onError?.(error)
      update({ state: 'failed' })
    }
  }
  const begin = (current) => {
    current.controller = new AbortController()
    current.trouble = 0
    run = current
    current.done = work(current)
    return status
  }

  return {
    status: () => status,
    // request: { listId, ranges } for the songs chosen in the editor, or nothing for the whole library.
    async start(request = {}) {
      if (status.state === 'running') return status
      const current = { request, batch: `tidy:${randomUUID()}` }
      status = { ...TIDY_IDLE, state: 'running', selection: request.listId !== undefined, batch: current.batch }
      begin(current)
      send()
      // A list that can not be read is the caller's to hear of too.
      await current.listed
      return status
    },
    // What was filled so far stays. What is being asked is dropped.
    stop() {
      if (status.state !== 'running') return status
      run?.controller?.abort()
      update({ state: 'stopped' })
      return status
    },
    async resume() {
      if (!run || !['stopped', 'failed'].includes(status.state)) return status
      const current = run
      await current.done
      if (run !== current || status.state === 'running') return status
      update({ state: 'running' })
      return begin(current)
    },
    // Puts the card away.
    close() {
      if (status.state === 'running') return status
      run = undefined
      update({ ...TIDY_IDLE, selection: undefined, batch: undefined, undoable: undefined })
      return status
    },
    // From the library service: a job failed and may be tried again later.
    jobFailed: (id) => troubled.get(id)?.(),
    async dispose() {
      run?.controller?.abort()
      clearTimeout(timer)
      timer = undefined
      onChange = undefined
      await run?.done
    },
  }
}
