import { describe, expect, it } from 'vitest'
import { jobProgress } from './jobs.svelte'
import { watchPlaybackActivity, type PlaybackReport } from './playback-activity'

const element = () => {
  const audio = new Audio()
  const set = (paused: boolean, readyState: number = HTMLMediaElement.HAVE_ENOUGH_DATA) => {
    Object.defineProperty(audio, 'paused', { value: paused, configurable: true })
    Object.defineProperty(audio, 'readyState', { value: readyState, configurable: true })
  }
  return { audio, set, fire: (name: string) => audio.dispatchEvent(new Event(name)) }
}

describe('playback activity reports', () => {
  it('reports state changes once, stalls every time and a track start when a source loads', () => {
    const { audio, set, fire } = element(),
      reports: PlaybackReport[] = [],
      controller = new AbortController()
    watchPlaybackActivity(audio, (report) => reports.push(report), controller.signal)
    fire('loadstart')
    set(false)
    fire('play')
    fire('playing')
    fire('timeupdate')
    set(false, HTMLMediaElement.HAVE_CURRENT_DATA)
    fire('waiting')
    fire('stalled')
    set(false)
    fire('playing')
    set(true)
    fire('pause')
    fire('pause')
    expect(reports).toEqual([
      { kind: 'track-start' },
      { kind: 'state', playing: true, waiting: false },
      { kind: 'stall' },
      { kind: 'state', playing: true, waiting: true },
      { kind: 'stall' },
      { kind: 'state', playing: true, waiting: false },
      { kind: 'state', playing: false, waiting: false },
    ])
  })

  it('ignores a waiting event while paused, and says playback ended when it stops being watched', () => {
    const { audio, set, fire } = element(),
      reports: PlaybackReport[] = [],
      controller = new AbortController()
    watchPlaybackActivity(audio, (report) => reports.push(report), controller.signal)
    fire('waiting')
    expect(reports).toEqual([])
    set(false)
    fire('play')
    controller.abort()
    expect(reports.at(-1)).toEqual({ kind: 'state', playing: false, waiting: false })
    fire('pause')
    expect(reports).toHaveLength(2)
  })
})

describe('job progress', () => {
  it('counts settled work, distinguishes job types and filters only hidden analysis', () => {
    expect(jobProgress(undefined)).toEqual([])
    const status = {
      mode: 'playing' as const,
      classes: {
        hash: { queued: 3, running: 2, done: 5, failed: 0 },
        reconstruct: { queued: 1, running: 1, done: 2, failed: 0 },
        analyse: { queued: 1, running: 0, done: 0, failed: 1 },
      },
    }
    expect(jobProgress(status)).toMatchObject([
      { title: 'Reading files', done: 5, total: 10 },
      { title: 'Repairing albums', done: 2, total: 4 },
      { title: 'Analyzing songs', done: 1, total: 2, failed: 1 },
    ])
    expect(jobProgress({ ...status, paused: ['analyse'] })[2].title).toBe('Analysis paused')
    expect(jobProgress(status, true).map((job) => job.name)).toEqual(['hash', 'reconstruct'])
    expect(
      jobProgress({ mode: 'idle', classes: { hash: { queued: 0, running: 0, done: 10, failed: 0 } } })[0].active,
    ).toBe(false)
  })
})
