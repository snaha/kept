import path from 'node:path'
import { MUSICBRAINZ_SOURCE_ID } from '../../shared/reconstruct.js'
import { TAGSMITH_SOURCE_ID, musicbrainzCandidates, tagsmithCandidates } from '../../shared/suggestion-sources.js'
import { createMusicBrainz } from '../musicbrainz.js'
import { proposeForFile } from '../tagsmith-suggest.js'

// One source's answer for one track: payload { sourceId, title, artist, duration, online, roots, location, appVersion },
// prepared by the main process when the job is claimed (track-suggestions.js). It shares the
// reconstruction's process, the only one that opens a socket, so MusicBrainz sees one request a
// second from Kept, whoever asks. Result: { query, candidates } to keep, or { skipped } to keep nothing.
// What leaves this computer: the title and the artist, to MusicBrainz, and only when allowed.
export const SUGGESTION_REQUEST_BUDGET = 2

export default async ctx => {
  const { sourceId, title, artist, duration, online, roots = {}, location, appVersion, query } = ctx.payload
  if (sourceId === MUSICBRAINZ_SOURCE_ID) {
    if (!online) return { skipped: 'not-permitted' }
    if (!title || !artist) return { skipped: 'no-query' }
    const provider = createMusicBrainz({ appVersion, signal: ctx.signal, budget: SUGGESTION_REQUEST_BUDGET })
    return { query, candidates: musicbrainzCandidates(await provider.matchRecordings({ title, artist }), { duration }) }
  }
  if (sourceId === TAGSMITH_SOURCE_ID) {
    const root = location?.available ? roots[location.sourceId] : undefined
    if (!root) return { skipped: 'unavailable' }
    const changes = await proposeForFile(path.join(root, ...location.path.split('/')), { rest: ctx.rest, signal: ctx.signal })
    return changes === undefined ? { skipped: 'unavailable' } : { query, candidates: tagsmithCandidates(changes) }
  }
  return { skipped: 'unknown-source' }
}
