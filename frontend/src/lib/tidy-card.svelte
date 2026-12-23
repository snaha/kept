<script lang="ts">
  import { onMount } from 'svelte'
  import Notification from './notification.svelte'
  import { ask, tidy, undoBatch, watchTidy } from './tidy.svelte'
  import type { SongQuery } from '../../../shared/song-rows'
  import { MISSING_FIELDS } from '../../../shared/song-rows.js'

  let {
    onreview,
    onsettings,
    covered = false,
  }: {
    onreview: (query: Partial<SongQuery>) => void
    onsettings: () => void
    covered?: boolean
  } = $props()
  let undoing = $state(false)
  const status = $derived(tidy.status)
  const grouping = $derived(status.grouping)
  const missing = $derived(tidy.counts?.missingGroups)
  const number = (value: number) => value.toLocaleString()
  const songs = (value: number) => `${number(value)} ${value === 1 ? 'song' : 'songs'}`
  const groupingSummary = $derived.by(() => {
    if (!grouping) return ''
    const albums = grouping.albums === 1 ? 'an album' : number(grouping.albums) + ' albums'
    const single = grouping.songs === 1
    return `${songs(grouping.songs)} without an album ${single ? 'is' : 'are'} now in ${albums} named after ${single ? 'its folder' : 'their folders'}. Your files are untouched.`
  })
  const PERCENT = 100
  const running = $derived(status.state === 'running')
  const finished = $derived(status.state === 'finished')
  const percent = $derived(status.total ? (status.checked / status.total) * PERCENT : undefined)
  const titles = {
    idle: '',
    running: 'Tidying up library',
    stopped: 'Stopped tidying up library',
    finished: 'Finished tidying up library',
    failed: 'Error tidying up library',
  }
  const title = $derived(status.selection && running ? 'Looking up missing information' : titles[status.state])
  const nothingMissing = $derived(finished && !status.selection && missing?.cover === 0 && missing.basic === 0)
  const checked = $derived(
    status.total
      ? finished && status.checked === status.total
        ? `Checked ${songs(status.checked)}.`
        : `Checked ${number(status.checked)} of ${songs(status.total)}.`
      : running
        ? 'Looking for songs with missing information…'
        : !finished
          ? 'The check ended before Kept could count the songs.'
          : nothingMissing
            ? undefined
            : 'There was nothing Kept could look up.',
  )
  let expanded = $state(false)
  $effect(() => {
    if (tidy.error) expanded = true
  })
  function review(query: Partial<SongQuery>) {
    expanded = false
    onreview(query)
  }
  onMount(watchTidy)
  async function undo(batch: string, then: () => Promise<void>) {
    if (undoing) return
    undoing = true
    const undone = await undoBatch(batch)
    undoing = false
    if (undone && (tidy.status.batch === batch || tidy.status.grouping?.batch === batch)) await then()
  }
  const close = async () => {
    await ask((bridge) => bridge.close())
    if (tidy.status.state === 'idle') expanded = false
  }
  const closeGrouping = () => ask((bridge) => bridge.closeGrouping())
</script>

{#if status.state !== 'idle'}
  <Notification
    {covered}
    bind:expanded
    {title}
    onclose={finished && !undoing ? close : undefined}
    state={tidy.error ? 'failed' : status.state}
    {percent}
    summary={checked}
    meterLabel="Songs checked"
    error={!tidy.error && status.state === 'failed'
      ? 'Kept couldn’t finish the check. Check your connection and try again.'
      : undefined}
  >
    {#if status.edited}
      <p>{songs(status.edited)} edited this run.</p>
    {/if}
    {#if missing?.cover || missing?.basic}
      <p class="scope">Across your library</p>
    {/if}
    {#if missing?.cover}
      <button class="link" onclick={() => review({ missing: [...MISSING_FIELDS.cover] })}>
        {songs(missing.cover)} still missing cover art →
      </button>
    {/if}
    {#if missing?.basic}
      <button class="link" onclick={() => review({ missing: [...MISSING_FIELDS.basic] })}>
        {songs(missing.basic)} still missing basic information →
      </button>
    {/if}
    {#if nothingMissing}<p>Nothing is missing!</p>{/if}
    <p class="help" class:secondary={running || finished}>
      Your original files are untouched. {running
        ? 'You can keep listening to music or review edits while this runs.'
        : finished
          ? 'You can review or tidy things up yourself anytime in Settings → Library.'
          : 'You can continue later in this session. Ending the run keeps your edits and prevents resuming.'}
    </p>
    {#if tidy.error}<p class="error" role="alert">{tidy.error}</p>{/if}
    {#snippet actions()}
      {#if status.edited}
        <button class:primary={running || finished} onclick={() => review({ edits: ['suggested'] })}>
          Review all suggestions
        </button>
      {:else if finished && !nothingMissing}
        <button class="primary" onclick={() => review({})}>Review library</button>
      {/if}
      {#if !finished}
        <button
          class:primary={!running}
          disabled={undoing}
          onclick={() => ask((bridge) => (running ? bridge.stop() : bridge.resume()))}
        >
          {running ? 'Stop' : status.state === 'failed' ? 'Try again' : 'Resume'}
        </button>
      {/if}
      {#if !running}
        <button
          class:section-dismiss={finished}
          class:primary={nothingMissing && !status.edited}
          disabled={undoing}
          onclick={close}
        >
          {finished ? 'Close' : 'End run'}
        </button>
        {#if nothingMissing && !status.edited}<button onclick={onsettings}>Open settings</button>{/if}
        {#if status.undoable && status.batch}
          <button disabled={undoing} onclick={() => undo(status.batch!, close)}>
            {undoing ? 'Undoing…' : 'Undo all'}
          </button>
        {/if}
      {/if}
    {/snippet}
  </Notification>
{:else if grouping}
  <Notification
    {covered}
    bind:expanded
    onclose={undoing ? undefined : closeGrouping}
    title="Grouped by folder"
    state={tidy.error ? 'failed' : 'finished'}
  >
    <p>{groupingSummary}</p>
    {#if tidy.error}<p class="error" role="alert">{tidy.error}</p>{/if}
    {#snippet actions()}
      <button
        class="primary"
        disabled={undoing}
        onclick={() => {
          onreview({ missing: ['album'] })
          void closeGrouping()
        }}
      >
        Review
      </button>
      <button disabled={undoing} onclick={() => undo(grouping.batch, closeGrouping)}>
        {undoing ? 'Undoing…' : 'Undo'}
      </button>
      <button class="section-dismiss" disabled={undoing} onclick={closeGrouping}>Close</button>
    {/snippet}
  </Notification>
{:else if tidy.error}
  <Notification
    {covered}
    onclose={() => (tidy.error = '')}
    title="Library cleanup error"
    state="failed"
    error={tidy.error}
    expanded
  >
    {#snippet actions()}
      <button class="section-dismiss" onclick={() => (tidy.error = '')}>Close</button>
    {/snippet}
  </Notification>
{/if}

<style>
  :global(.notifications.embedded) .secondary {
    display: none;
  }
  .link {
    display: block;
    padding: 0;
    background: none;
    color: inherit;
    border: 0;
    font: inherit;
    text-align: left;
    text-decoration: underline;
    text-underline-offset: 2px;
    cursor: pointer;
  }
  :global(.notifications.embedded) p.scope {
    margin: 0;
  }
  p.scope {
    margin-top: 12px;
    color: #aaa;
  }
  @media (pointer: coarse) {
    .link {
      min-height: 44px;
    }
  }
</style>
