import { Agent, request } from 'node:https'
import { connect } from 'node:tls'
import { createHash } from 'node:crypto'
import { isIP } from 'node:net'

const TOKEN = /^[a-zA-Z0-9_-]{43}$/
const MAX_RESPONSE = 4 * 1024 * 1024
const KEEPALIVE_MS = 30000
const CONNECTION_MS = 12000
const RESPONSE_MS = 45000
const UNAUTHORIZED = 401
const OK = 200

export class PairingError extends Error {}
export class RevokedError extends PairingError {}

export function destination(address) {
  if (typeof address !== 'string' || !/^https:\/\/(?:[a-z0-9.-]+|\[[a-f0-9:.]+\])(:\d+)?\/?$/i.test(address))
    throw new Error('Enter the Pi HTTPS address including its port.')
  const url = new URL(address)
  if (url.port === '0') throw new Error('Enter a valid HTTPS port.')
  return url.origin
}

export function invite(code) {
  if (typeof code !== 'string') throw new Error('Paste a pairing code from Kept on the Pi.')
  const [pin, access, extra] = code.trim().split('.')
  if (!TOKEN.test(pin) || !TOKEN.test(access) || extra !== undefined)
    throw new Error('Paste a pairing code from Kept on the Pi.')
  return { pin, access }
}

// The Pi can have a self-signed certificate. The exact leaf is pinned by
// the invitation. Do not hand HTTP the socket until the pin has matched.
export function client({ address, pin, access }, signal) {
  const url = new URL(destination(address))
  if (!TOKEN.test(pin) || !TOKEN.test(access)) throw new Error('Invalid pairing.')
  const host = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname
  const agent = new Agent({ keepAlive: true, maxSockets: 2 })
  agent.createConnection = (_options, done) => {
    const socket = connect({
      host,
      port: Number(url.port) || 443,
      servername: isIP(host) ? undefined : host,
      rejectUnauthorized: false,
      signal,
    })
    const failed = (error) => {
      socket.destroy()
      done(error)
    }
    socket.setKeepAlive(true, KEEPALIVE_MS)
    socket.once('error', failed)
    const timeout = () => socket.destroy(new Error('Pi connection timed out.'))
    socket.setTimeout(CONNECTION_MS, timeout)
    socket.once('secureConnect', () => {
      socket.removeListener('error', failed)
      socket.removeListener('timeout', timeout)
      socket.setTimeout(0)
      const cert = socket.getPeerCertificate()
      const now = Date.now()
      if (
        !cert.raw ||
        createHash('sha256').update(cert.raw).digest('base64url') !== pin ||
        !(Date.parse(cert.valid_from) <= now && now <= Date.parse(cert.valid_to))
      ) {
        failed(new PairingError('Pi certificate changed or expired. If you renewed it, pair again.'))
        return
      }
      done(undefined, socket)
    })
  }
  signal.addEventListener('abort', () => agent.destroy(), { once: true })
  const call = (payload, timeout = RESPONSE_MS) =>
    new Promise((resolve, reject) => {
      const data = Buffer.from(JSON.stringify(payload))
      const req = request(
        url.origin + '/sound-link',
        {
          agent,
          method: 'POST',
          signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
          headers: {
            authorization: 'Bearer ' + access,
            'content-type': 'application/json',
            'content-length': data.length,
          },
        },
        (res) => {
          const chunks = []
          let size = 0
          res.on('error', reject)
          res.on('data', (chunk) => {
            size += chunk.length
            if (size > MAX_RESPONSE) res.destroy(new Error('Oversized Pi response.'))
            else chunks.push(chunk)
          })
          res.on('end', () => {
            if (res.statusCode === UNAUTHORIZED)
              return reject(new RevokedError('Pair again with a fresh code from the Pi.'))
            if (res.statusCode !== OK) return reject(new Error('Pi not ready. Check its scan and playback.'))
            try {
              resolve(JSON.parse(Buffer.concat(chunks).toString()))
            } catch {
              reject(new Error('Unexpected Pi response.'))
            }
          })
        },
      )
      req.on('error', reject)
      req.end(data)
    })
  return { call, close: () => agent.destroy() }
}
