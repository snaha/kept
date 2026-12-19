<script lang="ts">
  import { SvelteSet } from 'svelte/reactivity'
  import { tidy } from './tidy.svelte'
  import Notification from './notification.svelte'
  import { ANALYSE, jobProgress, jobs, pauseAnalysis, setAnalysisHidden } from './jobs.svelte'

  let { covered = false }: { covered?: boolean } = $props()
  const PERCENT = 100
  const visible = new SvelteSet<string>()
  const entries = $derived(jobProgress(jobs.status, jobs.analysisHidden))
  let announcement = $state('')

  // Only report completion for work we saw running. The first snapshot includes historical totals.
  let previous = new Set<string>()
  $effect(() => {
    const active = new Set<string>()
    if (jobs.analysisHidden) visible.delete(ANALYSE)
    for (const { name, active: running, failed } of entries) {
      if (running) active.add(name)
      // Tidy already reports these lookups and repairs, including their combined result.
      const partOfTidy = (name === 'suggest' || name === 'reconstruct') && tidy.status.state === 'running'
      if (partOfTidy && !failed) visible.delete(name)
      else if (running && !previous.has(name)) visible.add(name)
    }
    previous = active
  })
  function hide() {
    setAnalysisHidden(true)
    announcement = 'Analysis progress hidden. To show it again, open Settings and choose Library.'
  }
</script>

{#each entries as { name, done, total, active, paused, title, unit, failed } (name)}
  {@const analysis = name === ANALYSE}
  {#if visible.has(name) && total}
    <Notification
      {covered}
      {title}
      state={paused ? 'stopped' : active ? 'running' : failed ? 'failed' : 'finished'}
      percent={(PERCENT * done) / total}
      summary={`Processed ${done.toLocaleString()} of ${total.toLocaleString()} ${unit}.`}
    >
      {#if failed}<p class="error">
          {failed.toLocaleString()} failed. {analysis
            ? 'Check that the files are available, then restart analysis in Settings → Library.'
            : 'Check access to your music folder and refresh your library.'}
        </p>{/if}
      {#if analysis && jobs.pauseError}<p class="error" role="alert">{jobs.pauseError}</p>{/if}
      {#if analysis && active}<p class="help">
          Hiding progress won’t change playback or analysis. Turn progress back on in Settings → Library.
        </p>{/if}
      {#snippet actions()}
        {#if analysis && active}
          <button
            class:primary={paused}
            onclick={() => pauseAnalysis(!paused)}
            aria-disabled={jobs.busy}
            aria-label={paused ? 'Resume analysis' : 'Pause analysis'}
          >
            {paused ? 'Resume' : 'Pause'}
          </button>
          <button onclick={hide} aria-label="Hide by default">Hide by default</button>
        {:else}
          <button onclick={() => visible.delete(name)}>{active ? 'Hide for this run' : 'Close'}</button>
        {/if}
      {/snippet}
    </Notification>
  {/if}
{/each}
{#if announcement && jobs.analysisHidden}<span class="announcement" role="status" inert={covered}>
    {announcement}
  </span>{/if}

<style>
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
