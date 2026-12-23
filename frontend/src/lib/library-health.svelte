<script lang="ts">
  import { check, controlCheck, tidy } from './tidy.svelte'
  import SettingGroup from './setting-group.svelte'
  import Button from './ui/button.svelte'
  let { open }: { open: () => void } = $props()
  const labels = [
    ['complete', 'Title and artist present'],
    ['recommended', 'Recommended only'],
    ['review', 'Optional suggestions'],
    ['missing', 'Still missing details'],
  ] as const
  const status = $derived(check.status)
  const health = $derived(status?.health)
  function show(health: (typeof labels)[number][0]) {
    tidy.query = { health }
    if (health === 'review' || health === 'recommended') check.openReview = true
    open()
  }
</script>

<SettingGroup title="Library health">
  {#if status?.automatic !== undefined}
    <label class="automation">
      <input
        type="checkbox"
        checked={status.automatic}
        onchange={(event) => controlCheck(event.currentTarget.checked ? 'automatic' : 'manual')}
      />
      Fill in recommended titles and artists automatically
    </label>
    <p>Changes stay in Kept. Undo a correction or a whole step in Manage library → History.</p>
  {/if}
  {#if status?.phase === 'checking' || status?.phase === 'paused'}
    <div class="progress">
      <span>
        {status.phase === 'paused' ? 'Paused' : 'Checking titles and artists'} · {status.checked.toLocaleString()}
        {status.checked === 1 ? 'album' : 'albums'}
        checked
      </span>
      <Button size="sm" variant="outline" onclick={() => controlCheck(status?.phase === 'paused' ? 'resume' : 'pause')}>
        {status.phase === 'paused' ? 'Resume' : 'Pause'}
      </Button>
    </div>
  {:else if status?.phase === 'failed'}
    <div class="progress">
      Could not finish the check.<Button size="sm" onclick={() => controlCheck('retry')}>Retry</Button>
    </div>
  {/if}
  {#if check.error}<p role="alert">{check.error}</p>{/if}
  {#if health}
    <p>
      Titles and artists · {health.songs.toLocaleString()}
      {health.songs === 1 ? 'song' : 'songs'} · {new Date(health.at).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })}
    </p>
    {#each labels as [key, label]}
      {#if key !== 'recommended' || health[key]}<button
          class="outcome"
          disabled={!health[key]}
          onclick={() => show(key)}
        >
          <span>{label}</span><strong>{health[key].toLocaleString()}</strong><span aria-hidden="true">
            {health[key] ? '›' : ''}
          </span>
        </button>{/if}
    {/each}
    {#if health.skipped}<p>{health.skipped.toLocaleString()} songs skipped in large albums.</p>{/if}
  {:else if !status || status.phase === 'idle'}
    <p>Titles and artists will be checked when your library is ready.</p>
  {/if}
</SettingGroup>

<style>
  .automation {
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: 14px;
    min-height: 44px;
    cursor: pointer;
  }
  .automation input {
    flex: none;
    width: 18px;
    height: 18px;
  }

  p,
  .progress {
    font-size: 14px;
    line-height: 1.45;
    color: var(--ui-text-muted);
    margin: 0 0 8px;
  }
  .progress {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .outcome {
    display: grid;
    grid-template-columns: 1fr auto 12px;
    gap: 12px;
    align-items: center;
    font: inherit;
    font-size: 14px;
    color: inherit;
    text-align: left;
    background: none;
    border: none;
    border-top: 1px solid var(--ui-border);
    width: 100%;
    min-height: 44px;
    cursor: pointer;
    padding: 4px 6px;
  }
  strong {
    font-variant-numeric: tabular-nums;
  }
  .outcome:disabled {
    color: var(--ui-text-muted);
    cursor: default;
  }
  .outcome:enabled:hover {
    background: var(--ui-muted);
  }
  .outcome:focus-visible {
    outline: 2px solid currentColor;
    outline-offset: -2px;
  }
  .outcome span:last-child {
    font-size: 20px;
  }
</style>
