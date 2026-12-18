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
  return {
    ...job.payload,
    appVersion,
    cluster,
    sound: cluster.permissions?.[ACOUSTID_SOURCE_ID]?.status === 'permitted' ? sound?.() : undefined,
  }
}

// A stale result throws, so the queue retries the job and the ladder reads the album again.
// claims.runs: album ID -> the tidy-up run that is at it, if any: its changes are that run's, whoever queued the job first.
// claims.wanted: the albums the background asked for. A repair only a run wanted changes nothing once the run was stopped
// or has moved on; its answers are kept.
export const createClaims = () => ({ runs: new Map(), wanted: new Set() })
export async function commitReconstruction(job, result, store, now = Date.now, claims = undefined) {
  const { albumId, tidy } = job.payload
  if (result.heard?.length) await store.storeSoundMatches({ entries: result.heard, now: now() })
  const claim = claims?.runs.get(albumId),
    live = claim && !claim.signal.aborted ? claim : undefined
  const writing = store.storeReconstruction({
    albumId,
    result,
    now: now(),
    batch: live?.batch,
    only: live ? live.only : tidy && !claims?.wanted.has(albumId) ? [] : undefined,
  })
  // The run waits for this before it says what it did.
  if (live)
    live.writing = writing.then(
      ({ commits }) => {
        if (commits?.some((commit) => commit.status === 'applied' && !commit.replayed)) live.changed = true
      },
      () => undefined,
    )
  const stored = await writing
  if (stored.status === 'stale') throw new Error('The album changed while it was being reconstructed')
  // What the run may not change is still wanted: it is asked for again when the run lets go of the album.
  if (live && stored.narrowed && claims.wanted.has(albumId)) live.owed = true
  else claims?.wanted.delete(albumId)
  return stored
}

// worker: a LibraryWorker with the `reconstruct` class registered. store: the catalog store.
export function createReconstructJobs({ worker, store, claims = createClaims() }) {
  async function enqueue(albumIds, { folders = [], tidy } = {}) {
    const roots = Object.fromEntries(folders.map((folder) => [folderSourceId(folder), folder]))
    const ids = []
    for (let at = 0; at < albumIds.length; at += ENQUEUE_CHUNK) {
      ids.push(
        ...(await worker.enqueue(
          albumIds.slice(at, at + ENQUEUE_CHUNK).map((albumId) => ({
            class: RECONSTRUCT_CLASS,
            subject: albumId,
            payload: { albumId, roots, ...(tidy ? { tidy } : {}) },
            priority: RECONSTRUCT_PRIORITY,
          })),
        )),
      )
    }
    return ids
  }
  return {
    interrupt: () => worker.interruptClass(RECONSTRUCT_CLASS),
    enqueue,
    // Takes an album for a tidy-up run. batch: so that its Undo takes the repairs along, also one that was on its way
    // already. only: the songs that may change, all without it. signal: the run's. repair() queues a repair. The run
    // releases the album when it moves on.
    claim(albumId, { folders, batch, only, signal }) {
      const claim = { batch, only, signal, changed: false, owed: false }
      claims.runs.set(albumId, claim)
      return {
        repair: () => enqueue([albumId], { folders, tidy: true }),
        // Whether repairs of the album became part of the run. Final once it is released.
        changed: () => claim.changed,
        async release() {
          if (claims.runs.get(albumId) === claim) claims.runs.delete(albumId)
          await claim.writing
          if (!claim.owed) return
          claim.owed = false
          await enqueue([albumId], { folders })
        },
      }
    },
    // Queues every album the ladder has not seen as it is now. Call after a scan was ingested and
    // after the user changed a consent: albums that were held back by it are among them.
    async enqueuePending({ folders = [] } = {}) {
      const { albumIds } = await store.reconstructionQueue({})
      for (const id of albumIds) claims.wanted.add(id)
      return { albumIds, ids: await enqueue(albumIds, { folders }) }
    },
  }
}
