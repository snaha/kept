// Kept owns the mixed queue. Rust needs only a bounded window of local occurrences
// in playback order, so an album boundary doesn't require a renderer round trip.
export type LocalEntry = [asset: string, occurrence: string]
export type NativePosition = {
  entryId: string
  time: number
  playing: boolean
  ended: boolean
  error: string
}

const POLL_MS = 150
const STREAM_STALL_MS = 750
const REQUEST_MS = 5000

export function mixedOutput(url: string, publish: (state: NativePosition) => void, failed: (error: unknown) => void) {
  let tail = Promise.resolve()
  let timer: ReturnType<typeof setTimeout> | undefined
  let generation = 0
  let windowKey = ''
  let active = false
  let stream: EventSource | undefined
  let seeking = 0
  let resubscribe = false

  // Polls, queue edits and transport commands share one lane, including the
  // final pause before a provider is allowed to start.
  function send(name: string, params: object = {}) {
    const task = tail.then(async () => {
      const response = await fetch(url, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(REQUEST_MS),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mixed: true, name, ...params }),
      })
      if (!response.ok) throw new Error('Rust playback is unavailable.')
      const state: NativePosition = await response.json()
      if (state.error) throw new Error(state.error)
      return state
    })
    tail = task.then(
      () => {},
      () => {},
    )
    return task
  }
  function closeStream() {
    stream?.close()
    stream = undefined
    clearTimeout(timer)
  }
  function stop() {
    generation++
    active = false
    resubscribe = false
    closeStream()
  }
  function interrupt(owner: number, error: unknown) {
    if (owner !== generation) return
    stop()
    void send('pause').catch(() => {})
    failed(error)
  }
  function poll(owner: number) {
    if (owner !== generation || !active) return
    timer = setTimeout(async () => {
      try {
        const state = await send('state')
        if (owner !== generation) return
        if (state.ended) stop()
        publish(state)
        poll(owner)
      } catch (error) {
        interrupt(owner, error)
      }
    }, POLL_MS)
  }
  // Keep the 150 ms playback clock without a new cross-origin WebKit
  // request on every tick. A failed stream falls back for this session.
  function observe(owner: number) {
    if (owner !== generation || !active) return
    if (!window.keptLite?.spotify || typeof EventSource === 'undefined') return poll(owner)
    let source: EventSource
    try {
      source = new EventSource(url.replace('/player?', '/player/positions?'))
    } catch {
      return poll(owner)
    }
    stream = source
    const fallback = () => {
      if (source !== stream) return
      closeStream()
      poll(owner)
    }
    source.onerror = fallback
    timer = setTimeout(fallback, STREAM_STALL_MS)
    source.onmessage = ({ data }) => {
      if (source !== stream || owner !== generation) return
      let state: NativePosition
      try {
        state = JSON.parse(data)
      } catch {
        return fallback()
      }
      if (state.error) return interrupt(owner, new Error(state.error))
      clearTimeout(timer)
      if (state.ended) stop()
      else timer = setTimeout(fallback, STREAM_STALL_MS)
      publish(state)
    }
  }
  async function begin(name: string, params: object = {}) {
    stop()
    const owner = generation
    const state = await send(name, params)
    if (owner !== generation) return
    if (!state.playing) throw new Error('Rust could not start playback.')
    active = true
    observe(owner)
  }
  return {
    start(entries: LocalEntry[], volume: number) {
      windowKey = JSON.stringify(entries)
      return begin('run', { entries, volume })
    },
    follow(entries: LocalEntry[]) {
      const key = JSON.stringify(entries)
      if (!entries.length || key === windowKey) return
      windowKey = key
      const owner = generation
      void send('follow', { entries }).catch((error) => {
        interrupt(owner, error)
      })
    },
    volume(value: number) {
      const owner = generation
      void send('volume', { value }).catch((error) => {
        interrupt(owner, error)
      })
    },
    async seek(entryId: string, value: number) {
      // A buffered pre-seek sample must never move the playhead back.
      const owner = generation
      const mine = ++seeking
      if (stream) {
        resubscribe = true
        closeStream()
      }
      try {
        await send('seek', { entryId, value })
      } finally {
        if (owner === generation && resubscribe && mine === seeking) {
          resubscribe = false
          observe(owner)
        }
      }
    },
    async pause() {
      stop()
      await send('pause')
    },
    resume: () => begin('resume'),
    stop,
  }
}
