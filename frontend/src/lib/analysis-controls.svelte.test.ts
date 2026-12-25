import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { render, cleanup } from 'vitest-browser-svelte'
import { tick } from 'svelte'
import { desktop } from './desktop.svelte'
import AnalysisSettings from './analysis-settings.svelte'
import { tidy } from './tidy.svelte'
import JobsStatus from './jobs-status.svelte'
import {
  jobs,
  loadCoverage,
  setAnalysisHidden,
  type AnalysisCoverage,
  type JobsBridge,
  type JobsStatus as Status,
} from './jobs.svelte'

const RUNNING: Status = {
  mode: 'idle',
  classes: { analyse: { queued: 6, running: 1, done: 3, failed: 0 } },
  paused: [],
}
const PAUSED: Status = { ...RUNNING, paused: ['analyse'] }
const COVERAGE: AnalysisCoverage = {
  tracks: 40,
  analysed: 30,
  unreadable: 1,
  unavailable: 2,
  waiting: 7,
  refused: 5,
  ready: true,
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
const button = (name: string) =>
  [...document.querySelectorAll('button')].find(
    (item) => (item.getAttribute('aria-label') ?? item.textContent?.trim()) === name,
  )
const text = () => document.body.textContent ?? ''

let bridge: { [K in keyof JobsBridge]: ReturnType<typeof vi.fn> }
beforeEach(() => {
  setAnalysisHidden(false)
  Object.assign(jobs, { status: RUNNING, coverage: undefined, busy: false, error: '', pauseError: '' })
  bridge = {
    reportPlayback: vi.fn(),
    status: vi.fn(async () => jobs.status),
    onChange: vi.fn(() => () => {}),
    analysisCoverage: vi.fn(async () => COVERAGE),
    pauseAnalysis: vi.fn(async (paused: boolean) => (paused ? PAUSED : RUNNING)),
    restartAnalysis: vi.fn(async () => ({ ...COVERAGE, analysed: 0, waiting: 37 })),
  }
  window.musicJobs = bridge as unknown as JobsBridge
})
afterEach(() => {
  cleanup()
  delete window.musicJobs
  setAnalysisHidden(false)
})

test('the notification shows analysis progress, pauses and resumes, and hides until Settings shows it again', async () => {
  render(JobsStatus)
  await tick()
  const trigger = document.querySelector<HTMLButtonElement>('.notification .head')!
  expect(trigger.textContent).toContain('Analyzing songs • 30%')
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  trigger.click()
  await tick()
  expect(document.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('30')
  button('Pause analysis')!.click()
  await vi.waitFor(() => expect(trigger.textContent).toContain('Analysis paused'))
  expect(bridge.pauseAnalysis).toHaveBeenCalledWith(true)
  button('Resume analysis')!.click()
  await vi.waitFor(() => expect(bridge.pauseAnalysis).toHaveBeenLastCalledWith(false))
  await vi.waitFor(() => expect(button('Pause analysis')).toBeDefined())

  button('Hide analysis progress')!.click()
  await tick()
  expect(button('Pause analysis')).toBeUndefined()
  expect(document.querySelector('[role="status"]')?.textContent).toContain(
    'Analysis progress hidden. To show it again, open Settings and choose Library.',
  )
  expect(jobs.analysisHidden).toBe(true)
  cleanup()
  render(AnalysisSettings)
  await vi.waitFor(() => expect(text()).toContain('30 of 40 tracks analyzed'))
  const toggle = document.querySelector<HTMLInputElement>('input[type="checkbox"]')!
  expect(toggle.checked).toBe(false)
  toggle.click()
  await tick()
  expect(jobs.analysisHidden).toBe(false)
})

test('the analysis settings mention Spotify only when this profile has it', async () => {
  render(AnalysisSettings)
  await vi.waitFor(() => expect(text()).toContain('30 of 40 tracks analyzed'))
  expect(text()).not.toMatch(/spotify/i)
  cleanup()
  window.musicProviders = { spotify: {} as import('./providers.svelte').ProviderBridge }
  try {
    render(AnalysisSettings)
    await vi.waitFor(() => expect(text()).toContain('Spotify tracks are never analyzed.'))
  } finally {
    delete window.musicProviders
  }
})

test('a failed pause is announced in the notification and keeps focus for retry', async () => {
  const response = deferred<void>()
  const message = 'Fixture pause write failure'
  bridge.pauseAnalysis.mockImplementationOnce(async () => {
    await response.promise
    throw new Error(message)
  })
  render(JobsStatus)
  await tick()
  document.querySelector<HTMLButtonElement>('.notification .head')!.click()
  await tick()
  const pause = button('Pause analysis')!
  pause.focus()
  pause.click()
  await tick()
  expect(document.activeElement).toBe(pause)
  expect(pause.getAttribute('aria-disabled')).toBe('true')
  pause.click()
  expect(bridge.pauseAnalysis).toHaveBeenCalledTimes(1)
  response.resolve()
  await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toBe(message))
  expect(document.activeElement).toBe(pause)
  pause.click()
  await vi.waitFor(() => expect(button('Resume analysis')).toBe(pause))
  expect(text()).not.toContain(message)
})

test('Settings shows how much of the collection is analyzed and why the rest is not', async () => {
  render(AnalysisSettings)
  await vi.waitFor(() => expect(text()).toContain('30 of 40 tracks analyzed (75%)'))
  const meter = document.querySelector('[role="progressbar"]')!
  expect([meter.getAttribute('aria-valuenow'), meter.getAttribute('aria-valuemax')]).toEqual(['30', '40'])
  for (const line of [
    '7 tracks still to analyze',
    '1 track could not be read',
    '2 tracks not found right now',
    '5 tracks from sources that do not allow analysis',
  ])
    expect(text()).toContain(line)
  expect(text()).toContain('Analyzing.')
  // The summary is always there, the reasons open on request and close again.
  const explain = document.querySelector<HTMLButtonElement>('.setting-explain')!,
    reasons = document.getElementById(explain.getAttribute('aria-controls')!)!
  expect([reasons.hidden, explain.getAttribute('aria-expanded')]).toEqual([true, 'false'])
  explain.click()
  await tick()
  expect([
    reasons.hidden,
    explain.getAttribute('aria-expanded'),
    reasons.textContent?.includes('7 tracks still to analyze'),
  ]).toEqual([false, 'true', true])
  explain.click()
  await tick()
  expect(reasons.hidden).toBe(true)
  button('Pause analysis')!.click()
  await vi.waitFor(() => expect(text()).toContain('Paused. Kept keeps its place'))
  expect(button('Resume analysis')).toBeDefined()
})

test('Start over focuses Cancel first and restores the opener after cancellation or completion', async () => {
  render(AnalysisSettings)
  await vi.waitFor(() => expect(button('Start over…')).toBeDefined())
  button('Start over…')!.click()
  await tick()
  expect(document.activeElement).toBe(button('Cancel'))
  expect(text()).toContain('Forget everything Kept has heard')
  expect(bridge.restartAnalysis).not.toHaveBeenCalled()
  button('Cancel')!.click()
  await vi.waitFor(() => expect(document.activeElement?.id).toBe('analysis-start-over'))
  expect(text()).not.toContain('Forget everything')

  const restarted = deferred<AnalysisCoverage>()
  bridge.restartAnalysis.mockImplementation(() => restarted.promise)
  button('Start over…')!.click()
  await tick()
  const confirm = button('Start over')!
  confirm.focus()
  jobs.status = { ...RUNNING, analysisWait: 'titles' }
  await tick()
  expect(confirm.getAttribute('aria-disabled')).toBe('true')
  confirm.click()
  expect(bridge.restartAnalysis).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(confirm)
  jobs.status = RUNNING
  await tick()
  confirm.click()
  await vi.waitFor(() => expect(bridge.restartAnalysis).toHaveBeenCalledTimes(1))
  expect(jobs.busy).toBe(true)
  expect(document.activeElement).toBe(confirm)
  restarted.resolve({ ...COVERAGE, analysed: 0, waiting: 37 })
  await vi.waitFor(() => expect(text()).toContain('0 of 40 tracks analyzed'))
  await vi.waitFor(() => expect(document.activeElement).toBe(button('Start over…')))
  expect(button('Start over…')?.disabled).toBe(false)
})

test('a coverage read started before Start over cannot replace the restart result', async () => {
  render(AnalysisSettings)
  await vi.waitFor(() => expect(text()).toContain('30 of 40 tracks analyzed'))
  const stale = deferred<AnalysisCoverage>()
  bridge.analysisCoverage.mockImplementationOnce(() => stale.promise)
  const refreshing = loadCoverage()
  button('Start over…')!.click()
  await tick()
  button('Start over')!.click()
  await vi.waitFor(() => expect(text()).toContain('0 of 40 tracks analyzed'))
  stale.resolve(COVERAGE)
  await refreshing
  await tick()
  expect(text()).toContain('0 of 40 tracks analyzed')
})

test('a copy without the decoder or model says so instead of offering controls', async () => {
  bridge.analysisCoverage.mockResolvedValue({ ...COVERAGE, ready: false, missing: 'no sound model' })
  render(AnalysisSettings)
  await vi.waitFor(() => expect(text()).toContain('Unavailable in this copy of Kept: no sound model.'))
  expect(button('Pause analysis')).toBeUndefined()
  // There is no progress to show, so the choice waits. It is kept as it was.
  const toggle = document.querySelector<HTMLInputElement>('input[type="checkbox"]')!
  expect([toggle.disabled, toggle.checked]).toEqual([true, !jobs.analysisHidden])
})

test('concurrent jobs retain expansion and dismissal across snapshots and skip historical results', async () => {
  const complete = { queued: 0, running: 0, done: 10, failed: 0 }
  const publish = (hash = RUNNING.classes.analyse, analyse = RUNNING.classes.analyse) => {
    jobs.status = { ...RUNNING, classes: { hash, analyse, reconstruct: complete } }
    return tick()
  }
  await publish()
  render(JobsStatus)
  await tick()
  const headings = () => document.querySelectorAll<HTMLButtonElement>('.notification .head')
  expect(headings()).toHaveLength(1)
  expect(document.querySelectorAll('.notification .task')).toHaveLength(2)
  const [analysis] = headings()
  analysis.click()
  await tick()
  button('Hide for this run')!.click()
  await publish({ queued: 2, running: 1, done: 7, failed: 0 })
  expect(headings()).toHaveLength(1)
  await publish(complete, { ...complete, done: 9, failed: 1 })
  expect(headings()[0]).toBe(analysis)
  expect(analysis.getAttribute('aria-expanded')).toBe('true')
  expect(analysis.textContent).toContain('finished with errors')
  button('Dismiss')!.click()
  await publish(complete, complete)
  expect(headings()).toHaveLength(0)
  await publish()
  expect(headings()).toHaveLength(1)
  expect(document.querySelectorAll('.notification .task')).toHaveLength(2)
})

test('cleanup owns its subtask notices while independent analysis stays visible', async () => {
  const initial = tidy.status
  try {
    tidy.status = { state: 'running', checked: 0, edited: 0, total: 10 }
    const progress = RUNNING.classes.analyse
    jobs.status = { ...RUNNING, classes: { analyse: progress, suggest: progress, reconstruct: progress } }
    render(JobsStatus)
    await tick()
    expect(document.querySelectorAll('.notification')).toHaveLength(1)
    expect(text()).toContain('Analyzing songs')
    const done = { queued: 0, running: 0, done: 10, failed: 0 }
    jobs.status = { ...RUNNING, classes: { analyse: progress, suggest: done, reconstruct: done } }
    await tick()
    tidy.status = initial
    await tick()
    expect(document.querySelectorAll('.notification')).toHaveLength(1)
    jobs.status = { ...RUNNING, classes: { analyse: progress, suggest: progress } }
    await tick()
    expect(text()).toContain('Looking up song details')
  } finally {
    tidy.status = initial
  }
})

test('a finished cleanup card does not hide a new background lookup', async () => {
  const initial = tidy.status
  try {
    tidy.status = { state: 'finished', checked: 1, total: 1, edited: 0 }
    render(JobsStatus)
    await tick()
    jobs.status = { ...RUNNING, classes: { suggest: RUNNING.classes.analyse } }
    await tick()
    expect(text()).toContain('Looking up song details')
  } finally {
    tidy.status = initial
  }
})

test('lookups that outlive cleanup return with their own recovery advice', async () => {
  const initial = tidy.status
  try {
    const progress = RUNNING.classes.analyse
    jobs.status = { ...RUNNING, classes: { suggest: progress, hash: progress } }
    render(JobsStatus)
    await tick()
    expect(text()).toContain('Looking up song details')
    tidy.status = { state: 'running', total: 1, checked: 0, edited: 0 }
    await tick()
    expect(text()).not.toContain('Looking up song details')
    tidy.status = { ...tidy.status, state: 'stopped' }
    await tick()
    expect(text()).toContain('Looking up song details')
    const failed = { done: 0, queued: 0, running: 0, failed: 1 }
    jobs.status = { ...RUNNING, classes: { suggest: failed, hash: failed } }
    await tick()
    expect(document.querySelectorAll('.notification')).toHaveLength(1)
    const [lookup, files] = document.querySelectorAll('.notification .task')
    expect(lookup.textContent).toContain('Check your connection')
    expect(lookup.textContent).not.toContain('music folder')
    expect(files.textContent).toContain('music folder')
  } finally {
    tidy.status = initial
  }
})

test('cleanup finishing before the last job snapshot does not duplicate its result', async () => {
  const initial = tidy.status
  try {
    tidy.status = { state: 'running', total: 1, checked: 0, edited: 0 }
    jobs.status = { ...RUNNING, classes: { suggest: RUNNING.classes.analyse } }
    render(JobsStatus)
    await tick()
    tidy.status = { ...tidy.status, state: 'finished', checked: 1 }
    await tick()
    expect(document.querySelector('.notification')).toBeFalsy()
    jobs.status = { ...RUNNING, classes: { suggest: { queued: 0, running: 0, done: 1, failed: 0 } } }
    await tick()
    expect(document.querySelector('.notification')).toBeFalsy()
    jobs.status = { ...RUNNING, classes: { suggest: RUNNING.classes.analyse } }
    await tick()
    expect(text()).toContain('Looking up song details')
  } finally {
    tidy.status = initial
  }
})

test('import exceptions stay visible through background progress and a failed acknowledgment', async () => {
  const previous = desktop.status
  desktop.status = {
    phase: 'ready',
    engine: 'rust',
    error: '',
    onboarding: false,
    url: '',
    username: '',
    password: '',
    frame: true,
    build: { version: 'test', channel: 'preview', commit: '', branch: '', builtAt: '', runUrl: '' },
    profile: { name: 'example', label: 'Example', directory: '', existing: false, portable: true },
    musicFolder: '',
    musicFolders: [],
    defaultMusicFolder: '',
    defaultMusicFolderAvailable: false,
    source: '',
    canCopy: true,
  }

  desktop.status.importSummary = { id: 'import', songs: 2, albums: 1, skipped: 2, unavailable: 1, offline: 1 }
  const acknowledgeImport = vi
    .fn()
    .mockRejectedValueOnce(new Error('save failed'))
    .mockImplementation(async () => {
      if (desktop.status) desktop.status.importSummary = undefined
    })
  vi.stubGlobal('desktop', { acknowledgeImport })
  try {
    render(JobsStatus)
    await tick()
    expect(text()).toContain('Import needs attention')
    expect(text()).toContain('2 songs ready · 1 album')
    expect(text()).toContain('2 files or covers skipped')
    expect(text()).toContain('1 folder offline')
    jobs.status = { ...RUNNING, classes: { analyse: { queued: 1, running: 1, done: 2, failed: 0 } } }
    await tick()
    expect(text()).not.toContain('Analyzing songs')
    button('Got it')!.click()
    await vi.waitFor(() => expect(text()).toContain('Try again'))
    expect(text()).not.toContain('Analyzing songs')
    button('Got it')!.click()
    await vi.waitFor(() => expect(text()).toContain('Analyzing songs • 50%'))
    expect(acknowledgeImport).toHaveBeenCalledWith('import')
    expect(bridge.pauseAnalysis).not.toHaveBeenCalled()
  } finally {
    desktop.status = previous
    vi.unstubAllGlobals()
  }
})

test('analysis explains the current hold and allows restart after the title check', async () => {
  jobs.status = { ...RUNNING, analysisWait: 'titles' }
  render(AnalysisSettings)
  await vi.waitFor(() => expect(text()).toContain('Waiting for the title check'))
  expect(button('Start over…')?.disabled).toBe(true)
  jobs.status = { ...RUNNING, analysisWait: 'metadata' }
  await tick()
  expect(text()).toContain('Waiting for song and album details')
  expect(button('Start over…')?.disabled).toBe(false)
})

test('hardware limits explain why analysis stopped and retain the saved count', async () => {
  bridge.analysisCoverage.mockResolvedValue({
    ...COVERAGE,
    ready: false,
    missing: 'Sound analysis is disabled on Raspberry Pi',
    savedTracks: COVERAGE.analysed,
  })
  render(AnalysisSettings)
  await vi.waitFor(() => expect(text()).toContain('Raspberry Pi. Saved analysis for 30 tracks.'))
  expect(button('Start over…')).toBeUndefined()
})
