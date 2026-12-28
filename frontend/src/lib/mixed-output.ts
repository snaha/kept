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
const REQUEST_MS = 5000

export function mixedOutput(url: string, publish: (state: NativePosition) => void, failed: (error: unknown) => void) {
  let tail = Promise.resolve()
  let timer: ReturnType<typeof setTimeout> | undefined
  let generation = 0
  let windowKey = ''
  let active = false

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
  function stop() {
    generation++
    active = false
    clearTimeout(timer)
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
  async function begin(name: string, params: object = {}) {
    stop()
    const owner = generation
    const state = await send(name, params)
    if (owner !== generation) return
    if (!state.playing) throw new Error('Rust could not start playback.')
    active = true
    poll(owner)
  }
  return {
    start(entries: LocalEntry[], volume: number, offset = 0) {
      windowKey = JSON.stringify(entries)
      return begin('run', { entries, volume, ...(offset ? { offset } : {}) })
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
      await send('seek', { entryId, value })
    },
    async pause() {
      stop()
      await send('pause')
    },
    resume: () => begin('resume'),
    stop,
  }
}
