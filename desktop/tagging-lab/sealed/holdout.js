// Sealed holdout. The tagger's author does not read this file.
const WIDTH = 3
const pad = number => String(number).padStart(WIDTH, '0')
const slug = text => text.replaceAll(' ', '_')
const FIELDS = ['title', 'artist']

export const HOLDOUT_LAYOUTS = [
  'track', 'bracket', 'underscore', 'suffix', 'reverse',
  'dash', 'catalog', 'parentheses', 'compact', 'credit',
]

export function holdoutFileName(layout, { artist, album, title, number }) {
  const index = pad(number)
  switch (layout) {
    case 'track': return index
    case 'bracket': return `[${index}] ${title}`
    case 'underscore': return `${index}_${slug(artist)}__${slug(title)}`
    case 'suffix': return `${title} [${index}]`
    case 'reverse': return `${title} — ${artist}`
    case 'dash': return `${number}) ${artist} – ${title}`
    case 'catalog': return `${artist} [${album}] ${index} ${title}`
    case 'parentheses': return `${artist} (${number}) ${title}`
    case 'compact': return `${index}-${slug(title)}`
    case 'credit': return `${title} (by ${artist})`
    default: throw new Error(`Unknown layout ${layout}`)
  }
}

export const HOLDOUT_DAMAGES = [
  'clean', 'clean', 'whitespace', 'untitled', 'anonymous', 'mirror',
  'upload', 'caps-lock', 'index', 'transposed', 'credit', 'debris',
  'encoding', 'container', 'repeated', 'clipped',
]

// Invert the case of one word, preserving the rest of the credit or title.
function invertWord(text) {
  return text.replace(/[a-z]+/i, word => word.replace(/[a-z]/gi, letter =>
    letter === letter.toLowerCase() ? letter.toUpperCase() : letter.toLowerCase()))
}

export function holdoutDamage(kind, tags, { pick, word }, number) {
  const { title, artist, album } = tags
  const field = pick(FIELDS)
  switch (kind) {
    case 'clean': return []
    case 'whitespace':
      tags.artist = pick(['', '\t ', '\u00a0'])
      tags.title = pick(['  ', '\t', '\u200b'])
      break
    case 'untitled':
      tags.title = pick(['Sin título', 'Sans titre', `Pista ${pad(number)}`, `Audio_${pad(number)}`])
      break
    case 'anonymous':
      tags.artist = pick(['Artiste inconnu', 'Unbekannter Interpret', 'Desconocido', '<no artist>'])
      break
    case 'mirror':
      tags[field] = `[https://${word().toLowerCase()}.invalid] ${tags[field]}`
      break
    case 'upload':
      tags.title = `${title} {rip by @${word()}}`
      break
    case 'caps-lock':
      tags[field] = invertWord(tags[field])
      break
    case 'index':
      tags.title = pick([`#${pad(number)} · ${title}`, `${title} [No. ${number}]`, `(${number}) ${title}`])
      break
    case 'transposed':
      tags.artist = title
      tags.title = artist
      break
    case 'credit': {
      const [lead, guest] = artist.split(' feat. ')
      if (guest) {
        tags.artist = lead
        tags.title = `${title} (ft. ${guest})`
      } else {
        tags.artist = `${lead} featuring ${word()}`
      }
      break
    }
    case 'debris':
      tags[field] = pick([`\t${tags[field]}\u00a0`, `“${tags[field]}”...`, `${tags[field]} ;;`])
      break
    case 'encoding':
      tags[field] = tags[field].replace(/[aeiouy]/i, pick(['Ã©', 'Ã¶', 'Ã¡', 'Ã¼']))
      break
    case 'container':
      tags.title = album ? `${title} [${album}]` : `${artist} :: ${title}`
      break
    case 'repeated':
      tags.artist = `${artist}; ${artist}`
      break
    case 'clipped':
      tags[field] = tags[field].slice(0, Math.ceil(tags[field].length / 2))
      break
    default: throw new Error(`Unknown damage ${kind}`)
  }
  return FIELDS.filter(key => tags[key] !== (key === 'title' ? title : artist))
}
