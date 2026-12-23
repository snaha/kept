import { readFile } from 'node:fs/promises'
import { gunzipSync } from 'node:zlib'
import { durationProposals, openDurationIndex } from './duration-index.js'
import { parentPort, workerData } from 'node:worker_threads'
import { FIELD_STATES, isMissing } from '../shared/song-rows.js'
import { MAX_TAG_LENGTH } from '../shared/catalog-projection.js'

const { instance } = await WebAssembly.instantiate(
  await readFile(new URL('./bin/title-recovery.wasm', import.meta.url)),
  {},
)
const { reserve, memory, process: recover, output, spelling, dictionary, artist_index: indexArtists } = instance.exports
const encoder = new TextEncoder()
const decoder = new TextDecoder()
const stem = (filename) => filename.replace(/\.[^.]+$/, '')

function inputsFor(rows) {
  const folders = new Map()
  return rows.map(({ filename, path, values, folderAlbum, inferredArtist }) => {
    if (!folders.has(path)) folders.set(path, folders.size)
    const { albumArtist, track } = values
    // Keep an accepted filename credit from changing the album pattern used
    // to recover the remaining titles. A confirmed correction still wins.
    const artist =
      inferredArtist &&
      stem(filename)
        .normalize('NFC')
        .split(/ [-–—] /)
        .includes(values.artist)
        ? undefined
        : values.artist
    const album = folderAlbum ? undefined : values.album
    return {
      folder: folders.get(path),
      stem: stem(filename),
      track: Number.isSafeInteger(track) && track > 0 ? track : undefined,
      artist,
      album_artist: albumArtist,
      album,
      credits: [artist, albumArtist, album].filter(Boolean),
    }
  })
}

function copy(bytes) {
  const pointer = reserve(bytes.length)
  new Uint8Array(memory.buffer, pointer, bytes.length).set(bytes)
}

function run(operation, inputs) {
  copy(encoder.encode(JSON.stringify(inputs)))
  const length = operation()
  if (!length) throw new Error('Could not read the album')
  return JSON.parse(decoder.decode(new Uint8Array(memory.buffer, output(), length)))
}

const artistReasons = new Map([
  ['album_pair', 'Tagged siblings and indexed title agree'],
  ['album_consensus', 'Same artist on tagged album tracks'],
  ['folder_pair', 'Indexed title and repeated artist in folder'],
  ['public_artist', 'Artist in offline index'],
  ['local_artist', 'Artist in your library'],
  ['recording_pair', 'Artist and title in offline index'],
  ['recurring_credit', 'Repeated artist in folder'],
  ['check_credit', 'Check credited artists'],
])

function proposal(row, result) {
  const { filename, values, recoverable } = row
  if (!recoverable) return
  const before = values.title ?? ''
  const { numeric, series, decoded, credit_title, supported, split, album_title, candidate } = result
  const source = artistReasons.get(split?.evidence)
  const media = split?.evidence === 'media_suffix'
  const splitReason =
    source ??
    (media ? 'Media label removed' : split?.evidence === 'reversed' ? 'Reversed artist and title' : 'Artist and title')
  const options = [
    [numeric ?? series, 'Track sequence', 'supported'],
    [decoded, 'Text encoding', 'review'],
    [!supported && credit_title, 'Album and artist', 'supported'],
    [
      !supported && split && !split.ambiguous && !isMissing('artist', split.artist) && split.title,
      splitReason,
      media || source ? 'supported' : 'review',
      false,
    ],
    [!supported && album_title, 'Album filenames', 'supported'],
    [supported && candidate, 'Track number', 'supported'],
  ]
  for (const [value, reason, tier = 'review', refine = true] of options)
    if (
      value &&
      value.length <= MAX_TAG_LENGTH &&
      value.normalize('NFC') !== before.normalize('NFC') &&
      !isMissing('title', value)
    )
      return { item: { assetId: row.assetId, field: 'title', filename, before, value, reason, tier }, refine }
}

// Only refine supported titles. Never infer a different credit or remove a
// version suffix using a dictionary or a lyric heading.
let loaded = false
async function restore(candidates) {
  if (!candidates.length) return
  if (!loaded && candidates.length > 2) {
    copy(gunzipSync(await readFile(new URL('./title-recovery/data/hu.tsv.gz', import.meta.url))))
    dictionary()
    loaded = true
  }
  const fixes = run(
    spelling,
    candidates.map(({ input }) => input),
  )
  for (const [index, { spelling: revised, heading }] of fixes.entries()) {
    const value = heading ?? revised
    const { item } = candidates[index]
    if (!value || value.length > MAX_TAG_LENGTH || isMissing('title', value)) continue
    item.value = value
    item.tier = 'review'
    item.reason = heading ? 'Matching lyric heading' : 'Album spelling'
  }
}

function artistProposal(row, result, title) {
  const hint = result.artist_hint
  if (!row.artistEligible || !hint || isMissing('artist', hint.artist) || hint.artist.length > MAX_TAG_LENGTH) return
  const expected = row.recoverable ? title?.value : row.values.title
  const fold = (value) => value.trim().normalize('NFC').toLowerCase()
  if (!expected || fold(expected) !== fold(hint.title)) return
  // An inferred title from this same filename cannot confirm its direction.
  if (hint.evidence === 'filename' && (row.recoverable || row.states?.title === 'suggested')) return
  return artistItem(row, hint)
}

function artistItem(row, hint) {
  return {
    assetId: row.assetId,
    filename: row.filename,
    field: 'artist',
    before: row.values.artist ?? '',
    value: hint.artist,
    reason:
      artistReasons.get(hint.evidence) ??
      (hint.evidence === 'reversed' ? 'Reversed artist and title' : 'Artist from filename'),
    tier: ['recording_pair', 'album_pair'].includes(hint.evidence) ? 'supported' : 'review',
  }
}

function addArtists(rows, inputs, results, items) {
  const titles = new Map(items.map((item) => [item.assetId, item]))
  const context = rows.map((row, i) => {
    const proposed = titles.get(row.assetId)
    const direct = artistProposal(row, results[i], proposed)
    if (direct) items.push(direct)
    const trusted = (field) => row.states?.[field] !== FIELD_STATES.suggested
    const tagged = !row.recoverable && trusted('title') && !isMissing('title', row.values.title)
    const { folder, stem, artist, album_artist } = inputs[i]
    // Never reinterpret a competing filename credit as a bare title.
    const numbered = tagged && results[i].supported && results[i].candidate === row.values.title
    const plain = !results[i].artist_hint && (!/ [-–—|] /.test(stem) || numbered)
    return {
      folder,
      artist: trusted('artist') && !isMissing('artist', artist) ? artist : undefined,
      album_artist: trusted('albumArtist') ? album_artist : undefined,
      matched: direct?.tier === 'supported' ? direct.value : undefined,
      title: tagged ? row.values.title : (proposed?.value ?? stem),
      tagged_title: tagged,
      target: Boolean(row.artistEligible && !direct && plain && (tagged || row.recoverable)),
    }
  })
  if (!context.some((input) => input.target)) return
  const hints = run(instance.exports.album_artists, context)
  for (const [i, hint] of hints.entries()) {
    if (hint && !isMissing('artist', hint.artist) && hint.artist.length <= MAX_TAG_LENGTH)
      items.push(artistItem(rows[i], hint))
  }
}

let durationIndex
let triedIndex = false
function matchDurations(bytes, count, width, ordered) {
  copy(bytes)
  const length = instance.exports.durations(count, width, ordered)
  return JSON.parse(decoder.decode(new Uint8Array(memory.buffer, output(), length)))
}

function addDurations(rows, items) {
  try {
    if (!triedIndex) {
      triedIndex = true
      durationIndex = openDurationIndex(workerData?.durationIndex)
    }
    if (durationIndex) items.push(...durationProposals(durationIndex, matchDurations, rows, items))
  } catch {
    durationIndex?.close()
    durationIndex = undefined
    console.warn('Offline album index unavailable. Reinstall the duration pack.')
  }
}

let indexed = false
async function review({ rows, ...album }, library) {
  rows.sort(
    (a, b) => a.values.disc - b.values.disc || a.values.track - b.values.track || a.filename.localeCompare(b.filename),
  )
  const inputs = inputsFor(rows)
  const needsAlbumIndex = library && rows.some((row) => row.artistEligible) && inputs.some((input) => input.artist)
  if (!indexed && (needsAlbumIndex || inputs.some((input) => !input.artist && / [-–—] /.test(input.stem)))) {
    copy(gunzipSync(await readFile(new URL('./title-recovery/data/artists.txt.gz', import.meta.url))))
    indexArtists(0)
    copy(await readFile(new URL('./title-recovery/data/artist-pairs.bin', import.meta.url)))
    instance.exports.artist_pairs()
    indexed = true
  }
  const results = run(recover, inputs)
  const items = []
  const candidates = []
  for (const [i, row] of rows.entries()) {
    const proposed = proposal(row, results[i])
    if (!proposed) continue
    const { item, refine } = proposed
    // Artist edits can be undone separately and compilation tags can name
    // someone else. Only strip a track number automatically. Anything that
    // removes words from the filename needs explicit review.
    if (library && item.tier === 'supported') {
      const original = (item.before || inputs[i].stem).normalize('NFC')
      const title = item.value.normalize('NFC')
      const prefix = original.slice(0, -title.length)
      if (!refine || !original.endsWith(title) || !/^\s*[(\[]?\d+[)\]]?[\s._–—-]+$/u.test(prefix)) item.tier = 'review'
    }
    items.push(item)
    if (!refine) continue
    const { folder, stem, album = '', artist = '' } = inputs[i]
    candidates.push({ item, input: { folder, stem, album, artist, value: item.value, heading: row.heading } })
  }
  await restore(candidates)
  if (library) {
    addArtists(rows, inputs, results, items)
    addDurations(rows, items)
  }
  const { values, folder } = rows[0]
  return {
    ...album,
    items: items.filter((item) => item.before.normalize('NFC') !== item.value.normalize('NFC')),
    name: values.album || folder || 'Unknown album',
    artist: values.albumArtist,
    fromFolder: rows.every((row) => row.folderAlbum),
  }
}

parentPort.on('message', async ({ id, method, args }) => {
  try {
    const value = []
    if (method === 'close') durationIndex?.close()
    else if (method === 'artists') {
      copy(encoder.encode(args.filter((name) => name && !/[\r\n]/.test(name) && !isMissing('artist', name)).join('\n')))
      indexArtists(1)
    } else
      for (const album of args) {
        const result = await review(album, method === 'library')
        if (result.items.length) value.push(result)
      }
    parentPort.postMessage({ id, value })
  } catch {
    parentPort.postMessage({ id, error: 'Could not recover titles from this album.' })
  }
})
