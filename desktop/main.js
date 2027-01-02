import { execFile } from 'node:child_process'
import { nativeUpdate } from './native-update.js'
import { releaseUrl } from '../shared/updates.js'
import { loadNowPlaying } from './now-playing.js'
import { piTransfer } from './pi-transfer.js'
import { createMoments } from './moments.js'
import { dockIcon } from './dock-icon.js'
import { albumDiscovery } from './musicbrainz.js'
import {
  DEFAULT_APP_ICON,
  appIconPath,
  isAppIcon,
  validateDesktopRequest,
  validateHistoryEnvelope,
} from '../shared/contracts.js'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  net,
  protocol,
  safeStorage,
  session as electronSession,
  shell,
  utilityProcess,
} from 'electron'
import { MusicDatabase } from './music-database.js'
import { attachControl } from './control-relay.js'
import {
  analysisLimit,
  artworkPolicy,
  closeFrontend,
  isMusicDocument,
  listenFrontend,
  startMusicServer,
  stopMusicServer,
} from './service-lifecycle.js'
import { randomBytes, randomUUID } from 'node:crypto'
import {
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import http from 'node:http'
import { createServer } from 'node:net'
import { createInterface } from 'node:readline'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  assertProfileClosed,
  copyProfile,
  desktopTarget,
  launchProfile,
  listProfiles,
  loadProfile,
  lockProfile,
  newControlSecret,
  newProfile,
  readJSON,
  rememberProfile,
  saveProfile,
  selectedProfile,
  writeJSON,
} from './profiles.js'
import { migrateStorage } from './storage-migration.js'
import { addMusicFolder, normalizeMusicFolders, prepareMusicRoot, profileMusicFolders } from './music-folders.js'
import { createMusicRoots } from './music-roots.js'
import { createCoverStore } from './cover-store.js'
import {
  changePlaylists,
  collectArtwork,
  collectPlaylists,
  mergePlaylists,
  nativeHistory,
  recoverArtwork,
  playbackSnapshot,
} from './shared-library.js'
import { scanNative } from './native-scan.js'
import { COVER_PATH, isUploadedCover, uploadedCoverPath } from '../shared/covers.js'
import {
  CATALOG_BRIDGE_METHODS,
  CATALOG_CHANGING_OPERATIONS,
  NAVIDROME_SOURCE_ID,
  createCatalogBridge,
  validateCatalogBridgeRequest,
} from '../shared/catalog-bridge.js'
import { createLibraryService } from './library-service.js'
import { createTrackSuggestions } from './track-suggestions.js'
import { createLibraryCheck } from './library-check.js'
import { createTitleRecovery } from './title-recovery.js'
import { createTidyUp } from './tidy-up.js'
import { createSoundSettings } from './sound-settings.js'
import { resolveFpcalc } from './sound-matcher.js'
import { ACOUSTID_APPLICATION_KEY } from '../shared/third-party.js'
import { ResourcePolicy } from './resource-policy.js'
import { createLanCatalog, createLanShare, LAN_PREFIX } from './lan-catalog.js'
import { createToolRunner } from '../shared/tool-runner.js'
import { createHistoryStats } from './tool-services.js'
import { createAssistant } from './assistant.js'
import { createAssistantService } from './assistant-service.js'
import { createAssistantSettings } from './assistant-settings.js'
import { installedAdapters, startAdapter } from './features.js'
import { pluginManager, providerDirectory } from './plugin-manager.js'
import { featureArgument } from './feature-argument.js'
import { SPOTIFY_CONSENT, SPOTIFY_SOURCE } from '../shared/spotify-source.js'
import { CatalogDatabase } from './catalog-database.js'
import { folderSourceId, markUnavailableSources, startCatalogSync, importKey } from './catalog-ingest.js'
import { createTrackPathResolver } from './track-paths.js'
import { createAnalysis } from './analysis-jobs.js'
import { resolveFfmpeg, resolveModelDir } from './analysis/ffmpeg.js'
import { FeatureDatabase } from './feature-database.js'
import { createFeatureSource, createSoundSimilarity } from './feature-source.js'
import { createEstimatedTraits } from './estimated-traits.js'
import { currentMethod } from './analysis/methods.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const dist = path.join(here, 'dist')
const navidromeBin = app.isPackaged
  ? path.join(process.resourcesPath, 'navidrome')
  : path.join(here, 'bin', 'navidrome')
const rustBin = path.join(app.isPackaged ? process.resourcesPath : path.join(here, 'bin'), 'kept-engine')
const rustAvailable = existsSync(rustBin)
function nativeSoundEnvironment(directory) {
  if (process.env.KEPT_SOUND_INDEX || process.env.KEPT_ANALYSIS === 'off' || analysisLimit()) return {}
  const bundle = path.join(path.dirname(rustBin), 'sound')
  const runtime = path.join(bundle, 'runtime')
  const encoder = path.join(runtime, 'kept-sound-model')
  const ffmpeg = path.join(path.dirname(rustBin), 'ffmpeg')
  if (!existsSync(encoder) || !existsSync(ffmpeg)) return {}
  return {
    KEPT_SOUND_AUTO: '1',
    KEPT_SOUND_SETTINGS: path.join(directory, 'analysis.json'),
    KEPT_SOUND_ENCODER: encoder,
    KEPT_SOUND_MODELS: path.join(bundle, 'portable'),
    ORT_DYLIB_PATH: path.join(runtime, 'ort'),
    KEPT_FFMPEG: ffmpeg,
  }
}
const compatibility = existsSync(navidromeBin) && (app.isPackaged || process.env.KEPT_EDITION === 'compat')
const page = 'app://music/'
// Kept is offline by default: Navidrome never calls out; consented lookups are Kept's own.
const OFFLINE_ENV = {
  ND_ENABLEEXTERNALSERVICES: 'false',
  ND_LASTFM_ENABLED: 'false',
  ND_DEEZER_ENABLED: 'false',
  ND_LISTENBRAINZ_ENABLED: 'false',
  ND_PLUGINS_ENABLED: 'false',
  ND_COVERARTPRIORITY: 'cover.*, folder.*, front.*, embedded',
  ND_ARTISTARTPRIORITY: 'artist.*, album/artist.*',
}
// pnpm dev:hot: the Vite dev server answers app://music/ so the window keeps its origin and gets hot reload
const devServer = app.isPackaged ? '' : process.env.MUSIC_DEV_SERVER || ''
async function fetchDevServer(target, tries = 50) {
  // Vite may still be starting when the window opens
  try {
    return await net.fetch(target)
  } catch (error) {
    if (!tries) throw error
    await new Promise((resolve) => setTimeout(resolve, 100))
    return fetchDevServer(target, tries - 1)
  }
}
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  },
])
const build = readJSON(path.join(here, 'build-info.json'), {
  version: app.getVersion(),
  channel: 'stable',
  commit: '',
  branch: '',
  builtAt: '',
  runUrl: '',
})
app.setName(build.channel === 'preview' ? 'Kept Preview' : 'Kept')
const artwork = artworkPolicy()
const trialFeatures = { limitCoverWarming: artwork.limitCoverWarming }
const PROVIDER_SHUTDOWN_MS = 2000
const providers = []
let adapters = new Map()
let profile,
  config,
  launchError = '',
  hasInstanceLock = false
try {
  profile = launchProfile({
    argv: process.argv.slice(1),
    env: process.env,
    appData: app.getPath('appData'),
    channel: build.channel,
  })
  mkdirSync(profile.directory, { recursive: true, mode: 0o700 })
  adapters = installedAdapters(profile.directory)

  app.setPath('userData', profile.directory)
  app.setPath('sessionData', profile.directory)
  hasInstanceLock = app.requestSingleInstanceLock()
  if (hasInstanceLock) {
    lockProfile(profile.directory)
    config = loadProfile(profile, app.getPath('music'))
    rememberProfile(profile)
  }
} catch (error) {
  launchError = error.message
  // Without a profile, Electron would create its default folder, Kept, which a later launch would take for real data.
  if (app.getPath('userData') !== profile?.directory) {
    const scratch = mkdtempSync(path.join(os.tmpdir(), 'kept-launch-'))
    app.setPath('userData', scratch)
    app.setPath('sessionData', scratch)
  }
}
const previousServer = profile && path.join(profile.directory, 'navidrome')
const legacy = Boolean(
  previousServer && config?.engine !== 'rust' && existsSync(path.join(previousServer, 'credentials.json')),
)
const rust = !compatibility || (rustAvailable && !(legacy && config?.setupComplete) && config?.engine !== 'navidrome')
trialFeatures.rustEngine = rust
const playingWindows = new Set()
const attachNowPlaying = app.commandLine && loadNowPlaying(path.join(path.dirname(rustBin), 'now-playing.node'))
trialFeatures.nowPlaying = !!attachNowPlaying
if (attachNowPlaying) {
  // Audio elements in compatibility playback and previews must not register
  // a second owner for the process-wide Mac media commands.
  const disabled = app.commandLine.getSwitchValue('disable-features')
  app.commandLine.appendSwitch(
    'disable-features',
    [disabled, 'HardwareMediaKeyHandling', 'MediaSessionService'].filter(Boolean).join(','),
  )
}
// A provider can play on another device. Keep one queue owner for local and provider tracks.
const nativeQueue = rust && !adapters.size
for (const id of adapters.keys()) trialFeatures[`provider-${id}`] = true
app.on('second-instance', () => {
  const win = BrowserWindow.getAllWindows().find((window) => window.isVisible())
  if (win?.isMinimized()) win.restore()
  win?.focus()
})

const isFree = (port) =>
  new Promise((resolve) => {
    const s = createServer()
    s.once('error', () => resolve(false))
    s.listen(port, '0.0.0.0', () => s.close(() => resolve(true)))
  })
const freePort = () =>
  new Promise((resolve) => {
    const s = createServer()
    s.listen(0, '0.0.0.0', () => {
      const { port } = s.address()
      s.close(() => resolve(port))
    })
  })

// Kept in the app's data folder: account passwords, Control secret, and the two ports,
// so QR codes and bookmarks stay valid across restarts; also the window frame choice
const save = (dataDir, st) => writeFileSync(path.join(dataDir, 'credentials.json'), JSON.stringify(st), { mode: 0o600 })
async function state(dataDir) {
  const file = path.join(dataDir, 'credentials.json')
  const st = existsSync(file)
    ? JSON.parse(readFileSync(file, 'utf8'))
    : { username: 'admin', password: randomBytes(18).toString('base64url') }
  st.sharePassword ||= randomBytes(12).toString('base64url')
  st.controlSecret ||= newControlSecret()
  st.frame ??= true // the OS's own title bar and window buttons
  if (!st.port || !(await isFree(st.port))) st.port = await freePort()
  if (!st.webPort || !(await isFree(st.webPort))) st.webPort = await freePort()
  save(dataDir, st)
  return st
}

function lanIp() {
  for (const list of Object.values(os.networkInterfaces()))
    for (const i of list) if (i.family === 'IPv4' && !i.internal) return i.address
  return '127.0.0.1'
}

// HTTP frontend for sharing on the user's trusted home network or Tailscale.
// The songs of an editor's list, or nothing for the whole library. The store checks the positions.
const tidyRequest = (request) =>
  typeof request?.listId === 'string' ? { listId: request.listId, ranges: request.ranges } : {}
// Withdrawing one of these stops the lookups that are running.
const LOOKUP_CONSENTS = ['online-lookups', 'acoustid']
const MIME = {
  '.html': 'text/html',
  '.webmanifest': 'application/manifest+json',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
}
const HTTP_OK = 200
const HTTP_BAD_REQUEST = 400
const HTTP_NOT_FOUND = 404
const HTTP_SERVER_ERROR = 500
// Keep the authenticated Rust phone listener private behind the desktop control relay.
// Forward only media reads, never the loopback host API or arbitrary request headers.
const HTTP_BAD_GATEWAY = 502
function createRustFrontend(port) {
  return http.createServer((req, res) => {
    const sound =
      req.method === 'POST' && req.url?.split('?')[0] === '/sound' && req.headers['content-type'] === 'application/json'
    if (!req.url?.startsWith('/') || (!sound && !['GET', 'HEAD'].includes(req.method))) {
      res.writeHead(HTTP_BAD_REQUEST)
      res.end()
      return
    }
    const upstream = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: req.url,
        method: req.method,
        headers: sound ? { 'content-type': 'application/json' } : req.headers.range ? { range: req.headers.range } : {},
      },
      (reply) => {
        res.writeHead(reply.statusCode, reply.headers)
        reply.on('error', () => res.destroy())
        reply.pipe(res)
      },
    )
    res.on('close', () => upstream.destroy())
    upstream.on('error', () => {
      if (res.headersSent) return res.destroy()
      res.writeHead(HTTP_BAD_GATEWAY)
      res.end()
    })
    if (sound) req.pipe(upstream)
    else upstream.end()
  })
}

function createFrontend() {
  return http.createServer((req, res) => {
    // The read-only catalog for phones: the page's own origin, authenticated per device.
    if (
      lanCatalog &&
      req.url?.startsWith(LAN_PREFIX) &&
      lanCatalog.handle(req, res, new URL(req.url, 'http://x').pathname)
    )
      return
    const fail = (status) => {
      if (res.destroyed) return
      if (res.headersSent) res.destroy()
      else {
        res.writeHead(status, { 'Content-Type': 'text/plain' })
        res.end('Unable to serve this request')
      }
    }
    if (covers.handle(req, res, (req.url ?? '').split('?')[0])) return
    let pathname
    try {
      pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname)
      if (pathname.includes('\0') || pathname.includes('\\')) throw new Error('Invalid path')
    } catch {
      fail(HTTP_BAD_REQUEST)
      return
    }
    try {
      let file = path.resolve(dist, `.${pathname === '/' ? '/index.html' : pathname}`)
      const relative = path.relative(dist, file)
      if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
        fail(HTTP_NOT_FOUND)
        return
      }
      if (!existsSync(file) || statSync(file).isDirectory()) file = path.join(dist, 'index.html')
      const stream = createReadStream(file)
      // Open failures and disconnects belong to this request, never the host process.
      stream.once('error', () => fail(HTTP_SERVER_ERROR))
      res.once('close', () => stream.destroy())
      stream.once('open', () => {
        if (res.destroyed) {
          stream.destroy()
          return
        }
        res.writeHead(HTTP_OK, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream' })
        stream.pipe(res)
      })
    } catch {
      fail(HTTP_SERVER_ERROR)
    }
  })
}

async function waitFor(url, child) {
  for (let i = 0; i < 240; i++) {
    if (child.exitCode !== null || child.signalCode !== null || !child.pid)
      throw new Error('The bundled music server could not start. Restart Kept or try a fresh profile.')
    try {
      if ((await net.fetch(url)).ok) return
    } catch {}
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error('The music server did not start')
}

let navidrome
let musicDatabase
// library.sqlite belongs to the profile, not to the music server: it stays open across server restarts.
const discoveries = new Map()
let catalogDatabase, catalogBridge, catalogSync, library, lanCatalog
const CATALOG_CHANGE_DELAY_MS = 200
let catalogChangeTimer
// The run that fills in missing information, and what was grouped by folder (tidy-up.js).
let tidy, titles, libraryCheck, grouping, noteGrouping
// features.sqlite holds what the analyser computed. It can be deleted: the library is then analysed again.
let featureDatabase

// Job handlers run in a utility process of their own, so the window and the catalog never share a core with heavy work.
const electronFork = (file, name) => {
  const child = utilityProcess.fork(fileURLToPath(file), [], { serviceName: `Kept ${name}`, stdio: 'inherit' })
  return {
    post: (message) => child.postMessage(message),
    onMessage: (callback) => child.on('message', callback),
    onExit: (callback) => child.on('exit', callback),
    kill: () => child.kill(),
  }
}
const sendToWindows = (channel, value) => {
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send(channel, value)
}
function broadcastRepairs() {
  if (shuttingDown || catalogChangeTimer !== undefined) return
  catalogChangeTimer = setTimeout(() => {
    catalogChangeTimer = undefined
    sendToWindows('catalog:changed')
    libraryCheck?.schedule()
    if (rust && phase === 'ready')
      void refreshNative?.().catch(() => {
        startupWarning = 'The player could not refresh its catalog. Scan again.'
        changed()
      })
  }, CATALOG_CHANGE_DELAY_MS)
}

let frontendServer, control
let bootstrapping = true
let phase = 'setup',
  startupError = '',
  startupWarning = '',
  verificationWarning = '',
  nativeIndexing,
  artworkWarning = '',
  playlistWarning = '',
  startPromise
let st,
  local = ''
function shareAddresses() {
  if (phase !== 'ready' || !st?.webPort || !st.port) return undefined
  const ip = lanIp()
  return { origin: new URL(`http://${ip}:${st.webPort}`).origin, server: new URL(`http://${ip}:${st.port}`).origin }
}
// The displayed icon can differ from the saved choice if an asset is missing at launch.
let activeIcon = DEFAULT_APP_ICON
function applyIcon(id) {
  const root = devServer ? path.resolve(here, '..', 'frontend', 'public') : dist
  const image = nativeImage.createFromPath(path.join(root, appIconPath(id)))
  if (image.isEmpty()) throw new Error('The app icon could not be loaded.')
  if (process.platform === 'darwin') app.dock.setIcon(dockIcon(nativeImage, image, id))
  // During a frame change both the outgoing and replacement windows can be live.
  else for (const win of BrowserWindow.getAllWindows()) win.setIcon(image)
}
const scanLifetime = new AbortController()
let refreshNative
let sharedCatalog = false
let verifiedAssets = new Set()
let sharedCovers = {}
const updateTarget = desktopTarget(process)
const desktopStatus = () => ({
  capabilities: {
    sharedCatalog: rust ? sharedCatalog : true,
    nativeAudio: rust,
    mixedQueue: rust && !nativeQueue,
    editLibrary: true,
    lanShare: true,
    playlists: true,
  },
  phase,
  engine: rust ? 'rust' : 'navidrome',
  canSwitchEngine: rustAvailable && compatibility,
  error: startupError,
  nativeIndexing,
  importSummary: phase === 'ready' && nativeIndexing === undefined ? config.importSummary : undefined,
  warning: [startupWarning, verificationWarning, artworkWarning, playlistWarning].filter(Boolean).join(' '),
  onboarding: !config.setupComplete,
  url: local,
  username: st?.username || '',
  password: st?.password || '',
  frame: config?.frame ?? st?.frame ?? true,
  appIcon: activeIcon,
  share: st
    ? {
        webPort: st.webPort,
        port: rust ? st.webPort : st.port,
        password: st.sharePassword,
        controlSecret: st.controlSecret,
      }
    : undefined,
  build: { ...build, updateTarget, official: !!app.isPackaged && !!build.commit && !build.dirty },
  profile: {
    name: profile.name,
    label: config.label || (profile.existing ? 'Kept' : profile.name === 'default' ? 'Preview' : profile.name),
    directory: profile.directory,
    existing: profile.existing,
    portable: profile.portable,
  },
  musicFolder: config.musicFolder || '',
  musicFolders: profileMusicFolders(config),
  folderStates: roots.states(),
  defaultMusicFolder: app.getPath('music'),
  defaultMusicFolderAvailable: existsSync(app.getPath('music')),
  source: config.source,
  canCopy:
    !profile.existing &&
    ['rust', 'navidrome'].some((engine) =>
      existsSync(path.join(profile.existingDirectory, engine, 'credentials.json')),
    ),
})
// Songs of a folder that is not there are hidden, and the work on them stops. One that is back is read again.
const covers = createCoverStore(path.join(profile?.directory ?? '', 'covers'))
const roots = createMusicRoots({
  onChange: (_folder, state) => {
    if (state === 'checking') return
    changed()
    if (state === 'connected') catalogSync?.rescan()
    else void hideDisconnected().catch((error) => console.error('Kept folders:', error.message))
  },
})
async function hideDisconnected() {
  // Not known yet is not gone.
  if (Object.values(roots.states()).includes('checking')) return
  const hidden = await markUnavailableSources({
    catalog: catalogDatabase.service,
    folders: profileMusicFolders(config),
    isOnline: (folder) => roots.isConnected(folder),
  })
  if (shuttingDown) return
  sendToWindows('catalog:changed')
  libraryCheck?.schedule()
  if (hidden.length) await Promise.all([library?.reconstruct.interrupt(), library?.suggest.interrupt()])
}
async function followFolders() {
  await roots.follow(profileMusicFolders(config))
  await hideDisconnected()
}
const changed = () => {
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send('desktop:changed', desktopStatus())
}
const trusted = (event) => {
  if (event.senderFrame !== event.sender.mainFrame || !isMusicDocument(event.senderFrame?.url))
    throw new Error('This action is available only in Kept.')
}

app
  .whenReady()
  .then(async () => {
    if (launchError) {
      dialog.showErrorBox('Cannot open Kept', launchError)
      app.quit()
      return
    }
    if (!hasInstanceLock) {
      app.quit()
      return
    }
    Menu.setApplicationMenu(
      process.platform === 'darwin' ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }]) : null,
    )
    protocol.handle('app', async (request) => {
      const url = new URL(request.url)
      if (url.hostname !== 'music') return new Response('Not found', { status: 404 })
      if (rust && url.pathname === '/shared-cover') {
        const key = url.searchParams.get('id')
        const file = Object.hasOwn(sharedCovers, key) && uploadedCoverPath(sharedCovers[key])
        if (!file) return new Response('Not found', { status: 404 })
        const image = await covers.respond(file)
        // The provider can replace the art behind a stable album ID.
        image.headers.set('Cache-Control', 'no-store')
        return image
      }
      if (url.pathname.startsWith(COVER_PATH)) return covers.respond(url.pathname)
      if (url.pathname === '/__music_starting')
        return new Response(
          '<!doctype html><meta name=viewport content="width=device-width"><title>Kept</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#18181b;color:#eee;font:16px system-ui}</style><p role=status>Opening your library…</p>',
          { headers: { 'content-type': 'text/html' } },
        )
      if (url.pathname === '/__music_storage_migration')
        return new Response('<!doctype html><title>Kept storage migration</title>', {
          headers: { 'content-type': 'text/html' },
        })
      if (devServer) return fetchDevServer(devServer + url.pathname + url.search)
      const file = path.resolve(dist, `.${decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)}`)
      if (path.relative(dist, file).startsWith('..') || !existsSync(file) || !statSync(file).isFile())
        return new Response('Not found', { status: 404 })
      return net.fetch(pathToFileURL(file).href)
    })
    const dataDir = path.join(profile.directory, rust ? 'rust' : 'navidrome')
    mkdirSync(dataDir, { recursive: true, mode: 0o700 })
    st = readJSON(path.join(dataDir, 'credentials.json'), null)
    phase = config.setupComplete ? 'starting' : 'setup'
    if (rust) sharedCovers = readJSON(path.join(dataDir, 'artwork.json'), {})
    const localLists = path.join(dataDir, 'local-playlists.json')
    let savedLists = rust ? readJSON(localLists, []) : []
    let playlists = rust ? readJSON(path.join(dataDir, 'playlists.json'), []) : []
    // Keep the worker available for catalog hashes while holding all enrichment.
    let catalogHold
    let releasePending = false
    let tagging
    let preparation
    function beginIndexing() {
      releasePending = false
      tagging = undefined
      preparation = undefined
      if (!catalogHold) {
        const hold = Promise.all([library.setCatalogOnly(true), libraryCheck.setCatalogOnly(true)])
        catalogHold = hold
        void hold.catch(() => {
          if (catalogHold === hold) catalogReady()
        })
      }
      return catalogHold
    }
    function recordImport(counts) {
      const key = importKey(counts, profileMusicFolders(config))
      if (key === config.lastImportKey) return
      const importSummary = profileMusicFolders(config).length ? { id: randomUUID(), ...counts } : undefined
      const updated = { ...config, importSummary, lastImportKey: key }
      saveProfile(profile, updated)
      Object.assign(config, updated)
    }
    function catalogReady() {
      if (!catalogHold || shuttingDown) return
      releasePending = switchingProfile
      if (releasePending) return
      catalogHold = undefined
      const pass = Promise.resolve(preparation).then(() => {
        if (tagging === pass && !shuttingDown) return library.setCatalogOnly(false, libraryCheck.setCatalogOnly(false))
      })
      tagging = pass
      void pass
        .then(() => {
          if (tagging === pass && !shuttingDown) return library.analyse()
        })
        .catch((error) => console.error('Kept jobs:', error.message))
    }
    function resumeProfile() {
      switchingProfile = false
      if (releasePending) catalogReady()
    }
    initializeCatalog()
    function initializeCatalog() {
      catalogDatabase = new CatalogDatabase(path.join(profile.directory, 'library.sqlite'))
      featureDatabase = new FeatureDatabase(path.join(profile.directory, 'features.sqlite'))
      const method = currentMethod()
      const features = createFeatureSource({ features: featureDatabase.store, method })
      // Tools read the history of the signed-in account and the sound features the analyser has stored.
      const toolRunner = createToolRunner({
        catalog: catalogDatabase.service,
        features,
        history: createHistoryStats({
          stats: async () =>
            musicDatabase && st ? musicDatabase.call('stats', { scope: `desktop:${st.username}` }) : {},
        }),
      })
      const locations = { packaged: app.isPackaged, resources: process.resourcesPath, desktop: here }
      // Recognising songs by their sound: off until the user adds a key and agrees.
      const sound = createSoundSettings({
        directory: profile.directory,
        safeStorage,
        fpcalc: resolveFpcalc(locations),
        client: ACOUSTID_APPLICATION_KEY,
      })
      const trackSuggestions = createTrackSuggestions({
        store: catalogDatabase.store,
        enqueue: (jobs) => library.worker.enqueue(jobs),
        folders: () => profileMusicFolders(config),
        sound: sound.tools,
      })
      catalogBridge = createCatalogBridge(catalogDatabase.service, {
        songs: catalogDatabase.store,
        tools: toolRunner,
        estimates: createEstimatedTraits({ features: featureDatabase.store, method }),
        soundSimilarity: createSoundSimilarity({
          catalog: catalogDatabase.service,
          features: featureDatabase.store,
          method,
        }),
        // What MusicBrainz and Tagsmith say about a track: kept answers at once, the rest fetched by background jobs that wait for playback.
        suggestions: trackSuggestions.suggestions,
      })
      if (!rust)
        lanCatalog = createLanCatalog({ bridge: catalogBridge, sharePassword: () => st?.sharePassword, shareAddresses })
      // A drive that is not connected keeps its albums, edits and playlists: its songs are left out until it is back.
      if (!rust) void followFolders().catch((error) => console.error('Kept folders:', error.message))
      for (const [operation, method] of Object.entries(CATALOG_BRIDGE_METHODS))
        ipcMain.handle(`catalog:${operation}`, async (event, ...args) => {
          trusted(event)
          try {
            const request = validateCatalogBridgeRequest(operation, args)
            const value = await catalogBridge[method](request)
            if (rust) {
              // Change the returned copy only. Never replace Navidrome's saved links.
              const routes = (id) => (verifiedAssets.has(id) ? [{ sourceId: 'kept-native', externalId: id }] : [])
              if (operation === 'playback-links') for (const id of request.assetIds) value.links[id] = routes(id)
              const tracks =
                operation === 'catalog-album'
                  ? value.album?.tracks
                  : operation === 'catalog-search'
                    ? value.tracks
                    : undefined
              for (const track of tracks ?? []) {
                track.links = routes(track.assetId)
                if (!track.links.length && track.availability === 'available') track.availability = 'missing'
              }
              if (['set-favorite', 'set-trait'].includes(operation)) broadcastRepairs()
            }
            // An undo, a correction or a lock changes what every window shows: titles, provenance and the Activity list.
            if (CATALOG_CHANGING_OPERATIONS.includes(operation) && (value.status === 'undone' || value.applied))
              broadcastRepairs()
            if (operation === 'set-consent') {
              if (request.consent === 'online-lookups' && request.value === 'denied') {
                for (const discovery of discoveries.values()) discovery.cancel()
              }
              // Running jobs must drop their saved permission and reread the cluster.
              if (LOOKUP_CONSENTS.includes(request.consent) && request.value === 'denied')
                await Promise.all([library.reconstruct.interrupt(), library.suggest.interrupt()])
              void queueReconstruction()
            }
            return { value }
          } catch (error) {
            return { error: error.message }
          }
        })
      // Background jobs wait for playback: the window reports its audio element, the library worker obeys.
      // Measuring the policy against its absence: KEPT_JOBS_POLICY=off lets background work run at full tilt.
      const policy = new ResourcePolicy()
      policy.enabled = process.env.KEPT_JOBS_POLICY !== 'off'
      // Sound analysis: its own low-priority process, the bundled decoder and a model that never leaves this computer.
      // KEPT_ANALYSIS=off leaves it out, to measure the app without it.
      const analysis =
        process.env.KEPT_ANALYSIS === 'off'
          ? undefined
          : createAnalysis({
              hardwareLimit: analysisLimit(),
              catalog: catalogDatabase.store,
              features: featureDatabase.store,
              folders: () => profileMusicFolders(config),
              ffmpeg: resolveFfmpeg(locations)?.file,
              modelDir: resolveModelDir(locations),
              onError: (error) => console.error('Kept analysis:', error.message),
            })
      if (analysis?.missing) console.error(`Kept analysis: off, ${analysis.missing}`)
      library = createLibraryService({
        store: catalogDatabase.store,
        fork: electronFork,
        policy,
        appVersion: app.getVersion(),
        analysis,
        sound: sound.tools,
        onProgress: (status) => sendToWindows('jobs:changed', status),
        onCatalogChange: broadcastRepairs,
        onSuggestionsChange: (assetId) => {
          if (!shuttingDown) sendToWindows('catalog:suggestions-changed', { assetId })
        },
        onError: (error, context) => {
          console.error('Kept jobs:', error.message)
          if (context?.job) tidy?.jobFailed(context.job.id)
        },
      })
      libraryCheck = createLibraryCheck({
        canApply: () => nativeIndexing === undefined && !switchingProfile && !shuttingDown,
        onCatalogChange: broadcastRepairs,
        store: catalogDatabase.store,
        durationIndex: path.join(profile.directory, 'album-durations.sqlite'),
        publish: (state) => sendToWindows('tidy:health', state),
      })
      ipcMain.handle('tidy:updated', (event) => {
        trusted(event)
        return catalogDatabase.store.updatedAlbums({})
      })
      ipcMain.handle('tidy:health', (event, action) => {
        trusted(event)
        return libraryCheck.command(action)
      })
      titles = createTitleRecovery({
        store: catalogDatabase.store,
        onCatalogChange: broadcastRepairs,
        durationIndex: path.join(profile.directory, 'album-durations.sqlite'),
      })
      ipcMain.handle('tidy:titles', async (event, request) => {
        trusted(event)
        try {
          const value = await titles.request(event.sender, request)
          if (['dismiss', 'restore'].includes(request.action)) libraryCheck.schedule()
          return { value }
        } catch (error) {
          return { error: error.message }
        }
      })
      tidy = createTidyUp({
        store: catalogDatabase.store,
        service: catalogDatabase.service,
        library,
        suggestions: trackSuggestions,
        folders: () => profileMusicFolders(config),
        onChange: () => sendTidy(),
        onCatalogChange: broadcastRepairs,
        onError: (error) => console.error('Kept tidy-up:', error.message),
      })
      // Songs without an album were grouped by their folder: said once, with what it did, until it is put away.
      const groupingFile = path.join(profile.directory, 'folder-groups.json')
      try {
        grouping = readJSON(groupingFile)
      } catch {
        /* not said yet */
      }
      noteGrouping = (found) => {
        if (grouping?.batch) return
        grouping = { ...found, open: true }
        writeJSON(groupingFile, grouping)
        sendTidy()
      }
      const tidyStatus = () => ({
        ...tidy.status(),
        grouping: grouping?.open
          ? { songs: grouping.songs, albums: grouping.albums, batch: grouping.batch }
          : undefined,
      })
      const sendTidy = () => {
        if (!shuttingDown) sendToWindows('tidy:changed', tidyStatus())
      }
      const tidyRequests = {
        status: () => tidy.status(),
        start: (request) => tidy.start(tidyRequest(request)),
        stop: () => tidy.stop(),
        resume: () => tidy.resume(),
        close: () => tidy.close(),
        'close-grouping': () => {
          grouping = { ...grouping, open: false }
          writeJSON(groupingFile, grouping)
        },
      }
      const moments = createMoments({
        directory: path.join(here, '../spikes/sound'),
        database: path.join(dataDir, 'navidrome.db'),
        folders: () => profileMusicFolders(config),
      })
      app.once('before-quit', () => moments.close())
      ipcMain.handle('moments:request', async (event, request) => {
        trusted(event)
        if (rust || app.isPackaged || switchingProfile || phase !== 'ready' || shuttingDown || !local)
          return { error: true }
        try {
          return { value: await moments.run(request) }
        } catch {
          return { error: true }
        }
      })
      for (const [name, call] of Object.entries(tidyRequests))
        ipcMain.handle(`tidy:${name}`, async (event, request) => {
          trusted(event)
          try {
            await call(request)
            return { value: tidyStatus() }
          } catch (error) {
            return { error: error.message }
          }
        })
      // The user can pause sound analysis; the choice lasts across launches. The queue is kept while paused.
      const analysisSettingsFile = path.join(profile.directory, 'analysis.json')
      const readAnalysisSettings = () => {
        try {
          const settings = readJSON(analysisSettingsFile)
          if (
            settings &&
            typeof settings === 'object' &&
            !Array.isArray(settings) &&
            typeof settings.paused === 'boolean'
          )
            return settings
        } catch {
          /* Use the default when the preference cannot be read. */
        }
        return { paused: false }
      }
      // Block recovered work before start() can claim its first job.
      void beginIndexing().catch((error) => console.error('Kept catalog:', error.message))
      void library
        .pauseAnalysis(readAnalysisSettings().paused)
        .then(() => library.start())
        .catch((error) => console.error('Kept jobs:', error.message))
      // A cover the user chose. It shows once an edit names it.
      ipcMain.handle('covers:save', async (event, bytes) => {
        trusted(event)
        try {
          return { value: await covers.save(bytes) }
        } catch (error) {
          return { error: error.message }
        }
      })
      ipcMain.on('jobs:playback', (event, report) => {
        try {
          trusted(event)
          library.reportPlayback(report)
        } catch (error) {
          console.error('Kept jobs:', error.message)
        }
      })
      ipcMain.handle('jobs:status', async (event) => {
        trusted(event)
        try {
          return { value: await library.status() }
        } catch (error) {
          return { error: error.message }
        }
      })
      const soundRequests = { status: () => sound.status(), save: (key) => sound.save(key), clear: () => sound.clear() }
      for (const [name, call] of Object.entries(soundRequests))
        ipcMain.handle(`sound:${name}`, async (event, request) => {
          trusted(event)
          try {
            return { value: await call(request) }
          } catch (error) {
            return { error: error.message }
          }
        })
      const analysisRequests = {
        coverage: () => library.analysisCoverage(),
        pause: async (paused) => {
          if (typeof paused !== 'boolean') throw new Error('Pause takes true or false.')
          writeJSON(analysisSettingsFile, { ...readAnalysisSettings(), paused })
          await library.pauseAnalysis(paused)
          return library.status()
        },
        restart: async () => {
          await library.restartAnalysis()
          return library.analysisCoverage()
        },
      }
      for (const [name, call] of Object.entries(analysisRequests))
        ipcMain.handle(`analysis:${name}`, async (event, request) => {
          trusted(event)
          try {
            return { value: await call(request) }
          } catch (error) {
            return { error: error.message }
          }
        })
      // The optional assistant: off until the user opts in, called from here with a key that only this process can read.
      const assistantService = createAssistantService({
        settings: createAssistantSettings({ directory: profile.directory, safeStorage }),
        assistant: createAssistant({ runner: toolRunner }),
        folders: () => profileMusicFolders(config),
      })
      const assistantRequests = {
        status: () => assistantService.status(),
        save: (change) => assistantService.save(change),
        ask: (request, sender) => assistantService.ask(request, sender),
        cancel: (id, sender) => assistantService.cancel(id, sender),
      }
      for (const [name, call] of Object.entries(assistantRequests))
        ipcMain.handle(`assistant:${name}`, async (event, request) => {
          trusted(event)
          try {
            return { value: await call(request, event.sender) }
          } catch (error) {
            return { error: error.message }
          }
        })
      for (const [id, load] of adapters) {
        const channel = `provider-${id}`
        const provider = startAdapter(id, load, {
          directory: providerDirectory(profile.directory, id),
          safeStorage,
          openExternal: (url) => shell.openExternal(url),
          onChange: (status) => sendToWindows(`${channel}:changed`, status),
          onConsent: async (value) => {
            if (id !== 'spotify') return
            await catalogDatabase.service.registerSource(SPOTIFY_SOURCE)
            await catalogDatabase.service.setConsent({ consent: SPOTIFY_CONSENT, value, decidedAt: Date.now() })
          },
        })
        providers.push(provider)
        for (const [name, call] of Object.entries(provider.operations))
          ipcMain.handle(`${channel}:${name}`, async (event, request) => {
            trusted(event)
            try {
              return { value: await call(await provider.ready, request) }
            } catch (error) {
              return { error: error.message }
            }
          })
      }
      for (const method of ['write', 'list', 'clear', 'stats'])
        ipcMain.handle(`music-history:${method}`, async (event, args) => {
          trusted(event)
          validateHistoryEnvelope(method, args)
          if (!musicDatabase) throw new Error('Your library is still starting.')
          const result = await musicDatabase.call(method, args)
          return rust && method === 'list' ? nativeHistory(result, catalogDatabase.store) : result
        })
    }
    // a frame can't be added to or removed from an open window, so the window is built anew for it
    async function open(bounds, maximized, initializing = false) {
      const win = new BrowserWindow({
        width: 980,
        height: 760,
        minWidth: 360,
        minHeight: 560,
        title: `${build.channel === 'preview' ? 'Kept Preview' : 'Kept'} · ${config.label || profile.name}`,
        frame: config?.frame ?? st?.frame ?? true,
        show: false,
        backgroundColor: '#18181b',
        ...bounds,
        webPreferences: {
          backgroundThrottling: false,
          preload: path.join(here, 'preload.bundle.cjs'),
          additionalArguments: [featureArgument(trialFeatures)],
        },
      })
      const icon = isAppIcon(config.appIcon) ? config.appIcon : DEFAULT_APP_ICON
      try {
        applyIcon(icon)
        activeIcon = icon
      } catch (error) {
        console.warn('Kept icon:', error.message)
      }
      const contents = win.webContents
      attachNowPlaying?.(contents)
      contents.ipc?.on('desktop:now-playing', (event, item) => {
        if (event.senderFrame !== contents.mainFrame) return
        if (item?.playing) playingWindows.add(contents)
        else playingWindows.delete(contents)
      })
      contents.once('destroyed', () => playingWindows.delete(contents))
      contents.on('render-process-gone', () => playingWindows.delete(contents))
      // Playback keeps Chromium timers active, so document.hidden cannot tell the
      // visualizer when this window is minimized. Replay on each document load.
      const sendVisibility = () => {
        if (!contents.isDestroyed()) contents.send('desktop:visibility', win.isVisible() && !win.isMinimized())
      }
      const visibilityEvents = ['hide', 'show', 'minimize', 'restore']
      for (const event of visibilityEvents) win.on(event, sendVisibility)
      contents.on('dom-ready', sendVisibility)
      win.once('closed', () => {
        for (const event of visibilityEvents) win.off(event, sendVisibility)
        contents.off('dom-ready', sendVisibility)
      })
      win.on('page-title-updated', (event) => event.preventDefault())
      // A window that reloads or dies is not playing any more.
      contents.on('did-start-navigation', (details) => {
        if (details.isMainFrame && !details.isSameDocument) {
          playingWindows.delete(contents)
          library?.playbackEnded()
        }
      })
      contents.on('render-process-gone', () => library?.playbackEnded())
      if (process.env.MUSIC_DIAGNOSTICS === '1') {
        contents.on('console-message', (event) => {
          if (event.message?.startsWith('[music-metrics]') || event.level === 'error')
            console.log(event.message, event.sourceId, event.lineNumber)
        })
        contents.once(
          'did-finish-load',
          () =>
            void contents.executeJavaScript(`(() => {
        let frames = 0, previous = performance.now(), maxFrame = 0, last = previous;
        const tick = now => { frames++; maxFrame = Math.max(maxFrame, now - previous); previous = now;
          if (now - last >= 10000) { console.log('[music-metrics] ' + JSON.stringify({ fps: frames * 1000 / (now - last), maxFrame, heapMB: performance.memory?.usedJSHeapSize / 1e6, nodes: document.querySelectorAll('*').length })); frames = 0; maxFrame = 0; last = now; }
          requestAnimationFrame(tick);
        }; requestAnimationFrame(tick);
      })()`),
        )
      }
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      win.webContents.on('will-navigate', (event, url) => {
        if (!isMusicDocument(url)) event.preventDefault()
      })
      win.webContents.on('before-input-event', (e, input) => {
        // Ctrl+Q quits, also without window chrome (Cmd+Q on macOS comes from the app menu)
        if (input.control && input.key.toLowerCase() === 'q') {
          e.preventDefault()
          app.quit()
        }
      })
      await win.loadURL(initializing ? 'app://music/__music_starting' : page)
      if (maximized) win.maximize()
      win.show()
      return win
    }
    // the old window closes only once the new one shows, so the app never has no window (which would quit it)
    const handleDesktop = (name, fn) =>
      ipcMain.handle(`desktop:${name}`, async (event, ...args) => {
        trusted(event)
        try {
          validateDesktopRequest(name, args)
          return { value: await fn(event, ...args) }
        } catch (error) {
          return { error: error.message }
        }
      })
    let restorePairing
    if (rust && process.platform === 'darwin') {
      const transfer = piTransfer(profile.directory, safeStorage, () => nativeSoundEnvironment(profile.directory))
      restorePairing = transfer.restore
      app.once('before-quit', transfer.stop)
      handleDesktop('pi-status', () => transfer.status())
      handleDesktop('pi-update', (event, action, version) =>
        transfer.software(action, version, async (address, next) => {
          const answer = await dialog.showMessageBox(BrowserWindow.fromWebContents(event.sender), {
            type: 'question',
            buttons: ['Cancel', 'Update Pi'],
            defaultId: 0,
            cancelId: 0,
            message: 'Install Kept ' + next + ' on your Raspberry Pi?',
            detail: address + ' will restart its player. Leave playback stopped until the Pi reconnects.',
          })
          return answer.response === 1 && !shuttingDown
        }),
      )
      handleDesktop('pi-retry', () => transfer.retry())
      handleDesktop('pi-forget', () => transfer.forget())
      handleDesktop('pi-send', (event, address, code) =>
        transfer.start(address, code, async (target) => {
          const answer = await dialog.showMessageBox(BrowserWindow.fromWebContents(event.sender), {
            type: 'question',
            buttons: ['Cancel', 'Pair Pi'],
            defaultId: 0,
            cancelId: 0,
            message: `Pair By sound with ${target}?`,
            detail:
              'Use a code from a Pi you trust. Kept automatically shares file hashes and matching sound features over HTTPS. This Mac will process new text searches while Kept is open. No music files are transferred.',
          })
          return answer.response === 1 && !event.sender.isDestroyed()
        }),
      )
    }
    const managePlugin = pluginManager(profile.directory, adapters)
    handleDesktop('plugin', async (event, action, value) => {
      let clearCache = false
      const result = await managePlugin(
        action,
        value,
        async (review) => {
          if (review.mode === 'Reuse') {
            const result = await dialog.showMessageBox(BrowserWindow.fromWebContents(event.sender), {
              type: 'warning',
              message: `Reuse saved data for “${review.id}”?`,
              detail: `${review.repo} will inherit this plugin ID’s saved credentials, preferences, cached collections and library references. Only continue if you recognize the repository as the original provider.`,
              buttons: ['Cancel', 'Reuse saved data'],
              defaultId: 0,
              cancelId: 0,
            })
            return result.response === 1
          }
          const removing = review.mode === 'Remove'
          const result = await dialog.showMessageBox(BrowserWindow.fromWebContents(event.sender), {
            type: 'warning',
            message: `${review.mode} ${review.name}?`,
            ...(removing ? { checkboxLabel: 'Also clear cached library', checkboxChecked: false } : {}),
            detail: removing
              ? 'Your preferences and sign-in stay in this profile. Sign out before removal to clear your sign-in. Keep the cached library to restore unexpired playlists and tracks when the same account reconnects.'
              : `${review.repo}\nCommit ${review.sha}\n\nPlugins run with Kept’s full desktop permissions, including access to files and the network. Only proceed if you trust this code.`,
            buttons: ['Cancel', removing ? 'Remove' : `Trust and ${review.mode.toLowerCase()}`],
            defaultId: 0,
            cancelId: 0,
          })
          clearCache = removing && result.response === 1 && result.checkboxChecked
          return result.response === 1
        },
        (url) => shell.openExternal(url),
      )
      // The current renderer still needs the adapter to release playback.
      // A replacement window must not reactivate it after confirmed removal.
      if (action === 'remove' && !result.plugins.some((item) => item.id === value))
        delete trialFeatures[`provider-${value}`]
      return clearCache ? { ...result, clearCache } : result
    })
    handleDesktop('cancel-discovery', (event) => discoveries.get(event.sender)?.cancel())
    handleDesktop('discover-albums', async (event, albumId) => {
      validateCatalogBridgeRequest('catalog-album', [{ albumId }])
      const sender = event.sender
      discoveries.get(sender)?.cancel()
      const discovery = albumDiscovery(catalogBridge)
      discoveries.set(sender, discovery)
      sender.once('destroyed', discovery.cancel)
      try {
        return await discovery.discover(albumId)
      } finally {
        sender.removeListener('destroyed', discovery.cancel)
        if (discoveries.get(sender) === discovery) discoveries.delete(sender)
      }
    })
    const official = app.isPackaged && build.channel === 'stable' && build.commit && !build.dirty
    const supportsUpdate =
      official &&
      (updateTarget === 'mac'
        ? profile.existing && build.developerSigned
        : updateTarget.startsWith('linux-') || updateTarget.startsWith('deb-'))
    const updater =
      supportsUpdate &&
      nativeUpdate({
        target: updateTarget,
        version: build.version,
        profile: profile.directory,
        current: path.resolve(process.execPath, '../../..'),
        downloads: app.getPath('downloads'),
        quit: () => app.quit(),
        confirm: async (label, version) => {
          if (shuttingDown || switchingProfile || playingWindows.size) return false
          const result = await dialog.showMessageBox({
            type: 'question',
            buttons: ['Cancel', label],
            defaultId: 0,
            cancelId: 0,
            message: 'Restart Kept to install ' + version + '?',
            detail:
              'Kept will close and reopen. Your library stays in place. If startup fails, Kept will try to restore the previous app.',
          })
          return result.response === 1 && !shuttingDown && !switchingProfile && !playingWindows.size
        },
      })
    if (updater) stopUpdates = updater.stop
    handleDesktop('native-update', async (_event, action, version) => {
      if (action === 'healthy') {
        const nonce = process.env.KEPT_UPDATE_NONCE
        if (nonce && /^[a-f0-9-]{36}$/.test(nonce) && ['setup', 'ready'].includes(phase)) {
          writeFileSync(path.join(profile.directory, 'updates', 'ready-' + nonce), build.version)
          delete process.env.KEPT_UPDATE_NONCE
        }
      }
      if (!updater) return { phase: 'unsupported' }
      return updater.command(action, version)
    })
    handleDesktop('open-release', (_event, version, file) =>
      shell.openExternal(releaseUrl(version, updateTarget, file)),
    )
    if (process.platform === 'darwin') {
      const NAME_TIMEOUT_MS = 1500
      handleDesktop(
        'mac-computer-name',
        () =>
          new Promise((resolve) => {
            execFile('/usr/sbin/scutil', ['--get', 'ComputerName'], { timeout: NAME_TIMEOUT_MS }, (error, name) =>
              resolve(error ? undefined : name.trim()),
            )
          }),
      )
    }
    handleDesktop('status', () => desktopStatus())
    handleDesktop('acknowledge-import', (_event, id) => {
      if (!id || config.importSummary?.id !== id) return
      saveProfile(profile, { ...config, importSummary: undefined })
      delete config.importSummary
      changed()
    })
    handleDesktop('lan-ip', () => lanIp())
    handleDesktop('lan-share', () => createLanShare(st?.sharePassword, shareAddresses()))
    handleDesktop('choose-folder', async (event) => {
      const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
        title: 'Choose your music folder',
        defaultPath: config.musicFolder || app.getPath('music'),
        properties: ['openDirectory'],
      })
      return result.canceled ? null : normalizeMusicFolders([result.filePaths[0]], profile.directory)[0]
    })
    handleDesktop('finish-setup', () => {
      if (phase !== 'ready') throw new Error('Wait for your library to finish starting.')
      config.setupComplete = true
      saveProfile(profile, config)
      changed()
      return desktopStatus()
    })
    handleDesktop('profiles', () => listProfiles(profile))
    handleDesktop('show-data', () => shell.openPath(profile.directory))
    // Preparing a different profile owns the switch UI, but the current
    // profile still owns its scan until a relaunch is actually scheduled.
    let preparingProfile = false
    handleDesktop('switch-engine', async (_event, engine) => {
      if (!rustAvailable || !compatibility) throw new Error('This edition has only one music engine.')
      if (engine === 'rust' && !profileMusicFolders(config).length)
        throw new Error('Choose a music folder before switching engines.')
      if (startPromise || switchingProfile || preparingProfile)
        throw new Error('Wait for the current operation to finish.')
      const previousImport = config.importPending
      const previous = config.engine
      switchingProfile = true
      try {
        if (engine === 'rust') {
          if (rust || phase !== 'ready') throw new Error('Wait for your library to open.')
          const snapshot = await catalogDatabase.store.playbackSnapshot()
          if (!snapshot.albums?.length) throw new Error('Wait for Kept to finish indexing your music before switching.')
          const listPath = path.join(profile.directory, 'rust', 'playlists.json')
          const prior = readJSON(listPath, [])
          const imported = await collectPlaylists(
            catalogDatabase.store,
            { url: local, username: st.username, password: st.password },
            prior,
          ).catch(() => ({ lists: prior, incomplete: true }))
          const artwork = await collectArtwork(snapshot.albums, covers, {
            url: local,
            username: st.username,
            password: st.password,
          })
          if (
            shuttingDown ||
            phase !== 'ready' ||
            snapshot.version !== (await catalogDatabase.service.listCatalogAlbums({ limit: 1 })).version
          )
            throw new Error('Your library changed. Try switching again when the scan finishes.')
          writeJSON(path.join(profile.directory, 'rust', 'artwork.json'), artwork)
          writeJSON(listPath, imported.lists)
          if (imported.incomplete) config.importPending = 'manual'
          else delete config.importPending
        }
        config.frame ??= st?.frame ?? true
        config.engine = engine
        saveProfile(profile, config)
        scheduleRelaunch(
          profile.existing ? ['--use-existing'] : ['--data-dir', profile.root, '--profile', profile.name],
        )
      } catch (error) {
        resumeProfile()
        config.importPending = previousImport
        config.engine = previous
        saveProfile(profile, config)
        throw error
      }
    })
    handleDesktop('restart', () =>
      scheduleRelaunch(profile.existing ? ['--use-existing'] : ['--data-dir', profile.root, '--profile', profile.name]),
    )
    handleDesktop('switch-profile', async (event, mode, name) => {
      if (startPromise || switchingProfile || preparingProfile)
        throw new Error('Wait for the current operation to finish.')
      preparingProfile = true
      try {
        let target
        if (mode === 'existing') {
          const result = await dialog.showMessageBox(BrowserWindow.fromWebContents(event.sender), {
            type: 'warning',
            message: 'Open your normal Kept profile?',
            detail:
              'Quit the other version first. This preview will write to your normal library data. A copied profile keeps those changes separate.',
            buttons: ['Cancel', 'Use existing profile'],
            defaultId: 0,
            cancelId: 0,
          })
          if (result.response !== 1 || shuttingDown || switchingProfile) return
          scheduleRelaunch(['--use-existing'])
          switchingProfile = true
          return
        }
        if (mode === 'fresh') target = newProfile(profile)
        else if (mode === 'copy') {
          if (profile.existing) throw new Error('Open an isolated preview and quit Kept before copying its profile.')
          target = newProfile(profile, 'copy')
          const source = { ...profile, directory: profile.existingDirectory, existing: true, name: 'existing' }
          const credentials = readJSON(path.join(source.directory, 'navidrome', 'credentials.json'), {})
          if (
            (credentials.port && !(await isFree(credentials.port))) ||
            (credentials.webPort && !(await isFree(credentials.webPort)))
          )
            throw new Error('Quit Kept before copying its profile, then try again.')
          await copyProfile(source, target, app.getPath('music'))
        } else if (mode === 'continue') {
          target = selectedProfile(profile, name)
          if (!existsSync(path.join(target.directory, 'profile.json')))
            throw new Error('This profile is no longer available. Choose another one or start fresh.')
          assertProfileClosed(target.directory)
        } else throw new Error('Choose Fresh, Copy existing, or an available profile.')
        if (shuttingDown || switchingProfile) return
        rememberProfile(target)
        scheduleRelaunch(['--data-dir', profile.root, '--profile', target.name])
        switchingProfile = true
      } finally {
        preparingProfile = false
      }
    })
    handleDesktop('set-icon', (_event, id) => {
      applyIcon(id)
      try {
        saveProfile(profile, { ...config, appIcon: id })
      } catch (error) {
        applyIcon(activeIcon)
        throw error
      }
      activeIcon = id
      config.appIcon = id
      changed()
    })
    handleDesktop('set-frame', async (event, on) => {
      if (!st) return
      const old = BrowserWindow.fromWebContents(event.sender)
      saveProfile(profile, { ...config, frame: !!on })
      config.frame = !!on
      await open(old.getNormalBounds(), old.isMaximized())
      old.destroy()
      changed()
    })
    function attachArtwork(snapshot) {
      const directory = path.join(profile.directory, 'covers')
      const resolved = existsSync(directory) ? realpathSync(directory) : directory
      snapshot.playlists = [...playlists, ...savedLists]
      snapshot.pictures = {}
      artworkWarning = ''
      for (const { coverArt } of snapshot.albums) {
        if (!coverArt) continue
        const key = isUploadedCover(coverArt) ? coverArt : sharedCovers[coverArt]
        if (isUploadedCover(key)) snapshot.pictures[coverArt] = path.join(resolved, key.slice('kept:'.length))
        else artworkWarning = 'Some album artwork has not been imported.'
      }
    }
    const REFRESH_TIMEOUT_MS = 30000
    const DRIVE_WARNING = 'Some music could not be verified. Check your drives and scan again.'
    const VERIFYING = 'Checking changed music files. Verified tracks are ready to play.'
    const missingTracks = (snapshot) =>
      snapshot.albums.reduce(
        (count, album) => count + album.tracks.filter((track) => !verifiedAssets.has(track.assetId)).length,
        0,
      )
    const missingWarning = (count) => count + ' tracks could not be verified. Reconnect your drive and scan again.'
    let publication = Promise.resolve()
    let queuedRefresh
    let sent = 0
    refreshNative = () => {
      const child = navidrome
      if (queuedRefresh?.child === child) return queuedRefresh.next
      const next = publication.then(async () => {
        if (queuedRefresh?.next === next) queuedRefresh = undefined
        if (shuttingDown || !child || child !== navidrome || phase !== 'ready') return
        const snapshot = await playbackSnapshot(
          await catalogDatabase.store.playbackSnapshot(),
          profileMusicFolders(config),
          catalogDatabase.store,
          { signal: scanLifetime.signal },
        )
        if (shuttingDown || child !== navidrome) return
        attachArtwork(snapshot)
        // A write to the pipe alone does not mean Rust has adopted the new catalog.
        const sequence = ++sent
        await new Promise((resolve, reject) => {
          const finish = (ok) => {
            clearTimeout(timer)
            child.off('catalog', reply)
            child.off('exit', stop)
            if (ok) resolve()
            else reject(new Error('The player could not refresh its catalog. Scan again.'))
          }
          const stop = () => finish(false)
          const reply = (received, ok) => {
            if (sequence === received) finish(ok)
          }
          const timer = setTimeout(stop, REFRESH_TIMEOUT_MS)
          child.once('exit', stop)
          child.on('catalog', reply)
          child.stdin.write(JSON.stringify(snapshot) + '\n', (error) => {
            if (error) stop()
          })
        })
        if (child === navidrome) {
          verifiedAssets = new Set(snapshot.files.map((file) => file.asset))
          if (verificationWarning) {
            const missing = missingTracks(snapshot)
            verificationWarning = missing ? missingWarning(missing) : ''
            changed()
          }
          return {
            offline: Math.max(0, profileMusicFolders(config).length - snapshot.roots.length),
            songs: verifiedAssets.size,
            albums: snapshot.albums.filter((album) => album.tracks.some((track) => verifiedAssets.has(track.assetId)))
              .length,
            unavailable: missingTracks(snapshot),
          }
        }
      })
      queuedRefresh = { child, next }
      publication = next.catch(() => {})
      return next
    }
    async function start(options = {}) {
      if (phase === 'ready') return desktopStatus()
      if (startPromise) return startPromise
      let verify = false
      let reconnect = false
      const task = (async () => {
        try {
          if (rust && !rustAvailable) throw new Error('Kept engine missing. Reinstall Kept or run pnpm build:engine.')
          if (options.source && !['folder', 'empty'].includes(options.source))
            throw new Error('Choose your music folders.')
          if (options.source === 'folder') {
            config.musicFolders = normalizeMusicFolders(
              options.musicFolders ?? [options.musicFolder],
              profile.directory,
            )
            config.musicFolder = config.musicFolders[0]
            config.source = 'local'
          } else if (options.source) {
            config.musicFolder = ''
            config.musicFolders = []
            config.source = options.source
          }
          const folders = profileMusicFolders(config)
          if (options.engine === 'rust' && !rust) {
            if (!rustAvailable || !folders.length || phase !== 'setup' || switchingProfile || preparingProfile)
              throw new Error('Choose a music folder first.')
            const next = { ...config, engine: 'rust', setupComplete: true, scanRust: true }
            saveProfile(profile, next)
            switchingProfile = true
            scheduleRelaunch(
              profile.existing ? ['--use-existing'] : ['--data-dir', profile.root, '--profile', profile.name],
            )
            return desktopStatus()
          }
          phase = 'starting'
          startupError = ''
          changed()
          await stopServices()
          await beginIndexing()
          // An older build does not take our profile lock. Its saved listening ports
          // provide a conservative guard against opening its live databases.
          if (profile.existing) {
            const old = readJSON(path.join(profile.directory, 'navidrome', 'credentials.json'), {})
            if ((old.port && !(await isFree(old.port))) || (old.webPort && !(await isFree(old.webPort))))
              throw new Error('Another Kept version is using this profile. Quit it before continuing.')
          }
          if (rust) await markUnavailableSources({ catalog: catalogDatabase.store, folders })
          else await followFolders()
          const music = rust ? undefined : prepareMusicRoot(profile.directory, folders)
          st = await state(dataDir)
          local = `http://127.0.0.1:${st.port}`
          const catalog = rust ? await catalogDatabase.store.playbackSnapshot() : undefined
          reconnect =
            rust && folders.some((folder) => catalog.offline?.includes(folderSourceId(folder)) && existsSync(folder))
          if (rust && legacy) {
            config.frame ??= readJSON(path.join(previousServer, 'credentials.json'), {}).frame
            config.importPending = true
          }
          if (rust && config.importPending === 'manual') playlistWarning = IMPORT_WARNING
          if (
            rust &&
            folders.length &&
            (config.scanRust ||
              config.importPending === true ||
              (!config.scannedTitleEvidence &&
                catalog.locations?.length &&
                folders.some((folder) => existsSync(folder))) ||
              (!catalog.albums.length && !catalog.offline?.length))
          ) {
            // Persist the pending scan along with setup. Restarting reuses
            // completed hashes even if the first import was interrupted.
            config.scanRust = !catalog.albums.length ? 'fresh' : config.scanRust || true
            reconnect = true
          }
          const snapshot = rust
            ? await playbackSnapshot(catalog, folders, catalogDatabase.store, {
                signal: scanLifetime.signal,
                defer: () => {
                  verify = true
                },
              })
            : undefined
          sharedCatalog = Boolean(snapshot)
          verifiedAssets = new Set(snapshot?.files.map((file) => file.asset))

          if (snapshot) {
            attachArtwork(snapshot)
            const missing = missingTracks(snapshot)
            if (verify) verificationWarning = VERIFYING
            else if (missing && !verify) verificationWarning = missingWarning(missing)
          }
          const phonePort = rust && !nativeQueue ? await freePort() : st.webPort
          const child = startMusicServer(rust ? rustBin : navidromeBin, {
            stdio: snapshot ? ['pipe', 'pipe', 'inherit'] : 'inherit',
            env: rust
              ? {
                  ...process.env,
                  ...nativeSoundEnvironment(profile.directory),
                  KEPT_WEB: dist,
                  KEPT_WEB_PORT: String(phonePort),
                  KEPT_LOOPBACK_ONLY: nativeQueue ? process.env.KEPT_LOOPBACK_ONLY : '1',
                  KEPT_LISTEN_KEY: st.sharePassword,
                  KEPT_CONTROL_KEY: st.controlSecret,
                  KEPT_CATALOG_STDIN: snapshot ? '1' : undefined,
                  KEPT_DESKTOP_FOLDERS: JSON.stringify(folders.filter((folder) => existsSync(folder))),
                  KEPT_AUDIO: nativeQueue ? 'native' : 'mixed',
                  ND_PORT: String(st.port),
                  ND_DATAFOLDER: dataDir,
                  ND_DEVAUTOCREATEADMINPASSWORD: st.password,
                }
              : {
                  ...process.env,
                  ND_ADDRESS: process.env.KEPT_LOOPBACK_ONLY === '1' ? '127.0.0.1' : '0.0.0.0',
                  ND_PORT: String(st.port),
                  ND_DATAFOLDER: dataDir,
                  ND_CACHEFOLDER: path.join(dataDir, 'cache'),
                  ND_MUSICFOLDER: music,
                  ND_DEVAUTOCREATEADMINPASSWORD: st.password,
                  ND_ENABLEINSIGHTSCOLLECTOR: 'false',
                  ...OFFLINE_ENV,
                  ...artwork.env,
                  ND_SCANNER_SCHEDULE: '1h',
                  ND_SCANNER_FOLLOWSYMLINKS: 'true',
                  ND_SUBSONIC_DEFAULTREPORTREALPATH: 'true',
                  ND_LOGLEVEL: 'warn',
                },
          })
          navidrome = child
          if (snapshot) {
            sent = 0
            let received = 0
            const lines = createInterface({ input: child.stdout })
            lines.on('line', (line) => {
              if (line === 'catalog ready' || line === 'catalog failed')
                child.emit('catalog', ++received, line === 'catalog ready')
            })
            child.once('close', () => lines.close())
            child.stdin.on('error', () => {
              if (navidrome === child) startupError = 'The native server could not load your library.'
            })
            child.stdin.write(JSON.stringify(snapshot) + '\n')
          }
          child.on('error', (error) => {
            if (navidrome !== child) return
            startupError = `Cannot start the bundled music server: ${error.message}`
            phase = 'error'
            changed()
          })
          child.on('exit', (code, signal) => {
            if (navidrome === child && !app.isQuitting && phase === 'ready') {
              startupError = `The music server stopped (${signal || `exit ${code}`}). Restart Kept to reconnect.`
              phase = 'error'
              changed()
            }
          })
          await waitFor(`${local}/rest/ping`, child)
          musicDatabase = new MusicDatabase(path.join(profile.directory, 'music.sqlite'))
          if (!nativeQueue) {
            frontendServer = rust ? createRustFrontend(phonePort) : createFrontend()
            control = attachControl(frontendServer, { controlSecret: st.controlSecret, hostPassword: st.password })
            await listenFrontend(
              frontendServer,
              st.webPort,
              process.env.KEPT_LOOPBACK_ONLY === '1' ? '127.0.0.1' : '0.0.0.0',
            )

            if (!rust && folders.length) startCatalog(music, folders)
          }
          phase = 'ready'
          config.engine = rust ? 'rust' : 'navidrome'
          // Compatibility ingestion can replace native evidence on shared paths.
          if (!rust) config.scannedTitleEvidence = false
          if (options.source) config.setupComplete = true
          saveProfile(profile, config)
          changed()
          return desktopStatus()
        } catch (error) {
          await stopServices()
          phase = 'error'
          startupError ||= error.message
          changed()
          throw new Error(startupError)
        }
      })()
      startPromise = task
      try {
        const result = await task
        if (reconnect || verify) {
          const child = navidrome
          void changeFolders(async () => {
            if (shuttingDown || switchingProfile || navidrome !== child) return
            try {
              if (reconnect) await scanFolders()
              else {
                await beginIndexing()
                await refreshNative()
                if (navidrome !== child) return
                sendToWindows('catalog:changed')
              }
            } catch {
              if (shuttingDown || navidrome !== child) return
              verificationWarning = DRIVE_WARNING
              changed()
            } finally {
              if (navidrome === child) catalogReady()
            }
          })
        } else if (rust || !catalogSync) catalogReady()
        return result
      } finally {
        if (startPromise === task) startPromise = null
      }
    }
    const queueReconstruction = () =>
      library?.reconstruct
        ?.enqueuePending({ folders: profileMusicFolders(config) })
        ?.catch((error) => console.error('Kept jobs:', error.message))
    // Songs without an album tag are put together by their folder before anything else looks at the albums.
    async function groupFolders(store) {
      const batch = `folders-${randomUUID()}`
      let songs = 0,
        albums = 0,
        remaining = true
      while (remaining) {
        const step = await store.groupByFolder({ batch, now: Date.now() })
        songs += step.songs
        albums += step.albums
        remaining = step.remaining
      }
      if (!songs) return
      for (const win of BrowserWindow.getAllWindows()) win.webContents.send('catalog:changed')
      noteGrouping?.({ songs, albums, batch })
    }
    // After every finished scan the identity spine learns the files Navidrome found.
    function startCatalog(root, folders) {
      const resolver = createTrackPathResolver({ root, folders, isOnline: (folder) => roots.isConnected(folder) })
      catalogSync = startCatalogSync({
        connection: { base: local, username: st.username, password: st.password },
        catalog: catalogDatabase.store,
        folders,
        resolveFile: async (song) => (await resolver.resolve(song)).file,
        isOnline: (folder) => roots.isConnected(folder),
        prefetchHashes: library.hashJobs.prefetch,
        hashFile: library.hashJobs.hash,
        onIndexing: beginIndexing,
        onChange: (result) => {
          if (result) {
            try {
              recordImport({
                songs: result.assets,
                albums: result.albums,
                skipped: result.failed + result.unresolved,
                unavailable: 0,
                offline: result.unavailable.length,
              })
              changed()
            } finally {
              preparation = groupFolders(catalogDatabase.store)
                .catch((error) => console.error('Kept folders:', error.message))
                .then(queueReconstruction)
              catalogReady()
            }
          }
          for (const win of BrowserWindow.getAllWindows()) win.webContents.send('catalog:changed')
        },
        onError: (error) => console.error('Kept catalog:', error.message),
      })
    }
    handleDesktop('start', (_event, options) => start(options))
    // The music server reads a folder of links, so a folder comes and goes without a restart. The link of a folder that is
    // being played from stays until the song changes, also when other folders change meanwhile: cutting it would break the stream when the user seeks.
    let playingSong,
      heldFolders = []
    const inFolder = async (songId, folder) => {
      if (songId === undefined) return false
      const { sourceIds } = await catalogDatabase.store.songSources({
        sourceId: NAVIDROME_SOURCE_ID,
        externalId: songId,
      })
      return sourceIds.includes(folderSourceId(folder))
    }
    async function applyFolders(removed) {
      const left = new Set([...heldFolders, removed].filter((folder) => folder !== undefined)),
        held = []
      for (const folder of left) if (await inFolder(playingSong, folder)) held.push(folder)
      heldFolders = held
      if (phase !== 'ready') return void (await start())
      const folders = profileMusicFolders(config)
      await followFolders()
      const root = prepareMusicRoot(profile.directory, [...new Set([...folders, ...heldFolders])])
      await catalogSync?.stop()
      await beginIndexing()
      startCatalog(root, folders)
      catalogSync.rescan()
    }
    ipcMain.on('jobs:playback', (event, report) => {
      try {
        trusted(event)
      } catch {
        return
      }
      if (report?.kind !== 'track' || report.songId === playingSong) return
      playingSong = typeof report.songId === 'string' ? report.songId : undefined
      if (heldFolders.length)
        void changeFolders(() => applyFolders()).catch((error) => console.error('Kept folders:', error.message))
    })
    // One change at a time: the next one starts from the folders the last one left.
    let folderChange = Promise.resolve()
    const changeFolders = (change) => {
      const next = folderChange.then(change)
      folderChange = next.catch(() => {})
      return next
    }
    handleDesktop('reset-phone-access', () => {
      if (!rust || phase !== 'ready' || switchingProfile || preparingProfile || startPromise)
        throw new Error('Wait for your library to open.')
      const rotated = { ...st, sharePassword: randomBytes(18).toString('base64url'), controlSecret: newControlSecret() }
      save(dataDir, rotated)
      switchingProfile = true
      scheduleRelaunch(profile.existing ? ['--use-existing'] : ['--data-dir', profile.root, '--profile', profile.name])
    })
    const IMPORT_WARNING =
      'Some playlists could not be imported. Reconnect your drives and scan again, or open the compatibility edition.'
    async function recoverLibrary(catalog, scannedArt, folders) {
      const file = path.join(previousServer, 'navidrome.db')
      const recovered = await recoverArtwork(catalog.albums, scannedArt, sharedCovers, {
        file: existsSync(file) ? file : undefined,
        folders,
        store: catalogDatabase.store,
        covers,
        signal: scanLifetime.signal,
      })
      scanLifetime.signal.throwIfAborted()
      if (switchingProfile) return
      if (Object.keys(recovered).length > Object.keys(sharedCovers).length) {
        writeJSON(path.join(dataDir, 'artwork.json'), recovered)
        sharedCovers = recovered
      }
      if (!config.importPending && !config.historyPending) return
      try {
        if (existsSync(file)) {
          const old = readJSON(path.join(previousServer, 'credentials.json'), {})
          const { lists: imported, pending } = await catalogDatabase.store.legacyPlaylists({
            file,
            username: old.username || 'admin',
            roots: folders.map((folder) => [folder, folderSourceId(folder)]),
            historyOnly: !config.importPending,
          })
          scanLifetime.signal.throwIfAborted()
          if (switchingProfile) return
          config.historyPending = pending
          if (!config.importPending) return
          const assets = await catalogDatabase.store.legacyAssets({ ids: imported.flatMap((list) => list.entries) })
          scanLifetime.signal.throwIfAborted()
          if (switchingProfile) return
          const result = mergePlaylists(assets, imported, playlists)
          writeJSON(path.join(dataDir, 'playlists.json'), result.lists)
          playlists = result.lists
          if (result.incomplete) throw new Error('Incomplete import')
        }
        delete config.importPending
        playlistWarning = ''
      } catch {
        scanLifetime.signal.throwIfAborted()
        if (!config.importPending) return
        config.importPending = 'manual'
        playlistWarning = IMPORT_WARNING
      }
    }
    async function scanFolders(next) {
      if (!rust || phase !== 'ready' || switchingProfile || startPromise)
        throw new Error('Wait for your library to open.')
      const child = navidrome
      if (next?.musicFolders.length && !profileMusicFolders(config).length && !verifiedAssets.size) {
        const updated = { ...config, ...next, scanRust: 'fresh' }
        saveProfile(profile, updated)
        Object.assign(config, updated)
      }
      const progressive = config.scanRust === 'fresh'
      nativeIndexing = verifiedAssets.size
      changed()
      try {
        await beginIndexing()
        if (child !== navidrome || switchingProfile || shuttingDown) return
        await indexFolders(next, child, progressive)
      } finally {
        if (child === navidrome) {
          catalogReady()
          nativeIndexing = undefined
          changed()
        }
      }
    }
    async function indexFolders(next, child, progressive) {
      const scannedArt = new Map()
      const skipped = await scanNative({
        scannedArt,
        onBatch: progressive
          ? async () => {
              if (switchingProfile || shuttingDown || child !== navidrome) return
              await refreshNative()
              if (switchingProfile || shuttingDown || child !== navidrome) return
              nativeIndexing = verifiedAssets.size
              changed()
              sendToWindows('catalog:changed')
            }
          : undefined,
        binary: rustBin,
        dataDir,
        folders: profileMusicFolders(next ?? config),
        catalog: catalogDatabase.store,
        covers,
        signal: scanLifetime.signal,
      })
      scanLifetime.signal.throwIfAborted()
      if (switchingProfile || child !== navidrome) return
      const importing = config.importPending || config.historyPending
      if (importing || artworkWarning) {
        const snapshot = await catalogDatabase.store.playbackSnapshot()
        scanLifetime.signal.throwIfAborted()
        if (switchingProfile || child !== navidrome) return
        await recoverLibrary(snapshot, scannedArt, profileMusicFolders(next ?? config))
      }
      scanLifetime.signal.throwIfAborted()
      if (switchingProfile || child !== navidrome) return
      if (next || importing || config.scanRust || !config.scannedTitleEvidence) {
        const updated = { ...config, ...next, scannedTitleEvidence: true }
        updated.scanRust = false
        saveProfile(profile, updated)
        Object.assign(config, updated)
      }
      const counts = await refreshNative()
      if (!counts || switchingProfile || shuttingDown || child !== navidrome) return
      recordImport({ ...counts, skipped })
      changed()
      sendToWindows('catalog:changed')
    }
    const playlistSummary = () =>
      savedLists.map(({ id, name, revision, ids }) => ({ id, name, revision, count: ids.length }))
    handleDesktop('local-playlists', async (_event, request) => {
      if (!rust) throw new Error('Local playlists require Kept Native.')
      if (!request) return { lists: playlistSummary() }
      if (phase !== 'ready' || switchingProfile || shuttingDown) throw new Error('Wait for your library to open.')
      const next = changePlaylists(savedLists, request, verifiedAssets)
      writeJSON(localLists, next)
      savedLists = next
      try {
        await refreshNative()
        return { lists: playlistSummary() }
      } catch {
        return { lists: playlistSummary(), warning: 'Saved. Scan for changes to refresh the player.' }
      }
    })
    handleDesktop('scan-native', () => changeFolders(() => scanFolders()))
    handleDesktop('change-folder', async (event, mode = 'replace', folder) => {
      if (switchingProfile) throw new Error('Kept is restarting.')
      if (!['replace', 'add', 'remove'].includes(mode)) throw new Error('Choose how to update your music folders.')
      let chosen
      if (mode !== 'remove') {
        const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
          title: 'Choose your music folder',
          defaultPath: config.musicFolder || app.getPath('music'),
          properties: ['openDirectory'],
        })
        if (result.canceled) return
        chosen = result.filePaths[0]
      }
      if (startPromise) await startPromise
      await changeFolders(async () => {
        const before = profileMusicFolders(config)
        const folders =
          mode === 'remove'
            ? before.filter((item) => item !== folder)
            : mode === 'add'
              ? addMusicFolder(before, chosen, profile.directory)
              : normalizeMusicFolders([chosen], profile.directory)
        const next = {
          musicFolders: folders,
          musicFolder: folders[0] || '',
          source: folders.length ? 'local' : 'empty',
          setupComplete: true,
        }
        if (rust) return scanFolders(next)
        saveProfile(profile, { ...config, ...next })
        Object.assign(config, next)
        changed()
        await applyFolders(mode === 'remove' ? folder : undefined)
      })
    })
    const initialWindow = await open({}, config.setupComplete, true)
    try {
      await migrateStorage(profile, config)
    } catch (error) {
      console.error('Storage migration:', error.message)
      startupWarning =
        'Some settings from an older version could not be imported. Your music is still available. Restart Kept to retry the import.'
    }
    await initialWindow.loadURL(page)
    bootstrapping = false
    if (config.setupComplete) void start().catch(() => {})
    if (!shuttingDown) void restorePairing?.()
  })
  .catch((error) => {
    dialog.showErrorBox('Cannot open Kept', error.message)
    app.quit()
  })

let switchingProfile = false
function scheduleRelaunch(args) {
  app.relaunch({
    execPath: process.env.APPIMAGE || process.execPath,
    args: [...(app.isPackaged ? [] : [app.getAppPath()]), ...args],
  })
  // Let the invoking renderer receive its result before shutdown destroys it.
  setTimeout(() => app.quit(), 150)
}
async function stopServices() {
  const database = musicDatabase,
    server = frontendServer,
    child = navidrome,
    relay = control
  const sync = catalogSync
  musicDatabase = null
  frontendServer = null
  control = null
  lanCatalog?.revokeAll()
  relay?.close() // upgraded sockets are not HTTP connections, so the server close below would wait on them
  navidrome = null
  catalogSync = undefined
  // The run in flight is aborted and has left the catalog before the server it reads from goes away.
  const stopCatalog = async () => {
    await sync?.stop()
  }
  const results = await Promise.allSettled([
    database?.close(),
    closeFrontend(server),
    stopMusicServer(child),
    stopCatalog(),
  ])
  for (const result of results) if (result.status === 'rejected') console.error('Kept cleanup:', result.reason)
}

let stopUpdates
let shutdownComplete = false,
  shuttingDown = false
app.on('before-quit', (event) => {
  if (shutdownComplete) return
  event.preventDefault()
  if (shuttingDown) return
  shuttingDown = true
  scanLifetime.abort()
  app.isQuitting = true
  clearTimeout(catalogChangeTimer)
  for (const discovery of discoveries.values()) discovery.cancel()
  roots.stop()
  const cleanupUpdates = stopUpdates?.()
  void (async () => {
    if (providers.length) {
      let deadline
      try {
        await Promise.race([
          Promise.allSettled(providers.map((provider) => provider.dispose())),
          new Promise((resolve) => {
            deadline = setTimeout(resolve, PROVIDER_SHUTDOWN_MS)
          }),
        ])
      } finally {
        clearTimeout(deadline)
      }
    }
    await stopServices()
    await libraryCheck?.dispose()
    await titles?.dispose()
    await tidy?.dispose()
    await library?.stop().catch((error) => console.error('Kept cleanup:', error))
    await featureDatabase?.close().catch((error) => console.error('Kept cleanup:', error))
    await catalogDatabase?.close().catch((error) => console.error('Kept cleanup:', error))
    if (app.isReady() && hasInstanceLock) electronSession.defaultSession.flushStorageData()
  })().finally(async () => {
    await cleanupUpdates
    shutdownComplete = true
    app.quit()
  })
})
// Keep stale PID locks after crashes/exit. A new process reclaims them only when
// the former owner is gone, including Chromium's final storage flush.
app.on('window-all-closed', () => {
  if (!bootstrapping) app.quit()
})
