// Only the APIs used by the trusted Spotify adapter are exposed. Native calls
// return JSON and async replies are delivered on the owning QuickJS thread.
const unwrap = ({ error, value }) => {
  if (error) throw new Error(error)
  return value
}
export const call = (request) => unwrap(JSON.parse(native(JSON.stringify(request))))
const pending = new Map()
let serial = 0

export function background(request, signal) {
  signal?.throwIfAborted()
  const id = ++serial
  return new Promise((resolve, reject) => {
    const abort = () => cancel(id)
    launch(id, JSON.stringify(request))
    signal?.listeners.add(abort)
    pending.set(id, (reply) => {
      signal?.listeners.delete(abort)
      try {
        signal?.throwIfAborted()
        resolve(unwrap(reply))
      } catch (error) {
        reject(error)
      }
    })
  })
}

globalThis.complete = (id, reply) => {
  const done = pending.get(id)
  pending.delete(id)
  done?.(JSON.parse(reply))
}

class Signal {
  listeners = new Set()
  aborted = false
  static timeout(ms) {
    const signal = new Signal()
    signal.deadline = Date.now() + ms
    return signal
  }
  static any(signals) {
    const controller = new AbortController()
    for (const signal of signals) {
      if (signal.aborted) controller.abort()
      else signal.listeners.add(() => controller.abort())
      if (signal.deadline)
        controller.signal.deadline = Math.min(controller.signal.deadline ?? Infinity, signal.deadline)
    }
    return controller.signal
  }
  throwIfAborted() {
    if (this.aborted) throw Object.assign(new Error('Cancelled'), { name: 'AbortError' })
    if (this.deadline <= Date.now()) throw Object.assign(new Error('Timeout'), { name: 'TimeoutError' })
  }
}
globalThis.AbortSignal = Signal
globalThis.AbortController = class {
  signal = new Signal()
  abort() {
    this.signal.aborted = true
    for (const listener of this.signal.listeners) listener()
    this.signal.listeners.clear()
  }
}
globalThis.URLSearchParams = class {
  constructor(values) {
    this.values = values
  }
  toString() {
    return call({ op: 'form', values: this.values })
  }
}
globalThis.fetch = async (url, { method = 'GET', headers, body, signal } = {}) => {
  const reply = await background(
    {
      op: 'fetch',
      url,
      method,
      headers,
      body: body === undefined ? undefined : String(body),
      timeout: signal?.deadline && signal.deadline - Date.now(),
    },
    signal,
  )
  return {
    status: reply.status,
    ok: reply.ok,
    json: async () => JSON.parse(reply.body),
    headers: { get: (name) => reply.headers[name.toLowerCase()] },
  }
}
globalThis.process = { env: { SPOTIFY_CLIENT_ID: call({ op: 'client' }) } }
globalThis.console = { error: () => {} }
