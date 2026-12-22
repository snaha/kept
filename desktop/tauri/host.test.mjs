import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const TIMEOUT = 10000
const plugin = `
import {writeFile} from 'node:fs/promises'
import {randomBytes, createHash} from 'node:crypto'
export const manifest = { apiVersion: 2, id: 'spotify', name: 'Test' }
export function createAdapter({directory,onChange}) {
  const status = () => ({ connected:true, account:'fixture' })
  return {
    async init(){
      const verifier = randomBytes(48).toString('base64url')
      if (verifier.length !== 64 || createHash('sha256').update(verifier).digest('base64url').length !== 43) throw Error('PKCE')
      if (String(new URLSearchParams({q:'a + b'})) !== 'q=a+%2B+b') throw Error('Form encoding')
    },
    status, connect:status, disconnect:status, library:()=>({items:[]}),
    command:async(action)=>{
      if(action==='pause') await fetch('https://invalid.example/', {signal:AbortSignal.timeout(1000)})
      onChange(status())
    }, playback:()=>undefined,
    dispose:()=>writeFile(directory+'/closed','yes'),
  }
}`

test(
  'staged Spotify host isolates sessions, rejects undeclared commands and disposes on EOF',
  { timeout: TIMEOUT },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'kept-host-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const folder = join(root, 'adapters', 'spotify')
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, 'adapter.mjs'), plugin)
    await writeFile(join(folder, 'enabled.sha256'), createHash('sha256').update(plugin).digest('hex'))
    const resources = join(root, 'resources')
    execFileSync(process.execPath, ['stage-spotify.mjs', root, resources], { cwd: import.meta.dirname })
    const data = join(root, 'data')
    const host = spawn(join(resources, 'spotify', 'kept-spotify'), [data], {
      env: { PATH: '' },
      stdio: ['pipe', 'pipe', 'inherit'],
    })
    t.after(() => host.kill())
    const rows = createInterface({ input: host.stdout })[Symbol.asyncIterator]()
    const next = async () => JSON.parse((await rows.next()).value)
    const call = (operation, request) => host.stdin.write(JSON.stringify({ id: operation, operation, request }) + '\n')
    call('status')
    assert.equal((await next()).value.account, 'fixture')
    call('constructor')
    assert.match((await next()).error, /Unknown Spotify/)
    call('command', { action: 'play', value: 'fixture', session: 'one' })
    assert.equal((await next()).status.connected, true)
    assert.equal((await next()).value, 'spotify')
    call('command', { action: 'pause', session: 'other' })
    assert.match((await next()).error, /session changed/)
    call('command', { action: 'pause', session: 'one' })
    assert.match((await next()).error, /Spotify request failed/)
    const exited = once(host, 'exit')
    host.stdin.end()
    assert.equal((await exited)[0], 0)
    assert.equal(await readFile(join(data, 'closed'), 'utf8'), 'yes')
    await writeFile(join(resources, 'spotify', 'adapters', 'spotify', 'adapter.mjs'), 'throw Error()')
    assert.throws(
      () => execFileSync(join(resources, 'spotify', 'kept-spotify'), [data], { stdio: 'pipe' }),
      /checksum mismatch/,
    )
  },
)
