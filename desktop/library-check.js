import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { WorkerClient } from './worker-client.js'
import { digest } from '../shared/reconstruct.js'

const SETTLE_MS = 500
const YIELD_MS = 25
const POLICY = 5
const WRITE_ALBUMS = 8

export function packVersion(file) {
  let stat
  try {
    stat = file && statSync(file, { throwIfNoEntry: false })
  } catch {
    return [POLICY, 'unavailable']
  }
  return [POLICY, stat?.mtimeMs, stat?.size]
}

// A profile owns the check. Closing a renderer only releases its selection.
export function createLibraryCheck({
  store,
  durationIndex,
  publish,
  onCatalogChange,
  canApply = () => true,
  delay = SETTLE_MS,
}) {
  let state = { phase: 'idle', checked: 0, ready: 0, automatic: true }
  let generation = 0
  let preference = 0
  let pauseRequest = 0
  let timer
  let disposed = false
  let indexing = false
  // A repair may schedule another pass. Only the last pass releases analysis.
  let pending
  function settle() {
    pending?.resolve()
    pending = undefined
  }
  let active
  const send = (change) => {
    state = { ...state, ...change }
    publish(state)
  }
  async function check(id) {
    const current = () => !disposed && generation === id
    const worker = new WorkerClient(new URL('./title-worker.js', import.meta.url), { durationIndex }, 'Library check')
    try {
      let after = ''
      let context
      const pack = packVersion(durationIndex)
      const outcomes = new Map()
      const suggestions = []
      const recommended = []
      let checked = 0
      let ready = 0
      let skipped = 0
      let songs = 0
      send({ phase: 'checking', checked, ready })
      while (current()) {
        const page = await store.titlePage({ after, library: true, context, pack })
        if (!current()) return
        context = page.context
        songs = page.songs ?? songs
        if (page.artists?.length) await worker.call('artists', page.artists)
        if (!current()) return
        const fresh = page.albums.length ? await worker.call('library', page.albums) : []
        if (!current()) return
        const albums = await store.reviewableTitles({
          albums: [...page.cached, ...fresh],
          library: true,
          save: page.albums.map(({ albumId, snapshot }) => ({ albumId, snapshot })),
          context,
        })
        if (!current()) return
        for (const asset of page.unresolved) outcomes.set(asset, 'missing')
        for (const asset of page.excluded) outcomes.set(asset, 'skipped')
        for (const album of albums) {
          const items = album.items.filter((item) => !item.dismissed && item.tier === 'supported')
          if (items.length) recommended.push({ albumId: album.albumId, snapshot: album.snapshot, items })
          for (const item of album.items) {
            if (item.dismissed) continue
            const old = outcomes.get(item.assetId)
            if (old !== 'review' && old !== 'recommended') ready++
            outcomes.set(item.assetId, old === 'review' || item.tier === 'review' ? 'review' : 'recommended')
            suggestions.push([item.assetId, item.field, item.value])
          }
        }
        checked += page.cached.length + page.albums.length
        skipped += page.excluded.length
        send({ checked, ready })
        if (!page.more) break
        after = page.after
        await new Promise((resolve) => setTimeout(resolve, YIELD_MS))
      }
      if (!current()) return
      // Wait until the scan settles. Earlier pages may still gain a protected, tagged copy.
      if (state.automatic && recommended.length && canApply()) {
        const batch = randomUUID()
        let filled = 0
        try {
          for (let offset = 0; offset < recommended.length; offset += WRITE_ALBUMS) {
            if (!current() || !canApply()) break
            const albums = recommended.slice(offset, offset + WRITE_ALBUMS)
            const result = await store.applyTitles({ albums, batch, automatic: true })
            filled += result.filled
            if (offset + WRITE_ALBUMS < recommended.length)
              await new Promise((resolve) => setTimeout(resolve, YIELD_MS))
          }
        } finally {
          if (filled && !disposed) {
            onCatalogChange?.()
            send({ recent: { batch, filled: (state.recent?.filled ?? 0) + filled } })
          }
        }
        if (filled) {
          if (current()) schedule()
          return
        }
      }
      if (!current()) return
      const health = {
        songs,
        skipped,
        complete: songs - outcomes.size,
        recommended: 0,
        review: 0,
        missing: 0,
        at: Date.now(),
        key: digest(suggestions.sort(([a, f], [b, g]) => a.localeCompare(b) || f.localeCompare(g))),
      }
      for (const outcome of outcomes.values()) if (outcome !== 'skipped') health[outcome]++
      if (health.complete < 0) throw new Error('Library changed')
      await store.libraryHealth({ health, outcomes: [...outcomes] })
      if (current()) send({ phase: 'done', health })
    } finally {
      await worker.close()
    }
  }
  function schedule() {
    if (disposed || indexing || state.phase === 'paused') return
    const id = ++generation
    clearTimeout(timer)
    timer = setTimeout(async () => {
      await active
      if (disposed || generation !== id) return
      if (state.phase === 'paused') return settle()
      active = check(id).catch(() => {
        if (!disposed && generation === id) send({ phase: 'failed' })
      })
      await active
      if (generation === id) settle()
    }, delay)
  }
  const startup = store
    .libraryHealth({})
    .then(({ health, paused, acknowledged, automatic = true }) => {
      if (!disposed) send({ health, automatic, acknowledged, ...(paused ? { phase: 'paused' } : {}) })
    })
    .catch(() => {
      if (!disposed) send({ phase: 'failed' })
    })
  active = startup
  return {
    schedule,
    async setCatalogOnly(value) {
      indexing = value
      if (!value) {
        if (disposed || state.phase === 'paused') return
        pending ??= Promise.withResolvers()
        schedule()
        return pending.promise
      }
      settle()
      ++generation
      clearTimeout(timer)
      if (state.phase === 'checking') send({ phase: 'idle' })
      await active
    },
    async command(action) {
      await startup
      if (disposed) return state
      if (action === 'automatic' || action === 'manual') {
        const automatic = action === 'automatic'
        ++generation
        const mine = ++preference
        clearTimeout(timer)
        // Do not enable writes until the preference has been saved. A scan can
        // arrive during this write, independently of a later preference change.
        send({ automatic: false })
        try {
          await store.libraryHealth({ automatic })
        } finally {
          if (!disposed && mine === preference) schedule()
        }
        if (!disposed && mine === preference) send({ automatic })
      } else if (action === 'clear-recent') {
        send({ recent: undefined })
      } else if (action === 'pause' || action === 'resume') {
        const request = ++pauseRequest
        if (action === 'pause') {
          ++generation
          clearTimeout(timer)
          send({ phase: 'paused' })
          const pass = pending
          void active.then(() => {
            if (pending === pass && state.phase === 'paused') settle()
          })
          await store.libraryHealth({ paused: true })
        } else {
          // A failed resume must leave the paused pass free to drain.
          await store.libraryHealth({ paused: false })
          if (!disposed && request === pauseRequest) {
            send({ phase: 'idle' })
            schedule()
          }
        }
      } else if (action === 'dismiss' && state.health) {
        const acknowledged = state.health.key
        await store.libraryHealth({ acknowledged })
        if (!disposed) send({ acknowledged })
      } else if (action === 'retry') schedule()
      return state
    },
    async dispose() {
      disposed = true
      settle()
      ++generation
      clearTimeout(timer)
      await active
    },
  }
}
