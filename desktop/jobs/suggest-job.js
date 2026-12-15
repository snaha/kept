import path from 'node:path'
import { MUSICBRAINZ_SOURCE_ID } from '../../shared/reconstruct.js'
import { TAGSMITH_SOURCE_ID, musicbrainzCandidates, pooledCandidates } from '../../shared/suggestion-sources.js'
import { createMusicBrainz } from '../musicbrainz.js'
import { candidatesForFile } from '../tagsmith-suggest.js'

// The local answers for a recording, read in each of its files' folders (read: a file to its answers, or undefined
// when it cannot be read) and pooled. undefined when no file could be read.
export async function localAnswers(files, read) {
  const lists = []
  for (const file of files) {
    const found = await read(file)
    if (found !== undefined) lists.push(found)
  }
  return lists.length ? pooledCandidates(lists) : undefined
}

// One source's answer for one track: payload { sourceId, title, artist, duration, online, roots, location, copies, places, appVersion },
// prepared by the main process when the job is claimed (track-suggestions.js). It shares the
// reconstruction's process, the only one that opens a socket, so MusicBrainz sees one request a
// second from Kept, whoever asks. Result: { query, candidates } to keep, or { skipped } to keep nothing.
// What leaves this computer: the title and the artist, to MusicBrainz, and only when allowed.
export const SUGGESTION_REQUEST_BUDGET = 2

export default async ctx => {
  const { sourceId, title, artist, duration, online, roots = {}, location, copies = [], appVersion, query } = ctx.payload
  if (sourceId === MUSICBRAINZ_SOURCE_ID) {
    if (!online) return { skipped: 'not-permitted' }
    if (!title || !artist) return { skipped: 'no-query' }
    const provider = createMusicBrainz({ appVersion, signal: ctx.signal, budget: SUGGESTION_REQUEST_BUDGET })
    return { query, candidates: musicbrainzCandidates(await provider.matchRecordings({ title, artist }), { duration }) }
  }
  if (sourceId === TAGSMITH_SOURCE_ID) {
    const root = location?.available ? roots[location.sourceId] : undefined
    if (!root) return { skipped: 'unavailable' }
    const files = [location, ...copies].filter(copy => roots[copy.sourceId]).map(copy => path.join(roots[copy.sourceId], ...copy.path.split('/')))
    const candidates = await localAnswers(files, file => candidatesForFile(file, { rest: ctx.rest, signal: ctx.signal, tagsmith: ctx.tagsmith }))
    // The files read go back with the answer, so the commit can tell an answer read before a copy came or went.
    return candidates === undefined ? { skipped: 'unavailable' } : { query, candidates, places: ctx.payload.places }
  }
  return { skipped: 'unknown-source' }
}
