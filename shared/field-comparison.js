// How the sources compare on one field of one track, as pure functions. Types: field-comparison.d.ts.
import { USER_SOURCE_ID } from './catalog-rules.js'
import { isJunk } from './tag-repair.js'

// A value the user did not set is suggested only when the sources behind it are this sure together.
export const SUGGEST_FROM = 0.75
// Over junk ("Track 3", "[Unknown Artist]") nothing is lost by a change, so a value more likely right than
// not is worth suggesting for this one track. Accepting a whole album at once still takes SUGGEST_FROM (confident).
export const SUGGEST_OVER_JUNK = 0.5
const SPACES = /\s+/g

// Two sources say the same when their text matches after Unicode and spacing are normalised.
// Case and punctuation are kept: they are what a correction is often about.
export const candidateText = (value) =>
  value === undefined ? '' : String(value).normalize('NFC').replace(SPACES, ' ').trim()

// candidates: [{ value, sourceId, label, confidence, basis?, bulk? }]. current: the value the catalog shows.
// confidence is how likely the value is right; bulk: false says the candidate may not decide a whole album at
// once however sure it is (an inference from other tracks), so a rule never has to understate its confidence
// to stay out of album-wide accept.
// Sources that share a basis (the music server reads the same file tags) are one witness: they
// are listed together and counted once. Witnesses that agree are combined as independent, so
// two that are each 60% sure are 84% sure together. Junk is listed but is no witness: it says nothing.
// What the user set is always a witness, whatever it says.
// blank: true says the file's own tag for this field is empty, so what is shown is the music server's stand-in (the
// file's name for a title): replacing it loses nothing, as over junk, for a reading something confirmed (checked:
// false says nothing did) that no other reading contests. What the user set, a witness as sure as can be, still wins.
export function compareField(candidates, current) {
  const grouped = new Map()
  for (const candidate of candidates) {
    const value = candidateText(candidate.value)
    if (!value) continue
    const option = grouped.get(value) ?? {
      value,
      sources: [],
      witnesses: new Map(),
      bulkWitnesses: new Map(),
      checked: false,
    }
    if (candidate.checked !== false) option.checked = true
    const basis = candidate.basis ?? candidate.sourceId
    option.sources.push({
      id: candidate.sourceId,
      label: candidate.label,
      confidence: candidate.confidence,
      basis: candidate.basis,
    })
    const says = candidate.sourceId === USER_SOURCE_ID || !isJunk(value)
    if (says) option.witnesses.set(basis, Math.max(option.witnesses.get(basis) ?? 0, candidate.confidence))
    if (says && candidate.bulk !== false)
      option.bulkWitnesses.set(basis, Math.max(option.bulkWitnesses.get(basis) ?? 0, candidate.confidence))
    grouped.set(value, option)
  }
  const shown = candidateText(current)
  const together = (witnesses) => 1 - [...witnesses.values()].reduce((doubt, confidence) => doubt * (1 - confidence), 1)
  const bulkOf = new Map()
  const checkedOf = new Map()
  const options = [...grouped.values()]
    .map(({ witnesses, bulkWitnesses, checked, ...option }) => {
      bulkOf.set(option.value, together(bulkWitnesses))
      checkedOf.set(option.value, checked)
      return { ...option, witnesses: witnesses.size, current: option.value === shown, confidence: together(witnesses) }
    })
    .sort((a, b) => b.confidence - a.confidence || b.witnesses - a.witnesses || (a.value < b.value ? -1 : 1))
  const [best, next] = options
  const agreement = !best ? 'none' : next ? 'disagree' : best.witnesses > 1 ? 'agree' : 'single'
  const overBlank = candidates.some((candidate) => candidate.blank === true)
  // Over a blank, the stand-in's own bar unless another reading contests the best one.
  const contested = options.filter((option) => !option.current && option.witnesses > 0).length > 1
  const bar =
    isJunk(shown) || (overBlank && !contested && best && checkedOf.get(best.value)) ? SUGGEST_OVER_JUNK : SUGGEST_FROM
  const suggested =
    best && !best.current && best.confidence >= bar && best.confidence > (next?.confidence ?? 0)
      ? best.value
      : undefined
  // Album-wide accept counts only the witnesses that may decide an album: among those alone, the suggestion must be
  // sure enough and ahead of every other value.
  const bulkBest = best ? bulkOf.get(best.value) : 0
  const ahead = options.slice(1).every((option) => bulkOf.get(option.value) < bulkBest)
  return { options, agreement, suggested, confident: suggested !== undefined && bulkBest >= SUGGEST_FROM && ahead }
}
