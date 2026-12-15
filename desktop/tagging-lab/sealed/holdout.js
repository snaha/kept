// Sealed holdout. Only the independent reviewer may read this file.
// The tagger's author runs it through the lab without inspecting the cases.
const WIDTH = 2
const pad = number => String(number).padStart(WIDTH, '0')

// Repetition weights the caller's uniform draw. Keep specialized exports uncommon.
// Every stem independently preserves both fields since tag loss is drawn separately.
const ORDINARY = ['indexed', 'square', 'trailing', 'quoted', 'disc']
export const HOLDOUT_LAYOUTS = [
  ...ORDINARY, ...ORDINARY, 'cue', 'store', 'playlist',
]

export function holdoutFileName(layout, { artist, title, number, disc }) {
  const index = pad(number)
  switch (layout) {
    case 'indexed': return `${artist} - [${index}] ${title}`
    case 'square': return `${index} ${title} [${artist}]`
    case 'trailing': return `${artist} - ${title} - ${index}`
    case 'quoted': return `${artist} - “${title}”`
    case 'disc': return `${disc || 1}.${index} ${artist} - ${title}`
    case 'cue': return `CD${disc || 1} T${index} - ${title} [${artist}]`
    case 'store': return `${artist}「${title}」`
    case 'playlist': return `${title} • ${artist} • item ${index}`
    default: throw new Error(`Unknown layout ${layout}`)
  }
}

// Several common transformations only apply to a subset of credits or titles.
const COMMON = ['clean', 'version-loss', 'sort-order', 'short-credit', 'search-key', 'album-fill']
export const HOLDOUT_DAMAGES = [
  ...COMMON, ...COMMON, ...COMMON, 'clean', 'csv', 'cue-sheet', 'html', 'library-path',
]

const FIELDS = ['title', 'artist']

// A sort key saved over the display credit. Leave single names intact.
function sortCredit(artist) {
  if (artist.includes(' feat. ')) return artist
  if (artist.startsWith('The ')) return `${artist.slice('The '.length)}, The`
  const parts = artist.split(' ')
  if (parts.length !== 2 || parts[0] === 'DJ') return artist
  return `${parts[1]}, ${parts[0]}`
}

function rewrite(kind, tags, { pick }) {
  const { title, artist, album, albumartist } = tags
  switch (kind) {
    case 'clean': return
    case 'csv':
      tags.title = `"${title}",`
      return
    case 'version-loss':
      tags.title = title.replace(/ (?:\([^)]+\)|- .+)$/, '')
      return
    case 'sort-order':
      tags.artist = sortCredit(artist)
      return
    case 'short-credit':
      tags.artist = artist.replace(/^DJ /, '').replace(/ & the .+?(?= feat\. |$)/, '')
      return
    case 'cue-sheet':
      tags.title = `TITLE "${title}"`
      return
    case 'search-key': {
      const field = pick(FIELDS)
      tags[field] = tags[field].replace(/[^a-zA-Z0-9]/g, '')
      return
    }
    case 'html':
      if (artist.includes('&')) tags.artist = artist.replaceAll('&', '&amp;')
      else tags.title = `<b>${title}</b>`
      return
    case 'album-fill':
      if (album) tags.title = album
      if (albumartist) tags.artist = albumartist
      return
    case 'library-path':
      tags.artist = `Music\\${artist}`
      return
    default: throw new Error(`Unknown damage ${kind}`)
  }
}

export function holdoutDamage(kind, tags, tools) {
  const before = { ...tags }
  rewrite(kind, tags, tools)
  return FIELDS.filter(field => tags[field] !== before[field])
}
