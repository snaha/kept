import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

const KEY_BYTES = 32
const NONCE_BYTES = 12
const TAG_BYTES = 16
const PAYLOAD_START = NONCE_BYTES + TAG_BYTES
const CIPHER = 'aes-256-gcm'

// Only the random wrapping key lives in the OS vault. A failed unlock must
// never overwrite an existing key or fall back to plaintext on disk.
export function secureStorage(entry) {
  function key(create) {
    const saved = entry.getSecret()
    if (saved) return Buffer.from(saved)
    if (!create) throw new Error('Spotify credentials unavailable. Sign in again.')
    const secret = randomBytes(KEY_BYTES)
    entry.setSecret(secret)
    return secret
  }
  return {
    isEncryptionAvailable: () => Boolean(entry),
    encryptString(value) {
      const nonce = randomBytes(NONCE_BYTES)
      const cipher = createCipheriv(CIPHER, key(true), nonce)
      const bytes = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
      return Buffer.concat([nonce, cipher.getAuthTag(), bytes])
    },
    decryptString(bytes) {
      const cipher = createDecipheriv(CIPHER, key(false), bytes.subarray(0, NONCE_BYTES))
      cipher.setAuthTag(bytes.subarray(NONCE_BYTES, PAYLOAD_START))
      return Buffer.concat([cipher.update(bytes.subarray(PAYLOAD_START)), cipher.final()]).toString('utf8')
    },
  }
}
