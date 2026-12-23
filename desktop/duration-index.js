import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { inflateSync } from 'node:zlib'
import { MAX_TAG_LENGTH } from '../shared/catalog-projection.js'
import { isMissing } from '../shared/song-rows.js'

const MIN_TRACKS = 5
const MAX_TRACKS = 100
const PARTIAL_MIN = 9
const MAX_CANDIDATES = 64
const MAX_LABEL_BYTES = 16 * 1024 * 1024
const DECISECONDS = 10
const MAX_DURATION = 65535
const VERSION = 1

// Only the title worker opens this optional index. Missing or damaged packs
// leave the filename proposals intact. No catalog data is sent to a service.
export function openDurationIndex(file) {
  if (!file || !existsSync(file)) return
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    db.exec('PRAGMA trusted_schema=OFF')
    if (db.prepare('PRAGMA user_version').get().user_version !== VERSION) throw new Error('Unsupported duration pack')
    const blocks = db.prepare('SELECT id, width, durations FROM signatures WHERE width BETWEEN ? AND ?')
    const labels = db.prepare('SELECT payload FROM labels WHERE id=?')
    return {
      close: () => db.close(),
      lookup(rows, search) {
        const count = rows.length
        if (count < MIN_TRACKS || count > MAX_TRACKS) return []
        const ordered = rows.every((row, i) => row.values.track === i + 1)
        const query = Buffer.alloc(count * Uint16Array.BYTES_PER_ELEMENT)
        for (const [i, row] of rows.entries()) {
          const duration = Math.round(row.duration * DECISECONDS)
          if (!Number.isSafeInteger(duration) || duration <= 0 || duration > MAX_DURATION) return []
          query.writeUInt16LE(duration, i * Uint16Array.BYTES_PER_ELEMENT)
        }
        const gap = count >= PARTIAL_MIN ? 1 : 0
        const hits = []
        for (const { id, width, durations } of blocks.iterate(count - gap, count + gap)) {
          const matches = search(Buffer.concat([query, durations]), count, width, ordered)
          if (!matches || matches.length + hits.length > MAX_CANDIDATES) return []
          if (!matches.length) continue
          const entries = JSON.parse(inflateSync(labels.get(id).payload, { maxOutputLength: MAX_LABEL_BYTES }))
          for (const { index, positions } of matches) {
            const [album, tracks] = entries[index]
            if (tracks.length !== width) throw new Error('Invalid duration pack')
            hits.push({ album, tracks: positions.map((position) => tracks[position]) })
          }
        }
        return hits
      },
    }
  } catch (error) {
    db.close()
    throw error
  }
}

function consensus(values) {
  const [first] = values
  if (typeof first !== 'string' || !first.trim() || first.length > MAX_TAG_LENGTH) return
  if (values.every((value) => value === first)) return first.trim()
}

export function durationProposals(index, search, rows, items) {
  const groups = Map.groupBy(rows, (row) => JSON.stringify([row.path, row.values.disc]))
  const proposals = []
  for (const group of groups.values()) {
    if (!group.some((row) => row.artistEligible || row.recoverable)) continue
    const hits = index.lookup(group, search)
    if (!hits.length) continue
    const album = consensus(hits.map((hit) => hit.album))
    for (const [i, row] of group.entries()) {
      const pair = hits.map((hit) => hit.tracks[i])
      const artist = consensus(pair.map((track) => track?.[0]))
      const title = consensus(pair.map((track) => track?.[1]))
      if (!title || !artist || isMissing('artist', artist) || isMissing('title', title)) continue
      const conflicts = (before, after) =>
        before && before.normalize('NFC').toLowerCase() !== after.normalize('NFC').toLowerCase()
      if (conflicts(row.values.artist, artist) || (!row.recoverable && conflicts(row.values.title, title))) continue
      const existing = items.filter((item) => item.assetId === row.assetId)
      if (existing.some((item) => conflicts(item.value, item.field === 'artist' ? artist : title))) continue
      for (const [field, value, eligible] of [
        ['artist', artist, row.artistEligible],
        ['title', title, row.recoverable],
      ]) {
        if (!eligible || existing.some((item) => item.field === field)) continue
        proposals.push({
          assetId: row.assetId,
          filename: row.filename,
          field,
          value,
          before: row.values[field] ?? '',
          tier: 'review',
          reason: album ? `Album durations · ${album}` : 'Matching album durations',
        })
      }
    }
  }
  return proposals
}
