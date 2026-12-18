import test from 'node:test'
import assert from 'node:assert/strict'
import { ALBUM_CONFIDENCE, FOLDER_BACKING, albumCandidates, consensusArtist } from '../shared/album-inference.js'
import { SUGGEST_FROM, compareField } from '../shared/field-comparison.js'

const values = (candidates) => candidates.map((item) => [item.value, item.rule])

test('a missing artist is the album artist, surer when the folder names the act too', () => {
  assert.deepEqual(values(albumCandidates({ artist: '', albumartist: 'Velo Marquee', dir: '/m/Mixed/Dawn' })), [
    ['Velo Marquee', 'album-artist'],
  ])
  const [named] = albumCandidates({
    artist: '[Unknown Artist]',
    albumartist: 'Velo Marquee',
    dir: '/m/Velo Marquee/Dawn',
  })
  assert.deepEqual(
    [named.rule, named.confidence],
    ['album-artist+folder', Math.round((ALBUM_CONFIDENCE['album-artist'] + FOLDER_BACKING) * 100) / 100],
  )
  assert.equal(named.bulk, false, 'an inference from the other tracks never decides a whole album')
  assert.equal(
    albumCandidates({ artist: '', albumartist: 'Mus', dir: '/m/Music/Dawn' })[0].rule,
    'album-artist',
    "'Music' does not name 'Mus'",
  )
  assert.deepEqual(
    albumCandidates({ artist: 'Ida Quell', albumartist: 'Velo Marquee' }),
    [],
    'an artist someone wrote stays',
  )
})

test('a compilation gives no act to its tracks', () => {
  assert.deepEqual(albumCandidates({ artist: '', albumartist: 'Various Artists' }), [])
  assert.deepEqual(
    albumCandidates({ artist: '', dir: '/m/Various Artists/Dawn', others: ['Velo', 'Velo', 'Velo'] }),
    [],
  )
  assert.deepEqual(
    albumCandidates({ artist: '', dir: '/m/Various_Artists/Dawn', others: ['Velo', 'Velo', 'Ida', 'Moss'] }),
    [],
  )
})

test('the act most other files agree on, spelled whole', () => {
  assert.equal(
    consensusArtist(['Velo & the Marquees', 'Velo & the Marquees', 'Velo & the Marquees feat. Ida', '']),
    'Velo & the Marquees',
  )
  assert.equal(consensusArtist(['Velo', 'Velo']), undefined, 'two files are no pattern')
  assert.equal(consensusArtist(['Velo', 'Ida Quell', 'Moss Arden', '']), undefined, 'one of four is no agreement')
  assert.equal(
    consensusArtist(['Velo feat. Ida', 'Velo feat. Moss', 'Velo feat. Arden']),
    undefined,
    'a guest credit is not proposed for another track',
  )
  assert.deepEqual(values(albumCandidates({ artist: '', dir: '/m/Dawn', others: ['Velo', 'Velo', 'Velo'] })), [
    ['Velo', 'album-consensus'],
  ])
})

test('a folder name alone never names the act, and a credited guest leaves the artist to the file', () => {
  assert.deepEqual(albumCandidates({ artist: '', dir: '/m/Velo Marquee - Dawn', others: ['', '', ''] }), [])
  assert.deepEqual(
    albumCandidates({ artist: '', albumartist: 'Velo Marquee', file: '/m/03 - Velo Marquee feat. Ida - Kite.mp3' }),
    [],
  )
  assert.deepEqual(albumCandidates({ artist: '', albumartist: 'Velo Marquee', title: 'Kite (ft. Ida)' }), [])
  assert.equal(
    albumCandidates({ artist: '', albumartist: 'Velo Marquee', file: '/m/03 - Rock and Roll.mp3' }).length,
    1,
    "'and' is no guest",
  )
})

test('an album-artist tag the other files contradict is not the act: a label or a conductor', () => {
  assert.deepEqual(
    albumCandidates({
      artist: '',
      albumartist: 'Quorn Records',
      dir: '/m/Quorn Records/Dawn',
      others: ['Velo', 'Ida Quell', 'Moss Arden'],
    }),
    [],
  )
  assert.deepEqual(
    albumCandidates({
      artist: '',
      albumartist: 'Velo',
      dir: '/m/Dawn/CD2',
      others: ['Ida Quell', 'Ida Quell', 'Ida Quell', ''],
    }),
    [],
  )
  assert.equal(albumCandidates({ artist: '', albumartist: 'Velo', others: ['Velo', 'Velo feat. Ida', ''] }).length, 1)
  for (const albumartist of ['Velo & Qelvix', 'Velo feat. Qélvix']) {
    assert.deepEqual(
      albumCandidates({ artist: '', albumartist, others: ['Velo', 'Velo', 'Velo'] }),
      [],
      `${albumartist} is more than the files say`,
    )
  }
  assert.deepEqual(
    albumCandidates({
      artist: '',
      albumartist: 'Velo',
      others: ['Velo & Ida feat. Moss', 'Velo & Ida feat. Arden', 'Velo & Ida'],
    }),
    [],
    'a duo with guests does not back one of its acts',
  )
})

test('a split album names no act, and a guest written without a space is still a guest', () => {
  assert.equal(consensusArtist(['Velo', 'Velo', 'Ida Quell', 'Ida Quell']), undefined)
  assert.deepEqual(
    albumCandidates({
      artist: '',
      dir: '/m/Velo & Ida Quell - Split',
      others: ['Velo', 'Velo', 'Ida Quell', 'Ida Quell'],
    }),
    [],
  )
  assert.deepEqual(albumCandidates({ artist: '', albumartist: 'Velo', file: '/m/03 - Velo feat.Ida - Kite.mp3' }), [])
  assert.deepEqual(albumCandidates({ artist: '', albumartist: 'Velo', file: '/m/01.Velo.feat.Qelvix.mp3' }), [])
  assert.deepEqual(albumCandidates({ artist: '', albumartist: 'Velo', file: '/m/01_Velo_feat_Qelvix.mp3' }), [])
})

test('a reading from the album is never enough for a whole album at once', () => {
  const cases = [
    {
      artist: '',
      albumartist: 'Velo Marquee',
      dir: '/m/Velo Marquee/Dawn',
      others: ['Velo Marquee', 'Velo Marquee', 'Velo Marquee'],
    },
    {
      artist: '[Unknown Artist]',
      dir: '/m/Velo Marquee - Dawn',
      others: ['Velo Marquee', 'Velo Marquee', 'Velo Marquee'],
    },
  ]
  for (const info of cases) {
    const [candidate] = albumCandidates(info)
    assert.ok(candidate.confidence < SUGGEST_FROM, `${candidate.rule} at ${candidate.confidence}`)
    const comparison = compareField(
      [
        { value: '[Unknown Artist]', sourceId: 'local', label: 'File tags', confidence: 0.6, basis: 'file-tags' },
        { ...candidate, sourceId: 'tagsmith', label: 'Kept rules', basis: 'local-files' },
      ],
      '[Unknown Artist]',
    )
    assert.deepEqual([comparison.suggested, comparison.confident], [candidate.value, false])
  }
})
