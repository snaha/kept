<script lang="ts">
  import { onMount } from 'svelte'
  import Button from './ui/button.svelte'
  import { ask, tidy, undoBatch, watchTidy } from './tidy.svelte'
  import type { SongQuery } from '../../../shared/song-rows'
  import { MISSING_FIELDS } from '../../../shared/song-rows.js'

  // The tidy-up over the library: how far it is, what it changed and what is left to look at. Music and browsing go on.
  // left: the editor's panel is on the right, so the card keeps to the other side.
  let {
    left = false,
    onreview,
    onsettings,
  }: { left?: boolean; onreview: (query: Partial<SongQuery>) => void; onsettings: () => void } = $props()
  const PERCENT = 100
  let folded = $state(false),
    undoing = $state(false)
  const status = $derived(tidy.status),
    grouping = $derived(status.grouping),
    counts = $derived(tidy.counts)
  const number = (value: number) => value.toLocaleString()
  const songs = (value: number) => `${number(value)} ${value === 1 ? 'song' : 'songs'}`
  const percent = $derived(status.total ? Math.floor((status.checked / status.total) * PERCENT) : 0)
  const TITLES = {
    idle: '',
    running: 'Tidying up library',
    stopped: 'Stopped tidying up',
    finished: 'Finished tidying up library',
    failed: 'Could not finish tidying up',
  }
  const title = $derived(
    status.selection && status.state === 'running' ? 'Looking up missing information' : TITLES[status.state],
  )
  const nothingMissing = $derived(
    status.state === 'finished' &&
      !status.selection &&
      counts?.missingGroups.cover === 0 &&
      counts.missingGroups.basic === 0,
  )
  onMount(watchTidy)
  async function undo(batch: string, then: () => Promise<void>) {
    undoing = true
    await undoBatch(batch)
    undoing = false
    if (!tidy.error) await then()
  }
  const close = () => ask((bridge) => bridge.close())
  const closeGrouping = () => ask((bridge) => bridge.closeGrouping())
</script>

{#if status.state !== 'idle'}
  <section class="card" class:left class:folded aria-label={title}>
    <header>
      <h2>
        {title}{#if status.state === 'running' && status.total}<span class="percent">{percent}%</span>{/if}
      </h2>
      <button
        class="fold"
        aria-label={folded ? 'Show details' : 'Hide details'}
        aria-expanded={!folded}
        onclick={() => (folded = !folded)}
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          aria-hidden="true"
        >
          <path d={folded ? 'm7 14 5-5 5 5' : 'm7 10 5 5 5-5'} />
        </svg>
      </button>
    </header>
    {#if status.state !== 'finished'}<div
        class="bar"
        role="progressbar"
        aria-label="Songs checked"
        aria-valuenow={percent}
        aria-valuemin="0"
        aria-valuemax="100"
      >
        <span style:transform={`scaleX(${percent / PERCENT})`}></span>
      </div>{/if}
    {#if !folded}
      <p class="sr" role="status">{status.state === 'running' ? '' : title}</p>
      {#if status.state === 'failed'}<p>
          Kept could not get answers. Check your connection. What was filled in so far is kept.
        </p>
      {:else if status.total}<p>Checked {number(status.checked)} of {songs(status.total)} with missing information.</p>
      {:else if status.state === 'running'}<p>Looking for songs with missing information…</p>
      {:else if !nothingMissing}<p>There was nothing Kept could look up.</p>{/if}
      {#if nothingMissing}<p>Nothing is missing!</p>{/if}
      <ul>
        {#if status.edited}<li>
            <button class="link" onclick={() => onreview({ edits: ['suggested'] })}>
              {songs(status.edited)} filled in <span aria-hidden="true">→</span>
            </button>
          </li>{/if}
        {#if counts?.missingGroups.cover}<li>
            <button class="link" onclick={() => onreview({ missing: [...MISSING_FIELDS.cover] })}>
              {songs(counts.missingGroups.cover)} without a cover <span aria-hidden="true">→</span>
            </button>
          </li>{/if}
        {#if counts?.missingGroups.basic}<li>
            <button class="link" onclick={() => onreview({ missing: [...MISSING_FIELDS.basic] })}>
              {songs(counts.missingGroups.basic)} still missing basic information <span aria-hidden="true">→</span>
            </button>
          </li>{/if}
      </ul>
      {#if status.state === 'running'}<p class="help">
          Your original files are untouched. You can keep listening or review while this runs.
        </p>
      {:else if status.state !== 'failed' && counts?.missingGroups.basic}<p class="help">
          More can be found with online lookups and sound recognition, in <button class="inline" onclick={onsettings}>
            Settings
          </button>.
        </p>{/if}
      {#if tidy.error}<p class="error" role="alert">{tidy.error}</p>{/if}
      <footer>
        {#if status.state === 'running'}<Button
            variant="outline"
            size="sm"
            onclick={() => ask((bridge) => bridge.stop())}
          >
            Stop
          </Button>
        {:else}
          {#if status.state !== 'finished'}<Button size="sm" onclick={() => ask((bridge) => bridge.resume())}>
              {status.state === 'failed' ? 'Try again' : 'Resume'}
            </Button>{/if}
          {#if status.undoable && status.batch}<Button
              variant="outline"
              size="sm"
              disabled={undoing}
              onclick={() => void undo(status.batch!, close)}
            >
              {undoing ? 'Undoing…' : 'Undo all'}
            </Button>{/if}
          <Button variant="outline" size="sm" onclick={() => void close()}>Close</Button>
        {/if}
      </footer>
    {/if}
  </section>
{:else if grouping}
  <section class="card" class:left aria-label="Albums made from folders">
    <header><h2>Grouped by folder</h2></header>
    <p>
      {songs(grouping.songs)} without an album {grouping.songs === 1 ? 'is' : 'are'} now in {grouping.albums === 1
        ? 'an album'
        : `${number(grouping.albums)} albums`} named after {grouping.songs === 1 ? 'its folder' : 'their folders'}. Your
      files are untouched.
    </p>
    {#if tidy.error}<p class="error" role="alert">{tidy.error}</p>{/if}
    <footer>
      <Button
        size="sm"
        onclick={() => {
          onreview({ missing: ['album'] })
          void closeGrouping()
        }}
      >
        Review
      </Button>
      <Button variant="outline" size="sm" disabled={undoing} onclick={() => void undo(grouping.batch, closeGrouping)}>
        {undoing ? 'Undoing…' : 'Undo'}
      </Button>
      <Button variant="outline" size="sm" onclick={() => void closeGrouping()}>Close</Button>
    </footer>
  </section>
{/if}

<style>
  .card {
    position: fixed;
    right: 16px;
    bottom: calc(var(--botbar, 60px) + 16px);
    z-index: 8;
    box-sizing: border-box;
    width: min(380px, calc(100vw - 32px));
    padding: 12px 16px 16px;
    color: var(--ui-text);
    background: #1b1b1b;
    border: 1px solid #ffffff1f;
    border-radius: 10px;
    box-shadow: 0 12px 32px #00000080;
    font: 14px/20px var(--ui-font);
  }
  .left {
    right: auto;
    left: 16px;
  }
  .folded {
    padding-bottom: 12px;
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 32px;
  }
  h2 {
    margin: 0;
    font: 600 14px/20px var(--ui-font);
  }
  .percent {
    margin-left: 8px;
    color: var(--ui-text-muted);
    font-variant-numeric: tabular-nums;
    font-weight: 400;
  }
  .fold {
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    margin-right: -8px;
    padding: 0;
    border: 0;
    border-radius: 6px;
    color: inherit;
    background: none;
    cursor: pointer;
  }
  .fold:hover {
    background: #ffffff14;
  }
  .bar {
    height: 4px;
    margin: 4px 0;
    overflow: hidden;
    background: #ffffff1f;
    border-radius: 2px;
  }
  .bar span {
    display: block;
    height: 100%;
    background: #6ea8fe;
    transform-origin: left;
    transition: transform 0.25s linear;
  }
  p {
    margin: 8px 0 0;
  }
  .help {
    color: var(--ui-text-muted);
    font-size: 13px;
  }
  .error {
    color: #f87171;
  }
  ul {
    display: flex;
    flex-direction: column;
    align-items: start;
    gap: 4px;
    margin: 8px 0 0;
    padding: 0;
    list-style: none;
  }
  ul:empty {
    display: none;
  }
  .link,
  .inline {
    padding: 2px 0;
    border: 0;
    color: #6ea8fe;
    background: none;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .inline {
    padding: 0;
  }
  .link:hover,
  .inline:hover {
    text-decoration: underline;
  }
  button:focus-visible {
    outline: 2px solid var(--ui-accent);
    outline-offset: 2px;
  }
  footer {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 14px;
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: 0;
    overflow: hidden;
    clip-path: inset(50%);
  }
  @media (prefers-reduced-motion: reduce) {
    .bar span {
      transition: none;
    }
  }
  @media (pointer: coarse) {
    .link {
      min-height: 44px;
    }
    .fold {
      width: 44px;
      height: 44px;
    }
  }
</style>
