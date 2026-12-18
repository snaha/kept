// Recognising songs by their sound needs three things: Kept's own AcoustID key, the fpcalc program, and the user's own
// AcoustID key. The user's key is encrypted with Electron's safeStorage and read only in the main process and the
// library process that asks. The window can learn that a key exists, never what it is.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { secretStorage } from './secret-storage.js'
import { checkSoundKey } from './sound-matcher.js'

export const SOUND_FILE = 'acoustid.json'
// AcoustID's keys are short words of letters, digits, - and _.
const USER_KEY = /^[\w-]{6,64}$/
const PRIVATE_DIRECTORY = 0o700
const PRIVATE_FILE = 0o600

export function createSoundSettings({ directory, safeStorage, client, fpcalc, check = checkSoundKey }) {
  const file = path.join(directory, SOUND_FILE)
  const read = () => {
    try {
      const { key } = JSON.parse(readFileSync(file, 'utf8'))
      return typeof key === 'string' ? key : undefined
    } catch {
      return undefined
    }
  }
  // Decrypted once: a job asks for it every time it starts.
  let opened
  const keyOf = () => {
    const cipher = read()
    if (!cipher) return undefined
    if (opened?.cipher !== cipher) {
      try {
        opened = { cipher, key: safeStorage.decryptString(Buffer.from(cipher, 'base64')) }
      } catch {
        return undefined
      }
    }
    return opened.key
  }
  const available = Boolean(client && fpcalc)
  const status = () => {
    const { ok, reason } = secretStorage(safeStorage)
    return {
      available,
      hasKey: available && keyOf() !== undefined,
      canStoreKey: ok,
      ...(ok ? {} : { storeKeyReason: reason }),
    }
  }
  return {
    status,
    // What a library process needs, or undefined when songs cannot be recognised.
    tools() {
      const key = available ? keyOf() : undefined
      return key && { fpcalc, client, key }
    },
    // Asks AcoustID whether it takes the key first, so a wrong one is said at once and not found out song by song.
    async save(key) {
      const storage = secretStorage(safeStorage)
      if (!available) throw new Error('This version of Kept cannot recognise songs by their sound.')
      if (!storage.ok) throw new Error(storage.reason)
      const typed = typeof key === 'string' ? key.trim() : ''
      if (!USER_KEY.test(typed))
        throw new Error('That does not look like an AcoustID key. Copy it from acoustid.org/api-key.')
      await check({ client, key: typed })
      mkdirSync(directory, { recursive: true, mode: PRIVATE_DIRECTORY })
      const temporary = `${file}.${process.pid}.tmp`
      writeFileSync(temporary, JSON.stringify({ key: safeStorage.encryptString(typed).toString('base64') }), {
        mode: PRIVATE_FILE,
      })
      renameSync(temporary, file)
      return status()
    },
    clear() {
      opened = undefined
      if (existsSync(file)) rmSync(file)
      return status()
    },
  }
}
