import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  RELEASE_BASIS,
  albumReleaseCandidates,
  releaseCandidates,
  wantsRelease,
} from '../shared/release-suggestions.js'
import { SUGGEST_FROM, compareField } from '../shared/field-comparison.js'
import { reduceRelease } from './musicbrainz.js'

// Invented names only. Lengths in seconds on the album, in milliseconds on a release, as each side keeps them.
const SECONDS = [201, 187, 244, 173, 219]
const TITLES = ['Kite', 'Moss', 'Low Tide', 'Fern', 'Dawn']
const MS = 1000
const album = (titles = TITLES, seconds = SECONDS) => ({
  title: 'Tidewater',
  artist: 'Velo',
  tracks: titles.map((title, index) => ({
    id: `asset:${index}`,
    title,
    artist: 'Velo',
    duration: seconds[index],
    track: index + 1,
  })),
})
const release = ({
  id = 'r1',
  group = 'g1',
  artist = 'Velo',
  titles = TITLES,
  seconds = SECONDS,
  credits = [],
} = {}) => ({
  id,
  title: 'Tidewater',
  artist,
  releaseGroupId: group,
  media: [
    {
      position: 1,
      tracks: titles.map((title, index) => ({
        position: index + 1,
        title,
        artist: credits[index] ?? artist,
        length: seconds[index] * MS,
        recordingId: `${id}-${index}`,
      })),
    },
  ],
})
const placeholder = (index, titles = TITLES) => titles.map((title, at) => (at === index ? `Track ${index + 1}` : title))

test("a track whose title says nothing takes its release's title at its number, told by the album's titled tracks", () => {
  const shown = album(placeholder(3))
  const own = shown.tracks[3]
  assert.equal(wantsRelease(shown, own), true)
  const [title, ...rest] = releaseCandidates(shown, own, [release()])
  assert.deepEqual([title.field, title.value, title.basis, title.bulk], ['title', 'Fern', RELEASE_BASIS, false])
  assert.deepEqual(rest, [], 'the artist says something already')
  assert.equal(wantsRelease(shown, shown.tracks[0]), false, 'a track with a title is not asked about by its album')
})

test('with too few titles, the numbers and lengths of the whole tracklist tell the release', () => {
  const blank = album(TITLES.map((_, index) => `Track ${index + 1}`))
  const own = blank.tracks[2]
  assert.deepEqual(
    releaseCandidates(blank, own, [release()]).map((item) => item.value),
    ['Low Tide'],
  )
  const off = release({ seconds: SECONDS.map((value) => value + 20) })
  assert.deepEqual(releaseCandidates(blank, own, [off]), [], 'lengths that disagree tell nothing')
  const ownOff = release({ seconds: SECONDS.map((value, index) => (index === 2 ? value + 20 : value)) })
  assert.deepEqual(releaseCandidates(blank, own, [ownOff]), [], "the track's own length must fit its slot")
  const mostOff = release({ seconds: SECONDS.map((value, index) => (index === 2 ? value : value + 20)) })
  assert.deepEqual(releaseCandidates(blank, own, [mostOff]), [], 'one length that fits is not a tracklist')
  assert.deepEqual(
    releaseCandidates(blank, own, [release(), release({ id: 'r2', group: 'g2', artist: 'Ida' })]),
    [],
    'two release groups as long',
  )
})

test('two albums that fit as well name nothing, and editions name a title only where they agree', () => {
  const shown = album(placeholder(3))
  const own = shown.tracks[3]
  assert.deepEqual(
    releaseCandidates(shown, own, [release(), release({ id: 'r2', group: 'g2' })]),
    [],
    'two release groups',
  )
  const deluxe = release({ id: 'r2', titles: [...TITLES, 'Bonus'], seconds: [...SECONDS, 199] })
  assert.deepEqual(
    releaseCandidates(shown, own, [release(), deluxe]).map((item) => item.value),
    ['Fern'],
    'an edition with a bonus track agrees',
  )
  const blank = album(TITLES.map((_, index) => `Track ${index + 1}`))
  const reordered = release({ id: 'r2', titles: ['Kite', 'Moss', 'Fern', 'Low Tide', 'Dawn'] })
  assert.deepEqual(
    releaseCandidates(blank, blank.tracks[3], [release(), reordered]),
    [],
    'editions that disagree at its number',
  )
})

test('a release names the act of a track that has none, unless it is various artists, and never album-wide', () => {
  const shown = album(placeholder(1))
  const own = { ...shown.tracks[1], artist: '[Unknown Artist]' }
  shown.tracks[1] = own
  const named = releaseCandidates(shown, own, [release()])
  assert.deepEqual(
    named.map((item) => [item.field, item.value]),
    [
      ['title', 'Moss'],
      ['artist', 'Velo'],
    ],
  )
  assert.deepEqual(
    releaseCandidates(shown, own, [release({ artist: 'Various Artists' })]).map((item) => item.field),
    ['title'],
  )
  const field = compareField(
    [
      { value: 'Track 2', sourceId: 'local', label: 'File tags', confidence: 0.6, basis: 'file-tags' },
      { ...named[0], sourceId: 'musicbrainz', label: 'MusicBrainz' },
    ],
    'Track 2',
  )
  assert.deepEqual([field.suggested, field.confident], ['Moss', false])
  assert.ok(named[0].confidence >= SUGGEST_FROM)
})

test('the album is asked once by its title and act, and only the first releases found are fetched', async () => {
  const asked = [],
    fetched = []
  const provider = {
    async searchReleases(query) {
      asked.push(query)
      return ['r1', 'r2', 'r3', 'r4']
    },
    async release(id) {
      fetched.push(id)
      return id === 'r1' ? release() : undefined
    },
  }
  const shown = album(placeholder(3))
  assert.deepEqual(
    (await albumReleaseCandidates(provider, shown, shown.tracks[3])).map((item) => item.value),
    ['Fern'],
  )
  assert.deepEqual(asked, [{ title: 'Tidewater', artist: 'Velo' }])
  assert.deepEqual(fetched, ['r1', 'r2', 'r3'])
  const various = { ...shown, artist: 'Various Artists' }
  await albumReleaseCandidates(provider, various, various.tracks[3])
  assert.deepEqual(
    asked.at(-1),
    { title: 'Tidewater', artist: undefined },
    'various artists is not an act to search by',
  )
  assert.deepEqual(await albumReleaseCandidates(provider, { ...shown, title: '[Unknown Album]' }, shown.tracks[3]), [])
})

test('a shorter release that holds the same titled tracks, or a disc the track may not be on, names nothing', () => {
  const shown = album(placeholder(3))
  const own = shown.tracks[3]
  const single = release({ id: 'r9', group: 'g9', titles: TITLES.slice(0, 3), seconds: SECONDS.slice(0, 3) })
  assert.deepEqual(
    releaseCandidates(shown, own, [release(), single]).map((item) => item.value),
    ['Fern'],
    'a fourth titled track tells the album',
  )
  const three = album(TITLES.map((title, index) => (index < 3 ? title : `Track ${index + 1}`)))
  assert.deepEqual(
    releaseCandidates(three, three.tracks[3], [release(), single]),
    [],
    'three titled tracks both hold leave it unknown',
  )
  const twoDiscs = {
    ...release(),
    media: [
      { position: 1, tracks: [{ position: 4, title: 'Other', length: SECONDS[3] * MS }] },
      { ...release().media[0], position: 2 },
    ],
  }
  assert.deepEqual(
    releaseCandidates(shown, own, [twoDiscs]).map((item) => item.value),
    ['Fern'],
    'the disc the titled tracks lie on',
  )
  const split = {
    ...twoDiscs,
    media: [
      {
        position: 1,
        tracks: [...release().media[0].tracks.slice(0, 2), { position: 4, title: 'Other', length: SECONDS[3] * MS }],
      },
      {
        position: 2,
        tracks: release()
          .media[0].tracks.slice(2)
          .map((track, index) => ({ ...track, position: index + 1 })),
      },
    ],
  }
  assert.deepEqual(
    releaseCandidates(
      { ...shown, tracks: shown.tracks.map((track, index) => (index < 2 ? track : { ...track, track: index - 1 })) },
      { ...own, track: 2 },
      [split],
    ),
    [],
    'titled tracks on two discs leave its disc unknown',
  )
})

test('a rival album that names the track otherwise leaves it unknown, and lengths on two discs tell neither', () => {
  const shown = album(placeholder(3))
  const own = shown.tracks[3]
  // Six tracks, the fourth a placeholder: the right release holds four of the five titled ones, a rival all five.
  const six = album([...placeholder(3), 'More'], [...SECONDS, 205])
  const right = release({ titles: [...TITLES, 'Last'], seconds: [...SECONDS, 205] })
  const rival = release({
    id: 'r8',
    group: 'g8',
    titles: [...TITLES.slice(0, 3), 'Other', 'Dawn', 'More'],
    seconds: [...SECONDS, 205],
  })
  assert.deepEqual(
    releaseCandidates(six, six.tracks[3], [right]).map((item) => item.value),
    ['Fern'],
  )
  assert.deepEqual(
    releaseCandidates(six, six.tracks[3], [right, rival]),
    [],
    'the rival matched more but the other fits too and names it otherwise',
  )
  const blank = album(TITLES.map((_, index) => `Track ${index + 1}`))
  const twin = {
    ...release(),
    media: [
      release().media[0],
      {
        ...release().media[0],
        position: 2,
        tracks: release().media[0].tracks.map((track) => ({ ...track, title: `${track.title} Again` })),
      },
    ],
  }
  assert.deepEqual(releaseCandidates(blank, blank.tracks[3], [twin]), [], 'both discs as long')
})

test('a shorter release that fits and holds only tracks the album release holds does not hide the track', () => {
  const titles = [...TITLES, 'More']
  const seconds = [...SECONDS, 205]
  const shown = album(
    titles.map((title, index) => (index === 4 ? 'Track 5' : title)),
    seconds,
  )
  const firstFour = release({ id: 'r7', group: 'g7', titles: titles.slice(0, 4), seconds: seconds.slice(0, 4) })
  assert.deepEqual(
    releaseCandidates(shown, shown.tracks[4], [release({ titles, seconds }), firstFour]).map((item) => item.value),
    ['Dawn'],
  )
})

test("the act a release suggests is the track's own credit, not the one the compilation is filed under", () => {
  const shown = album(placeholder(1))
  const own = { ...shown.tracks[1], artist: '[Unknown Artist]' }
  shown.tracks[1] = own
  const artists = (releases) =>
    releaseCandidates(shown, own, releases)
      .filter((item) => item.field === 'artist')
      .map((item) => item.value)
  assert.deepEqual(artists([release({ credits: ['Ida', 'Oslo'] })]), ['Oslo'])
  assert.deepEqual(
    artists([release({ credits: ['Ida', 'Oslo'] }), release({ id: 'r2', credits: ['Ida', 'Fern'] })]),
    [],
    'editions that credit it otherwise',
  )
  assert.deepEqual(artists([release({ credits: ['Ida', ''] })]), [], 'no credit is no act')
  const [track] = reduceRelease({
    id: 'r1',
    title: 'Tidewater',
    'artist-credit': [{ name: 'Ida' }],
    media: [
      { position: 1, tracks: [{ position: 1, title: 'Kite', 'artist-credit': [{ name: 'Oslo', joinphrase: '' }] }] },
    ],
  }).media[0].tracks
  assert.equal(track.artist, 'Oslo')
})

test('lengths alone tell nothing against the titles an album has, nor when two files share a number', () => {
  const shown = album(['Track 1', 'Kite', 'Track 3'], SECONDS)
  const own = shown.tracks[0]
  const seconds = SECONDS.slice(0, 3)
  assert.deepEqual(
    releaseCandidates(shown, own, [release({ titles: ['Moss', 'Kite', 'Fern'], seconds })]).map((item) => item.value),
    ['Moss'],
  )
  assert.deepEqual(
    releaseCandidates(shown, own, [release({ titles: ['Moss', 'Low Tide', 'Fern'], seconds })]),
    [],
    'its titled track is named otherwise there',
  )
  const untimed = album(['Track 1', 'Kite', 'Track 3', 'Track 4'], [SECONDS[0], undefined, SECONDS[2], SECONDS[3]])
  assert.deepEqual(
    releaseCandidates(untimed, untimed.tracks[0], [release()]),
    [],
    'a title another track has, whose length is unknown',
  )
  const doubled = album(['Track 1', 'Track 1', 'Track 2'], [SECONDS[0], SECONDS[0], SECONDS[1]])
  doubled.tracks[1].track = 1
  doubled.tracks[2].track = 2
  assert.deepEqual(
    releaseCandidates(doubled, doubled.tracks[2], [release()]),
    [],
    'two slots are too few to tell a release',
  )
})
