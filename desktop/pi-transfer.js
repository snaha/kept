import { stable } from '../shared/updates.js'
import { execFile } from 'node:child_process'
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { Worker } from 'node:worker_threads'
import { client, destination, invite, PairingError, RevokedError } from './pi-client.js'

const SYNC_MS = 60000
const RETRY_MS = 10000
const ENCODE_MS = 18000
const DIM = 512
const MAX_TEXT = 256
const WORD_BYTES = 4

// The only remote operation is embedding a short phrase. Never accept a path,
// a model name, a program or encoder arguments from the network.
export function encodeText(models, text, signal) {
  if (typeof text !== 'string' || !text.trim() || Array.from(text).length > MAX_TEXT) throw new Error('Invalid search.')
  return new Promise((resolve, reject) => {
    const task = execFile(
      models.KEPT_SOUND_ENCODER,
      [],
      { encoding: 'buffer', timeout: ENCODE_MS, signal, env: { ...process.env, ...models } },
      (error, data) => {
        if (error || data.length !== DIM * WORD_BYTES) return reject(new Error('Text encoder unavailable.'))
        const vector = Array.from({ length: DIM }, (_, index) => data.readFloatLE(index * WORD_BYTES))
        if (vector.some((value) => !Number.isFinite(value))) return reject(new Error('Invalid result.'))
        resolve(vector)
      },
    )
    task.stdin.on('error', () => {})
    task.stdin.end(JSON.stringify({ text }))
  })
}

export function piTransfer(directory, vault, modelEnvironment) {
  const file = join(directory, 'sound-pair.bin')
  const source = join(directory, 'rust', 'sound-clap-v2.sqlite')
  let state = { message: '', busy: false }
  let owner
  let pending
  let device
  const stop = () => {
    pending?.abort()
    owner?.abort()
    owner = undefined
  }
  function follow(peer) {
    owner?.abort()
    const controller = new AbortController()
    owner = controller
    device = peer
    const { signal } = controller
    const transport = client(peer, signal)
    state = { address: peer.address, paired: true, online: false, message: 'Connecting…', busy: false }
    function rejected(message) {
      controller.abort()
      try {
        if (existsSync(file)) unlinkSync(file)
        device = undefined
        owner = undefined
        state = { busy: false, failed: true, message }
        return
      } catch {
        /* Leave Disconnect available for another attempt. */
      }
      state = { ...state, busy: false, online: false, failed: true, message }
    }
    let worker
    let timer
    function schedule() {
      if (signal.aborted) return
      timer = setTimeout(sync, SYNC_MS)
    }
    function sync() {
      if (signal.aborted || state.busy) return
      clearTimeout(timer)
      state = { ...state, busy: true, message: 'Checking for updates…' }
      if (!worker) {
        const running = new Worker(new URL('./pi-sync.js', import.meta.url), {
          workerData: { sync: true, peer, source },
        })
        worker = running
        running.on('message', ({ done, message, revoked }) => {
          if (signal.aborted || worker !== running) return
          if (revoked) return rejected(message)
          state = { ...state, busy: !done, message }
          if (done) schedule()
        })
        running.on('error', () => {})
        running.on('exit', () => {
          if (signal.aborted || worker !== running) return
          worker = undefined
          state = { ...state, busy: false, message: 'Sync interrupted. Retrying shortly.' }
          schedule()
        })
      }
      worker.postMessage('sync')
    }
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        void worker?.terminate()
      },
      { once: true },
    )
    async function listen() {
      let reconnecting = false
      while (!signal.aborted) {
        let requested = false
        try {
          const models = modelEnvironment()
          if (!models.KEPT_SOUND_ENCODER) throw new Error('Model unavailable')
          requested = true
          const question = await transport.call({ kind: 'poll' })
          if (signal.aborted) return
          if (reconnecting && state.busy) {
            void worker?.terminate()
            worker = undefined
            state = { ...state, busy: false }
          }
          reconnecting = false
          if (!state.online) {
            state = { ...state, online: true }
            if (!state.busy) sync()
          }
          if (question.id) {
            const vector = await encodeText(models, question.text, signal).catch(() => [])
            if (!signal.aborted) await transport.call({ kind: 'answer', id: question.id, vector })
          }
        } catch (error) {
          if (signal.aborted) return
          if (error instanceof RevokedError) return rejected(error.message)
          reconnecting ||= requested
          state = {
            ...state,
            online: false,
            message:
              error instanceof PairingError
                ? error.message
                : 'Pi offline or model unavailable. Retrying automatically.',
          }
          await sleep(RETRY_MS, undefined, { signal }).catch(() => {})
        }
      }
    }
    sync()
    void listen()
  }
  async function restore() {
    const controller = new AbortController()
    pending = controller
    try {
      const { result } = await vault.decryptStringAsync(readFileSync(file))
      if (!controller.signal.aborted) follow(JSON.parse(result))
    } catch {
      if (controller.signal.aborted) return
      stop()
      device = undefined
      state = {
        locked: true,
        message: 'Unlock your Mac keychain and retry, or disconnect on both devices to pair again.',
        failed: true,
        busy: false,
      }
    } finally {
      if (pending === controller) pending = undefined
    }
  }
  return {
    restore() {
      if (!pending && !owner && existsSync(file)) return restore()
    },
    status: () => (pending ? { busy: true, message: 'Pairing…' } : state),
    async software(action, version, confirm) {
      if (!owner || !device || pending || !['status', 'prepare', 'apply'].includes(action))
        throw new Error('Connect to your Pi first.')
      const session = owner
      const { signal } = session
      if (action === 'apply') {
        if (!stable(version)) throw new Error('Check for Pi updates again.')
        if (!(await confirm(device.address, version))) return { phase: 'ready', next: version }
      }
      signal.throwIfAborted()
      const request = new AbortController()
      const transport = client(device, AbortSignal.any([signal, request.signal]))
      try {
        const result = await transport.call({ kind: 'software', action, version })
        signal.throwIfAborted()
        return {
          phase: String(result.phase),
          version: stable(result.version) ? result.version : undefined,
          next: stable(result.next) ? result.next : undefined,
        }
      } finally {
        request.abort()
        transport.close()
      }
    },
    async retry() {
      if (state.locked && !pending && !owner) await restore()
      return state
    },
    stop,
    async forget() {
      if (existsSync(file)) unlinkSync(file)
      stop()
      const locked = state.locked
      const previous = device
      device = undefined
      state = {
        busy: false,
        message: locked
          ? 'Disconnected locally. Choose Disconnect Mac on the Pi.'
          : 'Disconnected. The Pi keeps its offline index.',
      }
      if (previous) {
        const controller = new AbortController()
        try {
          const transport = client(previous, controller.signal)
          await transport.call({ kind: 'disconnect' }, 5000)
        } catch (error) {
          if (!owner && !(error instanceof RevokedError))
            state = {
              busy: false,
              message: 'Disconnected locally. Choose Disconnect Mac on the Pi before pairing again.',
            }
        } finally {
          controller.abort()
        }
      }
      return state
    },
    async start(address, code, confirm) {
      if (pending || owner || state.locked) throw new Error('Disconnect the current Pi first.')
      const controller = new AbortController()
      const target = destination(address)
      const invitation = invite(code)
      pending = controller
      try {
        if (!vault.isEncryptionAvailable()) throw new Error('Unlock your Mac keychain first.')
        if (!(await confirm(target)) || controller.signal.aborted) return state
        const transport = client({ address: target, ...invitation }, controller.signal)
        const { access } = await transport.call({ kind: 'claim' }).finally(() => transport.close())
        if (controller.signal.aborted) return state
        if (typeof access !== 'string' || !/^[a-zA-Z0-9_-]{43}$/.test(access))
          throw new Error('Invalid pairing response.')
        const peer = { address: target, pin: invitation.pin, access }
        try {
          writeFileSync(file + '.new', vault.encryptString(JSON.stringify(peer)), { mode: 0o600 })
          renameSync(file + '.new', file)
        } catch {
          const rollback = client(peer, controller.signal)
          try {
            await rollback.call({ kind: 'disconnect' }, 5000)
          } catch {
            throw new Error('Could not save this pairing. Choose Disconnect Mac on the Pi before trying again.')
          } finally {
            rollback.close()
            if (existsSync(file + '.new')) unlinkSync(file + '.new')
          }
          throw new Error('Could not save this pairing. Check your keychain and disk space, then create a new code.')
        }
        follow(peer)
        return state
      } catch (error) {
        if (!controller.signal.aborted) {
          const message =
            error.code === 'EHOSTUNREACH'
              ? 'Check the Pi address and allow Kept in System Settings → Privacy & Security → Local Network.'
              : error.message
          state = { busy: false, failed: true, message }
          throw new Error(message)
        }
        return state
      } finally {
        controller.abort()
        pending = undefined
      }
    },
  }
}
