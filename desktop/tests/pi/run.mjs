// Runs inside one offline, disposable container per sample.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import http from 'node:http'
import { extname, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { bootstrap } from './fixture.mjs'
import { nativeSample, startFromWall } from './native.mjs'
import { probe } from './probe.mjs'
import { artworkPolicy, startMusicServer, stopMusicServer } from './service-lifecycle.mjs'

const ALBUMS = 240
const SECOND = 1000
const DURATION_MS = 30 * SECOND
const TIMEOUT_MS = 90 * SECOND
const POLL_MS = 200
const GAP_BUDGET_MS = 500
const SAMPLE_COUNT = DURATION_MS / SECOND
const RANGE_INTERVAL_SECONDS = 2
const RANGE_COUNT = SAMPLE_COUNT / RANGE_INTERVAL_SECONDS
const RANGE_BYTES = 1024
const RANGE_BUDGET_MS = 500
const CLOCK_LEAD_MS = 100
const BACKEND_PORT = 4545
const HOST = '127.0.0.1'
const backend = 'http://' + HOST + ':' + BACKEND_PORT
const web = resolve('test/web')
const [scenario] = process.argv.slice(2)
assert.ok(['idle', 'import'].includes(scenario))
const native = process.env.KEPT_PI_ENGINE === 'native'
const rust = native || process.env.KEPT_PI_ENGINE === 'rust'
const importing = scenario === 'import'
const policy = artworkPolicy('linux', () => 'Raspberry Pi 4 Model B')
assert.ok(policy.limitCoverWarming)
const options = {
  username: 'admin',
  password: crypto.randomUUID(),
  limitCoverWarming: policy.limitCoverWarming,
  durationMs: DURATION_MS,
  rangeBytes: RANGE_BYTES,
  rangeInterval: RANGE_INTERVAL_SECONDS,
  importing,
}

async function makeLibrary() {
  const ffmpeg = (...args) => execFileSync('ffmpeg', ['-loglevel', 'error', ...args])
  const count = importing ? ALBUMS : 1
  await mkdir('/tmp/library')
  await mkdir('/tmp/incoming')
  ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=1200x1200:rate=1', '-frames:v', String(count), '-q:v', '3', '/tmp/%d.jpg')
  // Encode once. Change only the fixed-width ASCII suffix in the ID3 album tag.
  const suffix = '0000'
  ffmpeg(
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=100',
    '-b:a',
    '128k',
    '-metadata',
    'artist=Fixture36xTest',
    '-metadata',
    'album=Probe' + suffix,
    '-metadata',
    'title=Tone',
    '/tmp/tone.mp3',
  )
  const track = await readFile('/tmp/tone.mp3')
  const tag = track.indexOf('Probe' + suffix)
  assert.ok(tag >= 0)
  for (let i = 1; i <= count; i++) {
    const dir = (i === 1 ? '/tmp/library/' : '/tmp/incoming/') + i
    await mkdir(dir)
    await rename('/tmp/' + i + '.jpg', dir + '/cover.jpg')
    track.write(String(i).padStart(suffix.length, '0'), tag + 'Probe'.length, suffix.length, 'ascii')
    await writeFile(dir + '/tone.mp3', track)
    if (native && i === 1)
      ffmpeg(
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=330:duration=4',
        '-metadata',
        'album=Probe0001',
        '-metadata',
        'title=Intro',
        dir + '/intro.flac',
      )
  }
}

async function api(method) {
  const params = new URLSearchParams({
    u: options.username,
    p: options.password,
    c: 'kept-test',
    v: '1.16.1',
    f: 'json',
  })
  const response = await fetch(backend + '/rest/' + method + '.view?' + params)
  const result = (await response.json())['subsonic-response']
  assert.equal(result.status, 'ok', method)
  return result
}

const covers = new Set()
let scanStarted = false
let scanMs
let rangesDuringScan = 0
let streamed = false
let rangesServed = 0
const types = { '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' }
const NOT_FOUND = 404
const REDIRECT = 300
async function serve(req, res, complete, fail) {
  const { pathname, searchParams } = new URL(req.url, backend)
  if (pathname === '/import' && importing && !scanStarted) {
    await rename('/tmp/incoming', '/tmp/library/incoming')
    const start = performance.now()
    const startReply = await api('startScan')
    // The Rust worker can finish before a second HTTP request. Its start reply
    // reports the active scan. Keep the existing Navidrome polling gate.
    let firstStatus = rust ? startReply.scanStatus : undefined
    // Signal the first range check only once the server reports an active scan.
    while (true) {
      const scanStatus = firstStatus ?? (await api('getScanStatus')).scanStatus
      firstStatus = undefined
      if (scanStatus.scanning && !scanStarted) {
        scanStarted = true
        res.end()
      }
      if (!scanStatus.scanning && scanStatus.count === ALBUMS) {
        assert.ok(scanStarted, 'Scan finished before it could be observed')
        scanMs = Math.round(performance.now() - start)
        break
      }
      await sleep(POLL_MS)
    }
  } else if (pathname === '/result') {
    let body = ''
    for await (const chunk of req) body += chunk
    res.end()
    complete(JSON.parse(body))
  } else if (pathname.startsWith('/rest/') || pathname === '/player') {
    const duringScan = scanStarted && scanMs === undefined
    const upstream = http.request(
      { hostname: HOST, port: BACKEND_PORT, path: req.url, headers: req.headers, method: req.method },
      (response) => {
        if (response.statusCode < REDIRECT) {
          if (pathname.includes('/getCoverArt') && response.headers['content-type']?.startsWith('image/')) {
            covers.add(searchParams.get('id'))
          }
          if (pathname.includes('/stream')) {
            streamed = true
            if (req.headers.range && Number(response.headers['content-length']) === RANGE_BYTES) {
              rangesServed++
              if (duringScan) rangesDuringScan++
            }
          }
        }
        res.writeHead(response.statusCode, response.headers)
        response.pipe(res)
      },
    )
    upstream.on('error', (error) => {
      if (!res.destroyed) fail(error)
    })
    res.on('close', () => upstream.destroy())
    req.pipe(upstream)
  } else if (pathname === '/') {
    const page = await readFile(web + '/index.html', 'utf8')
    const script = native
      ? '(' + startFromWall.toString() + ')(' + JSON.stringify(options) + ')'
      : '(' + bootstrap.toString() + ')();(' + probe.toString() + ')(' + JSON.stringify(options) + ')'
    res.setHeader('content-type', 'text/html')
    res.end(page.replace('<head>', () => '<head><script>' + script + '</script>'))
  } else {
    const asset = resolve(web, '.' + pathname)
    const data = asset.startsWith(web + '/') && (await readFile(asset).catch(() => undefined))
    if (!data) res.writeHead(NOT_FOUND)
    else res.setHeader('content-type', types[extname(asset)] ?? 'application/octet-stream')
    res.end(data || undefined)
  }
}

const cpu = async () => Number((await readFile('/sys/fs/cgroup/cpu.stat', 'utf8')).match(/usage_usec (\d+)/)[1])
async function measure() {
  console.log('Preparing synthetic library')
  await makeLibrary()
  await mkdir('/tmp/data')
  const engine = rust ? 'rust' : 'navidrome'
  console.log('Starting', engine)
  const started = performance.now()
  const child = startMusicServer(rust ? '/lab/test/kept-engine' : '/lab/bin/navidrome', {
    cwd: '/tmp/data',
    stdio: 'ignore',
    env: {
      ...process.env,
      ...policy.env,
      KEPT_AUDIO: native ? 'test-clock' : 'browser',
      ND_ADDRESS: HOST,
      ND_PORT: String(BACKEND_PORT),
      ND_MUSICFOLDER: '/tmp/library',
      ND_DATAFOLDER: '/tmp/data',
      ND_DEVAUTOCREATEADMINPASSWORD: options.password,
      ND_ENABLEINSIGHTSCOLLECTOR: 'false',
      ND_ENABLEEXTERNALSERVICES: 'false',
      ND_LASTFM_ENABLED: 'false',
      ND_DEEZER_ENABLED: 'false',
      ND_LISTENBRAINZ_ENABLED: 'false',
      ND_PLUGINS_ENABLED: 'false',
      ND_COVERARTPRIORITY: 'cover.*, folder.*, front.*, embedded',
      ND_SCANNER_SCHEDULE: '1h',
      // The fixture requests its own scan. Do not schedule another on the same rename.
      ND_SCANNER_WATCHERWAIT: '0',
    },
  })
  const server = http.createServer()
  let browser
  try {
    while (true) {
      assert.ok(child.exitCode == undefined && !child.signalCode, 'Music server stopped')
      const status = await api('getScanStatus').catch(() => undefined)
      if (status?.scanStatus.count === (native ? 2 : 1) && !status.scanStatus.scanning) break
      await sleep(POLL_MS)
    }
    const readyMs = Math.round(performance.now() - started)
    server.listen(0, HOST)
    await once(server, 'listening')
    console.log('Starting browser sample')
    deadline.refresh()
    const before = await cpu()
    browser = spawn(
      'chromium',
      [
        '--headless',
        '--no-sandbox',
        '--disable-background-networking',
        '--disable-dev-shm-usage',
        '--disable-gpu',
        '--autoplay-policy=no-user-gesture-required',
        '--window-size=1024,768',
        '--user-data-dir=/tmp/browser',
        'http://' + HOST + ':' + server.address().port,
      ],
      { stdio: 'ignore' },
    )
    if (native) {
      server.on('request', (req, res) =>
        serve(
          req,
          res,
          () => {},
          (error) => {
            throw error
          },
        ),
      )
      await nativeSample({ backend, browser, child, options, api, cpu, scenario, readyMs, albums: ALBUMS })
      return
    }
    const sample = await new Promise((complete, fail) => {
      server.on('request', (req, res) => serve(req, res, complete, fail).catch(fail))
      browser.once('error', fail)
      browser.once('exit', () => fail(new Error('Chromium exited before reporting')))
    })
    const cpuSeconds = ((await cpu()) - before) / (SECOND * SECOND)
    const status = await readFile('/proc/' + child.pid + '/status', 'utf8')
    const peakRssKiB = Number(status.match(/^VmHWM:\s+(\d+)/m)?.[1])
    const { scanStatus } = await api('getScanStatus')
    console.log(
      JSON.stringify({
        engine,
        readyMs,
        peakRssKiB,
        scenario,
        cpuSeconds,
        scanMs,
        rangesDuringScan,
        covers: covers.size,
        tracks: scanStatus.count,
        ...sample,
      }),
    )
    assert.equal(scanStarted, importing)
    if (importing) {
      assert.ok(scanMs > 0, 'Import did not complete during the sample')
      assert.ok(rangesDuringScan > 0, 'No range observed during import')
    }
    assert.equal(scanStatus.count, importing ? ALBUMS : 1)
    assert.equal(scanStatus.scanning, false)
    assert.ok(streamed && sample.tiles >= (importing ? 2 : 1))
    assert.equal(sample.loaded, sample.tiles)
    // The scan can publish both an interim and a final artwork revision.
    assert.ok(covers.size >= sample.tiles && covers.size <= 2 * sample.tiles + 1 && covers.size < ALBUMS)
    assert.equal(rangesServed, RANGE_COUNT + Number(importing))
    assert.equal(sample.ranges.length, rangesServed)
    assert.ok(Math.max(...sample.ranges) <= RANGE_BUDGET_MS, 'Slow audio range request')
    assert.equal(sample.waits, 0)
    assert.equal(sample.errors, 0)
    assert.equal(sample.paused, false)
    assert.ok(
      sample.elapsed >= DURATION_MS && sample.gaps.length === SAMPLE_COUNT && sample.gaps.every(Number.isFinite),
    )
    assert.ok(Math.min(...sample.gaps) >= -CLOCK_LEAD_MS, 'Playback clock jumped ahead')
    assert.ok(Math.max(...sample.gaps) <= GAP_BUDGET_MS, 'Playback clock fell behind by over ' + GAP_BUDGET_MS + ' ms')
  } finally {
    browser?.kill()
    server.close()
    server.closeAllConnections()
    await stopMusicServer(child)
  }
}

// The container owns Chromium's descendants, including on startup or teardown failure.
const deadline = setTimeout(() => {
  console.error('Playback sample timed out')
  process.exit(1)
}, TIMEOUT_MS).unref()
await measure()
