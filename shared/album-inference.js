// The act of a track whose own artist tag says nothing, read from its album: the album-artist tag, or the artist
// most of the folder's other files agree on. A folder name never proposes an act by itself (a real library has
// folders named 'Music' or '2001 - Live'); it only corroborates one the files propose. Compilations are left alone:
// their tracks have acts of their own. These readings are a guess about one track from the others, so they stay below
// SUGGEST_FROM: suggested track by track, never taken with a whole album at once. Types: album-inference.d.ts.
import { SUGGEST_FROM } from './field-comparison.js'
import { norm, squash } from './reconstruct-match.js'
import { isJunk, PATTERN_FILES, PATTERN_SHARE } from './tag-repair.js'

// How sure each reading is. A folder that names the same act makes either reading surer, but never sure enough for
// a whole album: BELOW_ALBUM keeps every reading under SUGGEST_FROM.
export const ALBUM_CONFIDENCE = Object.freeze({ 'album-artist': 0.65, 'album-consensus': 0.6 })
export const FOLDER_BACKING = 0.05
const BELOW_ALBUM = 0.01
// The folders that may name an album's act: its own, its parent (Artist/Album) and, for a disc, the one above.
const FOLDER_DEPTH = 3
const DIGITS = 100
// A guest credited by name: 'feat. Ida', 'ft. Ida', 'featuring Ida'. Not '&' or 'and', which join a band's name.
const GUEST = /(?:^|[\s(\[_.-])(?:feat|ft|featuring)(?![\p{L}\p{N}])/iu
// The same, right at the start of the rest of a credit: 'Velo' + ' feat. Ida'.
const GUEST_NEXT = /^[\s(\[_.-]*(?:feat|ft|featuring)(?![\p{L}\p{N}])/iu
const VARIOUS = /^[\s_]*(?:various(?:[\s_]+artists)?|va|v\.a\.|compilation|soundtrack|ost)[\s_]*$/i

const said = (value) => typeof value === 'string' && !isJunk(value) && !VARIOUS.test(value)
// Another file's artist backs an act when it is that act, spelled alike, or that act with a guest of its own. Sharing
// a lead act is not enough: 'Velo' does not back 'Velo & Ida Quell'.
const backs = (value, act) => {
  const text = value.trim(),
    name = act.trim()
  return (
    squash(text) === squash(name) ||
    (text.toLowerCase().startsWith(name.toLowerCase()) && GUEST_NEXT.test(text.slice(name.length)))
  )
}

// The artist most of the other files agree on, in its most common spelling. A credit that adds a guest ('Velo feat.
// Ida') agrees with the act alone (sameArtist) but is not proposed itself. others: the other files' artist tags.
export function consensusArtist(others) {
  if (others.length < PATTERN_FILES) return undefined
  const spoken = others.filter(said).map((value) => value.trim()),
    plain = spoken.filter((value) => !GUEST.test(value))
  const counts = new Map()
  for (const value of plain) counts.set(value, (counts.get(value) ?? 0) + 1)
  const [best, next] = [...counts.entries()].sort((a, b) => b[1] - a[1])
  // A tie (a split album) names no act.
  if (!best || best[1] === next?.[1]) return undefined
  const support = spoken.filter((value) => backs(value, best[0])).length
  return support / others.length >= PATTERN_SHARE ? best[0] : undefined
}

// info: { artist, albumartist?, dir, others: [the other files' artist tags], file?, title? }. Returns [{ field,
// value, rule, confidence }]: nothing when the track's own artist says something, its album is a compilation, or its
// name or title credits a guest: the album's act is then only part of the credit, and the file has the rest.
export function albumCandidates({ artist, albumartist, dir = '', others = [], file = '', title = '' }) {
  const folders = dir.split(/[\\/]/).filter(Boolean).slice(-FOLDER_DEPTH)
  if (!isJunk(artist) || [albumartist ?? '', ...folders].some((name) => VARIOUS.test(name))) return []
  if ([file.split(/[\\/]/).pop(), title].some((text) => typeof text === 'string' && GUEST.test(text))) return []
  // A folder names the act when it holds its words whole and in order: 'Music' does not name 'Mus'.
  const named = (value) => folders.some((part) => ` ${norm(part)} `.includes(` ${norm(value)} `))
  const read = (rule, value) => {
    const backed = named(value),
      stated = ALBUM_CONFIDENCE[rule] + (backed ? FOLDER_BACKING : 0)
    // An inference from the other tracks: however it is corroborated, it never decides a whole album.
    return {
      field: 'artist',
      value,
      rule: backed ? `${rule}+folder` : rule,
      confidence: Math.min(SUGGEST_FROM - BELOW_ALBUM, Math.round(stated * DIGITS) / DIGITS),
      bulk: false,
    }
  }
  // The album-artist tag is the act only when the other files do not say otherwise: a label or a conductor there is not.
  const spoken = others.filter(said)
  if (said(albumartist)) {
    const agreeing = spoken.filter((value) => backs(value, albumartist)).length
    return spoken.length && agreeing / spoken.length < PATTERN_SHARE ? [] : [read('album-artist', albumartist.trim())]
  }
  const consensus = consensusArtist(others)
  return consensus ? [read('album-consensus', consensus)] : []
}
