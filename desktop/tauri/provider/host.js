import { startAdapter } from 'runtime'
import { manifest, createAdapter } from 'adapter'
import { writeFile } from 'node:fs/promises'
import { call, background } from 'platform'

const redirectUri = 'http://127.0.0.1:8888/callback'
const authorize = async ({ buildUrl, state, signal }) => {
  const code = await background({ op: 'authorize', url: buildUrl(redirectUri), state }, signal)
  return { code, redirectUri }
}

const send = (message) => output(JSON.stringify(message))
const load = async () => ({
  manifest,
  createAdapter: (context) => createAdapter(context, { authorize }),
})
// The adapter treats a missing grant as a fresh profile. Distinguish a
// present grant that could not be unlocked so the shell never caches it.
let locked = false
const provider = startAdapter('spotify', load, {
  directory: 'spotify',
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value) => ({ ciphertext: call({ op: 'encrypt', value }) }),
    decryptString: ({ ciphertext }) => {
      try {
        return call({ op: 'decrypt', ciphertext })
      } catch (error) {
        locked = true
        throw error
      }
    },
  },
  openExternal: (url) => background({ op: 'open', url }),
  onConsent: (value) => writeFile('spotify/consent.json', JSON.stringify({ value, decidedAt: Date.now() })),
  onChange: (status) => send({ status }),
})

globalThis.dispatch = async (line) => {
  let id
  try {
    const message = JSON.parse(line)
    id = message.id
    const { operation, request } = message
    if (!Object.hasOwn(provider.operations, operation)) throw new Error('Unknown Spotify operation')
    const value = await provider.operations[operation](await provider.ready, request ?? undefined)
    if (operation === 'disconnect' || (operation === 'connect' && value?.connected)) locked = false
    if (locked && operation === 'status' && !value.connected && !value.error)
      value.error = 'Could not unlock Spotify credentials. Unlock the system vault and restart Kept or sign in again.'
    send({ id, value })
  } catch (error) {
    send({ id, error: error.message || 'Spotify request failed' })
  }
}
globalThis.closeHost = () => provider.dispose().finally(finish)
