// MusicBrainz by album: a track whose title says nothing is named by the release its album's other tracks identify.
// The album's tracks that have a title find the release (the same acceptance policy as album reconstruction,
// reconstruct-match.js); the track takes the title the release has at its number, when its length agrees. Shared by
// the suggestion job and the tagging lab, so the lab measures what the app does. Types: release-suggestions.d.ts.
import {
  DURATION_SAME,
  MIN_COVERAGE,
  MIN_MATCHED,
  TITLE_MIN,
  evaluateRelease,
  isVarious,
  known,
  norm,
  releaseSlots,
  sameArtist,
  similarity,
} from './reconstruct-match.js'
import { MB_CONFIDENCE_CEILING, durationFactor } from './suggestion-sources.js'
import { isJunk } from './tag-repair.js'

// Releases fetched for one album at most, best search results first: with the search, the requests one track costs.
export const RELEASE_LOOKUPS = 3
// The basis of these answers: a release, one witness however many of its fields agree.
export const RELEASE_BASIS = 'musicbrainz-release'
// Seconds: a track this far off its slot's length is another take, whatever its number says.
const SLOT_VETO_SECONDS = 30
const MS_PER_SECOND = 1000
const PRECISION = 1000
const round = (value) => Math.round(value * PRECISION) / PRECISION

const witnesses = (album, own) => (album?.tracks ?? []).filter((track) => track.id !== own.id && !isJunk(track.title))
const timed = (album) => (album?.tracks ?? []).filter((track) => track.track !== undefined && track.duration > 0)
// Whether a track is asked about by its album: its title says nothing, its number is known, and its album has a
// title and enough tracks to tell its release, by their titles or by their numbers and lengths (the release
// policy's MIN_MATCHED).
export const wantsRelease = (album, own) =>
  Boolean(
    isJunk(own?.title) &&
    own.track !== undefined &&
    album &&
    known(album.title) &&
    !isJunk(album.title) &&
    (witnesses(album, own).length >= MIN_MATCHED || timed(album).length >= MIN_MATCHED),
  )

// How each release holds an album's tracklist by length alone, when too few of its tracks have a title: a release
// fits when, at the album's numbers, at least MIN_MATCHED of its tracks and MIN_COVERAGE of the album's last as long
// (DURATION_SAME), and none that has a title is named otherwise there. A tracklist's lengths are seldom another album's.
function fitsByLengths(album, releases) {
  const tracks = timed(album)
  return releases
    .map((release) => {
      const slots = releaseSlots(release)
      // A track with no disc fits by its number and length on one disc only: on two, it tells neither.
      const at = (track) =>
        slots.flatMap((slot, index) =>
          slot.position === track.track &&
          (track.disc === undefined || slot.disc === track.disc) &&
          slot.duration > 0 &&
          Math.abs(slot.duration - track.duration) <= DURATION_SAME
            ? [index]
            : [],
        )
      const pairs = tracks.flatMap((track) => {
        const found = at(track)
        return found.length === 1 ? [{ id: track.id, title: track.title, slot: found[0] }] : []
      })
      // Two files of one number fit one slot: one match.
      const matched = new Set(pairs.map((pair) => pair.slot)).size
      const contradicted = pairs.some(
        (pair) => !isJunk(pair.title) && similarity(pair.title, slots[pair.slot].title, true) < TITLE_MIN,
      )
      return { release, slots, assignment: { pairs }, matched, coverage: matched / tracks.length, contradicted }
    })
    .filter((fit) => fit.matched >= MIN_MATCHED && fit.coverage >= MIN_COVERAGE && !fit.contradicted)
}

// The slot of the track in one release that fits the album, or undefined. Its disc is its own, or else the one disc
// every matched track of the album lies on. By titles, a slot another track took is not this one's; by lengths, this
// one's own length must have fitted it.
function slotIn(fit, own, titled) {
  const discs = new Set(fit.assignment.pairs.map((pair) => fit.slots[pair.slot].disc))
  const disc = own.disc ?? (discs.size === 1 ? [...discs][0] : undefined)
  if (disc === undefined) return undefined
  const index = fit.slots.findIndex((slot) => slot.position === own.track && slot.disc === disc)
  const taken = fit.assignment.pairs.some((pair) => pair.slot === index && pair.id !== own.id)
  const fits = titled || fit.assignment.pairs.some((pair) => pair.slot === index && pair.id === own.id)
  return index < 0 || taken || !fits ? undefined : fit.slots[index]
}

// The candidates for one track from releases already fetched. album: { title, artist, tracks: [{ id, title,
// duration?, track?, disc? }] }, own: the track as one of them. releases: reduced releases (musicbrainz.js).
// The album's titled tracks tell which releases fit when there are enough of them (evaluateRelease, album
// reconstruction's acceptance policy); else its numbers and lengths do. Every release that holds as many of the
// album's tracks as the best one must be an edition of one release group (another album, a shorter release that
// holds the same tracks, leaves it unknown), and all of them must give the track the same title, or it gets none. Returns [{ field, value, confidence, basis, bulk }].
export function releaseCandidates(album, own, releases) {
  if (!wantsRelease(album, own)) return []
  const found = releases.filter(Boolean)
  const titled = witnesses(album, own).length >= MIN_MATCHED
  const fits = titled
    ? found
        .map((release) =>
          evaluateRelease({ title: album.title, artist: album.artist, tracks: witnesses(album, own) }, release),
        )
        .filter((fit) => fit.accepted)
    : fitsByLengths(album, found)
  if (!fits.length) return []
  const most = Math.max(...fits.map((fit) => fit.matched))
  const rivals = fits.filter((fit) => fit.matched === most)
  if (new Set(rivals.map((fit) => fit.release.releaseGroupId ?? fit.release.id)).size > 1) return []
  const slots = rivals.map((fit) => slotIn(fit, own, titled))
  const [slot] = slots
  if (!slot || slots.some((other) => !other || norm(other.title) !== norm(slot.title))) return []
  // Any other release that fits, however much less, must not name the track otherwise, and may say nothing of it
  // only as a shorter release of tracks the chosen one holds. A rival that names it otherwise leaves it unknown.
  const held = new Set(rivals.flatMap((fit) => fit.assignment.pairs.map((pair) => pair.id)))
  const contested = fits
    .filter((fit) => !rivals.includes(fit))
    .some((fit) => {
      const theirs = slotIn(fit, own, titled)
      return theirs ? norm(theirs.title) !== norm(slot.title) : !fit.assignment.pairs.every((pair) => held.has(pair.id))
    })
  if (contested) return []
  // By lengths, a title another track of the album already has is that track's.
  if (!titled && witnesses(album, own).some((track) => norm(track.title) === norm(slot.title))) return []
  if (own.duration > 0 && slot.duration > 0 && Math.abs(own.duration - slot.duration) >= SLOT_VETO_SECONDS) return []
  // As sure as a recording that matched with a full score, for the share of the album's tracks the release holds.
  const confidence = round(
    MB_CONFIDENCE_CEILING *
      Math.min(...rivals.map((fit) => fit.coverage)) *
      durationFactor(own.duration, slot.duration && slot.duration * MS_PER_SECOND),
  )
  // The track's own credit, never the release's: a compilation is credited to its curator.
  const { artist } = slot
  const oneAct = slots.every((other) => sameArtist(other.artist, artist))
  // Suggested track by track, never taken with a whole album at once: a release writes some titles its own way
  // ('Kite (Remastered)'), which the user sees one track at a time.
  return [
    { field: 'title', value: slot.title, confidence, basis: RELEASE_BASIS, bulk: false },
    ...(isJunk(own.artist) && oneAct && known(artist) && !isVarious(artist)
      ? [{ field: 'artist', value: artist, confidence, basis: RELEASE_BASIS, bulk: false }]
      : []),
  ]
}

// The releases a provider ({ searchReleases({ title, artist }), release(id) }, MusicBrainz's or the lab's) finds for
// an album: one search by its title and act, then the first RELEASE_LOOKUPS releases it names.
export async function albumReleases(provider, album) {
  const artist = known(album.artist) && !isVarious(album.artist) ? album.artist : undefined
  const ids = (await provider.searchReleases({ title: album.title, artist })).slice(0, RELEASE_LOOKUPS)
  const releases = []
  for (const id of ids) releases.push(await provider.release(id))
  return releases
}

// The question an album asks: what it sends (its title and act), so answers can be shared by its tracks.
export const albumQuery = (album) => JSON.stringify([album.title, album.artist])

// The album as an answer read it: what is sent and every track's shown title, act, length and number. An answer
// read by an album that now reads otherwise answered another question.
export const albumKey = (album) =>
  JSON.stringify([
    album.title,
    album.artist,
    album.tracks.map((track) => [track.id, track.title, track.artist, track.duration, track.track, track.disc]),
  ])

// The same, asking a provider.
export async function albumReleaseCandidates(provider, album, own) {
  return wantsRelease(album, own) ? releaseCandidates(album, own, await albumReleases(provider, album)) : []
}
