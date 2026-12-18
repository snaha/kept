// Scores what the review shows against the truth, per field. Damage is judged on what the catalog showed
// before Kept changed anything (raw), so an automatic repair counts as a fix, and one that breaks a right
// value counts against it. The outcome is what the user ends up with by accepting what Kept suggests:
// the suggested value, or else what is shown.
//
// The numbers that decide whether a change is kept (per split):
// - fix: damaged fields whose outcome is exactly the truth, as a share of the recoverable ones
//   (the truth is written somewhere in the file's tags, name or folder, or in a sibling's tags)
// - fixAll: the same over every damaged field, for sources that know more than the file (online ones)
// - offer: recoverable damaged fields with the truth among the top OFFER_TOP options
// - wrong/100: damaged fields whose outcome changed to something else than the truth, per 100 damaged
//   (miscased: the right words in the wrong case, counted apart and gated too; partial: the truth's act without a
//   guest it credits, put where the act was missing, counted apart and not gated: it loses nothing and the guest
//   is not written anywhere a local source could read it)
// - false/100: healthy fields whose outcome changed, per 100 healthy (case-only ones counted apart)
// - noise/100: wrong options offered next to what is shown, per 100 known fields
// - ece: the gap between the confidence of the top new option and how often such options are right; eceOver
//   counts only where it is surer than it is right, which is the harm (under-confidence costs fixes, counted there)
// - bulkMiss/100: suggestions sure enough for album-wide accept that are not the truth, per 100 such suggestions
// - harm/100: wrong, miscased and false changes together, per 100 known fields
// - unstable/100: fields whose outcome changes when the same library is scanned in another order, per 100 fields
//
// Read, not gated: where a recoverable field that is not fixed is lost (absent: no option is the truth; outranked:
// another value is suggested or ranked first; unsure: the truth ranks first but is not suggested), and which rule
// made each change (by).
export const OFFER_TOP = 3
const BUCKETS = 10
const PERCENT = 100
const DIGITS = 1000

const caseless = (text) => String(text ?? '').toLowerCase()
// 'Velo feat. Ida' credits the guest Ida: the truth past the act. '&' and 'and' are part of a band's name.
const GUEST = /^\s+(?:feat\.?|ft\.|featuring)\s+\S/i
// Text compared without case, accents or separators: 'Qélvix', 'Qel-vix' and 'Qelvix' are one word, 'IdaQuell'
// holds 'Ida'.
const flat = (text) =>
  caseless(text)
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
const words = (text) => flat(text).split(' ').filter(Boolean)
// An artist whose whole credit is written nowhere (no evidence), put where nothing named any of it (neither the tag
// nor what was shown), as exactly the act before ' feat.': nothing written is lost, and no local source could have
// known the guest.
function partialCredit({ field, outcome, truth, raw, shown, evidence }) {
  if (
    field !== 'artist' ||
    evidence.length ||
    typeof outcome !== 'string' ||
    typeof truth !== 'string' ||
    !outcome.trim()
  )
    return false
  if (!truth.startsWith(outcome) || !GUEST.test(truth.slice(outcome.length))) return false
  const said = flat(`${raw ?? ''} ${shown ?? ''}`).replace(/ /g, '')
  return !words(truth).some((word) => said.includes(word))
}
const round = (value) => Math.round(value * DIGITS) / DIGITS
// File tags are what was there: a change the user ends up with is made by another source or by the cleanup.
const FILE_TAGS_SOURCE = 'local'
const CLEANUP = 'automatic cleanup'
const COPY_NAMING = 'named from a copy'
const madeBy = (option) =>
  [...new Set(option.sources.filter((source) => source.id !== FILE_TAGS_SOURCE).map((source) => source.label))]
    .sort()
    .join(' + ') || 'file tags'

// record: { split, field, truth?, raw, named?, shown, comparison, damage?, evidence?: [kinds], unstable? }.
export function judge({ field, truth, raw, named = raw, shown, comparison, evidence = [], unstable = false }) {
  const { suggested, options } = comparison
  const outcome = suggested ?? shown
  const known = truth !== undefined
  const damaged = known && raw !== truth
  const changed = outcome !== raw
  const off = changed && outcome !== truth
  const top = options.find((option) => !option.current)
  const recoverable = damaged && evidence.length > 0,
    fixed = damaged && outcome === truth
  const right = options.find((option) => option.value === truth)
  const loss =
    !recoverable || fixed
      ? undefined
      : !right
        ? 'absent'
        : suggested === undefined && options[0] === right
          ? 'unsure'
          : 'outranked'
  const by = !changed
    ? undefined
    : suggested !== undefined
      ? madeBy(options.find((option) => option.value === suggested))
      : shown !== named
        ? CLEANUP
        : COPY_NAMING
  return {
    loss,
    by,
    unstable,
    known,
    damaged,
    changed,
    suggested: suggested !== undefined,
    evidence,
    recoverable,
    fixed,
    offered: damaged && options.slice(0, OFFER_TOP).some((option) => option.value === truth),
    partial: off && partialCredit({ field, outcome, truth, raw, shown, evidence }),
    wrong:
      off && caseless(outcome) !== caseless(truth) && !partialCredit({ field, outcome, truth, raw, shown, evidence }),
    miscased: off && caseless(outcome) === caseless(truth),
    cosmetic: changed && caseless(outcome) === caseless(raw),
    noise: known ? options.filter((option) => !option.current && option.value !== truth).length : 0,
    top: top && known ? { confidence: top.confidence, right: top.value === truth } : undefined,
    bulk: known && comparison.confident === true,
    bulkMiss: known && comparison.confident === true && suggested !== truth,
  }
}

function empty() {
  return {
    fields: 0,
    bulk: 0,
    bulkMiss: 0,
    unstable: 0,
    absent: 0,
    outranked: 0,
    unsure: 0,
    damaged: 0,
    recoverable: 0,
    fixed: 0,
    fixedAll: 0,
    offered: 0,
    wrong: 0,
    partial: 0,
    miscased: 0,
    healthy: 0,
    falseChanges: 0,
    falseCosmetic: 0,
    noise: 0,
    known: 0,
    unknown: 0,
    unknownChanged: 0,
    unknownCosmetic: 0,
    tops: [],
  }
}

function add(totals, verdict) {
  totals.fields++
  if (verdict.unstable) totals.unstable++
  if (verdict.loss) totals[verdict.loss]++
  if (!verdict.known) {
    totals.unknown++
    if (verdict.changed) {
      totals.unknownChanged++
      if (verdict.cosmetic) totals.unknownCosmetic++
    }
    return
  }
  totals.known++
  totals.noise += verdict.noise
  if (verdict.bulk) totals.bulk++
  if (verdict.bulkMiss) totals.bulkMiss++
  if (verdict.damaged) {
    totals.damaged++
    if (verdict.fixed) totals.fixedAll++
    if (verdict.recoverable) {
      totals.recoverable++
      if (verdict.fixed) totals.fixed++
      if (verdict.offered) totals.offered++
    }
    if (verdict.wrong) totals.wrong++
    if (verdict.partial) totals.partial++
    if (verdict.miscased) totals.miscased++
  } else {
    totals.healthy++
    if (verdict.changed) {
      totals.falseChanges++
      if (verdict.cosmetic) totals.falseCosmetic++
    }
  }
  if (verdict.top) totals.tops.push(verdict.top)
}

// Expected calibration error over the top new option of each field; undefined with nothing to measure.
export function calibration(tops) {
  const buckets = Array.from({ length: BUCKETS }, () => ({ n: 0, confidence: 0, right: 0 }))
  for (const { confidence, right } of tops) {
    const bucket = buckets[Math.min(BUCKETS - 1, Math.floor(confidence * BUCKETS))]
    bucket.n++
    bucket.confidence += confidence
    bucket.right += right ? 1 : 0
  }
  // Unrounded: the gate reads it exactly, the report rounds it.
  const gap = (side) =>
    tops.length
      ? buckets.reduce((sum, bucket) => sum + side(bucket.confidence - bucket.right), 0) / tops.length
      : undefined
  return {
    ece: gap(Math.abs),
    eceOver: gap((excess) => Math.max(0, excess)),
    eceN: tops.length,
    buckets: buckets
      .map((bucket, index) => ({
        from: index / BUCKETS,
        n: bucket.n,
        right: bucket.right,
        confidence: bucket.n ? round(bucket.confidence / bucket.n) : 0,
      }))
      .filter((bucket) => bucket.n),
  }
}

export function summarise(totals) {
  const share = (part, whole) => (whole ? part / whole : 0)
  const per100 = (part, whole) => (whole ? (part / whole) * PERCENT : 0)
  const { tops, ...counts } = totals
  return {
    ...counts,
    fix: share(totals.fixed, totals.recoverable),
    fixAll: share(totals.fixedAll, totals.damaged),
    offer: share(totals.offered, totals.recoverable),
    wrong100: per100(totals.wrong, totals.damaged),
    partial100: per100(totals.partial, totals.damaged),
    miscased100: per100(totals.miscased, totals.damaged),
    false100: per100(totals.falseChanges, totals.healthy),
    noise100: per100(totals.noise, totals.known),
    unstable100: per100(totals.unstable, totals.fields),
    bulkMiss100: per100(totals.bulkMiss, totals.bulk),
    harm100: per100(totals.wrong + totals.miscased + totals.falseChanges, totals.known),
    ...calibration(tops),
  }
}

// What each rule's changes came to: { changes, fixed, wrong, miscased, partial, falseChanges }.
function credit(rules, verdict) {
  if (!verdict.by || !verdict.known) return
  const rule = (rules[verdict.by] ??= { changes: 0, fixed: 0, wrong: 0, miscased: 0, partial: 0, falseChanges: 0 })
  rule.changes++
  if (!verdict.damaged) {
    rule.falseChanges++
    return
  }
  for (const name of ['fixed', 'wrong', 'miscased', 'partial']) if (verdict[name]) rule[name]++
}

// records -> { splits: { [split]: summary }, damage: { [split]: { [field:damage]: summary } }, evidence: { [split]: { [field:kind]: summary } },
// rules: { [split]: { [rule]: counts } } }.
export function score(records) {
  const splits = {},
    damage = {},
    evidence = {},
    rules = {}
  for (const record of records) {
    const verdict = judge(record)
    add((splits[record.split] ??= empty()), verdict)
    credit((rules[record.split] ??= {}), verdict)
    if (!verdict.damaged) continue
    add(((damage[record.split] ??= {})[`${record.field}:${record.damage ?? 'other'}`] ??= empty()), verdict)
    for (const kind of verdict.evidence.length ? verdict.evidence : ['none'])
      add(((evidence[record.split] ??= {})[`${record.field}:${kind}`] ??= empty()), verdict)
  }
  const map = (object, fn) => Object.fromEntries(Object.entries(object).map(([key, value]) => [key, fn(value)]))
  return {
    splits: map(splits, summarise),
    damage: map(damage, (classes) => map(classes, summarise)),
    evidence: map(evidence, (classes) => map(classes, summarise)),
    rules,
  }
}
