import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, renameSync, existsSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:https'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'
import { piTransfer } from '../../../desktop/pi-transfer.js'
import { readIndex, upload } from '../../../desktop/pi-sync.js'
import { client, invite } from '../../../desktop/pi-client.js'

const TIMEOUT = 65000
const DIM = 512
const VECTOR_SIZE = DIM * 4
const wait = async (ready) => {
  for (let i = 0; i < 350; i++) {
    if (await ready()) return
    await sleep(100)
  }
  throw new Error('Pairing timed out')
}

test(
  'standalone HTTPS pairing, sync, remote text, offline fallback, interruption and revocation',
  { timeout: TIMEOUT },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'kept-link-'))
    const music = join(root, 'music')
    const profile = join(root, 'profile')
    mkdirSync(music)
    mkdirSync(join(profile, 'rust'), { recursive: true })
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const cert = join(root, 'cert.pem')
    const key = join(root, 'key.pem')
    const generate = (certPath, keyPath) =>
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
          certPath,
          '-keyout',
          keyPath,
        ],
        { stdio: 'ignore' },
      )
    generate(cert, key)
    const db = new DatabaseSync(join(profile, 'rust', 'sound-clap-v2.sqlite'))
    t.after(() => db.close())
    db.exec(`PRAGMA user_version=1;
 CREATE TABLE generation(revision INTEGER);INSERT INTO generation VALUES(1);
 CREATE TABLE prompt(text TEXT,vector BLOB);CREATE TABLE binding(key TEXT,size INTEGER);
 CREATE TABLE recording(key TEXT,timeline TEXT,windows BLOB,scores BLOB);`)
    const vector = Buffer.alloc(VECTOR_SIZE)
    vector.writeFloatLE(1)
    db.prepare('INSERT INTO prompt VALUES(?,?)').run('Fixture keys', vector)
    for (const i of [1, 2]) {
      const file = join(music, i + '.flac')
      execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=' + 440 * i + ':duration=1', file])
      const data = readFileSync(file)
      const id = createHash('sha256').update(data).digest('hex')
      db.prepare('INSERT INTO binding VALUES(?,?)').run(id, data.length)
      const score = Buffer.alloc(4)
      score.writeFloatLE(i / 2)
      const windows = Buffer.from(vector)
      windows.writeFloatLE(i / 2)
      db.prepare('INSERT INTO recording VALUES(?,?,?,?)').run(
        id,
        JSON.stringify({ duration: 1, traits: [[1, 2, 3]], wave: [1], points: [], apple: false, bpm: 0 }),
        windows,
        score,
      )
    }
    const password = randomUUID()
    const engine = spawn(process.env.KEPT_ENGINE ?? 'engine/target/debug/kept-engine', [], {
      env: {
        ...process.env,
        KEPT_HTTPS_CERT: cert,
        ND_PORT: '0',
        ND_DEVAUTOCREATEADMINPASSWORD: password,
        ND_MUSICFOLDER: music,
        ND_DATAFOLDER: root,
        KEPT_AUDIO: 'test-clock',
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    t.after(() => {
      engine.kill()
    })
    const [output] = await once(engine.stdout, 'data')
    const base = output.toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0]
    const api = async (path, body, passwordValue = password) => {
      const response = await fetch(base + '/' + path + '?u=admin&p=' + passwordValue, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      return response.ok ? response.json() : response.status
    }
    const trusted = { cert: readFileSync(cert), key: readFileSync(key) }
    const proxy = createServer(trusted, (req, res) => {
      const out = request(base + req.url, { method: 'POST', headers: req.headers }, (reply) => {
        res.writeHead(reply.statusCode, reply.headers)
        reply.pipe(res)
      })
      out.on('error', () => res.destroy())
      req.pipe(out)
    })
    proxy.listen(0, '127.0.0.1')
    await once(proxy, 'listening')
    t.after(() => {
      proxy.closeAllConnections()
      proxy.close()
    })
    const address = 'https://127.0.0.1:' + proxy.address().port
    assert.equal(await api('sound-pair', { kind: 'invite' }, 'wrong'), 401)
    const original = readFileSync(cert)
    const previous = await api('sound-pair', { kind: 'invite' })
    writeFileSync(cert, '-----BEGIN CERTIFICATE-----\nAQID\n-----END CERTIFICATE-----')
    const renewed = await api('sound-pair', { kind: 'invite' })
    assert.notEqual(invite(previous.code).pin, invite(renewed.code).pin)
    writeFileSync(cert, original)
    const { code } = await api('sound-pair', { kind: 'invite' })
    const mock = join(root, 'encoder')
    writeFileSync(mock, '#!/bin/sh\ncat >/dev/null\ncat "' + join(root, 'vector') + '"\n', { mode: 0o700 })
    writeFileSync(join(root, 'vector'), vector)
    const vault = {
      isEncryptionAvailable: () => true,
      encryptString: (value) => Buffer.from(value),
      decryptStringAsync: async (data) => ({ result: data.toString() }),
    }
    const models = () =>
      process.env.TEST_KEPT_ENCODER
        ? { KEPT_SOUND_ENCODER: process.env.TEST_KEPT_ENCODER }
        : { KEPT_SOUND_ENCODER: mock }
    const mac = piTransfer(profile, vault, models)
    t.after(() => mac.stop())
    await mac.start(address, code, async () => true)
    const peer = JSON.parse(readFileSync(join(profile, 'sound-pair.bin')))
    const controller = new AbortController()
    t.after(() => controller.abort())
    const replay = client({ address, ...invite(code) }, controller.signal)
    await assert.rejects(replay.call({ kind: 'claim' }), /fresh code/)
    const pi = client(peer, controller.signal)
    await wait(async () => {
      const state = await api('sound-pair', { kind: 'status' })
      return state.online && state.indexed
    })
    const local = () => api('sound', { kind: 'search', text: 'Fixture keys' })
    assert.equal(Object.keys((await local()).durations).length, 2)
    const searches = await Promise.all(
      ['delicate piano notes', 'soft strings'].map((text) => api('sound', { kind: 'search', text, useMac: true })),
    )
    for (const result of searches) assert.equal(Object.keys(result.durations).length, 2)
    const hashes = new DatabaseSync(join(root, 'sound-hashes.sqlite'), { readOnly: true })
    assert.equal(hashes.prepare('SELECT count(*) AS n FROM verified').get().n, 2)
    hashes.close()
    const phrase = { kind: 'search', text: 'filtered strings', useMac: true }
    assert.equal(Object.keys((await api('sound', phrase)).durations).length, 2)
    mac.stop()
    assert.equal(Object.keys((await api('sound', { ...phrase, albumIds: [] })).durations).length, 2)
    const revision = 'b'.repeat(64)
    const keys = Object.fromEntries(
      db
        .prepare('select key,size from binding')
        .all()
        .map((row) => [row.key, row.size]),
    )
    await pi.call({
      kind: 'begin',
      revision,
      keys,
      versions: Object.fromEntries(Object.keys(keys).map((k) => [k, revision])),
      prompts: [['x', vector.toString('base64')]],
    })
    await assert.rejects(pi.call({ kind: 'finish', revision }))
    assert.equal(Object.keys((await local()).durations).length, 2)
    const [remaining] = Object.keys(keys)
    const disjoint = await pi.call({
      kind: 'begin',
      revision,
      keys: {},
      versions: {},
      prompts: [['x', vector.toString('base64')]],
    })
    assert.ok(disjoint.empty)
    assert.equal((await pi.call({ kind: 'status' })).empty, revision)
    assert.equal(Object.keys((await local()).durations).length, 2)
    const subset = await pi.call({
      kind: 'begin',
      revision,
      keys: { [remaining]: keys[remaining] },
      versions: { [remaining]: revision },
      prompts: [['x', vector.toString('base64')]],
    })
    assert.equal(subset.count, 2)
    assert.deepEqual(subset.wanted, [remaining])
    const oversized = await pi.call({
      kind: 'begin',
      revision,
      keys,
      versions: Object.fromEntries(Object.keys(keys).map((k) => [k, revision])),
      payloads: { [remaining]: [1024 ** 3, revision] },
      prompts: [['x', vector.toString('base64')]],
    })
    assert.equal(oversized.limited, true)
    assert.equal((await pi.call({ kind: 'status' })).limited, revision)
    assert.equal(Object.keys((await local()).durations).length, 2)
    db.exec("UPDATE recording SET timeline=replace(timeline,'[1,2,3]','[2,2,3]')")
    const changed = readIndex(join(profile, 'rust', 'sound-clap-v2.sqlite'))
    const file = join(music, '1.flac')
    renameSync(file, file + '.away')
    const { sizes } = await pi.call({ kind: 'sizes' })
    for (const size of Object.values(keys)) assert.ok(sizes.includes(size))
    let first
    await assert.rejects(
      upload(
        changed,
        async (msg) => {
          if (msg.kind !== 'batch') return pi.call(msg)
          first = msg.rows[0]
          await pi.call({ ...msg, rows: [first] })
          throw new Error('Interrupted')
        },
        () => {},
      ),
      /Interrupted/,
    )
    const sent = []
    await upload(
      changed,
      async (msg) => {
        if (msg.kind === 'batch') sent.push(...msg.rows)
        return pi.call(msg)
      },
      () => {},
    )
    assert.equal(sent.length, 1)
    assert.notEqual(sent[0].key, first.key)
    assert.equal((await pi.call({ kind: 'status' })).partial, changed.revision)
    renameSync(file + '.away', file)
    assert.equal(Object.keys((await local()).durations).length, 2)
    for (const row of sent) assert.deepEqual(Object.keys(row).sort(), ['key', 'timeline'])
    assert.ok(!(await pi.call({ kind: 'status' })).limited)
    const smaller = await pi.call({
      kind: 'begin',
      revision,
      keys: { [remaining]: keys[remaining] },
      versions: { [remaining]: changed.versions[remaining] },
      prompts: changed.prompts,
      payloads: { [remaining]: changed.payloads[remaining] },
    })
    assert.equal(smaller.count, 2)
    assert.deepEqual(smaller.wanted, [])
    await pi.call({ kind: 'finish', revision })
    assert.equal(Object.keys((await local()).durations).length, 2)
    // A changed prompt must also work on the recording missing from the Mac.
    const extra = Buffer.alloc(VECTOR_SIZE)
    extra.writeFloatLE(1, 4)
    db.exec('SAVEPOINT subset')
    db.prepare('DELETE FROM binding WHERE key != ?').run(remaining)
    db.prepare('INSERT INTO prompt VALUES(?,?)').run('Extra fixture', extra)
    db.exec('UPDATE recording SET scores=CAST(scores || zeroblob(4) AS BLOB); RELEASE subset')
    const revised = readIndex(join(profile, 'rust', 'sound-clap-v2.sqlite'))
    await upload(
      revised,
      (msg) => pi.call(msg),
      () => {},
    )
    const rescored = await api('sound', { kind: 'search', text: 'Extra fixture' })
    assert.equal(Object.keys(rescored.durations).length, 2)
    const published = new DatabaseSync(join(root, 'sound.sqlite'), { readOnly: true })
    const carried = published.prepare('SELECT scores FROM quick WHERE key != ?').get(remaining)
    assert.equal(Buffer.from(carried.scores).readFloatLE(4), 0)
    published.close()
    db.exec("DELETE FROM prompt WHERE text='Extra fixture'; UPDATE recording SET scores=substr(scores,1,4)")
    // A legacy index has the original windows but no precomputed scores.
    const legacy = new DatabaseSync(join(root, 'sound.sqlite'))
    legacy.exec('DROP TABLE quick; DROP TABLE feature_version')
    legacy.close()
    const cancelled = piTransfer(profile, vault, models)
    const restoring = cancelled.restore()
    assert.ok(cancelled.status().busy)
    cancelled.stop()
    await restoring
    assert.ok(!cancelled.status().paired)
    let locked = true
    const resumed = piTransfer(
      profile,
      {
        ...vault,
        async decryptStringAsync(data) {
          if (locked) throw new Error('Locked')
          return vault.decryptStringAsync(data)
        },
      },
      models,
    )
    assert.ok(!resumed.status().locked)
    await resumed.restore()
    assert.ok(resumed.status().locked)
    const otherCert = join(root, 'other.pem')
    const otherKey = join(root, 'other-key.pem')
    generate(otherCert, otherKey)
    proxy.setSecureContext({ cert: readFileSync(otherCert), key: readFileSync(otherKey) })
    let requests = 0
    const countRequest = () => requests++
    proxy.on('request', countRequest)
    locked = false
    assert.ok((await resumed.retry()).paired)
    t.after(() => resumed.stop())
    await wait(() => resumed.status().message.includes('certificate') && !resumed.status().busy)
    assert.ok(resumed.status().paired)
    assert.equal(requests, 0)
    proxy.off('request', countRequest)
    proxy.setSecureContext(trusted)
    db.exec("update generation set revision=2;update prompt set text='Second fixture'")
    await wait(async () => (await api('sound', { kind: 'status' })).prompts?.[0] === 'Second fixture')
    assert.deepEqual((await api('sound-pair', { kind: 'status' })).prompts, ['Second fixture'])
    await api('sound-pair', { kind: 'forget' })
    await assert.rejects(pi.call({ kind: 'status' }), /fresh code/)
    await wait(async () => !resumed.status().paired)
    assert.equal(existsSync(join(profile, 'sound-pair.bin')), false)
    assert.equal(await api('sound', phrase), 503)
    assert.equal(await api('sound', { kind: 'search', text: 'new', useMac: true }), 503)
    assert.equal(Object.keys((await api('sound', { kind: 'search', text: 'Second fixture' })).durations).length, 2)
  },
)
