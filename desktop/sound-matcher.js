import { execFile } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { reduceSoundMatches } from '../shared/sound-match.js'
import desktopPackage from './package.json' with { type: 'json' }

// Recognises a song by its sound: Chromaprint's fpcalc makes a fingerprint of the file, AcoustID says which recordings
// have it. Only the fingerprint, the length and the two keys are sent. It runs in a library process, at low priority.
export const ACOUSTID_API = 'https://api.acoustid.org/v2/lookup'
// AcoustID allows three requests a second.
export const SOUND_INTERVAL_MS = 350
// fpcalc listens to the first two minutes, which is what AcoustID compares.
const LISTEN_SECONDS = 120
const FINGERPRINT_TIMEOUT_MS = 60000
const MAX_FINGERPRINT_BYTES = 2 ** 20
const LOOKUP_META = 'recordings releaseids sources'
const RETRY_WAIT_MS = 2000
const HTTP_TOO_MANY = 429
// AcoustID's error codes for a key it does not take: the application's, the user's, and a user key that is missing.
export const APPLICATION_KEY_ERROR = 4
export const USER_KEY_ERRORS = Object.freeze([6, 21])
const TOO_MANY_ERROR = 14
// The example track of AcoustID's documentation, asked for to see whether a key is taken.
const KNOWN_TRACK = '9ff43b6a-4f16-427c-93c2-92307ca505e0'

const EXECUTABLE = process.platform === 'win32' ? 'fpcalc.exe' : 'fpcalc'
const SYSTEM_FOLDERS = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']
const isExecutable = (file) => {
  try {
    accessSync(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}
const run = promisify(execFile)
const failure = (code, message) => Object.assign(new Error(message), { code })

// Which fpcalc is used: the bundled one (scripts/fetch-fpcalc.mjs), or in a checkout the system's. undefined without one.
export function resolveFpcalc({ packaged, resources, desktop, env = process.env, exists = isExecutable }) {
  const bundled = packaged ? path.join(resources, EXECUTABLE) : path.join(desktop, 'bin', EXECUTABLE)
  if (exists(bundled)) return bundled
  if (packaged) return undefined
  const folders = [...(env.PATH ?? '').split(path.delimiter).filter(Boolean), ...SYSTEM_FOLDERS]
  return [env.KEPT_FPCALC, ...folders.map((folder) => path.join(folder, EXECUTABLE))].find(
    (file) => file && exists(file),
  )
}

// { duration, fingerprint } of a file, or undefined when it cannot be read as audio.
export async function fingerprintOf(fpcalc, file, signal) {
  try {
    const { stdout } = await run(fpcalc, ['-json', '-length', String(LISTEN_SECONDS), file], {
      signal,
      timeout: FINGERPRINT_TIMEOUT_MS,
      maxBuffer: MAX_FINGERPRINT_BYTES,
    })
    const { duration, fingerprint } = JSON.parse(stdout)
    return Number(duration) > 0 && typeof fingerprint === 'string' && fingerprint
      ? { duration: Math.round(duration), fingerprint }
      : undefined
  } catch (error) {
    if (signal?.aborted) throw failure('aborted', 'Aborted')
    if (error.code === 'ENOENT') throw failure('fingerprint', 'The fingerprint tool could not be started')
    return undefined
  }
}

// One request at a time for the whole process, whoever asks.
let queue = Promise.resolve()
let lastRequestAt = 0

async function ask(
  fields,
  {
    client,
    key,
    appVersion = desktopPackage.version,
    fetch = globalThis.fetch,
    sleep = delay,
    now = Date.now,
    intervalMs = SOUND_INTERVAL_MS,
    signal,
  },
) {
  const body = new URLSearchParams({ format: 'json', client, user: key, ...fields })
  const task = queue.then(async () => {
    for (let attempt = 0; ; attempt++) {
      const wait = lastRequestAt + intervalMs - now()
      if (wait > 0) await sleep(wait)
      if (signal?.aborted) throw failure('aborted', 'Aborted')
      lastRequestAt = now()
      let response, answer
      try {
        // In the body, so neither key is part of an address.
        response = await fetch(ACOUSTID_API, {
          method: 'POST',
          headers: { 'User-Agent': `Kept/${appVersion} ( ${desktopPackage.homepage} )` },
          body,
          signal,
        })
        answer = await response.json()
      } catch {
        throw failure(signal?.aborted ? 'aborted' : 'network', 'AcoustID could not be reached')
      }
      if (answer?.status === 'ok') return answer
      const code = answer?.error?.code
      if (code === APPLICATION_KEY_ERROR)
        throw failure('application-key', 'AcoustID does not accept this version of Kept')
      if (USER_KEY_ERRORS.includes(code)) throw failure('user-key', 'AcoustID does not accept your key')
      const busy = response.status === HTTP_TOO_MANY || code === TOO_MANY_ERROR
      if (!busy || attempt > 0) throw failure('network', `AcoustID answered ${response.status}`)
      await sleep(RETRY_WAIT_MS)
    }
  })
  queue = task.catch(() => {})
  return task
}

// Whether AcoustID takes this key. Throws 'user-key', 'application-key' or 'network'.
export const checkSoundKey = async (options) => {
  await ask({ trackid: KNOWN_TRACK }, options)
}

// tools: { fpcalc, client, key }, prepared by the main process. known: [{ assetId, matches }], answers kept earlier.
// match({ assetId, file }) -> matches, or undefined when the file cannot be read.
export function createSoundMatcher({ fpcalc, known = [], rest, signal, ...options }) {
  const kept = new Map(known.map(({ assetId, matches }) => [assetId, matches]))
  const fresh = new Map()
  return {
    async match({ assetId, file }) {
      if (kept.has(assetId)) return kept.get(assetId)
      if (!file) return undefined
      await rest?.()
      const print = await fingerprintOf(fpcalc, file, signal)
      if (!print) return undefined
      const matches = reduceSoundMatches(
        await ask(
          { meta: LOOKUP_META, duration: String(print.duration), fingerprint: print.fingerprint },
          { ...options, signal },
        ),
      )
      kept.set(assetId, matches)
      fresh.set(assetId, matches)
      return matches
    },
    // What this matcher learned, for the catalog to keep.
    fresh: () => [...fresh].map(([assetId, matches]) => ({ assetId, matches })),
  }
}
