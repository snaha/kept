import { readPreference, writePreference } from './preferences'

/** How far the desktop's background work has got: `hash` reads every file once to give it a lasting identity, `analyse` works out how each track sounds. */
export type JobClassProgress = { queued: number; running: number; done: number; failed: number }
export type JobsStatus = {
  mode: 'idle' | 'playing' | 'hold'
  classes: Record<string, JobClassProgress>
  paused?: string[]
  analysisWait?: 'indexing' | 'titles' | 'metadata'
}
/** How much of the collection the sound analysis has heard. analysed + unreadable + unavailable + waiting = tracks. */
export type AnalysisCoverage = {
  tracks: number
  analysed: number
  unreadable: number
  unavailable: number
  waiting: number
  refused: number
  ready: boolean
  missing?: string
  savedTracks?: number
}
export type JobsBridge = {
  reportPlayback(report: import('./playback-activity').PlaybackReport): void
  status(): Promise<JobsStatus>
  onChange(callback: (status: JobsStatus) => void): () => void
  analysisCoverage(): Promise<AnalysisCoverage | undefined>
  pauseAnalysis(paused: boolean): Promise<JobsStatus>
  restartAnalysis(): Promise<AnalysisCoverage | undefined>
}

export const ANALYSE = 'analyse'
const LABELS: Record<string, { running: string; subject: string; unit: string; recovery: string }> = {
  suggest: {
    running: 'Looking up song details',
    subject: 'Song lookup',
    unit: 'lookups',
    recovery: 'Check your connection, then reopen the song or run Tidy up library.',
  },
  hash: {
    running: 'Reading files',
    subject: 'File reading',
    unit: 'files',
    recovery: 'Check access to your music folder and refresh your library.',
  },
  reconstruct: {
    running: 'Repairing albums',
    subject: 'Album repair',
    unit: 'albums',
    recovery: 'Check your connection and access to your music folder, then run Tidy up library.',
  },
  [ANALYSE]: {
    running: 'Analyzing songs',
    subject: 'Song analysis',
    unit: 'songs',
    recovery: 'Check that the files are available, then restart analysis in Settings → Library.',
  },
}
const HIDDEN_PREFERENCE = 'analysis.progress'
const HIDDEN = 'hidden'
export const jobs = $state<{
  status: JobsStatus | undefined
  analysisHidden: boolean
  coverage: AnalysisCoverage | undefined
  busy: boolean
  error: string
  pauseError: string
}>({
  status: undefined,
  analysisHidden: readPreference(HIDDEN_PREFERENCE) === HIDDEN,
  coverage: undefined,
  busy: false,
  error: '',
  pauseError: '',
})
const bridge = () => window.musicJobs

export const analysisPaused = (status = jobs.status) => !!status?.paused?.includes(ANALYSE)
/** The desktop reports cumulative counts, including jobs completed before this window opened. */
export function jobProgress(status: JobsStatus | undefined, hideAnalysis = false) {
  return Object.entries(status?.classes ?? {})
    .filter(([name]) => !(hideAnalysis && name === ANALYSE))
    .map(([name, progress]) => {
      const done = progress.done + progress.failed
      const total = done + progress.running + progress.queued
      const active = total > done
      const paused = active && !!status?.paused?.includes(name)
      const { running, subject, unit, recovery } = LABELS[name] ?? {
        running: name,
        subject: name,
        unit: 'items',
        recovery: 'Try again later.',
      }
      let title = running
      if (paused) title = name === ANALYSE ? 'Analysis paused' : subject + ' paused'
      else if (active && name === ANALYSE && status?.analysisWait) title = 'Analysis waiting'
      else if (!active) title = subject + (progress.failed ? ' finished with errors' : ' finished')
      return { name, done, total, active, paused, title, unit, recovery, failed: progress.failed }
    })
}

/** Follows the desktop's job progress. Returns a function that stops following. */
export function followJobs() {
  const jobsBridge = bridge()
  if (!jobsBridge) return () => {}
  let stopped = false
  void jobsBridge.status().then(
    (status) => {
      if (!stopped && !jobs.status) jobs.status = status
    },
    () => {},
  )
  const unwatch = jobsBridge.onChange((status) => {
    jobs.status = status
  })
  return () => {
    stopped = true
    unwatch()
  }
}

export function setAnalysisHidden(hidden: boolean) {
  jobs.analysisHidden = hidden
  writePreference(HIDDEN_PREFERENCE, hidden ? HIDDEN : 'shown')
}

// One control at a time: a click while another is on its way is ignored, and its failure is shown.
async function control<T>(
  task: (jobsBridge: NonNullable<ReturnType<typeof bridge>>) => Promise<T>,
  publish: (value: T) => void,
  onError?: (message: string) => void,
) {
  const jobsBridge = bridge()
  if (!jobsBridge || jobs.busy) return
  jobs.busy = true
  jobs.error = ''
  try {
    publish(await task(jobsBridge))
  } catch (error) {
    jobs.error = error instanceof Error ? error.message : String(error)
    onError?.(jobs.error)
  } finally {
    jobs.busy = false
  }
}
export const pauseAnalysis = (paused: boolean) =>
  control(
    (jobsBridge) => {
      jobs.pauseError = ''
      return jobsBridge.pauseAnalysis(paused)
    },
    (status) => {
      jobs.status = status
    },
    (message) => {
      jobs.pauseError = message
    },
  )

// Reads and resets share ownership of coverage. A reset invalidates older reads and any reads made during it.
let coverageRequest = 0
export const restartAnalysis = () =>
  control(
    async (jobsBridge) => {
      coverageRequest++
      try {
        return await jobsBridge.restartAnalysis()
      } finally {
        coverageRequest++
      }
    },
    (coverage) => {
      jobs.coverage = coverage
    },
  )

export async function loadCoverage() {
  const jobsBridge = bridge()
  if (!jobsBridge) return
  const mine = ++coverageRequest
  try {
    const coverage = await jobsBridge.analysisCoverage()
    if (mine === coverageRequest) jobs.coverage = coverage
  } catch (error) {
    if (mine === coverageRequest) jobs.error = error instanceof Error ? error.message : String(error)
  }
}
