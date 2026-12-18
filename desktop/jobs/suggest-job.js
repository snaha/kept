import path from 'node:path'
import { ACOUSTID_SOURCE_ID, MUSICBRAINZ_SOURCE_ID } from '../../shared/reconstruct.js'
import {
  TAGSMITH_SOURCE_ID,
  fileStem,
  heldToShown,
  musicbrainzCandidates,
  pooledCandidates,
  soundCandidates,
  standInMarks,
} from '../../shared/suggestion-sources.js'
import { createMusicBrainz } from '../musicbrainz.js'
import { createSoundMatcher } from '../sound-matcher.js'
import {
  RELEASE_LOOKUPS,
  albumKey,
  albumQuery,
  albumReleases,
  releaseCandidates,
  wantsRelease,
} from '../../shared/release-suggestions.js'
import { candidateText } from '../../shared/field-comparison.js'
import { cleanTitle } from '../../shared/reconstruct-match.js'
import { loadTagsmith } from '../embedded-tags.js'
import { candidatesForFile } from '../tagsmith-suggest.js'

// The local answers for a recording, read in each of its files' folders (read: a file to its answers, or undefined
// when it cannot be read), held to what the catalog shows (shown: { title, artist }, heldToShown) and pooled. undefined when no file could be read. A copy that could not be read may have
// the tag the others leave blank, so then nothing is marked blank.
export async function localAnswers(files, read, shown) {
  const lists = []
  for (const file of files) {
    const found = await read(file)
    if (found !== undefined) lists.push(heldToShown(found, shown))
  }
  if (!lists.length) return undefined
  const pooled = pooledCandidates(lists)
  return lists.length === files.length
    ? pooled
    : pooled.map((candidate) => Object.fromEntries(Object.entries(candidate).filter(([key]) => key !== 'blank')))
}

// The releases found by album, kept in this process a short while so an album's placeholders, asked about one after
// another, send its question once. A failed search is not kept. Only asked for, and so only used, with consent.
// The search is its own: each job waits on it with its own signal, and it is stopped when every job waiting has gone.
const ALBUM_KEEP_MS = 10 * 60 * 1000
const ALBUM_KEEP_LIMIT = 50
const albumReleasesKept = new Map()
// provider: a signal to the provider that asks with it.
export function keptAlbumReleases(provider, album, signal, now = Date.now()) {
  // A job stopped before it asks starts nothing: nobody would be left to stop the search.
  if (signal?.aborted) return Promise.reject(signal.reason)
  const key = albumQuery(album)
  const kept = albumReleasesKept.get(key)
  if (kept && (kept.pending || now - kept.at < ALBUM_KEEP_MS)) return waitFor(kept, signal)
  const controller = new AbortController()
  const entry = { key, at: now, controller, waiting: 0, pending: true }
  entry.releases = albumReleases(provider(controller.signal), album)
  entry.releases.then(
    () => {
      entry.pending = false
    },
    () => {
      entry.pending = false
      if (albumReleasesKept.get(key) === entry) albumReleasesKept.delete(key)
    },
  )
  albumReleasesKept.delete(key)
  albumReleasesKept.set(key, entry)
  while (albumReleasesKept.size > ALBUM_KEEP_LIMIT) albumReleasesKept.delete(albumReleasesKept.keys().next().value)
  return waitFor(entry, signal)
}

// A job with no signal waits until the search ends, and keeps it going.
function waitFor(entry, signal = new AbortController().signal) {
  if (!entry.pending) return entry.releases
  entry.waiting += 1
  return new Promise((resolve, reject) => {
    let done = false
    const finish = () => {
      done = true
      entry.waiting -= 1
      signal.removeEventListener('abort', leave)
    }
    const leave = () => {
      if (done) return
      finish()
      if (entry.waiting === 0 && entry.pending) {
        // Stopped because nobody waits: not kept, so a job that comes next asks again.
        entry.controller.abort(signal.reason)
        if (albumReleasesKept.get(entry.key) === entry) albumReleasesKept.delete(entry.key)
      }
      reject(signal.reason)
    }
    signal.addEventListener('abort', leave, { once: true })
    entry.releases.then(
      (value) => {
        if (!done) {
          finish()
          resolve(value)
        }
      },
      (error) => {
        if (!done) {
          finish()
          reject(error)
        }
      },
    )
  })
}
export const forgetAlbumReleases = () => albumReleasesKept.clear()

// One source's answer for one track: payload { assetId, sourceId, title, artist, duration, online, roots, location, copies, places, album, appVersion },
// prepared by the main process when the job is claimed (track-suggestions.js). It shares the
// reconstruction's process, the only one that opens a socket, so MusicBrainz sees one request a
// second from Kept, whoever asks. Result: { query, candidates } to keep, with album (albumKey) when its album was
// read, or { skipped } to keep nothing.
// What leaves this computer: the title and the artist, to MusicBrainz, and only when allowed; for a track whose
// title says nothing, its album's title and artist instead. To AcoustID, when that is allowed: a fingerprint and a length.
export const SUGGESTION_REQUEST_BUDGET = 2
// By album: the release search (its exact and its fuzzy spelling) and the releases it names.
export const ALBUM_REQUEST_BUDGET = SUGGESTION_REQUEST_BUDGET + RELEASE_LOOKUPS

// Whether the title is only the name of one of the recording's files, which the music server shows for a blank tag and
// the catalog cannot tell from a tag. Such a name is no title, so it is not sent unless the
// file's own tag says the same.
async function isFileName(title, files, tagsmith) {
  const named = files.filter((file) => candidateText(fileStem(file)) === candidateText(title))
  if (!named.length) return false
  const library = tagsmith ?? (await loadTagsmith())
  for (const file of named) {
    try {
      const tag = (await library.readTags(file)).tags.title
      if ([tag, cleanTitle(tag)].some((value) => candidateText(value) === candidateText(title))) return false
    } catch {
      /* not read: it may be blank */
    }
  }
  return true
}

export default async (ctx) => {
  const {
    sourceId,
    title,
    artist,
    duration,
    online,
    roots = {},
    location,
    copies = [],
    appVersion,
    query,
    album,
    assetId,
  } = ctx.payload
  const files = [location, ...copies]
    .filter((copy) => copy && roots[copy.sourceId])
    .map((copy) => path.join(roots[copy.sourceId], ...copy.path.split('/')))
  if (sourceId === MUSICBRAINZ_SOURCE_ID) {
    if (!online) return { skipped: 'not-permitted' }
    // Its drive was taken away since: nothing is asked about it until it is back.
    if (location && !location.available) return { skipped: 'unavailable' }
    // A track whose title says nothing is asked about by its album, where the album can tell its release.
    const own = { id: assetId, title, artist, duration, ...album?.tracks.find((track) => track.id === assetId) }
    if (wantsRelease(album, own)) {
      const provider = (signal) =>
        ctx.musicbrainz ?? createMusicBrainz({ appVersion, signal, budget: ALBUM_REQUEST_BUDGET })
      return {
        query,
        candidates: releaseCandidates(album, own, await keptAlbumReleases(provider, album, ctx.signal)),
        album: albumKey(album),
      }
    }
    if (!title || !artist || (await isFileName(title, files, ctx.tagsmith))) return { skipped: 'no-query' }
    const provider =
      ctx.musicbrainz ?? createMusicBrainz({ appVersion, signal: ctx.signal, budget: SUGGESTION_REQUEST_BUDGET })
    return { query, candidates: musicbrainzCandidates(await provider.matchRecordings({ title, artist }), { duration }) }
  }
  if (sourceId === ACOUSTID_SOURCE_ID) {
    const { sound, soundMatches } = ctx.payload
    if (!sound) return { skipped: 'not-permitted' }
    const matcher = createSoundMatcher({
      ...sound,
      known: soundMatches,
      rest: ctx.rest,
      signal: ctx.signal,
      appVersion,
    })
    const matches = await matcher.match({ assetId, file: location?.available ? files[0] : undefined })
    return matches === undefined
      ? { skipped: 'unavailable' }
      : { query, candidates: soundCandidates(matches, { duration }), heard: matcher.fresh() }
  }
  if (sourceId === TAGSMITH_SOURCE_ID) {
    const root = location?.available ? roots[location.sourceId] : undefined
    if (!root) return { skipped: 'unavailable' }
    const pooled = await localAnswers(
      files,
      (file) => candidatesForFile(file, { rest: ctx.rest, signal: ctx.signal, tagsmith: ctx.tagsmith }),
      { title, artist },
    )
    // The files read go back with the answer, so the commit can tell an answer read before a copy came or went.
    return pooled === undefined
      ? { skipped: 'unavailable' }
      : { query, candidates: standInMarks(pooled, { title, artist }, files), places: ctx.payload.places }
  }
  return { skipped: 'unknown-source' }
}
