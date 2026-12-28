import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { readFileSync, existsSync } from 'node:fs'
import path from 'node:path'

const AXES = 3
const MAX_TEXT = 256
const MAX_ALBUMS = 100000
const MAX_ID = 128
const TIMEOUT = 90000
const IDLE = 300000
const MAX_PENDING = 8
const failed = () => new Error('Local sound analysis unavailable. Check the indexed folder and retry.')

export function validateMoment(input) {
  const { kind, id, text = '', end, weights, albumIds } = input ?? {}
  if (!['status', 'timeline', 'search', 'analyze'].includes(kind)) throw failed()
  if (typeof text !== 'string' || text.length > MAX_TEXT) throw failed()
  if (id !== undefined && (typeof id !== 'string' || !id || id.length > MAX_ID)) throw failed()
  if (
    weights !== undefined &&
    (kind !== 'search' ||
      !Array.isArray(weights) ||
      weights.length !== AXES ||
      !Array.from(weights).every((w) => Number.isFinite(w) && Math.abs(w) <= 1))
  )
    throw failed()
  if (
    albumIds !== undefined &&
    (kind !== 'search' ||
      !Array.isArray(albumIds) ||
      albumIds.length > MAX_ALBUMS ||
      !Array.from(albumIds).every((value) => typeof value === 'string' && value.length > 0 && value.length <= MAX_ID))
  )
    throw failed()
  if (!id && kind !== 'status' && !(kind === 'search' && (text.trim() || weights?.some(Boolean)))) throw failed()
  if (id && kind !== 'timeline' && (!Number.isFinite(end) || end <= 0)) throw failed()
  return {
    kind,
    id,
    text: text.trim(),
    ...(albumIds ? { albumIds } : {}),
    ...(weights ? { weights } : {}),
    end: id && kind !== 'timeline' ? end : undefined,
  }
}

// One serial stream per workload. Heavy MLX inference never queues a timeline or playback operation.
function lane(start, once) {
  let child
  let timer
  const queue = []
  function close() {
    clearTimeout(timer)
    const previous = child
    child = undefined
    previous?.kill()
    for (const job of queue.splice(0)) job.reject(failed())
  }
  function send() {
    clearTimeout(timer)
    if (!queue.length) {
      if (once) close()
      else timer = setTimeout(close, IDLE)
      return
    }
    timer = setTimeout(close, TIMEOUT)
    child.stdin.write(JSON.stringify(queue[0].request) + '\n')
  }
  function launch() {
    const proc = start()
    child = proc
    const stop = () => {
      if (child === proc) close()
    }
    proc.once('exit', stop)
    proc.once('error', stop)
    proc.stdin.on('error', stop)
    createInterface({ input: proc.stdout }).on('line', (line) => {
      if (child !== proc || !queue.length) return
      try {
        const response = JSON.parse(line)
        const job = queue.shift()
        if (response.error) job.reject(failed())
        else job.resolve(response.value)
        if (once) {
          child = undefined
          proc.stdin.end()
          if (queue.length) launch()
        }
        send()
      } catch {
        close()
      }
    })
  }
  return {
    close,
    run(request) {
      return new Promise((resolve, reject) => {
        if (queue.length >= MAX_PENDING) throw failed()
        if (!child) launch()
        queue.push({ request, resolve, reject })
        if (queue.length === 1) send()
      })
    },
  }
}

export function createMoments({ directory, database, folders }) {
  const lab = path.join(directory, 'fixtures/local/traits')
  const interpreter = path.join(lab, 'interpreter')
  const script = path.join(directory, 'kept-moments.py')
  let scope
  const lanes = new Map()
  function close() {
    for (const worker of lanes.values()) worker.close()
    lanes.clear()
  }
  return {
    close,
    async run(input) {
      const request = validateMoment(input)
      const roots = JSON.stringify(folders())
      if (scope !== roots) {
        close()
        scope = roots
      }
      if (process.platform !== 'darwin' || !existsSync(interpreter) || !existsSync(script)) {
        if (request.kind === 'status') return false
        throw failed()
      }
      const key = request.kind === 'status' ? 'timeline' : request.kind
      if (!lanes.has(key)) {
        lanes.set(
          key,
          lane(() => {
            const python = readFileSync(interpreter, 'utf8').trim()
            const moss = path.join(lab, 'moss-src')
            const policy =
              '(version 1)(allow default)(deny file-write*)(allow file-write* (literal "/dev/null") (subpath (param "CACHE")))(deny network*)'
            return spawn(
              '/usr/bin/nice',
              [
                '-n',
                '10',
                '/usr/bin/sandbox-exec',
                '-D',
                'CACHE=' + path.join(lab, 'tmp'),
                '-p',
                policy,
                python,
                '-u',
                script,
              ],
              {
                stdio: ['pipe', 'pipe', 'ignore'],
                env: {
                  TMPDIR: path.join(lab, 'tmp'),
                  HOME: process.env.HOME,
                  PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin',
                  LAB: lab,
                  KEPT_DB: database,
                  KEPT_ROOTS: roots,
                  HF_HUB_OFFLINE: '1',
                  TOKENIZERS_PARALLELISM: 'false',
                  PYTHONDONTWRITEBYTECODE: '1',
                  OPENBLAS_NUM_THREADS: '1',
                  ...(key === 'analyze'
                    ? { PYTHONPATH: [path.join(lab, 'deps'), moss, path.join(moss, 'mlx')].join(path.delimiter) }
                    : {}),
                },
              },
            )
          }, key === 'analyze'),
        )
      }
      const result = await lanes.get(key).run(request)
      if (roots !== JSON.stringify(folders())) throw failed()
      return result
    },
  }
}
