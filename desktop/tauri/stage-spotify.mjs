import { copyFileSync, mkdirSync } from 'node:fs'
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
copyFileSync('provider/target/release/kept-spotify', path.join(host, 'kept-spotify'))
