import { folderSourceId } from './catalog-ingest.js'
import { ACOUSTID_SOURCE_ID } from '../shared/reconstruct.js'

// The main-process side of the `reconstruct` job class: what a job is handed when it starts, how
// its result is published, and which albums are queued.

export const RECONSTRUCT_CLASS = 'reconstruct'
const ENQUEUE_CHUNK = 500
// Below hashing: an album is reconstructed once its files are known.
export const RECONSTRUCT_PRIORITY = -10

// The cluster is read when the job is claimed, not when it was queued: a consent the user has
// since withdrawn, a lock or a later scan all count.
export async function prepareReconstruction(job, store, appVersion, sound) {
  const cluster = await store.reconstructionCluster({ albumId: job.payload.albumId })
  return { ...job.payload, appVersion, cluster, sound: cluster.permissions?.[ACOUSTID_SOURCE_ID]?.status === 'permitted' ? sound?.() : undefined }
}

// A stale result throws, so the queue retries the job and the ladder reads the album again.
// claims: album ID -> the tidy-up run that asked for it, if any: its changes are that run's, whoever queued the job first. A
// repair only a run wanted changes nothing once the run was stopped or has moved on; its answers are kept.
export async function commitReconstruction(job, result, store, now = Date.now, claims = undefined) {
  const { albumId, tidy } = job.payload
  if (result.heard?.length) await store.storeSoundMatches({ entries: result.heard, now: now() })
  const claim = claims?.get(albumId), live = claim && !claim.signal.aborted ? claim : undefined
  const stored = await store.storeReconstruction({ albumId, result, now: now(), batch: live?.batch, only: tidy && !live ? [] : live?.only })
  if (stored.status === 'stale') throw new Error('The album changed while it was being reconstructed')
  return stored
}

// worker: a LibraryWorker with the `reconstruct` class registered. store: the catalog store.
export function createReconstructJobs({ worker, store, claims = new Map() }) {
  async function enqueue(albumIds, { folders = [], tidy } = {}) {
    const roots = Object.fromEntries(folders.map(folder => [folderSourceId(folder), folder]))
    const ids = []
    for (let at = 0; at < albumIds.length; at += ENQUEUE_CHUNK) {
      ids.push(...await worker.enqueue(albumIds.slice(at, at + ENQUEUE_CHUNK).map(albumId => ({
        class: RECONSTRUCT_CLASS, subject: albumId, payload: { albumId, roots, ...tidy ? { tidy } : {} }, priority: RECONSTRUCT_PRIORITY,
      }))))
    }
    return ids
  }
  return {
    interrupt: () => worker.interruptClass(RECONSTRUCT_CLASS),
    enqueue,
    // Repairs albums for a tidy-up run: batch, so that its Undo takes the repairs along; only, the albums that may change
    // (all without it); signal, the run's. The caller releases them when it stops waiting.
    async claim(albumIds, { folders, batch, only, signal }) {
      const claim = { batch, only, signal }
      for (const id of albumIds) claims.set(id, claim)
      const release = () => { for (const id of albumIds) if (claims.get(id) === claim) claims.delete(id) }
      try { return { ids: await enqueue(albumIds, { folders, tidy: true }), release } } catch (error) { release(); throw error }
    },
    // Queues every album the ladder has not seen as it is now. Call after a scan was ingested and
    // after the user changed a consent: albums that were held back by it are among them.
    async enqueuePending({ folders = [] } = {}) {
      const { albumIds } = await store.reconstructionQueue({})
      return { albumIds, ids: await enqueue(albumIds, { folders }) }
    },
  }
}
