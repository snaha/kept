import { spawn } from 'node:child_process'
import { accessSync, constants, readFileSync } from 'node:fs'
import { getPriority } from 'node:os'

const NICE = '/usr/bin/nice'
const SERVER_PRIORITY = 5

// Check the board, not the CPU architecture. Other ARM machines keep normal concurrency.
function isRaspberryPi(platform, read) {
  if (platform !== 'linux') return false
  try {
    return /^Raspberry Pi\b/.test(read('/proc/device-tree/model', 'utf8'))
  } catch {
    return false
  }
}

export function artworkPolicy(platform = process.platform, read = readFileSync) {
  const limitCoverWarming = isRaspberryPi(platform, read)
  return {
    limitCoverWarming,
    env: {
      // Navidrome precaches square thumbnails. Kept requests the original aspect ratio, a separate cache key.
      ND_ENABLEARTWORKPRECACHE: 'false',
      // A single artwork worker still competes with scans and on-demand resizes.
      // Bound parallel Go execution across the bundled server on Pi. I/O can overlap.
      ...(limitCoverWarming ? { ND_DEVARTWORKWORKERCONCURRENCY: '1', GOMAXPROCS: '1' } : {}),
    },
  }
}

// Apply the priority before Go starts its worker threads. nice execs the server
// in place, so the child we stop on retry still owns the listening socket.
// Leave headroom above idle priority because Navidrome also streams the audio.
export function musicServerCommand(binary, platform = process.platform, priority = getPriority, access = accessSync) {
  if (platform === 'linux') {
    try {
      // A broken package should still produce spawn's original binary error.
      access(binary, constants.X_OK)
      access(NICE, constants.X_OK)
      const adjustment = SERVER_PRIORITY - priority()
      if (adjustment > 0) return [NICE, ['-n', String(adjustment), binary]]
    } catch {
      console.warn('Could not lower the music server priority. Starting it directly.')
    }
  }
  return [binary, []]
}

export function startMusicServer(binary, options) {
  const [command, args] = options.env?.KEPT_CATALOG_STDIN === '1' ? [binary, []] : musicServerCommand(binary)
  return spawn(command, args, options)
}

// Startup retries must release their own ports and worker before probing saved ports.
export async function closeFrontend(server) {
  if (!server) return
  await new Promise((resolve, reject) => {
    server.close((error) => (error && error.code !== 'ERR_SERVER_NOT_RUNNING' ? reject(error) : resolve()))
    server.closeAllConnections()
  })
}

export async function stopMusicServer(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return
  await new Promise((resolve) => {
    const timer = setTimeout(() => child.kill('SIGKILL'), 3000)
    child.once('close', () => {
      clearTimeout(timer)
      resolve()
    })
    child.kill()
  })
}

export function isMusicDocument(value) {
  try {
    const url = new URL(value)
    return (
      url.protocol === 'app:' &&
      url.hostname === 'music' &&
      !url.port &&
      !url.username &&
      !url.password &&
      url.pathname === '/'
    )
  } catch {
    return false
  }
}

export function listenFrontend(server, port, address = '0.0.0.0') {
  return new Promise((resolve, reject) => {
    const failed = (error) => {
      server.removeListener('listening', ready)
      reject(error)
    }
    const ready = () => {
      server.removeListener('error', failed)
      resolve()
    }
    server.once('error', failed)
    server.once('listening', ready)
    server.listen(port, address)
  })
}
