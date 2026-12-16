<script lang="ts">
  import { tick, untrack } from 'svelte'
  import Button from './ui/button.svelte'
  import SettingGroup from './setting-group.svelte'
  import SettingRow from './setting-row.svelte'
  import { analysisPaused, jobs, loadCoverage, pauseAnalysis, restartAnalysis, setAnalysisHidden } from './jobs.svelte'
  import { spotifyBridge } from './spotify.svelte'

  // Sound analysis at a glance: how much of the collection has been heard, and the controls for it.
  const COVERAGE_REFRESH_MS = 2000
  const PERCENT = 100
  let confirming = $state(false)
  let settings = $state<HTMLElement>()
  const coverage = $derived(jobs.coverage)
  const paused = $derived(analysisPaused(jobs.status))
  const percent = $derived(coverage?.tracks ? Math.floor((coverage.analysed / coverage.tracks) * PERCENT) : 0)
  const summary = $derived(!coverage ? '' : paused ? 'Paused. Kept keeps its place and continues when you resume.'
    : !coverage.waiting ? 'Up to date. New and changed tracks are analyzed after each scan.'
    : jobs.status?.mode === 'playing' ? 'Analyzing slowly while music plays.'
    : jobs.status?.mode === 'hold' ? 'Waiting for playback to settle.'
    : 'Analyzing.')
  const count = (value: number, noun: string) => `${value.toLocaleString()} ${noun}${value === 1 ? '' : 's'}`
  // Why the rest is not analyzed.
  const left = $derived(!coverage ? [] : [
    coverage.waiting && `${count(coverage.waiting, 'track')} still to analyze`,
    coverage.unreadable && `${count(coverage.unreadable, 'track')} could not be read`,
    coverage.unavailable && `${count(coverage.unavailable, 'track')} not found right now, for example on a disconnected drive`,
    coverage.refused && `${count(coverage.refused, 'track')} from sources that do not allow analysis`,
  ].filter(Boolean))

  // The counts follow the work: refreshed on open and at most every two seconds while tracks finish.
  $effect(() => { untrack(() => void loadCoverage()) })
  let timer: ReturnType<typeof setTimeout> | undefined
  $effect(() => {
    jobs.status
    if (timer === undefined) timer = setTimeout(() => { timer = undefined; void loadCoverage() }, COVERAGE_REFRESH_MS)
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
    if (jobs.busy) return
    await restartAnalysis()
    await closeQuestion()
  }
</script>

<div bind:this={settings}>
  <SettingGroup title="Sound analysis">
    {#if !coverage}
      <SettingRow label="Progress" state="Counting your collection…" />
    {:else if !coverage.ready}
      <SettingRow label="Progress" state="Sound analysis is unavailable in this copy of Kept: {coverage.missing}." />
    {:else}
      <div class="setting">
        <div class="setting-line">
          <span class="setting-label">{coverage.analysed.toLocaleString()} of {count(coverage.tracks, 'track')} analyzed ({percent}%)</span>
          <p class="setting-help" role="status">{summary}</p>
          <div class="setting-control">
            {#if !confirming}<Button id="analysis-start-over" variant="ghost" size="sm" disabled={jobs.busy} onclick={openQuestion}>Start over…</Button>{/if}
            <Button variant="outline" size="sm" aria-disabled={jobs.busy} onclick={() => pauseAnalysis(!paused)}>{paused ? 'Resume analysis' : 'Pause analysis'}</Button>
          </div>
        </div>
        <div class="meter" role="progressbar" aria-label="Tracks analyzed" aria-valuemin={0} aria-valuemax={coverage.tracks} aria-valuenow={coverage.analysed} aria-valuetext="{percent}%"><span style:width="{percent}%"></span></div>
        {#if left.length}<p class="setting-help">{left.join(' · ')}</p>{/if}
        {#if confirming}
          <div class="confirm" role="group" aria-labelledby="start-over-question">
            <p id="start-over-question">Forget everything Kept has heard and analyze the whole collection again? Dig and similar albums fill in again as tracks are analyzed.</p>
            <div class="setting-actions">
              <Button variant="outline" size="sm" aria-disabled={jobs.busy} onclick={startOver}>Start over</Button>
              <Button id="analysis-cancel-restart" variant="outline" size="sm" aria-disabled={jobs.busy} onclick={closeQuestion}>Cancel</Button>
            </div>
          </div>
        {/if}
      </div>
    {/if}
    <SettingRow label="Show analysis progress at the bottom of the library" checked={!jobs.analysisHidden} onchange={checked => setAnalysisHidden(!checked)} />
    {#if jobs.error}<p class="setting-error" role="alert">{jobs.error}</p>{/if}
    <details class="setting-disclosure">
      <summary>How Kept listens</summary>
      <p class="setting-help setting-more">Kept listens to three short excerpts of each track to learn how it sounds. That powers Dig, similar albums and the energy and mood estimates. It runs on this computer only, never changes your files, and slows down while music plays.{#if spotifyBridge()} Spotify tracks are never analyzed.{/if}</p>
    </details>
  </SettingGroup>
</div>

<style>
  .meter { height: 4px; margin: 8px 0; border-radius: 2px; background: var(--ui-muted); overflow: hidden; }
  .meter span { display: block; height: 100%; background: var(--ui-accent); transition: width .4s ease; }
  @media (prefers-reduced-motion: reduce) { .meter span { transition: none; } }
  .confirm { display: flex; flex-direction: column; gap: 12px; margin-top: 12px; padding: 12px; border: 1px solid var(--ui-border); border-radius: var(--ui-radius); }
  .confirm p { margin: 0; }
</style>
