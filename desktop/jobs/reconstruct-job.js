import path from 'node:path'
import { MUSICBRAINZ_SOURCE_ID, runLadder } from '../../shared/reconstruct.js'
import { createSoundMatcher } from '../sound-matcher.js'
import { createEmbeddedReader } from '../embedded-tags.js'
import { cacheOf, createMusicBrainz } from '../musicbrainz.js'

// One run of the reconstruction ladder over an album-sized cluster. payload: { cluster, roots },
// prepared by the main process when the job is claimed (reconstruct-jobs.js). Files are only read.
// The network is touched only by the MusicBrainz client, which the ladder calls only for a source
// the user permitted. AcoustID is asked with fingerprints, last, about an album nothing else could name.
export default async (ctx) => {
  const { appVersion, cluster, roots = {}, sound } = ctx.payload
  const reader = await createEmbeddedReader()
  const fileOf = (track) =>
    track.available && roots[track.sourceId] ? path.join(roots[track.sourceId], ...track.path.split('/')) : undefined
  const cache = cacheOf(cluster.cache)
  // Nothing is asked about an album whose files are all away.
  const here = cluster.tracks.some((track) => track.albumId === cluster.seed && track.available)
  const provider =
    here && cluster.permissions?.[MUSICBRAINZ_SOURCE_ID]?.status === 'permitted'
      ? createMusicBrainz({ appVersion, cache, signal: ctx.signal })
      : undefined
  const matcher =
    here && sound
      ? createSoundMatcher({ ...sound, known: cluster.heard, rest: ctx.rest, signal: ctx.signal, appVersion })
      : undefined
  const result = await runLadder(cluster, {
    rest: ctx.rest,
    readEmbedded:
      reader &&
      (async (track) => {
        const file = fileOf(track)
        return file ? reader(file) : undefined
      }),
    provider,
    listen: matcher && ((track) => matcher.match({ assetId: track.assetId, file: fileOf(track) })),
    cachedProvider: createMusicBrainz({ cache, offline: true }),
  })
  return {
    ...result,
    version: cluster.version,
    albumIds: cluster.albums.map((album) => album.id),
    cache: provider?.fresh() ?? [],
    heard: matcher?.fresh() ?? [],
  }
}
