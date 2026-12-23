<script lang="ts">
  import { SvelteSet } from 'svelte/reactivity'
  import { onMount } from 'svelte'
  import { check, controlCheck, tidy } from './tidy.svelte'
  import { desktop } from './desktop.svelte'
  import ImportSummary from './import-summary.svelte'
  import Notification from './notification.svelte'
  import { ANALYSE, jobProgress, jobs, pauseAnalysis, setAnalysisHidden } from './jobs.svelte'

  let {
    covered = false,
    indexing,
    onreview,
    onhistory,
  }: {
    covered?: boolean
    indexing?: string
    onreview?: () => void
    onhistory?: () => void
  } = $props()
  onMount(() => {
    const api = window.musicTidy
    if (!api?.health) return
    let received = false
    const off = api.onHealth?.((state) => {
      received = true
      check.status = state
    })
    void api
      .health()
      .then((state) => {
        if (!received) check.status = state
      })
      .catch(() => {
        if (!received) check.error = 'Could not read library progress.'
      })
    return () => {
      received = true
      off?.()
      check.status = undefined
    }
  })
  const PERCENT = 100
  const visible = new SvelteSet<string>()
  const entries = $derived(jobProgress(jobs.status, jobs.analysisHidden))
  let announcement = $state('')

  // Only report completion for work we saw running. The first snapshot includes historical totals.
  const dismissed = new Set<string>()
  let cleanupSnapshot: typeof jobs.status
  $effect(() => {
    // Cleanup can finish before the worker publishes its final, throttled update.
    // After Stop, outstanding requests are independent immediately.
    const state = tidy.status.state
    if (state === 'running') cleanupSnapshot = jobs.status
    const grouped = state === 'running' || (state === 'finished' && jobs.status === cleanupSnapshot)
    const active = new Set(entries.filter((entry) => entry.active).map((entry) => entry.name))
    for (const name of dismissed) if (!active.has(name)) dismissed.delete(name)
    if (jobs.analysisHidden) visible.delete(ANALYSE)
    for (const { name, active: running, failed } of entries) {
      // Tidy already reports these lookups and repairs, including their combined result.
      const partOfTidy = grouped && (name === 'suggest' || name === 'reconstruct')
      if (running && partOfTidy && !failed) visible.delete(name)
      else if (running && !dismissed.has(name)) visible.add(name)
    }
  })
  function dismiss(name: string, active: boolean) {
    if (active) dismissed.add(name)
    visible.delete(name)
  }
  function hide() {
    setAnalysisHidden(true)
    announcement = 'Analysis progress hidden. To show it again, open Settings and choose Library.'
  }
  const shown = $derived(entries.filter((e) => visible.has(e.name) && e.total))
  const analysis = $derived(shown.find((e) => e.name === ANALYSE && e.active))
  const status = $derived(check.status)
  const recent = $derived(status?.recent)
  const checking = $derived(status?.phase === 'checking')
  const paused = $derived(status?.phase === 'paused')
  const done = $derived(status?.phase === 'done' && status.ready > 0 && status.acknowledged !== status.health?.key)
  const failed = $derived(status?.phase === 'failed' || shown.some((e) => e.failed))
  const active = $derived(Boolean(indexing || checking || shown.some((e) => e.active && !e.paused)))
  const title = $derived(
    indexing
      ? 'Indexing music'
      : checking
        ? 'Checking songs'
        : paused
          ? 'Check paused'
          : status?.phase === 'failed'
            ? 'Library check stopped'
            : (shown.find((e) => e.active)?.title ??
              shown.find((e) => e.failed)?.title ??
              (recent
                ? recent.filled === 1
                  ? '1 change saved'
                  : recent.filled.toLocaleString() + ' changes saved'
                : done
                  ? 'Library checked'
                  : 'Library activity')),
  )
</script>

{#if desktop.status?.importSummary && !indexing}
  {#key desktop.status.importSummary.id}
    <ImportSummary {covered} result={desktop.status.importSummary} />
  {/key}
{:else if indexing || checking || paused || failed || recent || (done && !status?.automatic) || shown.length}
  <Notification
    {covered}
    {title}
    state={failed ? 'failed' : active ? 'running' : paused || analysis?.paused ? 'stopped' : 'finished'}
    percent={!indexing && !checking && shown.length === 1 ? (PERCENT * shown[0].done) / shown[0].total : undefined}
    summary={indexing ??
      (checking || paused
        ? `${status?.checked.toLocaleString()} ${status?.checked === 1 ? 'album' : 'albums'} checked`
        : shown.length === 1
          ? `${shown[0].done} of ${shown[0].total} ${shown[0].unit}`
          : undefined)}
  >
    {#snippet quick()}
      {#if recent && onhistory}
        <button onclick={onhistory}>View changes</button>
      {:else if (done || ((checking || paused) && !status?.automatic)) && status?.ready && onreview && tidy.status.state === 'idle'}
        <button onclick={onreview} aria-label={`Review ${status.ready} ${status.ready === 1 ? 'song' : 'songs'}`}>
          Review {status.ready.toLocaleString()}
        </button>
      {/if}
    {/snippet}
    <div class="tasks">
      {#if status?.phase === 'failed'}<p class="error">
          Could not finish checking songs. Retry to use saved progress.
        </p>{/if}
      {#if recent}<p>
          {recent.filled.toLocaleString()}
          {recent.filled === 1 ? 'change' : 'changes'} saved automatically in Kept. Undo in History.
        </p>{/if}
      {#if done}<p>
          {status?.ready}
          {status?.ready === 1 ? 'song has' : 'songs have'} optional suggestions.
        </p>{/if}
      {#each shown as entry (entry.name)}
        <div class="task">
          <p>{entry.title} · {entry.done.toLocaleString()} of {entry.total.toLocaleString()} {entry.unit}</p>
          {#if entry.failed}<p class="error">{entry.failed} failed. {entry.recovery}</p>{/if}
          {#if entry.active && entry.name !== ANALYSE}
            <button onclick={() => dismiss(entry.name, true)}>Hide for this run</button>
          {/if}
        </div>
      {/each}
      {#if jobs.pauseError || check.error}<p class="error" role="alert">{jobs.pauseError || check.error}</p>{/if}
    </div>
    {#snippet actions()}
      {#if checking || paused}<button onclick={() => controlCheck(paused ? 'resume' : 'pause')}>
          {paused ? 'Resume check' : 'Pause check'}
        </button>{/if}
      {#if status?.phase === 'failed'}<button onclick={() => controlCheck('retry')}>Retry</button>{/if}
      {#if analysis}
        <button
          onclick={() => pauseAnalysis(!analysis?.paused)}
          aria-disabled={jobs.busy}
          aria-label={analysis.paused ? 'Resume analysis' : 'Pause analysis'}
        >
          {analysis.paused ? 'Resume analysis' : 'Pause analysis'}
        </button>
        <button class="section-dismiss" onclick={hide} aria-label="Hide analysis progress">
          Hide analysis progress
        </button>
      {/if}
      {#if recent && done && onreview}<button onclick={onreview}>Review suggestions</button>{/if}
      {#if recent || done || shown.some((e) => !e.active)}
        <button
          class="section-dismiss"
          onclick={() => {
            if (recent) void controlCheck('clear-recent')
            if (done) void controlCheck('dismiss')
            for (const e of shown) if (!e.active) dismiss(e.name, false)
          }}
        >
          Dismiss
        </button>
      {/if}
    {/snippet}
  </Notification>
{/if}
{#if announcement && jobs.analysisHidden}<span class="announcement" role="status" inert={covered}>
    {announcement}
  </span>{/if}

<style>
  .task button {
    background: none;
    color: inherit;
    text-decoration: underline;
    font: inherit;
    cursor: pointer;
    border: 0;
    min-height: 44px;
  }
  .tasks {
    display: grid;
    gap: 6px;
    font-variant-numeric: tabular-nums;
  }
  .tasks p {
    margin: 0;
  }
  .announcement {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
</style>
