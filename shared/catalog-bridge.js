// What the frontend may ask of the identity spine. Decisions are keyed by the provider's album
// ID or by the anchor, the read model and the review by the anchor. Works over any
// CatalogService. Types: catalog-bridge.d.ts.
import { validateToolInput } from './tool-contracts.js'
import {
  CONSENT_KEYS,
  FAVORITE_FIELD,
  TRAIT_NAMES,
  USER_SOURCE_ID,
  isCatalogId,
  isTraitValue,
  traitField,
  traitOfField,
} from './catalog-rules.js'
import { MAX_SEARCH_LIMIT, MAX_TAG_LENGTH } from './catalog-projection.js'
import { SPOTIFY_CONSENT } from './spotify-source.js'
import { compareField } from './field-comparison.js'
import { MAX_OPERATIONS, MAX_SUMMARY_LENGTH } from './catalog-ledger.js'

// The consents the window may decide. Provider sign-ins own theirs: Spotify's follows sign-in and sign-out in the main process.
const WINDOW_CONSENT_KEYS = CONSENT_KEYS.filter((key) => key !== SPOTIFY_CONSENT)

export const NAVIDROME_SOURCE_ID = 'navidrome'
// IPC operation name -> bridge method.
export const CATALOG_BRIDGE_METHODS = Object.freeze({
  albums: 'albums',
  'set-trait': 'setTrait',
  'set-favorite': 'setFavorite',
  migrate: 'migrate',
  consent: 'consent',
  'set-consent': 'setConsent',
  activity: 'activity',
  undo: 'undo',
  tool: 'tool',
  'estimated-traits': 'estimatedTraits',
  'similar-albums': 'similarAlbums',
  'catalog-albums': 'catalogAlbums',
  'catalog-album': 'catalogAlbum',
  'catalog-search': 'catalogSearch',
  'playback-links': 'playbackLinks',
  'album-review': 'albumReview',
  'set-field': 'setField',
  'lock-field': 'lockField',
  'undo-field': 'undoField',
  'track-review': 'trackReview',
  'apply-track-review': 'applyTrackReview',
  'album-suggestions': 'albumSuggestions',
  'apply-album-suggestions': 'applyAlbumSuggestions',
  'open-songs': 'openSongs',
  'song-counts': 'songCounts',
  'song-window': 'songWindow',
  'song-selection': 'songSelection',
  'edit-songs': 'editSongs',
  'continue-song-edit': 'continueSongEdit',
  'undo-song-edit': 'undoSongEdit',
})
// The operations after which every window shows something else.
export const CATALOG_CHANGING_OPERATIONS = Object.freeze([
  'undo',
  'set-field',
  'lock-field',
  'undo-field',
  'apply-track-review',
  'apply-album-suggestions',
  'edit-songs',
  'continue-song-edit',
  'undo-song-edit',
])
// The album fields a user may correct, lock and take back in the album details.
export const REVIEW_FIELDS = Object.freeze(['title', 'artist', 'year', 'genre'])
// The track fields a user may review against what the sources say.
export const TRACK_REVIEW_FIELDS = Object.freeze(['title', 'artist'])
// What every source that reports the file's own tags reads: together they are one witness.
export const FILE_TAGS_BASIS = 'file-tags'
// How sure a stored value is when its source gives no confidence of its own.
export const DEFAULT_CONFIDENCE = Object.freeze({ user: 1, tags: 0.6, deterministic: 0.8, model: 0.4 })
export const MAX_ALBUM_PAGE = 500
// Tracks of one album whose sources are asked at the same time.
export const SUGGESTION_CONCURRENCY = 4
// Most changes one album-wide accept may carry: what the ledger takes in one change set.
export const MAX_ALBUM_SUGGESTIONS = MAX_OPERATIONS
// How often an album-wide accept is worked out again when the album changed while it was being checked.
const ACCEPT_ATTEMPTS = 3
// How many named requests the bridge remembers, to answer their resends.
const MAX_REMEMBERED = 100
const ELLIPSIS = '…'
export const MAX_PLAYBACK_LINKS = 500
export const MAX_YEAR = 9999
// Read tracks last so the response version identifies their stream links.
const SEARCH_PAGES = { albums: 'album', artists: 'artist', tracks: 'track' }
// Sources that only report what the files say. Anything else that sets a field is a route.
const TAG_SOURCE_KINDS = ['local-folder', 'navidrome']
export const ACTIVITY_PAGE = 100
export const MAX_ACTIVITY_PAGE = 200
// Edits of one trait of one album that follow each other this closely are one gesture, and one receipt.
export const TRAIT_COALESCE_MS = 3000
const CHANGE_ID_PREFIX = 'change:'
const USER_AUTHOR = { kind: 'user' }
// A change ID that names another request's change set.
const CONFLICT = Object.freeze({ applied: false, reason: 'conflict' })
const UNDONE_STATES = ['undone', 'suppressed']
const BLOCKED_DETAIL = 'Undo the later change to this first.'
const SUPPRESSED_DETAIL = 'Kept will not make this change again.'
export const MAX_MIGRATION_ALBUMS = 100000
const MAX_PROVIDER_ID_LENGTH = 256
const CONSENT_VALUES = ['granted', 'denied']

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const isProviderId = (value) => typeof value === 'string' && value.length > 0 && value.length <= MAX_PROVIDER_ID_LENGTH
const isTime = (value) => Number.isSafeInteger(value) && value > 0
const isTraits = (value) =>
  isObject(value) && Object.entries(value).every(([trait, level]) => TRAIT_NAMES.includes(trait) && isTraitValue(level))
const isCount = (value) => Number.isSafeInteger(value) && value >= 0
const isLimit = (value, most) => Number.isSafeInteger(value) && value >= 1 && value <= most
const isSearchPage = (page) =>
  page === undefined || (isObject(page) && isCount(page.offset) && isLimit(page.limit, MAX_SEARCH_LIMIT))
// An album is named by the provider's ID or by its anchor, never both.
const isAlbumTarget = (request) =>
  request.albumId === undefined
    ? isProviderId(request.providerAlbumId)
    : request.providerAlbumId === undefined && isCatalogId(request.albumId)
const isFieldValue = (field, value) =>
  field === 'year'
    ? isLimit(value, MAX_YEAR)
    : typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_TAG_LENGTH
const isChangeId = (value) => value === undefined || isCatalogId(value)
const isTagText = (value) => typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_TAG_LENGTH
const isTrackValues = (values) =>
  isObject(values) &&
  Object.keys(values).length > 0 &&
  Object.entries(values).every(([field, value]) => TRACK_REVIEW_FIELDS.includes(field) && isTagText(value))
const SUGGESTION_ITEM_KEYS = ['assetId', 'field', 'value', 'from']
const isSuggestionItem = (item) =>
  isObject(item) &&
  Object.keys(item).every((key) => SUGGESTION_ITEM_KEYS.includes(key)) &&
  isCatalogId(item.assetId) &&
  TRACK_REVIEW_FIELDS.includes(item.field) &&
  isTagText(item.value) &&
  (item.from === undefined || (typeof item.from === 'string' && item.from.length <= MAX_TAG_LENGTH))
// One value per field of a track: two would be two operations on one field, and one Undo would bring back the other.
const isOncePerField = (items) => new Set(items.map((item) => `${item.assetId}\n${item.field}`)).size === items.length
const isConfidence = (value) => typeof value === 'number' && value >= 0 && value <= 1
const isMigrationAlbum = (album) =>
  isObject(album) &&
  isProviderId(album.providerAlbumId) &&
  (album.favorite === undefined || typeof album.favorite === 'boolean') &&
  (album.traits === undefined || isTraits(album.traits))

// Throws unless the arguments of an IPC call are well formed. Returns the request.
export function validateCatalogBridgeRequest(method, args) {
  const [request] = args
  const fail = () => {
    throw new Error('Invalid catalog request')
  }
  if (!Object.hasOwn(CATALOG_BRIDGE_METHODS, method)) throw new Error('Unknown catalog operation')
  if (method === 'albums' || method === 'consent' || method === 'estimated-traits')
    return request === undefined ? undefined : fail()
  if ((method === 'activity' || method === 'catalog-albums') && request === undefined) return undefined
  if (!isObject(request)) fail()
  if (
    method === 'catalog-albums' &&
    !(
      (request.offset === undefined || isCount(request.offset)) &&
      (request.limit === undefined || isLimit(request.limit, MAX_ALBUM_PAGE)) &&
      (request.sort === undefined || typeof request.sort === 'string') &&
      (request.all === undefined || typeof request.all === 'boolean') &&
      (request.artist === undefined ||
        (typeof request.artist === 'string' && request.artist.trim() && request.artist.length <= MAX_TAG_LENGTH))
    )
  )
    fail()
  // A track's field is taken back by its asset, an album's by its anchor.
  if (method === 'undo-field' && request.albumId === undefined)
    return isCatalogId(request.assetId) && TRACK_REVIEW_FIELDS.includes(request.field) ? request : fail()
  if (
    ['catalog-album', 'album-review', 'set-field', 'lock-field', 'undo-field'].includes(method) &&
    !(isCatalogId(request.albumId) && request.assetId === undefined)
  )
    fail()
  if (['track-review', 'apply-track-review'].includes(method) && !isCatalogId(request.assetId)) fail()
  if (method === 'album-suggestions' && !(isCatalogId(request.albumId) && Object.keys(request).length === 1)) fail()
  if (
    method === 'apply-album-suggestions' &&
    !(
      isCatalogId(request.albumId) &&
      Array.isArray(request.items) &&
      request.items.length > 0 &&
      request.items.length <= MAX_ALBUM_SUGGESTIONS &&
      request.items.every(isSuggestionItem) &&
      isOncePerField(request.items) &&
      isChangeId(request.changeId)
    )
  )
    fail()
  if (method === 'apply-track-review' && !(isTrackValues(request.values) && isChangeId(request.changeId))) fail()
  // The store checks the rest of what the editor asks, next to the songs it is about (desktop/song-store.js).
  if (
    method === 'undo-song-edit' &&
    !(isCatalogId(request.batch) && (request.before === undefined || isCount(request.before)))
  )
    fail()
  if (method === 'similar-albums' && (!isCatalogId(request.albumId) || Object.keys(request).length !== 1)) fail()
  if (
    method === 'catalog-search' &&
    !(typeof request.query === 'string' && Object.keys(SEARCH_PAGES).every((kind) => isSearchPage(request[kind])))
  )
    fail()
  if (
    method === 'playback-links' &&
    !(
      Array.isArray(request.assetIds) &&
      request.assetIds.length <= MAX_PLAYBACK_LINKS &&
      request.assetIds.every(isCatalogId)
    )
  )
    fail()
  if (['set-field', 'lock-field', 'undo-field'].includes(method) && !REVIEW_FIELDS.includes(request.field)) fail()
  if (method === 'set-field' && !(isFieldValue(request.field, request.value) && isChangeId(request.changeId))) fail()
  if (method === 'lock-field' && !(typeof request.locked === 'boolean' && isChangeId(request.changeId))) fail()
  if (
    method === 'undo' &&
    !(
      request.operations === undefined ||
      (Array.isArray(request.operations) && request.operations.length > 0 && request.operations.every(isCount))
    )
  )
    fail()
  if (
    method === 'activity' &&
    !(
      (request.offset === undefined || isCount(request.offset)) &&
      (request.limit === undefined || isLimit(request.limit, MAX_ACTIVITY_PAGE))
    )
  )
    fail()
  if (method === 'undo' && !isCatalogId(request.id)) fail()
  // The tool contracts name the first violation, which the caller can act on.
  if (method === 'tool') {
    if (Object.keys(request).some((key) => key !== 'name' && key !== 'input')) fail()
    validateToolInput(request.name, request.input)
  }
  if (
    method === 'set-trait' &&
    !(
      isAlbumTarget(request) &&
      TRAIT_NAMES.includes(request.trait) &&
      (request.value === undefined || isTraitValue(request.value)) &&
      isChangeId(request.changeId)
    )
  )
    fail()
  if (
    method === 'set-favorite' &&
    !(isAlbumTarget(request) && typeof request.value === 'boolean' && isChangeId(request.changeId))
  )
    fail()
  if (
    method === 'set-consent' &&
    !(WINDOW_CONSENT_KEYS.includes(request.consent) && CONSENT_VALUES.includes(request.value))
  )
    fail()
  if (
    method === 'migrate' &&
    !(
      isTime(request.decidedAt) &&
      Array.isArray(request.albums) &&
      request.albums.length <= MAX_MIGRATION_ALBUMS &&
      request.albums.every(isMigrationAlbum)
    )
  )
    fail()
  return request
}

// One line for a receipt: what the first operation did, in the user's words.
function describeOperation(operation, nameOf) {
  const { kind } = operation
  if (kind === 'set-field') {
    const trait = traitOfField(operation.field),
      name = nameOf(operation.subject)
    if (operation.field === FAVORITE_FIELD)
      return { summary: operation.value ? `Added ${name} to favourites` : `Removed ${name} from favourites` }
    if (trait)
      return {
        summary:
          operation.value === undefined
            ? `Cleared ${trait} on ${name}`
            : `Set ${trait} to ${Math.round(operation.value)} on ${name}`,
      }
    if (operation.value === undefined) return { summary: `Cleared the ${operation.field} of ${name}` }
    return {
      summary: `Changed the ${operation.field} of ${name}`,
      detail: typeof operation.value === 'object' ? undefined : String(operation.value),
    }
  }
  if (kind === 'lock-field')
    return {
      summary: `${operation.locked ? 'Locked' : 'Unlocked'} the ${operation.field} of ${nameOf(operation.subject)}`,
    }
  if (kind === 'merge-albums')
    return {
      summary: `Merged ${operation.from.length + 1} albums into ${nameOf({ kind: 'album', id: operation.into })}`,
    }
  if (kind === 'split-album')
    return {
      summary: `Split ${operation.assetIds.length === 1 ? 'a track' : `${operation.assetIds.length} tracks`} out of ${nameOf({ kind: 'album', id: operation.albumId })}`,
    }
  if (kind === 'move-track') return { summary: `Moved a track to ${nameOf({ kind: 'album', id: operation.albumId })}` }
  if (kind === 'revert-fields') return { summary: `Went back to the file’s details for ${nameOf(operation.subject)}` }
  return { summary: `Linked ${nameOf(operation.subject)} to the music server` }
}

const finishedEdit = (result) =>
  result.status === 'choose' ? result : { ...result, applied: result.status === 'done' && result.changed > 0 }
const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1)
const shown = (value) =>
  value === undefined || typeof value === 'object'
    ? undefined
    : typeof value === 'number'
      ? String(Math.round(value))
      : String(value)
const yesNo = (value) => (value === true ? 'Yes' : 'No')
const lockState = (locked) => (locked ? 'Locked' : 'Open to changes')
// The song an operation is about, if it is about one. A page of the activity list names this many besides those of its albums.
const assetOf = (operation) =>
  operation.assetId ?? (operation.subject?.kind === 'asset' ? operation.subject.id : undefined)
const MAX_NAMED_SONGS = 300
// One operation as the comparison shows it: what it is, and the value before and after.
function compareOperation({ operation, before }, nameOf, songOf) {
  const { kind } = operation
  const assetId = assetOf(operation)
  const song = assetId === undefined ? {} : { of: songOf(assetId) }
  if (kind === 'set-field') {
    const trait = traitOfField(operation.field)
    if (operation.field === FAVORITE_FIELD)
      return { label: 'Favourite', before: yesNo(before), after: yesNo(operation.value) }
    return { ...song, label: capital(trait ?? operation.field), before: shown(before), after: shown(operation.value) }
  }
  if (kind === 'lock-field')
    return {
      ...song,
      label: `Lock on the ${operation.field}`,
      before: lockState(!operation.locked),
      after: lockState(operation.locked),
    }
  const albumName = (id) => nameOf({ kind: 'album', id })
  if (kind === 'merge-albums')
    return {
      label: 'Albums',
      before: [operation.into, ...operation.from].map(albumName).join(' + '),
      after: albumName(operation.into),
    }
  if (kind === 'split-album') {
    const count = operation.assetIds.length
    return {
      label: 'Tracks',
      before: albumName(operation.albumId),
      after: `${albumName(operation.albumId)} and a new album of ${count === 1 ? '1 track' : `${count} tracks`}`,
    }
  }
  // With a number it is the track's place that changes, not only its album. The ledger does not say where it was.
  if (kind === 'move-track') {
    const place = [
      operation.disc !== undefined && `disc ${operation.disc}`,
      operation.track !== undefined && `track ${operation.track}`,
    ].filter(Boolean)
    return place.length
      ? { ...song, label: 'Number', beforeUnknown: true, after: place.join(', ') }
      : { ...song, label: 'Album', beforeUnknown: true, after: albumName(operation.albumId) }
  }
  if (kind === 'revert-fields') return { ...song, label: 'File details', after: operation.fields.join(', ') }
  return { label: 'Music server link', after: nameOf(operation.subject) }
}

export function createCatalogBridge(
  service,
  {
    now = Date.now,
    providerSourceId = NAVIDROME_SOURCE_ID,
    songs,
    tools,
    estimates,
    soundSimilarity,
    suggestions,
    newId = () => `${CHANGE_ID_PREFIX}${globalThis.crypto.randomUUID()}`,
  } = {},
) {
  // The anchor of a provider album, once a scan has linked it. Before the first scan the provider is not registered.
  const anchorOf = async (providerAlbumId) => {
    try {
      return (
        await service.resolveProviderId({ sourceId: providerSourceId, kind: 'album', externalId: providerAlbumId })
      ).subject
    } catch (error) {
      if (String(error.message).startsWith('unknown-source:')) return undefined
      throw error
    }
  }
  // The trait edit this bridge committed last, which the next one may continue.
  let lastEdit
  const commitField = async ({ providerAlbumId, albumId, changeId }, field, value) => {
    const subject = albumId === undefined ? await anchorOf(providerAlbumId) : { kind: 'album', id: albumId }
    if (!subject) return { applied: false }
    const committedAt = now()
    const continues =
      traitOfField(field) &&
      lastEdit?.subjectId === subject.id &&
      lastEdit.field === field &&
      committedAt - lastEdit.at <= TRAIT_COALESCE_MS
    const result = await service.commitChangeSet({
      id: changeId ?? newId(),
      author: USER_AUTHOR,
      operations: [{ kind: 'set-field', subject, field, value }],
      committedAt,
      amends: continues ? lastEdit.id : undefined,
    })
    if (result.status === 'applied' && traitOfField(field))
      lastEdit = { id: result.changeSet.id, subjectId: subject.id, field, at: committedAt }
    return { applied: result.status === 'applied' }
  }
  const decide = async (providerAlbumId, decisions) => {
    const subject = await anchorOf(providerAlbumId)
    if (!subject) return { applied: false }
    for (const decision of decisions) await service.recordUserDecision({ ...decision, subject, ifAbsent: true })
    return { applied: true }
  }
  // Who a shown value comes from: the user, the file tags, or a route that changed it.
  const originOf = async (current, kinds) => {
    const author =
      current.changeSetId === undefined
        ? undefined
        : (await service.getChangeSet({ id: current.changeSetId })).changeSet?.author
    const byRoute = author
      ? author.kind !== 'user'
      : current.sourceId !== USER_SOURCE_ID && !TAG_SOURCE_KINDS.includes(kinds.get(current.sourceId))
    return {
      origin: byRoute ? 'route' : author || current.sourceId === USER_SOURCE_ID ? 'user' : 'tags',
      by: byRoute ? (author?.route ?? author?.id ?? current.sourceId) : undefined,
    }
  }
  const textOf = (value) => (typeof value === 'string' || typeof value === 'number' ? String(value) : undefined)
  // A receipt's summary names a track or an album, shortened to what the ledger keeps.
  const summaryOf = (text, name) => {
    const full = `${text} ${name}`
    if (full.length <= MAX_SUMMARY_LENGTH) return full
    const kept = full.slice(0, MAX_SUMMARY_LENGTH - ELLIPSIS.length)
    return `${/[\uD800-\uDBFF]$/.test(kept) ? kept.slice(0, -1) : kept}${ELLIPSIS}`
  }
  // Requests that name their change, by change ID: what was asked, and the answer. A resend after a lost
  // reply is the same request under the same ID: it gets the first answer, also while that is still being
  // worked out, and whatever the catalog shows now (a field of it may have been undone since). The same ID
  // with another request, or naming a change set this bridge did not make for it, is refused.
  // Requests still being worked out are never forgotten; finished ones are kept, the newest first, up to a bound.
  const pending = new Map(),
    remembered = new Map()
  const once = async (changeId, request, work) => {
    if (changeId === undefined) return work()
    const asked = JSON.stringify(request),
      known = pending.get(changeId) ?? remembered.get(changeId)
    if (known) return known.asked === asked ? known.answer : CONFLICT
    const answer = (async () => ((await service.getChangeSet({ id: changeId })).changeSet ? CONFLICT : work()))()
    pending.set(changeId, { asked, answer })
    try {
      const result = await answer
      // An answer that saved nothing is not kept: the same request may be tried again.
      if (result.applied) {
        remembered.set(changeId, { asked, answer })
        for (const oldest of remembered.keys()) {
          if (remembered.size <= MAX_REMEMBERED) break
          remembered.delete(oldest)
        }
      }
      return result
    } finally {
      pending.delete(changeId)
    }
  }
  // A commit whose acknowledgement was lost may still have landed: the change set under its ID, with
  // exactly its operations, is that commit.
  const commit = async (input) => {
    try {
      return await service.commitChangeSet(input)
    } catch (error) {
      const { changeSet } = await service.getChangeSet({ id: input.id }).catch(() => ({ changeSet: undefined }))
      const sent = JSON.stringify(input.operations),
        landed = changeSet && JSON.stringify(changeSet.operations.map((item) => item.operation))
      if (changeSet?.author.kind === input.author.kind && landed === sent) return { status: 'applied', changeSet }
      throw error
    }
  }
  const trackReceipt = (changeSet) => ({
    applied: true,
    changeId: changeSet.id,
    fields: changeSet.operations.map((item) => item.operation.field),
  })
  const albumReceipt = (changeSet, skipped) => ({
    applied: true,
    changeId: changeSet.id,
    changes: changeSet.operations.length,
    tracks: new Set(changeSet.operations.map((item) => item.operation.subject.id)).size,
    skipped,
  })
  let bridge
  // Album-wide accept: what every track of an album would change to if its suggestions were taken.
  const albumAccept = {
    // Per track, the fields with a confident "Suggested" option (compareField): never over a hand-set value, never
    // one the sources are not sure of, and never one suggested only because it replaces junk, which a person
    // looks at track by track. Tracks with nothing to suggest are left out.
    async albumSuggestions({ albumId }) {
      const { album } = await service.getCatalogAlbum({ albumId })
      if (!album) return { albumId, tracks: [], complete: true, refreshing: false }
      const reviews = []
      for (let at = 0; at < album.tracks.length; at += SUGGESTION_CONCURRENCY) {
        reviews.push(
          ...(await Promise.all(
            album.tracks
              .slice(at, at + SUGGESTION_CONCURRENCY)
              .map((track) => bridge.trackReview({ assetId: track.assetId })),
          )),
        )
      }
      // One accept is one change set, so it carries no more than the ledger takes: the rest is offered once it is done.
      const tracks = []
      let offered = 0
      album.tracks.forEach((track, index) => {
        const changes = []
        for (const row of reviews[index].fields) {
          if (row.origin === 'user') continue
          const { suggested, confident, options } = compareField(row.candidates, row.value)
          if (!confident) continue
          changes.push({
            field: row.field,
            from: row.value,
            to: suggested,
            by: options.find((option) => option.value === suggested).sources.map((source) => source.label),
          })
        }
        if (!changes.length || offered + changes.length > MAX_ALBUM_SUGGESTIONS) return
        offered += changes.length
        tracks.push({ assetId: track.assetId, title: textOf(track.title), changes })
      })
      return {
        albumId,
        tracks,
        complete: reviews.every((review) => review.complete),
        refreshing: reviews.some((review) => review.refreshing === true),
      }
    },
    // The reviewed changes as one change set, so one Undo in Activity takes back all of it and each field can
    // still be undone on its own. A value that was set by hand, or is no longer the one reviewed (from), is left alone.
    // The check and the commit are one decision: the commit names the catalog version the check read, and an
    // album that changed in between (a hand edit, a scan) is checked again.
    async applyAlbumSuggestions({ albumId, items, changeId }) {
      const request = {
        kind: 'album',
        albumId,
        items: items.map((item) => [item.assetId, item.field, item.value.trim(), item.from]),
      }
      return once(changeId, request, async () => {
        for (let attempt = 0; attempt < ACCEPT_ATTEMPTS; attempt++) {
          const [{ album, version }, { sources }] = await Promise.all([
            service.getCatalogAlbum({ albumId }),
            service.listSources(),
          ])
          if (!album) return { applied: false, reason: 'unknown-album' }
          const kinds = new Map(sources.map((source) => [source.id, source.kind])),
            ours = new Set(album.tracks.map((track) => track.assetId)),
            operations = []
          for (const { assetId, field, value, from } of items) {
            const { asset } = ours.has(assetId) ? await service.getAsset({ assetId }) : {}
            const current = asset?.fields[field]
            const text = value.trim()
            if (
              !asset ||
              textOf(current?.value) !== from ||
              text === from ||
              (current && (await originOf(current, kinds)).origin === 'user')
            )
              continue
            operations.push({ kind: 'set-field', subject: { kind: 'asset', id: assetId }, field, value: text })
          }
          if (!operations.length) return { applied: false, reason: 'unchanged' }
          const result = await commit({
            id: changeId ?? newId(),
            author: USER_AUTHOR,
            operations,
            baseVersion: version,
            protectUserFields: true,
            committedAt: now(),
            summary: summaryOf('Accepted suggested details for', album.title ?? 'an album'),
          })
          if (result.status === 'applied') return albumReceipt(result.changeSet, items.length - operations.length)
          if (result.reason !== 'stale') return { applied: false, reason: result.reason }
        }
        return { applied: false, reason: 'stale' }
      })
    },
  }
  return (bridge = {
    ...albumAccept,
    // Read from the projection: one small row per album, however large the library.
    async albums() {
      const albums = {}
      for (let offset = 0; ; offset += MAX_ALBUM_PAGE) {
        const page = await service.listCatalogAlbums({ offset, limit: MAX_ALBUM_PAGE, sort: 'added', all: true })
        for (const album of page.albums) {
          const state = {
            albumId: album.id,
            favorite: album.favorite,
            availability: album.availability,
            traits: album.traits,
          }
          for (const link of album.links) if (link.sourceId === providerSourceId) albums[link.externalId] = state
        }
        if (!page.albums.length || offset + page.albums.length >= page.total) return { albums }
      }
    },
    // The read model the window browses: albums in the order asked for, one album with its
    // tracks, and a search that pages each kind on its own.
    catalogAlbums: (request = {}) => service.listCatalogAlbums(request),
    catalogAlbum: ({ albumId }) => service.getCatalogAlbum({ albumId }),
    async catalogSearch({ query, ...pages }) {
      const result = { albums: [], artists: [], tracks: [], trackAlbums: [], version: 0 }
      for (const [name, kind] of Object.entries(SEARCH_PAGES)) {
        if (!pages[name]) continue
        const found = await service.searchCatalog({
          query,
          kinds: [kind],
          offset: pages[name].offset,
          limit: pages[name].limit,
        })
        result[name] = found[name]
        result.version = found.version
      }
      // A track is shown with its album, also when the album itself did not match.
      const known = new Set(result.albums.map((album) => album.id))
      for (const { albumId } of result.tracks) {
        if (known.has(albumId)) continue
        known.add(albumId)
        const { album } = await service.getCatalogAlbum({ albumId })
        if (album) {
          const { tracks, ...summary } = album
          result.trackAlbums.push(summary)
        }
      }
      return result
    },
    // Current stream IDs for tracks the window kept from an earlier run.
    playbackLinks: (request) => service.getPlaybackLinks(request),
    // Where each reviewed field of an album comes from, and what may be done with it.
    async albumReview({ albumId }) {
      const [{ album }, { album: projected, version }, { sources }] = await Promise.all([
        service.getAlbum({ albumId }),
        service.getCatalogAlbum({ albumId }),
        service.listSources(),
      ])
      if (!album) return { fields: [], version }
      const kinds = new Map(sources.map((source) => [source.id, source.kind]))
      const fields = []
      for (const field of REVIEW_FIELDS) {
        const current = album.fields[field],
          locked = projected?.locks.includes(field) ?? false
        const value =
          typeof current?.value === 'string' || typeof current?.value === 'number' ? current.value : undefined
        if (value === undefined) {
          fields.push({ field, locked, undoable: false })
          continue
        }
        fields.push({
          field,
          value,
          ...(await originOf(current, kinds)),
          locked,
          undoable: current.changeSetId !== undefined,
        })
      }
      return { fields, version }
    },
    // A correction by the user: a change set of its own, so it has a receipt and an Undo.
    async setField({ albumId, field, value, changeId }) {
      const result = await service.commitChangeSet({
        id: changeId ?? newId(),
        author: USER_AUTHOR,
        operations: [
          {
            kind: 'set-field',
            subject: { kind: 'album', id: albumId },
            field,
            value: typeof value === 'string' ? value.trim() : value,
          },
        ],
        committedAt: now(),
      })
      return result.status === 'applied' ? { applied: true } : { applied: false, reason: result.reason }
    },
    // A locked field refuses every automated change. The user is not held by it.
    async lockField({ albumId, field, locked, changeId }) {
      const result = await service.commitChangeSet({
        id: changeId ?? newId(),
        author: USER_AUTHOR,
        operations: [{ kind: 'lock-field', subject: { kind: 'album', id: albumId }, field, locked }],
        committedAt: now(),
      })
      return result.status === 'applied' ? { applied: true } : { applied: false, reason: result.reason }
    },
    // One track, field by field: the value shown, and what each source says it should be.
    // Stored observations are the newest per source. suggestions adds what a service outside
    // the catalog offers ({ field, value, sourceId, label, confidence, basis? }); when it fails
    // the stored ones are still shown. refreshing: a service is being asked in the background.
    async trackReview({ assetId }) {
      const subject = { kind: 'asset', id: assetId }
      const [{ asset }, { sources }] = await Promise.all([service.getAsset({ assetId }), service.listSources()])
      if (!asset) return { assetId, fields: [], complete: true }
      const byId = new Map(sources.map((source) => [source.id, source])),
        kinds = new Map(sources.map((source) => [source.id, source.kind]))
      const newest = new Map()
      for (const observation of (await service.listObservations({ subject })).observations) {
        const key = `${observation.field}\n${observation.sourceId}`
        if (TRACK_REVIEW_FIELDS.includes(observation.field) && !(newest.get(key)?.observedAt > observation.observedAt))
          newest.set(key, observation)
      }
      const shown = Object.fromEntries(TRACK_REVIEW_FIELDS.map((field) => [field, textOf(asset.fields[field]?.value)]))
      // The hook answers with a list, or with { candidates, refreshing } when it asks services in the background.
      let offered = [],
        complete = true,
        refreshing = false
      try {
        const answer = suggestions
          ? await suggestions({ assetId, albumId: asset.albumId, duration: asset.duration, fields: shown })
          : []
        offered = Array.isArray(answer) ? answer : answer.candidates
        refreshing = !Array.isArray(answer) && answer.refreshing === true
      } catch {
        complete = false
      }
      const fields = []
      for (const field of TRACK_REVIEW_FIELDS) {
        const current = asset.fields[field],
          value = shown[field]
        const candidates = [...newest.values()]
          .filter((observation) => observation.field === field && textOf(observation.value) !== undefined)
          .map((observation) => {
            const source = byId.get(observation.sourceId),
              tags = TAG_SOURCE_KINDS.includes(source?.kind)
            return {
              value: textOf(observation.value),
              sourceId: observation.sourceId,
              label: tags && source.kind === 'local-folder' ? 'File tags' : (source?.label ?? observation.sourceId),
              confidence: tags ? DEFAULT_CONFIDENCE.tags : DEFAULT_CONFIDENCE[observation.evidenceClass],
              basis: tags ? FILE_TAGS_BASIS : undefined,
            }
          })
        for (const item of offered) {
          if (
            isObject(item) &&
            item.field === field &&
            isTagText(item.value) &&
            isCatalogId(item.sourceId) &&
            isConfidence(item.confidence)
          ) {
            candidates.push({
              value: item.value,
              sourceId: item.sourceId,
              label: typeof item.label === 'string' ? item.label : item.sourceId,
              confidence: item.confidence,
              basis: typeof item.basis === 'string' ? item.basis : undefined,
              ...(item.bulk === false ? { bulk: false } : {}),
              ...(item.blank === true ? { blank: true } : {}),
              ...(item.checked === false ? { checked: false } : {}),
            })
          }
        }
        const { origin, by } = value === undefined ? {} : await originOf(current, kinds)
        // A value set through the ledger is a candidate too: the user's own is certain.
        if (value !== undefined && current.changeSetId !== undefined) {
          candidates.push(
            origin === 'user'
              ? { value, sourceId: USER_SOURCE_ID, label: 'You', confidence: DEFAULT_CONFIDENCE.user }
              : {
                  value,
                  sourceId: current.sourceId,
                  label: `Kept (${by})`,
                  confidence: DEFAULT_CONFIDENCE[current.evidenceClass],
                },
          )
        }
        fields.push({ field, value, origin, by, undoable: current?.changeSetId !== undefined, candidates })
      }
      return { assetId, albumId: asset.albumId, fields, complete, refreshing }
    },
    // What the user chose in a review, as one change set: one receipt and one Undo for the
    // whole gesture, each field also undoable on its own. Values already shown are left out.
    async applyTrackReview({ assetId, values, changeId }) {
      const request = {
        kind: 'track',
        assetId,
        values: TRACK_REVIEW_FIELDS.map((field) => [field, values[field]?.trim()]),
      }
      return once(changeId, request, async () => {
        const subject = { kind: 'asset', id: assetId }
        const { asset } = await service.getAsset({ assetId })
        if (!asset) return { applied: false, reason: 'unknown-track' }
        const operations = TRACK_REVIEW_FIELDS.filter(
          (field) => values[field] !== undefined && values[field].trim() !== textOf(asset.fields[field]?.value),
        ).map((field) => ({ kind: 'set-field', subject, field, value: values[field].trim() }))
        if (!operations.length) return { applied: false, reason: 'unchanged' }
        const result = await commit({
          id: changeId ?? newId(),
          author: USER_AUTHOR,
          operations,
          committedAt: now(),
          summary: summaryOf('Reviewed the details of', textOf(asset.fields.title?.value) ?? 'a track'),
        })
        return result.status === 'applied' ? trackReceipt(result.changeSet) : { applied: false, reason: result.reason }
      })
    },
    // Takes back the newest change to one field of an album or of a track, whoever made it.
    async undoField({ albumId, assetId, field }) {
      const result = await service.undoField({
        subject: albumId === undefined ? { kind: 'asset', id: assetId } : { kind: 'album', id: albumId },
        field,
        undoneAt: now(),
      })
      return result.status === 'undone'
        ? { status: 'undone' }
        : { status: 'blocked', reason: result.reason, blockedBy: result.blockedBy }
    },
    // A hand-set trait is a change set, so it has a receipt and an Undo. The window may name
    // the change itself: sending the same changeId again after a lost reply applies nothing twice.
    // Several sends of one gesture, as a slider drag makes, are one change set: its Undo
    // goes back to the value from before the gesture.
    setTrait: (request) => commitField(request, traitField(request.trait), request.value),
    setFavorite: (request) => commitField(request, FAVORITE_FIELD, request.value),
    // Copies hand-set traits and favourites as user decisions made at decidedAt. Replaying it
    // only fills missing decisions. Mirrored preferences cannot redate an existing decision. Albums with no anchor
    // yet are returned as pending, to be migrated after a later scan.
    async migrate({ decidedAt, albums }) {
      const migrated = [],
        pending = []
      for (const { providerAlbumId, favorite, traits = {} } of albums) {
        const decisions = Object.entries(traits).map(([trait, value]) => ({ kind: 'trait', trait, value, decidedAt }))
        if (favorite !== undefined) decisions.push({ kind: 'favorite', value: favorite, decidedAt })
        const { applied } = await decide(providerAlbumId, decisions)
        ;(applied ? migrated : pending).push(providerAlbumId)
      }
      return { migrated, pending }
    },
    // Receipts of what changed, newest first.
    async activity({ offset = 0, limit = ACTIVITY_PAGE } = {}) {
      const { changeSets, total } = await service.listChangeSets({ offset, limit })
      const titles = new Map(),
        songTitles = new Map()
      const subjects = changeSets
        .flatMap((changeSet) => changeSet.operations.map((item) => item.operation))
        .flatMap((operation) => [
          operation.subject,
          ...[operation.into, operation.albumId].filter(Boolean).map((id) => ({ kind: 'album', id })),
        ])
        .filter((subject) => subject?.kind === 'album')
      for (const { id } of subjects) {
        if (titles.has(id)) continue
        const { album } = await service.getCatalogAlbum({ albumId: id })
        titles.set(id, album?.title)
        for (const track of album?.tracks ?? []) songTitles.set(track.assetId, track.title)
      }
      const unnamed = [
        ...new Set(changeSets.flatMap((changeSet) => changeSet.operations.map((item) => assetOf(item.operation)))),
      ].filter((id) => id !== undefined && !songTitles.get(id))
      await Promise.all(
        unnamed.slice(0, MAX_NAMED_SONGS).map(async (assetId) => {
          songTitles.set(assetId, (await service.getAsset({ assetId })).asset?.fields?.title?.value)
        }),
      )
      const songOf = (assetId) => songTitles.get(assetId) ?? 'A song'
      const nameOf = (subject) => (subject.kind === 'album' ? (titles.get(subject.id) ?? 'an album') : 'a track')
      const entries = changeSets.map((changeSet) => {
        const [first, ...others] = changeSet.operations
        const described = describeOperation(first.operation, nameOf)
        const undone = UNDONE_STATES.includes(changeSet.state)
        const blocked = !undone && changeSet.dependents.length > 0
        const { author } = changeSet
        return {
          id: changeSet.id,
          ...(changeSet.batch ? { batch: changeSet.batch } : {}),
          ...(author.kind === 'job' && author.id === 'tidy-up' && /^auto-(title|artist):/.test(changeSet.batch)
            ? { step: changeSet.batch }
            : {}),
          at: changeSet.committedAt,
          actor: author.kind === 'user' ? 'you' : 'kept',
          // The route that proposed it, also when a job ran the route.
          route: author.kind === 'user' ? undefined : (author.route ?? author.id),
          summary:
            changeSet.summary ?? (others.length ? `${described.summary} and ${others.length} more` : described.summary),
          detail: blocked ? BLOCKED_DETAIL : changeSet.state === 'suppressed' ? SUPPRESSED_DETAIL : described.detail,
          undone,
          undoable: !undone && !blocked,
          operations: changeSet.operations.map((item, index) => ({
            index,
            ...compareOperation(item, nameOf, songOf),
            undone: item.state === 'undone',
          })),
        }
      })
      return { entries, total }
    },
    // Undoes one change set as the user, or the chosen operations of it. Dependents are reported, not taken along.
    async undo({ id, operations }) {
      const result = await service.undoChangeSet({ id, operations, undoneAt: now() })
      return result.status === 'undone'
        ? { status: 'undone' }
        : { status: 'blocked', reason: result.reason, blockedBy: result.blockedBy }
    },
    // The editor's list of songs. applied: the change is complete, so every window shows something else.
    openSongs: (request) => songs.openSongs(request),
    songCounts: (request) => songs.songCounts(request),
    songWindow: (request) => songs.songWindow(request),
    songSelection: (request) => songs.songSelection(request),
    editSongs: async (request) => finishedEdit(await songs.editSongs({ ...request, now: now() })),
    continueSongEdit: async ({ batch }) => finishedEdit(await songs.continueSongEdit({ batch })),
    // Undoes a part of an edit: called again with before until nothing remains.
    async undoSongEdit({ batch, before }) {
      const result = await service.undoBatch({ batch, before, undoneAt: now() })
      return { ...result, applied: !result.remaining }
    },
    // Traits computed from the sound of each analysed album, by anchor ID. A view for display and Dig, not a decision.
    estimatedTraits: async () => ({ albums: estimates ? await estimates.estimate() : {} }),
    similarAlbums: async ({ albumId }) => soundSimilarity?.(albumId) ?? { analysed: false, albumIds: [] },
    // Runs a deterministic tool with no LLM involved. Only IDs and scores come back.
    tool: async ({ name, input }) => {
      if (!tools) throw new Error('Tools are not available')
      return tools.run(name, input)
    },
    consent: () => service.getConsent(),
    setConsent: ({ consent, value }) => service.setConsent({ consent, value, decidedAt: now() }),
  })
}
