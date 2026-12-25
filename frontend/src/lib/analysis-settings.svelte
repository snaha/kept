<script lang="ts">
  import { tick, untrack } from 'svelte'
  import { desktop } from './desktop.svelte'
  import ImportSummary from './import-summary.svelte'
  import Button from './ui/button.svelte'
  import SettingGroup from './setting-group.svelte'
  import SettingRow from './setting-row.svelte'
  import { analysisPaused, jobs, loadCoverage, pauseAnalysis, restartAnalysis, setAnalysisHidden } from './jobs.svelte'
  import { installedProviders } from './providers.svelte'

  // Sound analysis at a glance: how much of the collection has been heard, and the controls for it.
  const COVERAGE_REFRESH_MS = 2000
  const PERCENT = 100
  let confirming = $state(false)
  let settings = $state<HTMLElement>()
  const coverage = $derived(jobs.coverage)
  const paused = $derived(analysisPaused(jobs.status))
  const percent = $derived(coverage?.tracks ? Math.floor((coverage.analysed / coverage.tracks) * PERCENT) : 0)
  const waiting = $derived(jobs.status?.analysisWait)
  const restartBlocked = $derived(jobs.busy || waiting === 'indexing' || waiting === 'titles')
  const reasons = {
    indexing: 'Waiting for indexing to finish.',
    titles: 'Waiting for the title check to finish.',
    metadata: 'Waiting for song and album details.',
  }
  const summary = $derived(
    !coverage
      ? ''
      : paused
        ? 'Paused. Kept keeps its place and continues when you resume.'
        : !coverage.waiting
          ? 'Up to date. New and changed tracks are analyzed after each scan.'
          : waiting
            ? reasons[waiting]
            : jobs.status?.mode === 'playing'
              ? 'Analyzing slowly while music plays.'
              : jobs.status?.mode === 'hold'
                ? 'Waiting for playback to settle.'
                : 'Analyzing.',
  )
  const count = (value: number, noun: string) => `${value.toLocaleString()} ${noun}${value === 1 ? '' : 's'}`
  // Why the rest is not analyzed.
  const left = $derived(
    !coverage
      ? []
      : [
          coverage.waiting && `${count(coverage.waiting, 'track')} still to analyze`,
          coverage.unreadable && `${count(coverage.unreadable, 'track')} could not be read`,
          coverage.unavailable &&
            `${count(coverage.unavailable, 'track')} not found right now, for example on a disconnected drive`,
          coverage.refused && `${count(coverage.refused, 'track')} from sources that do not allow analysis`,
        ].filter(Boolean),
  )
  const unavailable = $derived(!!coverage && !coverage.ready)
  const details = $derived(
    [
      !unavailable && left.length && `${left.join(' · ')}.`,
      'Kept listens to three short excerpts of each track to learn how it sounds. That powers Dig, similar albums and the energy and mood estimates. It slows down while music plays.',
      ...installedProviders().map((provider) => `${provider.state.info.name} tracks are never analyzed.`),
    ]
      .filter(Boolean)
      .join(' '),
  )

  // The counts follow the work: refreshed on open and at most every two seconds while tracks finish.
  $effect(() => {
    untrack(() => void loadCoverage())
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  $effect(() => {
    jobs.status
    if (timer === undefined)
      timer = setTimeout(() => {
        timer = undefined
        void loadCoverage()
      }, COVERAGE_REFRESH_MS)
  })
  $effect(() => () => clearTimeout(timer))
  async function openQuestion() {
    confirming = true
    await tick()
    settings?.querySelector<HTMLButtonElement>('#analysis-cancel-restart')?.focus({ preventScroll: true })
  }
  async function closeQuestion() {
    if (jobs.busy) return
    confirming = false
    await tick()
    settings?.querySelector<HTMLButtonElement>('#analysis-start-over')?.focus({ preventScroll: true })
  }
  async function startOver() {
    if (restartBlocked) return
    await restartAnalysis()
    await closeQuestion()
  }
</script>

<div bind:this={settings}>
  <SettingGroup title="Sound analysis">
    {#if desktop.status?.importSummary}
      {#key desktop.status.importSummary.id}
        <ImportSummary inline result={desktop.status.importSummary} />
      {/key}
    {:else if !coverage}
      <SettingRow label="Status" state="Counting your collection…" {details} />
    {:else if coverage.savedTracks !== undefined}
      <SettingRow
        label="Status"
        state="{coverage.missing}. Saved analysis for {count(coverage.savedTracks, 'track')}."
        {details}
      />
    {:else if unavailable}
      <SettingRow label="Status" state="Unavailable in this copy of Kept: {coverage.missing}." {details} />
    {:else}
      <SettingRow
        label="{coverage.analysed.toLocaleString()} of {count(coverage.tracks, 'track')} analyzed ({percent}%)"
        state={summary}
        help="Runs on this computer only and never changes your files."
        {details}
      >
        {#snippet control()}
          {#if !confirming}<Button
              id="analysis-start-over"
              variant="ghost"
              size="sm"
              disabled={restartBlocked}
              onclick={openQuestion}
            >
              Start over…
            </Button>{/if}
          <Button variant="outline" size="sm" aria-disabled={jobs.busy} onclick={() => pauseAnalysis(!paused)}>
            {paused ? 'Resume analysis' : 'Pause analysis'}
          </Button>
        {/snippet}
        <div
          class="meter"
          role="progressbar"
          aria-label="Tracks analyzed"
          aria-valuemin={0}
          aria-valuemax={coverage.tracks}
          aria-valuenow={coverage.analysed}
          aria-valuetext="{percent}%"
        >
          <span style:width="{percent}%"></span>
        </div>
        {#if confirming}
          <div class="confirm" role="group" aria-labelledby="start-over-question">
            <p id="start-over-question">
              Forget everything Kept has heard and analyze the whole collection again? Dig and similar albums fill in
              again as tracks are analyzed.
            </p>
            <div class="setting-actions">
              <Button variant="outline" size="sm" aria-disabled={restartBlocked} onclick={startOver}>Start over</Button>
              <Button
                id="analysis-cancel-restart"
                variant="outline"
                size="sm"
                aria-disabled={jobs.busy}
                onclick={closeQuestion}
              >
                Cancel
              </Button>
            </div>
          </div>
        {/if}
      </SettingRow>
    {/if}
    <!-- Without analysis there is no progress to show. The choice is kept for when there is. -->
    <SettingRow
      label="Show analysis progress in the library"
      checked={!jobs.analysisHidden}
      disabled={unavailable}
      onchange={(checked) => setAnalysisHidden(!checked)}
    />
    {#if jobs.error}<p class="setting-error" role="alert">{jobs.error}</p>{/if}
  </SettingGroup>
</div>

<style>
  .meter {
    height: 4px;
    margin: 8px 0 0;
    border-radius: 2px;
    background: var(--ui-muted);
    overflow: hidden;
  }
  .meter span {
    display: block;
    height: 100%;
    background: var(--ui-accent);
    transition: width 0.4s ease;
  }
  @media (prefers-reduced-motion: reduce) {
    .meter span {
      transition: none;
    }
  }
  .confirm {
    display: flex;
    flex-direction: column;
    gap: 12px;
    margin-top: 12px;
    padding: 12px;
    border: 1px solid var(--ui-border);
    border-radius: var(--ui-radius);
  }
  .confirm p {
    margin: 0;
  }
</style>
