import { copyFileSync, cpSync, mkdirSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { installedAdapters } from '../features.js'

const [profile, resources] = process.argv.slice(2)
if (!installedAdapters(profile).has('spotify'))
  throw new Error('Expected an enabled Spotify adapter in the selected profile')
const host = path.join(resources, 'spotify')
const adapter = path.join(host, 'adapters', 'spotify')
mkdirSync(adapter, { recursive: true })
for (const name of ['enabled.sha256', 'adapter.mjs'])
  copyFileSync(path.join(profile, 'adapters', 'spotify', name), path.join(adapter, name))
if (!installedAdapters(host).has('spotify')) throw new Error('Spotify changed during packaging')
for (const name of ['secure-storage.js', 'host.mjs']) copyFileSync(name, path.join(host, name))
copyFileSync('../features.js', path.join(resources, 'features.js'))
copyFileSync('package.json', path.join(resources, 'package.json'))
const keyring = realpathSync('node_modules/@napi-rs/keyring')
const platform = process.platform === 'linux' ? 'linux-' + process.arch + '-gnu' : 'darwin-' + process.arch
for (const name of ['keyring', 'keyring-' + platform]) {
  const source = realpathSync(path.join(keyring, '..', name))
  cpSync(source, path.join(host, 'node_modules', '@napi-rs', name), { recursive: true })
}
