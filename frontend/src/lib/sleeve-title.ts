// Count wide glyphs as two Latin columns. Keep the decision independent of
// canvas size, platform font metrics and which rendition was requested first.
const PRINT_COLUMNS = 24
const SINGLE_WORD_COLUMNS = 14
const MARK_LENGTH = 4
const SPINE_LENGTH = 10
let segmenter: Intl.Segmenter | undefined

// Older browsers with worker canvas support can lack Intl.Segmenter.
// Preserve combining accents and joined emoji in the fallback.
function* graphemes(text: string) {
  if (typeof Intl.Segmenter === 'function') {
    segmenter ??= new Intl.Segmenter('en', { granularity: 'grapheme' })
    for (const part of segmenter.segment(text)) yield part.segment
  } else {
    const clusters = /.[\p{M}\p{Emoji_Modifier}]*(?:\u200D.[\p{M}\p{Emoji_Modifier}]*)*/gu
    for (const match of text.matchAll(clusters)) yield match[0]
  }
}

const wide = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Extended_Pictographic}]/u
const word = /[\p{L}\p{N}\p{Extended_Pictographic}]/u
const glue = /^(a|an|the|and|of|in|to|for|with|on|at|or)$/i

function initials(text: string) {
  const words = text.split(/[\s\p{Pd}/:.,;|&()+]+/u).filter((part) => word.test(part))
  const significant = words.filter((part) => !glue.test(part))
  const terms = significant.length >= 2 ? significant : words
  if (terms.length > 1)
    return terms.map((term) => {
      for (const segment of graphemes(term)) if (word.test(segment)) return segment
      return ''
    })
  const letters = Array.from(graphemes(text)).filter((char) => word.test(char))
  if (wide.test(text)) return letters.slice(0, MARK_LENGTH)
  return letters.length ? letters : ['L', 'P']
}

export function sleeveTitle(title: string) {
  const text = title.trim().replace(/\s+/gu, ' ') || 'LP'
  const limit = text.includes(' ') || wide.test(text) ? PRINT_COLUMNS : SINGLE_WORD_COLUMNS
  let columns = 0
  for (const segment of graphemes(text)) {
    columns += wide.test(segment) ? 2 : 1
    if (columns <= limit) continue
    const letters = initials(text.toUpperCase())
    const mark =
      letters.length > MARK_LENGTH ? [...letters.slice(0, MARK_LENGTH - 1), letters[letters.length - 1]] : letters
    const spine = letters.length > SPINE_LENGTH ? mark : letters
    return { text: mark.join(''), mark, spine: spine.join(' ') }
  }
  return { text, mark: undefined, spine: text.toUpperCase() }
}

export type SleeveTitle = ReturnType<typeof sleeveTitle>

// Find the most even pair of phrases without breaking a word or grapheme.
export function titleLines(text: string) {
  let split = -1
  for (let i = 1; i < text.length - 1; i++) {
    if (text[i] === ' ' && Math.abs(i - text.length / 2) < Math.abs(split - text.length / 2)) split = i
  }
  return split < 0 ? [text] : [text.slice(0, split), text.slice(split + 1)]
}

export function arcLetters(text: string) {
  // Joined scripts need to be shaped as a unit.
  if (!/^[\p{Script=Latin}\p{M}\p{N}\p{P}\s]+$/u.test(text)) return
  return Array.from(graphemes(text))
}
