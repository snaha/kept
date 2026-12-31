import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { mkdirSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { newControlSecret } from '../profiles.js'

export async function until(predicate, message) {
  const deadline = Date.now() + 2000
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(message)
    await new Promise(setImmediate)
  }
}

// Run the real main entrypoint with fake OS windows/children, but real HTTP ports
// and credential files. Keep every file and resource inside this temporary fixture.
export async function mainHarness({
  setupComplete = false,
  previousServer = false,
  engine,
  native = Boolean(engine),
  compatibility = true,
  appIcon,
  missingIcon = false,
  platform = process.platform,
  devServer = '',
  musicFolders = [],
  migrationError,
  launchFailure,
  spotifyClientId,
  analysisSettings,
  features,
} = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'music-main-'))
  await mkdir(path.join(directory, 'bin'))
  if (compatibility) await writeFile(path.join(directory, 'bin', 'navidrome'), '')
  if (native) {
    await writeFile(path.join(directory, 'bin', 'kept-engine'), '')
  }
  if (previousServer) {
    const server = path.join(directory, 'profile', 'navidrome')
    await mkdir(server, { recursive: true })
    await writeFile(path.join(server, 'credentials.json'), '{}')
  }
  if (features !== undefined) {
    await mkdir(path.join(directory, 'profile'), { recursive: true })
    await writeFile(path.join(directory, 'profile', 'features.json'), JSON.stringify(features))
  }
  if (analysisSettings !== undefined) {
    mkdirSync(path.join(directory, 'profile'), { recursive: true })
    writeFileSync(path.join(directory, 'profile', 'analysis.json'), JSON.stringify(analysisSettings))
  }
  const key = crypto.randomUUID()
  const state = {
    directory,
    trace: [],
    windows: [],
    handlers: new Map(),
    children: [],
    databases: [],
    catalogs: [],
    config: { setupComplete, engine, appIcon, musicFolders, musicFolder: '', source: 'empty' },
    listeners: new Map(),
    songSources: {},
    profile: {
      name: 'review',
      root: directory,
      directory: path.join(directory, 'profile'),
      existingDirectory: path.join(directory, 'normal'),
      existing: false,
      portable: true,
    },
    app: new EventEmitter(),
    migrationError,
    saveError: undefined,
    missingIcon,
    paths: {},
    launchFailure,
    pauses: [],
    restarts: 0,
    newControlSecret,
  }
  state.migration = new Promise((resolve) => {
    state.finishMigration = resolve
  })
  Object.assign(state.app, {
    dock: {
      setIcon(image) {
        state.icon = image.file
        state.dockBitmap = image.bitmap
      },
    },
    setName(name) {
      state.appName = name
    },
    getVersion: () => 'test',
    getPath: (name) => (name === 'music' ? path.join(directory, 'Music') : directory),
    setPath(name, value) {
      state.paths[name] = value
    },
    requestSingleInstanceLock: () => true,
    whenReady: async () => {},
    isReady: () => true,
    quit() {
      const event = {
        prevented: false,
        preventDefault() {
          this.prevented = true
        },
      }
      state.app.emit('before-quit', event)
      if (!event.prevented) state.stopped = true
    },
  })
  state.event = (url = 'app://music/') => {
    const frame = { url }
    return { senderFrame: frame, sender: { mainFrame: frame } }
  }
  state.invoke = (name, ...args) => state.handlers.get(`desktop:${name}`)(state.event(), ...args)
  const fixtures = (globalThis.__musicMainFixtures ??= new Map())
  fixtures.set(key, state)
  const access = `const state = globalThis.__musicMainFixtures.get(${JSON.stringify(key)});`
  if (spotifyClientId) {
    state.spotifyConfig = Promise.withResolvers()
    const root = path.join(state.profile.directory, 'adapters', 'spotify')
    await mkdir(root, { recursive: true })
    const code = `${access}
      export const manifest = { id: 'spotify', apiVersion: 2, name: 'Spotify' }
      export function createAdapter() {
        return {
          init: () => state.spotifyConfig.promise,
          connect() {}, disconnect() {}, command() {}, playback() {},
          status: () => ({ connected: false, clientId: ${JSON.stringify(spotifyClientId)} }),
          library: () => ({ collections: [] }),
        }
      }`
    await writeFile(path.join(root, 'adapter.mjs'), code)
    await writeFile(path.join(root, 'enabled.sha256'), createHash('sha256').update(code).digest('hex'))
  }
  const mocks = {
    electron: `${access}
      import { EventEmitter } from 'node:events';
      export const app = state.app;
      export const nativeImage = {
        createFromPath(file) {
          state.iconSource = file
          const size = 512
          const bytesPerPixel = 4
          const opaque = 255
          return {
            file,
            isEmpty: () => !!state.missingIcon,
            getSize: () => ({ width: size, height: size }),
            toBitmap: () => Buffer.alloc(size * size * bytesPerPixel, opaque),
          }
        },
        createFromBitmap(pixels, size) {
          return { file: state.iconSource, bitmap: { pixels, ...size } }
        },
      }
      export class BrowserWindow extends EventEmitter {
        setIcon(image) { this.icon = image.file
          state.icon = image.file }
        webContents = Object.assign(new EventEmitter(), {
          ipc: new EventEmitter(),
          send(_channel, status) { state.status = status; },
          setWindowOpenHandler() {}, executeJavaScript: async () => {},
        });
        constructor(options) { super(); this.options = options; state.windows.push(this); }
        async loadURL(url) { this.url = url; state.trace.push(['load', url]); }
        show() { this.visible = true; state.trace.push(['show', this.url]); }
        maximize() {} isVisible() { return this.visible; }
        static getAllWindows() { return state.windows; }
        static fromWebContents() { return state.windows[0]; }
      }
      export const ipcMain = { handle(name, fn) { state.handlers.set(name, fn); }, on(name, fn) { state.listeners.set(name, [...state.listeners.get(name) ?? [], fn]); } };
      export const utilityProcess = { fork() { throw new Error('No worker process in this fixture'); } };
      export const protocol = { registerSchemesAsPrivileged() {}, handle() {} };
      export const Menu = { buildFromTemplate: () => [], setApplicationMenu() {} };
      export const dialog = { showMessageBox(_window, options) { return state.confirmPlugin(options) }, showErrorBox(_title, message) { state.fatal = message; }, async showOpenDialog() { return { canceled: !state.chosen, filePaths: [state.chosen] }; } };
      export const net = { fetch: async () => ({ ok: true }) };
      export const session = { defaultSession: { flushStorageData() {} } };
      export const shell = { openExternal: async url => { state.openedRelease = url } };
      export const safeStorage = { isEncryptionAvailable: () => false };
    `,
    profiles: `${access}
      import { existsSync, readFileSync, writeFileSync } from 'node:fs';
      export const readJSON = (file, fallback = {}) => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback;
      export const writeJSON = (file, value) => { if (state.writeError) throw state.writeError; writeFileSync(file, JSON.stringify(value)); };
      export const desktopTarget = () => 'mac'
      export const launchProfile = () => { if (state.launchFailure) throw new Error(state.launchFailure); return state.profile; };
      export const newControlSecret = state.newControlSecret
      export const loadProfile = () => state.config;
      export const saveProfile = () => { if (state.saveError) { const error = state.saveError; state.saveError = undefined; throw error; } };
      export function lockProfile() {} export function rememberProfile() {}
      export function assertProfileClosed() {} export function copyProfile() {}
      export function listProfiles() {} export function newProfile() {} export function selectedProfile() {}
    `,
    migration: `${access}
      export async function migrateStorage() {
        state.trace.push(['migrate', state.windows.some(window => window.visible)]);
        await state.migration;
        if (state.migrationError) throw state.migrationError;
      }
    `,
    database: `${access}
      export class MusicDatabase {
        constructor() { this.id = state.databases.length; state.databases.push(this); }
        async call() { return { databaseId: this.id }; }
        async close() { this.closed = true; }
      }
    `,
    catalog: `${access}
      export class CatalogDatabase {
        constructor(file) {
          this.file = file
          this.calls = []
          const answers = {reviewableTitles: [], get titlePage(){return state.titlePage}, get playbackSnapshot(){return state.snapshot}, getConsent: { 'online-lookups': 'not-asked', acoustid: 'not-asked' }, listSources: { sources: [] }, listAlbums: { albums: [], total: 0 }, listCatalogAlbums: { albums: [], total: 0, version: 0 } }
          this.service = new Proxy({}, { get: (_target, method) => async request => { this.calls.push([method, request]); if (method === 'songSources') return { sourceIds: state.songSources[request.externalId] ?? [] }; return answers[method] ?? {} } })
          this.store = this.service
          state.catalogs.push(this)
        }
        async close() { this.closed = true }
      }
    `,
    scan: `${access}
      export const scanNative = (options) => state.scanNative(options)
    `,
    library: `
      ${access}
      export function createLibraryService({ onCatalogChange }) {
        state.publishRepair = onCatalogChange
        return { hashJobs: { prefetch: async () => {}, hash: async () => { throw new Error('No audio in this fixture') } },
          suggest: { async interrupt() {} },
          reconstruct: { async enqueuePending() {}, async interrupt() { state.interruptedAfter = state.catalogs[0].calls.at(-1) } },
          async start() {}, async stop() {}, async status() { return { mode: 'idle', classes: {} } }, reportPlayback() {}, playbackEnded() {},
          async setCatalogOnly(value, titles) { state.catalogOnly = value; await titles }, async analyse() { state.analysed = true }, async pauseAnalysis(paused) { state.pauses.push(paused) }, async analysisCoverage() { return { tracks: 0 } },
          async restartAnalysis() { state.restarts++; if (state.restartError) throw state.restartError } }
      }
    `,
    child: `${access}
      export const execFile = (file, args, options, done) => {
        if (file !== '/usr/sbin/scutil' || args.join(' ') !== '--get ComputerName' || !options.timeout)
          throw new Error('main runs no program in these tests')
        done(state.nameError, 'Fixture Mac' + String.fromCharCode(10))
      }
      import { EventEmitter } from 'node:events';
      import {PassThrough} from 'node:stream'
      export function spawn(_file, _args, options) {
        const child = new EventEmitter();
        Object.assign(child, { pid: 100 + state.children.length, exitCode: null, signalCode: null,
          kill() { this.exitCode = 0; this.emit('close'); return true; },
        });
        child.stdout=new PassThrough()
        child.stdin = Object.assign(new EventEmitter(), {write: (data,done)=>{child.snapshot = JSON.parse(data); if(done){child.stdout.write('catalog ready\\n');done()}}})
        child.file = _file
        child.options = options
        state.children.push(child);
        return child;
      }
    `,
  }
  const mapping = {
    electron: 'electron',
    './profiles.js': 'profiles',
    './storage-migration.js': 'migration',
    './music-database.js': 'database',
    './catalog-database.js': 'catalog',
    './library-service.js': 'library',
    './native-scan.js': 'scan',
    'node:child_process': 'child',
  }
  const dispose = async () => {
    state.spotifyConfig?.resolve()
    state.finishMigration()
    state.app.quit()
    await until(() => state.stopped, 'Main fixture did not finish shutting down')
    fixtures.delete(key)
    await rm(directory, { recursive: true, force: true })
  }
  try {
    await mkdir(path.join(directory, 'dist'))
    await writeFile(path.join(directory, 'dist/index.html'), '<!doctype html><title>Fixture</title>')
    const outfile = path.join(directory, 'main.mjs')
    await build({
      entryPoints: [new URL('../main.js', import.meta.url).pathname],
      outfile,
      bundle: true,
      define: {
        'process.env.MUSIC_DEV_SERVER': JSON.stringify(devServer),
        'process.env.KEPT_EDITION': JSON.stringify(compatibility ? 'compat' : 'native'),
        'process.platform': JSON.stringify(platform),
      },
      platform: 'node',
      format: 'esm',
      logLevel: 'silent',
      // ws is CommonJS and requires node builtins at load; an ESM bundle has no require of its own
      banner: {
        js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
      },
      plugins: [
        {
          name: 'main-fixture',
          setup(builder) {
            builder.onResolve(
              {
                filter:
                  /^(electron|node:child_process|\.\/(profiles|storage-migration|music-database|catalog-database|library-service|native-scan)\.js)$/,
              },
              ({ path: name }) => ({ path: mapping[name], namespace: 'fixture' }),
            )
            builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path: name }) => ({
              contents: mocks[name],
              loader: 'js',
            }))
          },
        },
      ],
    })
    await import(pathToFileURL(outfile).href)
    await until(
      () => state.trace.some(([event]) => event === 'migrate') || state.fatal,
      'Main fixture did not reach storage migration',
    )
    return { state, dispose }
  } catch (error) {
    await dispose()
    throw error
  }
}
