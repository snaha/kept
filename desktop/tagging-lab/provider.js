// An invented MusicBrainz for the tagging lab, made from the lab library's truth and as imperfect as the real one:
// releases missing, editions with bonus tracks or another order, shorter releases of the same act and title that hold
// the album's first tracks (a sampler, a promo), albums of the same name by other acts (there even when the album is
// not), lengths a little off (now and then far off), a title written another way, and search results in no
// particular order. It answers the two questions Kept asks by
// album (searchReleases and release, musicbrainz.js) with the same shapes. No network; seeded, so a seed is one
// world. It knows each album by its truth, never by its damaged tags: what Kept must find, MusicBrainz has.
import { norm, sameArtist } from '../../shared/reconstruct-match.js'
import { random, tools } from './generate.js'

const PROVIDER_STREAM = 4243
// Shares of the lab's albums: not in MusicBrainz at all; with another edition; with an album of the same name by
// another act.
const MISSING_SHARE = 0.3
const EDITION_SHARE = 0.25
const SAME_NAME_SHARE = 0.1
// Of the albums found: a shorter release of the same act and title holding PARTIAL_MIN to PARTIAL_MAX first tracks.
const PARTIAL_SHARE = 0.1
const PARTIAL_MIN = 3
const PARTIAL_MAX = 5
// Of the tracks: a length off by up to JITTER_MS, or by FAR_MS_MIN to FAR_MS_MAX; a title written another way.
const JITTER_MS = 1500
const FAR_SHARE = 0.05
const FAR_MS_MIN = 20000
const FAR_MS_MAX = 40000
const RETITLED_SHARE = 0.05
const RETITLES = ['(Remastered)', '(Album Version)', '- Remastered']
const BONUS_TRACKS = 2
const MS_PER_SECOND = 1000
const EVEN = 0.5
const ID_DIGITS = 12

const mbid = (number) => `00000000-0000-4000-8000-${String(number).padStart(ID_DIGITS, '0')}`

// folders: the lab library's folders (generate.js). Returns { searchReleases, release, releases }.
export function inventedProvider(folders, seed) {
  const t = tools(random(seed * PROVIDER_STREAM + 1))
  let next = 0
  const releases = new Map()
  const add = (release) => {
    releases.set(release.id, release)
    return release
  }
  const length = (seconds) => {
    const off = t.chance(FAR_SHARE)
      ? (t.chance(EVEN) ? 1 : -1) * t.int(FAR_MS_MIN, FAR_MS_MAX)
      : t.int(-JITTER_MS, JITTER_MS)
    return Math.max(MS_PER_SECOND, Math.round(seconds * MS_PER_SECOND) + off)
  }
  // An album is its folders that hold numbered tracks of one album title: the discs of one multi-disc set together.
  const albums = new Map()
  for (const folder of folders) {
    if (folder.kind === 'dump' || folder.kind === 'copies') continue
    const [first] = folder.tracks
    if (!first?.truth.album) continue
    const key = `${folder.split}\n${first.truth.album}\n${first.tags.albumartist}`
    albums.set(key, [...(albums.get(key) ?? []), ...folder.tracks])
  }
  for (const tracks of albums.values()) {
    const [first] = tracks
    if (t.chance(SAME_NAME_SHARE)) {
      const artist = t.artist()
      add({
        id: mbid(next++),
        title: first.truth.album,
        artist,
        date: '',
        status: 'Official',
        releaseGroupId: mbid(next++),
        media: [
          {
            position: 1,
            tracks: tracks.map((track, index) => ({
              position: index + 1,
              recordingId: mbid(next++),
              length: length(t.seconds()),
              title: t.title(''),
              artist,
            })),
          },
        ],
      })
    }
    const missing = t.chance(MISSING_SHARE)
    const group = mbid(next++)
    const discs = [...new Set(tracks.map((track) => track.truth.disc || 1))].sort((a, b) => a - b)
    const media = discs.map((disc) => ({
      position: disc,
      tracks: tracks
        .filter((track) => (track.truth.disc || 1) === disc)
        .sort((a, b) => a.truth.track - b.truth.track)
        .map((track) => ({
          position: track.truth.track,
          recordingId: mbid(next++),
          length: length(track.duration),
          title: t.chance(RETITLED_SHARE) ? `${track.truth.title} ${t.pick(RETITLES)}` : track.truth.title,
          artist: track.truth.artist,
        })),
    }))
    const release = {
      id: mbid(next++),
      title: first.truth.album,
      artist: first.tags.albumartist,
      date: '',
      status: 'Official',
      releaseGroupId: group,
      media,
    }
    // A shorter release of the same act and title, there even when the album is not.
    if (t.chance(PARTIAL_SHARE)) {
      const held = media[0].tracks.slice(0, t.int(PARTIAL_MIN, PARTIAL_MAX))
      add({
        ...release,
        id: mbid(next++),
        releaseGroupId: mbid(next++),
        media: [
          { position: 1, tracks: held.map((track) => ({ ...track, length: length(track.length / MS_PER_SECOND) })) },
        ],
      })
    }
    if (missing) continue
    add(release)
    if (t.chance(EDITION_SHARE)) {
      // A deluxe edition with bonus tracks at the end, or one in another order: the same group, another tracklist.
      const deluxe = t.chance(EVEN)
      const edited = media.map((medium) => {
        const listed = medium.tracks.map((track) => ({ ...track }))
        if (deluxe)
          for (let bonus = 1; bonus <= BONUS_TRACKS; bonus++)
            listed.push({
              position: listed.length + 1,
              recordingId: mbid(next++),
              length: length(t.seconds()),
              title: t.title(''),
              artist: release.artist,
            })
        else if (listed.length > 1) {
          // Two tracks trade places, each with its own length and recording.
          const a = t.int(0, listed.length - 1),
            b = (a + 1) % listed.length
          ;[listed[a], listed[b]] = [
            { ...listed[b], position: listed[a].position },
            { ...listed[a], position: listed[b].position },
          ]
        }
        return { ...medium, tracks: listed }
      })
      add({ ...release, id: mbid(next++), media: edited })
    }
  }
  const all = [...releases.values()]
  // The order a search lists its results in, drawn once per world.
  const rank = new Map(all.map((release) => [release.id, t.int(0, all.length)]))
  return {
    // As the real search with an artist clause: releases of this title by this act; without one, of this title.
    async searchReleases({ title, artist }) {
      return all
        .filter(
          (release) =>
            norm(release.title) === norm(title) && (artist === undefined || sameArtist(release.artist, artist)),
        )
        .sort((a, b) => rank.get(a.id) - rank.get(b.id))
        .map((release) => release.id)
    },
    async release(id) {
      return releases.get(id)
    },
    releases: all,
  }
}
