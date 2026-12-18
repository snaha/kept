// Songs recognised by their sound: what an AcoustID answer says. Pure. The fingerprint is
// made by desktop/sound-matcher.js, which also asks. Types: sound-match.d.ts.

// A fingerprint this close is the same recording. Below it the answer is not used at all.
export const SOUND_MIN_SCORE = 0.9
export const SOUND_MAX_RECORDINGS = 20
export const SOUND_MAX_RELEASES = 50
const MS_PER_SECOND = 1000
const isText = (value) => typeof value === 'string' && value.trim().length > 0
const isPositive = (value) => typeof value === 'number' && Number.isFinite(value) && value > 0

const creditOf = (artists) =>
  (artists ?? [])
    .map((artist, at, all) => `${artist?.name ?? ''}${artist?.joinphrase ?? (at < all.length - 1 ? ', ' : '')}`)
    .join('')
    .trim()

// An answer reduced to what is used: [{ score, recordings: [{ id, title?, artist?, length?, sources, releases }] }], best first.
export function reduceSoundMatches(body) {
  return (body?.results ?? [])
    .filter((result) => isPositive(result?.score))
    .sort((a, b) => b.score - a.score)
    .map((result) => ({
      score: Math.min(result.score, 1),
      recordings: (result.recordings ?? [])
        .filter((recording) => isText(recording?.id))
        .slice(0, SOUND_MAX_RECORDINGS)
        .map((recording) => ({
          id: recording.id,
          ...(isText(recording.title) ? { title: recording.title.trim() } : {}),
          ...(creditOf(recording.artists) ? { artist: creditOf(recording.artists) } : {}),
          ...(isPositive(recording.duration) ? { length: Math.round(recording.duration * MS_PER_SECOND) } : {}),
          sources: isPositive(recording.sources) ? recording.sources : 1,
          releases: (recording.releases ?? [])
            .map((release) => release?.id)
            .filter(isText)
            .slice(0, SOUND_MAX_RELEASES),
        })),
    }))
}

// The recordings a song certainly is: those of the best match, when it is close enough.
export const heardRecordings = (matches) => (matches?.[0]?.score >= SOUND_MIN_SCORE ? matches[0].recordings : [])

// The one recording a song is, or undefined when the match names several.
export const heardRecording = (matches) => {
  const found = heardRecordings(matches)
  return found.length === 1 ? found[0].id : undefined
}
// The releases that hold it.
export const heardReleases = (matches) => [
  ...new Set(heardRecordings(matches).flatMap((recording) => recording.releases)),
]
