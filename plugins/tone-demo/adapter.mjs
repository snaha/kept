import { spawn } from 'node:child_process'
import { once } from 'node:events'

/** @type {import('../library-plugin.js').Manifest} */
export const manifest = { apiVersion: 2, id: 'tone-demo', name: 'Tone demo' }
const DURATION = 12
const MS_PER_SECOND = 1000
const FREQUENCIES = [330, 440]
const songs = FREQUENCIES.map(hz => ({ id: String(hz), title: `${hz} Hz`, album: 'Test tones', duration: DURATION }))

// No account, network or audio files. FFplay generates and plays a low-volume tone.
/** @type {import('../library-plugin.js').CreateAdapter} */
export function createAdapter({ signal }, launch = spawn) {
  let connected = false
  /** @type {import('node:child_process').ChildProcess | undefined} */
  let child
  /** @type {typeof songs[number] | undefined} */
  let song
  let position = 0
  let started = 0
  const status = () => ({ connected, account: 'Local demo' })
  const progress = () => Math.min(DURATION, position + (child ? (performance.now() - started) / MS_PER_SECOND : 0))

  async function pause() {
    if (!child) return
    position = progress()
    const outgoing = child
    child = undefined
    const closed = once(outgoing, 'close')
    outgoing.kill()
    await closed
  }

  async function resume() {
    if (!song || child || !connected || position >= DURATION) return
    signal.throwIfAborted()
    const processHandle = launch(process.env.KEPT_FFPLAY || 'ffplay', [
      '-nodisp', '-autoexit', '-loglevel', 'error', '-f', 'lavfi', '-i',
      `sine=frequency=${song.id}:duration=${DURATION - position},volume=0.1`,
    ], { stdio: 'ignore' })
    child = processHandle
    started = performance.now()
    processHandle.once('close', () => {
      if (child === processHandle) {
        child = undefined
        song = undefined
      }
    })
    await once(processHandle, 'spawn')
  }

  return {
    capabilities: { albums: true, playlists: true, seek: true },
    status,
    connect() {
      connected = true
      return status()
    },
    async disconnect() {
      connected = false
      await pause()
      song = undefined
      return status()
    },
    library({ kind }) {
      if (kind === 'albums') return { collections: [{ id: 'tones', title: 'Test tones', count: songs.length }] }
      if (kind === 'playlists') return { collections: [{ id: 'repeat', title: 'Repeating tones', count: songs.length * 2 }] }
      return { tracks: kind === 'playlist' ? [...songs, ...songs] : songs }
    },
    search(query, offset) {
      return { tracks: songs.filter(item => item.title.toLowerCase().includes(query.toLowerCase())).slice(offset) }
    },
    async command(...args) {
      const [action, value] = args
      if (action === 'pause') return pause()
      if (!connected) throw new Error('Connect Tone demo first.')
      if (action === 'play') {
        await pause()
        song = songs.find(item => item.id === value)
        if (!song) throw new Error('Unknown test tone')
        position = 0
      }
      if (action === 'seek') {
        const playing = !!child
        await pause()
        position = Math.max(0, Math.min(Number(value), DURATION))
        if (!playing) return
      }
      await resume()
    },
    playback() {
      if (song) return { trackId: song.id, playing: !!child, progress: progress(), duration: DURATION }
    },
    dispose: pause,
  }
}
