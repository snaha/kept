import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { createInterface } from 'node:readline'

const TIMEOUT = 10000
const plugin = `
import {writeFile} from 'node:fs/promises'
import {randomBytes, createHash} from 'node:crypto'
export const manifest = { apiVersion: 2, id: 'spotify', name: 'Test' }
export function createAdapter({directory,onChange},{authorize}) {
  const status = () => ({ connected:true, account:'fixture' })
  return {
    async init(){
      const verifier = randomBytes(48).toString('base64url')
      if (verifier.length !== 64 || createHash('sha256').update(verifier).digest('base64url').length !== 43) throw Error('PKCE')
      if (String(new URLSearchParams({q:'a + b'})) !== 'q=a+%2B+b') throw Error('Form encoding')
    },
    status, disconnect:status, library:()=>({items:[]}),
    async connect(){
      const buildUrl = redirect => 'https://accounts.spotify.com/authorize?redirect_uri=' + encodeURIComponent(redirect)
      const result = await authorize({buildUrl,state:'test-state'})
      if(result.code !== 'test-code') throw Error('Wrong callback')
      return status()
    },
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

test('imported Spotify code is pinned to the approved digest across restarts', { timeout: TIMEOUT }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'kept-import-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const hash = createHash('sha256').update(plugin).digest('hex')
  const module = join(root, hash + '.mjs')
  const helper = join(import.meta.dirname, 'provider/target/release/kept-spotify')
  const run = (digest) =>
    execFileSync(helper, [join(root, 'spotify'), digest], {
      input: '',
      env: { PATH: '' },
      timeout: TIMEOUT,
      stdio: 'pipe',
    })
  await writeFile(module, plugin)
  const host = spawn(helper, [join(root, 'spotify'), hash], { env: { PATH: '' } })
  t.after(() => host.kill())
  const lines = createInterface({ input: host.stdout })
  const status = once(lines, 'line')
  host.stdin.write(JSON.stringify({ operation: 'status', id: 'check' }) + '\n')
  assert.equal(JSON.parse((await status)[0]).value.account, 'fixture')
  const exited = once(host, 'exit')
  host.stdin.end()
  assert.equal((await exited)[0], 0)
  assert.equal(await readFile(join(root, 'spotify', 'closed'), 'utf8'), 'yes')
  await writeFile(module, 'throw Error()')
  assert.throws(() => run(hash), /checksum mismatch/)
  assert.throws(() => run('../adapter'), /Invalid Spotify digest/)
})

test(
  'Spotify sign-in can finish with a user-opened link and rejects unrelated callbacks',
  { timeout: TIMEOUT },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'kept-login-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const hash = createHash('sha256').update(plugin).digest('hex')
    await writeFile(join(root, hash + '.mjs'), plugin)
    const helper = join(import.meta.dirname, 'provider/target/release/kept-spotify')
    const LINK_BYTES = 16
    const path = randomBytes(LINK_BYTES).toString('hex')
    const host = spawn(helper, [join(root, 'spotify'), hash], {
      env: { PATH: '', KEPT_SPOTIFY_LOGIN_PATH: path },
    })
    t.after(() => host.kill())
    const lines = createInterface({ input: host.stdout })
    const connected = once(lines, 'line')
    host.stdin.write(JSON.stringify({ operation: 'connect', id: 'login' }) + '\n')
    const base = 'http://127.0.0.1:8888'
    const RETRY_MS = 50
    const request = (route) => fetch(base + route, { redirect: 'manual' })
    const deadline = Date.now() + TIMEOUT / 2
    let response
    while (!response && Date.now() < deadline) {
      response = await request('/signin/' + path).catch(() => undefined)
      if (!response) await wait(RETRY_MS)
    }
    assert.ok(response)
    assert.equal(response.status, 302)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(
      response.headers.get('location'),
      'https://accounts.spotify.com/authorize?redirect_uri=' + encodeURIComponent(base + '/callback'),
    )
    assert.equal((await request('/signin/wrong')).status, 400)
    assert.equal((await request('/callback?code=wrong&state=other')).status, 400)
    assert.equal((await request('/callback?code=test-code&state=test-state')).status, 200)
    assert.equal(JSON.parse((await connected)[0]).value.connected, true)
    const exited = once(host, 'exit')
    host.stdin.end()
    assert.equal((await exited)[0], 0)
  },
)
