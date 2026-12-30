import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { statSync } from 'node:fs'
import { parentPort, workerData } from 'node:worker_threads'
import { client, PairingError, RevokedError } from './pi-client.js'

const TOO_LARGE = Symbol('manifest limit')
const PARTIAL = Symbol('unavailable files')
const HASH_MS = 2 * 60 * 60 * 1000
const BATCH_BYTES = 1024 * 1024
const LIMIT_BYTES = 15 * 1024 * 1024
const INDEX_VERSION = 1
const encoded = (bytes) => Buffer.from(bytes).toString('base64')

// Keep a coherent generation in the worker, never a transaction open over the network.
export function readIndex(source, previous) {
  const { dev, ino } = statSync(source)
  const db = new DatabaseSync(source, { readOnly: true })
  try {
    db.exec('PRAGMA trusted_schema=OFF; BEGIN')
    if (db.prepare('PRAGMA user_version').get().user_version !== INDEX_VERSION) throw new Error('Unsupported index')
    const stamp = [dev, ino, db.prepare('SELECT revision FROM generation').get().revision].join('/')
    if (stamp === previous?.stamp) return previous
    const prompts = db
      .prepare('SELECT text,vector FROM prompt ORDER BY rowid')
      .all()
      .map((row) => [row.text, encoded(row.vector)])
    const hash = createHash('sha256').update(JSON.stringify(prompts))
    const rows = new Set()
    let omitted = 0
    const keys = {}
    const versions = {}
    const payloads = {}
    const recordings = db.prepare(
      'SELECT key,size,timeline,windows,scores FROM recording JOIN (SELECT DISTINCT key,size FROM binding) USING(key) ORDER BY key',
    )
    for (const { key, size, timeline, windows, scores } of recordings.iterate()) {
      if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('Invalid recording key')
      versions[key] = createHash('sha256').update(timeline).update(windows).update(scores).digest('hex')
      const encodedBytes = (n) => 4 * Math.ceil(n / 3)
      if (
        Buffer.byteLength(JSON.stringify({ key, timeline, windows: '', scores: '' })) +
          encodedBytes(windows.length) +
          encodedBytes(scores.length) >
        LIMIT_BYTES
      ) {
        omitted++
        continue
      }
      payloads[key] = [windows.length, createHash('sha256').update(windows).update(scores).digest('hex')]
      hash.update(key).update(versions[key])
      rows.add(key)
      keys[key] = size
    }
    if ((!rows.size && !omitted) || !prompts.length) throw new Error('Waiting for indexing.')
    hash.update(String(omitted))
    return { source, omitted, stamp, revision: hash.digest('hex'), rows, keys, prompts, versions, payloads }
  } finally {
    db.close()
  }
}

export async function upload(index, call, report) {
  const { keys, versions, prompts, revision, rows } = index
  let manifest = { kind: 'begin', keys, versions, prompts, revision, payloads: index.payloads }
  if (Buffer.byteLength(JSON.stringify(manifest)) > LIMIT_BYTES) {
    const { sizes } = await call({ kind: 'sizes' })
    const allowed = new Set(sizes)
    const candidates = Object.keys(keys).filter((key) => allowed.has(keys[key]))
    const subset = (map) => Object.fromEntries(candidates.map((key) => [key, map[key]]))
    manifest = { ...manifest, keys: subset(keys), versions: subset(versions), payloads: subset(index.payloads) }
    if (Buffer.byteLength(JSON.stringify(manifest)) > LIMIT_BYTES) return TOO_LARGE
  }
  const { wanted, timelines = [], limited, empty, partial } = await call(manifest, HASH_MS)
  if (partial) return PARTIAL
  if (empty) return 0
  if (limited) return undefined
  const reuse = new Set(timelines)
  if (!Array.isArray(wanted) || wanted.length > rows.size || new Set(wanted).size !== wanted.length)
    throw new Error('Invalid matches.')
  let batch = []
  let bytes = 0
  let sent = 0
  const flush = async () => {
    if (!batch.length) return
    await call({ kind: 'batch', revision, rows: batch })
    sent += batch.length
    report(`Syncing ${sent} of ${wanted.length} recordings…`)
    batch = []
    bytes = 0
  }
  const db = index.source && new DatabaseSync(index.source, { readOnly: true })
  try {
    db?.exec('PRAGMA trusted_schema=OFF')
    const lookup = db?.prepare('SELECT timeline,windows,scores FROM recording WHERE key=?')
    for (const key of wanted) {
      if (!rows.has(key) || (lookup && !Object.hasOwn(manifest.keys, key))) throw new Error('Unexpected recording.')
      const row = lookup ? lookup.get(key) : rows.get(key)
      if (
        !row ||
        (lookup &&
          createHash('sha256').update(row.timeline).update(row.windows).update(row.scores).digest('hex') !==
            versions[key])
      )
        throw new Error('Index changed')
      const next = reuse.has(key)
        ? { key, timeline: row.timeline }
        : { key, timeline: row.timeline, windows: encoded(row.windows), scores: encoded(row.scores) }
      const size = Buffer.byteLength(JSON.stringify(next))
      if (size > LIMIT_BYTES) throw new Error('Recording exceeds sync limit.')
      if (bytes + size > BATCH_BYTES) await flush()
      batch.push(next)
      bytes += size
    }
    await flush()
  } finally {
    db?.close()
  }
  const result = await call({ kind: 'finish', revision })
  if (result.partial) return PARTIAL
  return result.count
}

if (parentPort && workerData?.sync) {
  const { source, peer } = workerData
  const controller = new AbortController()
  const transport = client(peer, controller.signal)
  const report = (message) => parentPort.postMessage({ message })
  let last
  parentPort.on('message', async () => {
    try {
      const status = await transport.call({ kind: 'status' })
      if (!status.idle) {
        parentPort.postMessage({ done: true, message: 'Waiting for the Pi to finish scanning or playing.' })
        return
      }
      const index = readIndex(
        source,
        last &&
          (status.revision === last.revision ||
            status.limited === last.revision ||
            status.empty === last.revision ||
            status.partial === last.revision ||
            (last.tooLarge && last.catalog === status.catalog))
          ? last
          : undefined,
      )
      let count = status.count
      if (index.tooLarge && index.catalog === status.catalog) count = TOO_LARGE
      else if (index.revision === status.partial) count = PARTIAL
      else if (index.revision === status.empty || (index.omitted && index.rows?.size === 0)) count = 0
      else if (index.revision === status.limited) count = undefined
      else if (index.revision !== status.revision) {
        report('Checking matching files on the Pi…')
        count = await upload(index, transport.call, report)
      }
      // Only the generation ID is needed between transfers.
      last = {
        revision: index.revision,
        stamp: index.stamp,
        omitted: index.omitted,
        tooLarge: count === TOO_LARGE,
        catalog: status.catalog,
      }
      const summary =
        count === PARTIAL
          ? 'Some files are unavailable. Reconnect storage and rescan the Pi.'
          : count === TOO_LARGE
            ? 'Too many matching files for one sync. Reduce the Pi library and rescan.'
            : count === undefined
              ? 'Too many matches for the Pi’s memory. Reduce the library and rescan. The previous index stays available.'
              : count === 0
                ? 'No matching files. Check that both libraries contain identical music files.'
                : `Up to date · ${count} files on the Pi`
      const omitted = index.omitted ? ` · Skipped ${index.omitted} oversized recordings on the Mac` : ''
      parentPort.postMessage({ done: true, message: summary + omitted })
    } catch (error) {
      if (error instanceof PairingError) {
        parentPort.postMessage({ done: true, revoked: error instanceof RevokedError, message: error.message })
        return
      }
      parentPort.postMessage({
        done: true,
        message: 'Sync pending. Keep both libraries available. Kept will retry automatically.',
      })
    }
  })
}
