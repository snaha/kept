import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:https'
import { randomBytes, X509Certificate } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { once } from 'node:events'
import { client, destination, invite } from './pi-client.js'
import { upload } from './pi-sync.js'

const secret = () => randomBytes(32).toString('base64url')
test('allow only a bare HTTPS origin and a complete invitation', () => {
  assert.equal(destination('https://pi.local:4546/'), 'https://pi.local:4546')
  assert.equal(destination('https://[fd00::10]:4546/'), 'https://[fd00::10]:4546')
  for (const value of [
    'https://pi:0',
    'https://[::1]@pi',
    'https://[invalid]',
    'http://pi',
    'https://pi/x',
    'https://guest@pi',
    'https://pi#fragment',
    'https://pi/?code=x',
    'pi.local',
  ])
    assert.throws(() => destination(value))
  for (const value of ['', 'fake', secret() + '.', secret() + '.' + secret() + '.']) assert.throws(() => invite(value))
})

test('the pinned certificate is checked before any HTTP request, even with a self-signed leaf', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'kept-link-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
      '-out',
      'cert.pem',
      '-keyout',
      'key.pem',
    ],
    { cwd: dir, stdio: 'ignore' },
  )
  const cert = readFileSync(join(dir, 'cert.pem'))
  const pin = new X509Certificate(cert).fingerprint256.replaceAll(':', '')
  const seen = []
  const server = createServer({ cert, key: readFileSync(join(dir, 'key.pem')) }, (req, res) => {
    seen.push(req.headers.authorization)
    res.end('{}')
  })
  server.listen(0, '::1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const access = secret()
  async function send(fingerprint) {
    const c = client(
      { address: 'https://[::1]:' + server.address().port, pin: fingerprint, access },
      new AbortController().signal,
    )
    try {
      return await c.call({ kind: 'status' })
    } finally {
      c.close()
    }
  }
  await assert.rejects(send(secret()), /certificate/)
  assert.equal(seen.length, 0)
  await send(Buffer.from(pin, 'hex').toString('base64url'))
  assert.deepEqual(seen, ['Bearer ' + access])
})

test('never publish incomplete data or send a recording absent from the source', async () => {
  const index = {
    revision: 'rev',
    keys: {},
    rows: new Map([['k', { timeline: '{}', windows: Buffer.alloc(1), scores: Buffer.alloc(1) }]]),
  }
  for (const key of ['k', 'unknown']) {
    const steps = []
    await assert.rejects(
      upload(
        index,
        async (msg) => {
          steps.push(msg.kind)
          if (msg.kind === 'begin') return { wanted: [key] }
          throw new Error('dropped')
        },
        () => {},
      ),
    )
    assert.deepEqual(steps, key === 'k' ? ['begin', 'batch'] : ['begin'])
  }
})
