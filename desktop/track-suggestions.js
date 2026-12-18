import { folderSourceId } from './catalog-ingest.js'
import { planSuggestions } from '../shared/suggestion-sources.js'

// The main-process side of the track review's live sources: the hook the catalog bridge calls
// (kept answers at once, stale or missing ones asked again in the background), and the `suggest`
// job class pieces (what a job is handed, how its answer is kept).
//
// Background work goes through the job queue (docs/kept/a2.md), so it waits for playback and runs
// in a low-priority process. A suggestion is never an observation: it is kept in suggestion_cache and
// only offered next to the stored values.

export const SUGGEST_CLASS = 'suggest'
// Above the reconstruction ladder: the user asked for this one by opening a track.
export const SUGGEST_PRIORITY = 10
const SUBJECT_SEPARATOR = '|'

export const suggestionSubject = (assetId, sourceId) => `${assetId}${SUBJECT_SEPARATOR}${sourceId}`

// What a job is handed when it starts: the track as it is now, and the consent as it is now.
// A track whose title or artist changed since the job was queued answers the new question.
// sound: () => the tools for recognising songs by their sound, or undefined without them (sound-settings.js).
export async function prepareSuggestion(job, store, appVersion, sound) {
  const context = await store.suggestionContext({ assetId: job.payload.assetId, sourceId: job.payload.sourceId })
  return { ...job.payload, ...context, appVersion, sound: context.soundAllowed ? sound?.() : undefined }
}

// A stale answer throws, so the queue retries the job and it asks the question as it is now.
// The result names the question it answered: the track as it was when the job started.
export async function commitSuggestion(job, result, store, now = Date.now) {
  // Kept before the answer is judged: a song that was retitled meanwhile still sounds the same.
  if (result?.heard?.length) await store.storeSoundMatches({ entries: result.heard, now: now() })
  if (!result?.candidates) return { status: 'skipped' }
  const stored = await store.storeSuggestions({
    assetId: job.payload.assetId,
    sourceId: job.payload.sourceId,
    query: result.query,
    candidates: result.candidates,
    fetchedAt: now(),
    issued: job.payload.issued,
    places: result.places,
    album: result.album,
  })
  if (stored.status === 'stale') throw new Error('The track changed while its suggestions were being fetched')
  return stored
}

// store: the catalog store. enqueue: worker.enqueue. folders: the music folders now.
// An answer that changed is announced with onChanged, so an open review replaces its options in place.
export function createTrackSuggestions({ store, enqueue, folders = () => [], sound, now = Date.now }) {
  let lastIssued = 0
  // Strictly increasing, so two refreshes asked for in one millisecond still have an order.
  const issue = () => (lastIssued = Math.max(now(), lastIssued + 1))
  const planOf = async ({ assetId, fields }) => {
    const { entries, online, soundAllowed } = await store.suggestionCache({ assetId })
    return planSuggestions({ entries, fields, now: now(), online, sound: soundAllowed && sound?.() !== undefined })
  }
  const ask = (assetId, { due, query }) => {
    const roots = Object.fromEntries(folders().map((folder) => [folderSourceId(folder), folder]))
    const issued = issue()
    return enqueue(
      due.map((sourceId) => ({
        class: SUGGEST_CLASS,
        subject: suggestionSubject(assetId, sourceId),
        priority: SUGGEST_PRIORITY,
        payload: { assetId, sourceId, query, issued, roots },
      })),
    )
  }
  return {
    // The same hook for a reader that asks for nothing: what is kept.
    async kept(request) {
      return { candidates: (await planOf(request)).served, refreshing: false }
    },
    // Asks what is due and answers with the IDs of the jobs, to wait for.
    async refresh({ assetId, fields }) {
      const plan = await planOf({ assetId, fields })
      return plan.due.length ? ask(assetId, plan) : []
    },
    // The hook of createCatalogBridge: { candidates, refreshing }. Never waits for a service.
    async suggestions({ assetId, fields }) {
      const plan = await planOf({ assetId, fields })
      let refreshing = false
      if (plan.due.length) {
        try {
          await ask(assetId, plan)
          refreshing = true
        } catch {
          /* the kept answers are still shown */
        }
      }
      return { candidates: plan.served, refreshing }
    },
  }
}
