import test from 'node:test'
import assert from 'node:assert/strict'
import { compareField } from '../shared/field-comparison.js'
import { TEMPLATE_CONFIDENCE, folderTemplate, templateCandidates } from '../shared/file-template.js'

const folder = names => names.map(name => `/m/Dawn/${name}`)
const read = (info, others) => Object.fromEntries(templateCandidates({ title: '', artist: '', ...info, others }).map(item => [item.field, [item.value, item.confidence]]))

test('a folder pattern takes three other files, half of them alike', () => {
  assert.deepEqual(folderTemplate(['/m/01 - Kite.mp3', '/m/02 - Moss.mp3', '/m/03 - Low Tide.mp3']), { numbered: true, kind: 'title' })
  assert.deepEqual(folderTemplate(['/m/01 - Velo - Kite.mp3', '/m/02 - Velo - Moss.mp3', '/m/03 - Velo - Fern.mp3']), { numbered: true, kind: 'act-title', act: 'Velo' })
  assert.equal(folderTemplate(['/m/01 - Kite.mp3', '/m/02 - Moss.mp3']), undefined)
  assert.equal(folderTemplate(['/m/01 - Kite [Dawn].mp3', '/m/02 - Moss [Dawn].mp3', '/m/03 - Fern [Dawn].mp3']), undefined, 'a word every name shares is not a title')
  assert.equal(folderTemplate(['/m/01_Kite.mp3', '/m/02_Moss.mp3', '/m/03_Fern.mp3']), undefined, 'underscores are not read')
  assert.deepEqual(templateCandidates({ title: 'Track 4', artist: '', file: '/m/Dawn/04 - Sun_Light.mp3', others: ['/m/Dawn/01 - Kite.mp3', '/m/Dawn/02 - Moss.mp3', '/m/Dawn/03 - Fern.mp3'] }), [], 'nor is a file with them')
})

test("a title that says nothing is read from the file's name by its folder's pattern", () => {
  const others = folder(['01 - Kite.mp3', '02 - Moss.mp3', '03 - Low Tide.mp3'])
  assert.deepEqual(read({ title: 'Track 4', file: '/m/Dawn/04 - Words - Reprise.mp3' }, others).title, ['Words - Reprise', TEMPLATE_CONFIDENCE], "the folder's names have no act, so the dash is the title's")
  const acts = folder(['01 - Velo - Kite.mp3', '02 - Velo - Moss.mp3', '03 - Velo - Fern.mp3'])
  assert.deepEqual(read({ file: '/m/Dawn/04 - Velo feat. Ida - Words.mp3' }, acts), { title: ['Words', TEMPLATE_CONFIDENCE], artist: ['Velo feat. Ida', TEMPLATE_CONFIDENCE] })
  assert.deepEqual(read({ title: 'Track 4', file: '/m/Dawn/04 - Ida - Words.mp3' }, acts), {}, 'a name without the act does not fit')
})

test('a number the track tag contradicts is part of the title, and so is any number in an unnumbered folder', () => {
  const numbered = folder(['01 - Kite.mp3', '02 - Moss.mp3', '03 - Fern.mp3'])
  assert.deepEqual(read({ title: 'Track 4', track: '4', file: '/m/Dawn/99 - Words.mp3' }, numbered), {})
  assert.equal(read({ title: 'Track 4', track: '4', file: '/m/Dawn/04 - Words.mp3' }, numbered).title[0], 'Words', 'the track tag agrees')
  assert.equal(read({ title: 'Track 4', file: '/m/Dawn/04 - Words.mp3' }, numbered).title[0], 'Words', 'no track tag')
  assert.equal(read({ title: 'Track 4', file: '/m/Dawn/04 - 1979.mp3' }, numbered).title[0], '1979', 'a title that is a number')
  assert.equal(read({ title: 'Track 9', file: '/m/Dawn/Bonus Words.mp3' }, numbered).title[0], 'Bonus Words', 'an unnumbered bonus track')
  const plain = folder(['Kite.mp3', 'Moss.mp3', 'Fern.mp3'])
  assert.equal(read({ title: 'Track 4', file: '/m/Dawn/99 Words.mp3' }, plain).title[0], '99 Words')
})

test('a written title is never replaced, whatever the pattern says', () => {
  const names = folder(['01 - Velo - Kite.mp3', '02 - Velo - Moss.mp3', '03 - Velo - Fern.mp3'])
  const file = '/m/Dawn/04 - Velo - Sun.mp3'
  for (const title of ['Velo - Sun', 'Velo - SUN!', 'Sun (Live)']) assert.equal(read({ title, artist: 'Velo', file }, names).title, undefined, title)
  assert.equal(read({ title: 'Velo - Sun [320kbps]', artist: 'Velo', file: '/m/Dawn/04 - Velo - Sun [320kbps].mp3' }, names).title, undefined)
  assert.deepEqual(read({ title: 'Track 4', artist: 'Ida Quell', file }, names), { title: ['Sun', TEMPLATE_CONFIDENCE] }, 'a written artist stays')
})

test('any separator after the number or the act is the separator, and the title keeps its own', () => {
  const acts = folder(['01 – Velo – Kite.mp3', '02 – Velo – Moss.mp3', '03 – Velo – Fern.mp3'])
  assert.deepEqual(read({ file: '/m/Dawn/04 – Velo – Sun — Reprise.mp3' }, acts), { title: ['Sun — Reprise', TEMPLATE_CONFIDENCE], artist: ['Velo', TEMPLATE_CONFIDENCE] })
  const long = folder(['01 — Velo — Kite.mp3', '02 — Velo — Moss.mp3', '03 — Velo — Fern.mp3'])
  assert.equal(read({ title: 'Track 4', file: '/m/Dawn/04 — Velo — Sun.mp3' }, long).title[0], 'Sun', 'an em dash separates the act')
  const tilde = folder(['01 ~ Kite.mp3', '02 ~ Moss.mp3', '03 ~ Fern.mp3'])
  assert.equal(read({ title: 'Track 4', file: '/m/Dawn/04 ~ Sun.mp3' }, tilde).title[0], 'Sun')
})

test('a reading is never taken with a whole album at once, even when another source agrees', () => {
  const [reading] = templateCandidates({ title: 'Track 4', artist: 'Velo', file: '/m/04 - Fern.mp3', others: folder(['01 - Kite.mp3', '02 - Moss.mp3', '03 - Low Tide.mp3']) })
  const junk = { value: 'Track 4', sourceId: 'local', label: 'File tags', confidence: 0.6, basis: 'file-tags' }
  const own = { ...reading, sourceId: 'tagsmith', label: 'Kept rules', basis: 'local-files' }
  const weak = { value: 'Fern', sourceId: 'musicbrainz', label: 'MusicBrainz', confidence: 0.6, basis: 'musicbrainz' }
  const compared = compareField([junk, own, weak], 'Track 4')
  assert.deepEqual([reading.confidence, compared.suggested, compared.confident], [TEMPLATE_CONFIDENCE, 'Fern', false])
})

test('the act of a folder is weighed over every name, whichever comes first, and two acts name none', () => {
  const outlierFirst = ['01 - Ida - Kite.mp3', '02 - Velo - Moss.mp3', '03 - Velo - Fern.mp3', '04 - Velo - Dusk.mp3']
  assert.deepEqual(folderTemplate(outlierFirst), { numbered: true, kind: 'act-title', act: 'Velo' })
  assert.deepEqual(folderTemplate([...outlierFirst].reverse()), folderTemplate(outlierFirst))
  assert.equal(folderTemplate(['01 - Ida - Kite.mp3', '02 - Ida - Moss.mp3', '03 - Velo - Fern.mp3', '04 - Velo - Dusk.mp3']), undefined)
})

test('through the review, a placeholder title takes the reading and a written one with another act stays', async () => {
  const { folderCandidates } = await import('./tagsmith-suggest.js')
  const { compareField } = await import('../shared/field-comparison.js')
  const files = ['01 - Velo - Kite', '02 - Velo - Moss', '03 - Velo - Fern', '04 - Velo - Sun'].map((stem, index) => ({
    path: `/m/Dawn/${stem}.mp3`, tags: { title: index === 3 ? 'Track 4' : '', artist: '', track: '' }, extra: {}, raw: {}, duration: 0, pictures: [],
  }))
  const library = { classify: () => ({ class: 'album', stats: { identified: 0 } }), plan: () => ({ decisions: [] }), categorize: () => ({}), relPath: (roots, file) => file, propose: () => ({ files: [] }) }
  const local = folderCandidates(library, '/m/Dawn', files).get('/m/Dawn/04 - Velo - Sun.mp3')
  const of = field => local.filter(item => item.field === field).map(item => ({ ...item, sourceId: 'tagsmith', label: item.label ?? 'Tagsmith' }))
  const title = compareField([{ value: 'Track 4', sourceId: 'local', label: 'File tags', confidence: 0.6, basis: 'file-tags' }, ...of('title')], 'Track 4')
  assert.deepEqual([title.suggested, title.confident], ['Sun', false])
  const artist = compareField([{ value: '[Unknown Artist]', sourceId: 'navidrome', label: 'Navidrome', confidence: 0.6 }, ...of('artist')], '[Unknown Artist]')
  assert.equal(artist.suggested, 'Velo')
})
