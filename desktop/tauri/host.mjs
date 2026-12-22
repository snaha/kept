import { Entry } from '@napi-rs/keyring'
import { execFile } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { installedAdapters, startAdapter } from '../features.js'
import { secureStorage } from './secure-storage.js'

const directory = process.argv[2]
const load = installedAdapters(import.meta.dirname).get('spotify')
if (!load || !directory) throw new Error('Missing or damaged Spotify plugin')
const open = promisify(execFile)
const send = (message) => process.stdout.write(JSON.stringify(message) + '\n')
let entry
try {
  entry = new Entry('dev.musicapp.kept.tauri', 'spotify', { linux: { store: 'secret-service' } })
} catch {
  // On a headless Linux machine the vault may be unavailable.
}
await mkdir(directory, { recursive: true })
const provider = startAdapter('spotify', load, {
  directory,
  safeStorage: secureStorage(entry),
  openExternal: async (target) => {
    const url = new URL(target)
    if (!['https://accounts.spotify.com', 'https://open.spotify.com'].includes(url.origin))
      throw new Error('Unexpected Spotify link')
    await open(process.platform === 'darwin' ? '/usr/bin/open' : '/usr/bin/xdg-open', [url.href])
  },
  onConsent: (value) =>
    writeFile(path.join(directory, 'consent.json'), JSON.stringify({ value, decidedAt: Date.now() }), { mode: 0o600 }),
  onChange: (status) => send({ status }),
})

const input = createInterface({ input: process.stdin })
input.on('line', async (line) => {
  let id
  try {
    const message = JSON.parse(line)
    id = message.id
    const { operation, request } = message
    if (!Object.hasOwn(provider.operations, operation)) throw new Error('Unknown Spotify operation')
    const result = await provider.operations[operation](await provider.ready, request ?? undefined)
    send({ id, value: result })
  } catch (error) {
    send({ id, error: error.message || 'Spotify request failed' })
  }
})
input.on('close', () => void provider.dispose().finally(() => process.exit()))
