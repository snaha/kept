import { packVersion } from './library-check.js'
import { randomUUID } from 'node:crypto'
import { WorkerClient } from './worker-client.js'

// One review per window. Only IDs cross back from the renderer. The proposals
// and their catalog snapshots stay together until skipped, applied or closed.
export function createTitleRecovery({ store, onCatalogChange, durationIndex }) {
  const sessions = new Map()
  const expired = () => new Error('Reopen Tidy up to review this album.')
  function close(owner, token) {
    const run = sessions.get(owner)
    if (!run || run.token !== token) return
    sessions.delete(owner)
    owner.off('destroyed', run.release)
    owner.off('did-start-loading', run.release)
    return run.worker.close()
  }
  async function request(owner, { token, action, ids, albumId, id, readyOnly }) {
    if (!token || typeof token !== 'string') throw expired()
    if (action === 'close') return close(owner, token)
    let run = sessions.get(owner)
    if (action === 'open' || action === 'scan') {
      if (run) void close(owner, run.token)
      const release = () => void close(owner, token)
      run = {
        token,
        release,
        queue: [],
        library: action === 'scan',
        readyOnly: Boolean(readyOnly),
        pack: action === 'scan' && packVersion(durationIndex),
        offers: new Map(),
        dismissed: new Set(),
        after: '',
        more: true,
        skipped: 0,
        pending: 0,
        checked: 0,
        missingTitles: 0,
        missingArtists: 0,
        worker: new WorkerClient(new URL('./title-worker.js', import.meta.url), { durationIndex }, 'Title recovery'),
      }
      sessions.set(owner, run)
      owner.once('destroyed', release)
      owner.once('did-start-loading', release)
    }
    if (!run || run.token !== token || run.busy) throw expired()
    run.busy = true
    try {
      if (run.library && !run.more) {
        if (action === 'dismiss' || action === 'restore') {
          const offer = run.offers.get(id)
          const restore = action === 'restore'
          if (!offer || run.dismissed.has(id) !== restore) throw expired()
          await store.dismissTitle({ item: offer.item, token, restore })
          if (restore) run.dismissed.delete(id)
          else run.dismissed.add(id)
          return
        }
        if (action !== 'commit' || !Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length)
          throw expired()
        const groups = new Map()
        for (const key of ids) {
          const offer = run.offers.get(key)
          if (!offer || run.dismissed.has(key)) throw expired()
          const { albumId, snapshot, item } = offer
          if (!groups.has(albumId)) groups.set(albumId, { albumId, snapshot, items: [] })
          groups.get(albumId).items.push(item)
        }
        const batch = randomUUID()
        const { filled } = await store.applyTitles({ albums: [...groups.values()], batch })
        run.offers.clear()
        if (filled) onCatalogChange()
        return { batch, filled }
      }
      if (!run.library && action === 'apply') {
        const album = run.current
        if (!album || album.albumId !== albumId || !Array.isArray(ids)) throw expired()
        const selected = new Set(ids)
        const items = album.items.filter((item) => selected.has(item.assetId))
        if (!items.length || items.length !== ids.length) throw expired()
        const batch = randomUUID()
        const { filled } = await store.applyTitles({ albums: [{ albumId, snapshot: album.snapshot, items }], batch })
        run.current = undefined
        if (filled) onCatalogChange()
        return { batch, filled }
      }
      if (run.library ? action !== 'scan' && action !== 'continue' : action !== 'open' && action !== 'next')
        throw expired()
      run.current = undefined
      if (!run.queue.length && run.more) {
        const page = await store.titlePage({
          after: run.after,
          library: run.library,
          pack: run.pack,
          context: run.context,
        })
        run.context = page.context
        if (sessions.get(owner) !== run) throw expired()
        if (page.artists?.length && !run.readyOnly) {
          await run.worker.call('artists', page.artists)
          if (sessions.get(owner) !== run) throw expired()
        }
        const proposed = [
          ...(page.cached ?? []),
          ...(run.readyOnly ? [] : await run.worker.call(run.library ? 'library' : 'review', page.albums)),
        ]
        if (sessions.get(owner) !== run) throw expired()
        run.queue = proposed.length ? await store.reviewableTitles({ albums: proposed, library: run.library }) : []
        if (sessions.get(owner) !== run) throw expired()
        run.after = page.after
        run.more = page.more
        if (run.readyOnly) run.pending += page.albums.length
        run.checked += (run.readyOnly ? 0 : page.albums.length) + (page.cached?.length ?? 0)
        run.skipped += page.skipped
        if (run.library) {
          run.missingTitles += page.missingTitles ?? 0
          run.missingArtists += page.missingArtists ?? 0
          const albums = run.queue.splice(0).map(({ snapshot, ...album }) => ({
            ...album,
            items: album.items.map((item) => {
              const id = String(run.offers.size)
              if (item.dismissed) run.dismissed.add(id)
              run.offers.set(id, { item, albumId: album.albumId, snapshot })
              return { ...item, id }
            }),
          }))
          if (!run.more) await run.worker.close()
          return {
            albums,
            missingTitles: run.missingTitles,
            missingArtists: run.missingArtists,
            pending: run.pending,
            checked: run.checked,
            skipped: run.skipped,
            more: run.more,
            songs: page.songs,
          }
        }
      }
      run.current = run.queue.shift()
      const current = run.current
      const more = run.more || Boolean(run.queue.length)
      if (!current && !more) await close(owner, token)
      return { album: current && { ...current, snapshot: undefined }, more, checked: run.checked, skipped: run.skipped }
    } finally {
      run.busy = false
    }
  }
  return { request, dispose: () => Promise.all([...sessions].map(([owner, run]) => close(owner, run.token))) }
}
