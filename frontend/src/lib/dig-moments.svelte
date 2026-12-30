<script lang="ts">
  import { onDestroy, untrack, tick, type Snippet } from 'svelte'
  import { playbackResolver } from './playback-ref'
  import { coverUrl } from './api.svelte'
  import { localId, type Collection, type Track } from './music'
  import { player, play, seek, enqueue } from './player.svelte'
  import {
    clock,
    soundMinimum,
    waitingForSound,
    soundEta,
    MATCH_COLOR,
    soundGrid,
    matchedTracks,
    type SoundSort,
    type SoundIndexProgress,
    rangeOf,
    localSong,
    moment,
    LOOKBACK,
    STEP,
    type Hit,
    type SoundMatches,
    type Instruments,
    type Moment,
    type MomentBridge,
  } from './moments'
  import { Select } from 'bits-ui'
  import Chevron from './ui/disclosure-chevron.svelte'
  import Timeline from './musical-timeline.svelte'
  import Icon from './ui/icon.svelte'

  let {
    bridge,
    seed = $bindable(),
    albumScope,
    dock,
    open = true,
    bySection = $bindable(false),
    songSort = 'Best match',
    sectionSort = 'Best passage',
    acceptsSound,
    onsubmit,
  }: {
    bridge: MomentBridge
    seed?: Moment
    albumScope?: string
    dock?: Snippet<[Snippet]>
    open?: boolean
    bySection?: boolean
    songSort?: SoundSort
    sectionSort?: SoundSort
    acceptsSound?: (albumId: string) => boolean
    onsubmit?: () => void
  } = $props()
  const AXES = ['Vocals', 'Drums', 'Bass']
  const SCALE = 100
  let weights = $state(AXES.map(() => 0))
  const adjusted = $derived(weights.some(Boolean))
  let advanced = $state(false)
  let results = $state<HTMLElement>()
  export function hasContent() {
    return !!((bySection && timelineId) || submitted || queued || searching || failure)
  }
  function reset() {
    bySection = false
    query = ''
    reference = undefined
    weights = AXES.map(() => 0)
    inspect = undefined
    void search()
  }
  const PROMPTS = ['Quiet piano with strings', 'Warm acoustic guitar', 'Heavy distorted guitars', 'Dreamy synthesizers']
  const PROMPT_ICONS = [
    'M3 5h18v14H3z M9 5v8H7V5 M17 5v8h-2V5 M8 13v6 M16 13v6',
    'M14 9l6-6 1 1-6 6M13 8c-2-2-5 0-5 2-1 2-4 0-5 4-2 6 6 10 9 5 1-2 0-3 2-4 3-1 3-4 1-5M9 13a1.5 1.5 0 1 0 2 2 1.5 1.5 0 0 0-2-2Z',
    'M14 2 4 14h7l-1 8 10-13h-7z',
    'M2 12c3 0 3-7 6-7s3 14 7 14 3-7 7-7M3 17c3 0 3-5 5-5m8 0c2 0 2-5 5-5',
  ]
  const ART_SIZE = 128
  const TEXT_LIMIT = 256
  let query = $state('')
  const offlinePhrase = $derived(
    bridge.mac?.()?.paired &&
      !bridge.mac?.()?.online &&
      !!query.trim() &&
      !bridge.savedPrompts?.some((prompt) => prompt.toLowerCase() === query.trim().toLowerCase()),
  )
  let reference = $state<Moment>()
  let matches = $state.raw<SoundMatches>()
  const passages = $derived(
    (sectionSort === 'Most consistent'
      ? matches?.consistentSections
      : sectionSort === 'Best match'
        ? matches?.sustainedSections
        : undefined) ?? matches?.sections,
  )
  export function searchMatches() {
    return matches
  }
  export function ranges(id: string) {
    return matches?.ranges[id]
  }
  export function count(album: Collection) {
    return matchedTracks(album, albumCounts)
  }
  export function resetScroll() {
    if (results) results.scrollTop = 0
  }
  const hits = $derived(passages?.filter((hit) => !acceptsSound || acceptsSound(localId('album', hit.albumId))) ?? [])
  export function sectionTracks() {
    return hits.map(track)
  }
  export function songs() {
    const ranked =
      songSort === 'Most consistent'
        ? matches?.consistentSongs
        : songSort === 'Best passage'
          ? matches?.peakSongs
          : undefined
    return (ranked ?? matches?.songs)?.map(track) ?? []
  }
  export function groupSongs(songs: Track[]) {
    return soundGrid(songs, albumCounts)
  }
  const albumCounts = $derived(
    Object.fromEntries(Object.entries(matches?.albumMatches ?? {}).map(([id, count]) => [localId('album', id), count])),
  )
  export function status() {
    return searching ? 'Searching your library…' : queued ? waiting : failure
  }
  let progress = $state<SoundIndexProgress>()
  const windowProgress = $derived(progress?.state === 'indexing' ? progress.progress : undefined)
  const completed = $derived(
    Math.min(progress?.total ?? 0, Math.max(progress?.indexed ?? 0, progress?.progress?.completed ?? 0)),
  )
  const fraction = $derived(
    windowProgress?.duration ? Math.min(1, windowProgress.seconds / windowProgress.duration) : 0,
  )
  const songProgress = $derived.by(() => {
    const seconds = windowProgress?.seconds ?? 0
    const duration = windowProgress?.duration
    return duration ? `${clock(seconds)} / ${clock(Math.max(duration, seconds))}` : clock(seconds)
  })
  const threshold = $derived(progress ? soundMinimum(progress.total) : 0)
  const waiting = $derived(
    progress?.state === 'playback'
      ? 'Search will start after playback and indexing resume.'
      : progress?.state === 'paused'
        ? 'Search will start when analysis resumes.'
        : threshold > 1
          ? `Search will start when ${threshold} songs are ready.`
          : 'Search will start when music is ready.',
  )
  const INDEX_POLL_MS = 1000
  const IDLE_POLL_MS = 5000
  let queued = $state(false)
  $effect(() => {
    const read = bridge.progress
    progress = undefined
    if (!read || !open) return
    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        const next = await read()
        if (disposed) return
        progress = next
        if (queued && last) {
          if (next.indexed && !waitingForSound(next)) void search(last, false)
          else if (next.state === 'partial' || next.state === 'failed' || next.state === 'ready') {
            queued = false
            failure = 'No searchable recordings are available.'
          }
        }
      } catch {
        // Keep the last known progress through transient server restarts.
      } finally {
        if (!disposed) timer = setTimeout(poll, progress?.state === 'ready' ? IDLE_POLL_MS : INDEX_POLL_MS)
      }
    }
    void poll()
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  })
  let searching = $state(false)
  let failure = $state('')
  let submitted = $state('')
  let inspect = $state<Hit & { end: number }>()
  let analyzing = $state(false)
  let report = $state<{ seed: Moment; flags?: Instruments }>()
  let owner = 0
  let analysis = 0
  const songId = $derived(localSong(player.song))
  const live = $derived(moment(player.song, player.time))
  const focus = $derived(inspect ? { id: inspect.id, title: inspect.title, end: inspect.end } : live)
  const timelineId = $derived(inspect?.id ?? songId)
  const title = $derived(inspect?.title ?? player.song?.title)
  const at = $derived(inspect?.at ?? player.time)

  function artwork(hit: Hit) {
    return bridge.native ? hit.coverArt : hit.id
  }
  function track(hit: Hit): Track {
    const occurrence = window.desktop?.rustEngine ? hit.occurrence : undefined
    const coverId = artwork(hit)
    return {
      source: 'local',
      id: localId('track', occurrence ?? hit.id),
      catalogRef: occurrence ? { kind: 'asset', id: hit.id } : undefined,
      rawId: hit.id,
      title: hit.title,
      album: hit.album,
      artist: hit.artist,
      albumId: hit.albumId ? localId('album', hit.albumId) : undefined,
      coverId,
      cover: coverUrl(coverId, ART_SIZE),
      duration: hit.duration,
      available: true,
    }
  }
  let panel = $state<HTMLElement>()
  async function inspectHit(hit: Hit) {
    inspect = { ...hit, end: Math.min(hit.duration, hit.at + STEP) }
    await tick()
    panel?.scrollIntoView({ block: 'nearest' })
  }
  function listen(hit: Hit) {
    inspect = undefined
    play([track(hit)], 0, undefined, hit.at)
  }
  function jump(time: number) {
    if (inspect && inspect.id !== songId) listen({ ...inspect, at: time })
    else {
      inspect = undefined
      move(time)
    }
  }
  function move(time: number) {
    if (inspect) inspect = { ...inspect, at: time, end: time }
    else if (player.duration) void seek(time / player.duration)
  }
  function parameters() {
    return { text: query.trim(), source: reference, axes: adjusted ? weights.map((value) => value / SCALE) : undefined }
  }
  let last: ReturnType<typeof parameters> | undefined
  let lastScope: string | undefined
  $effect(() => {
    const scope = albumScope
    if (open)
      untrack(() => {
        if (last && lastScope !== scope) void search(last, false)
      })
  })
  async function search(params = parameters(), userInitiated = true) {
    const token = ++owner
    const { text, source, axes } = params
    failure = ''
    queued = false
    if (!text && !source && !axes) {
      last = undefined
      matches = undefined
      submitted = ''
      searching = false
      return
    }
    last = params
    lastScope = albumScope
    if (userInitiated) {
      onsubmit?.()
      if (results) results.scrollTop = 0
    }
    searching = true
    try {
      if (bridge.progress) {
        const current = await bridge.progress()
        if (token !== owner) return
        if (waitingForSound(current)) {
          queued = true
          return
        }
        if (!current.indexed) {
          failure = 'No searchable recordings are available.'
          return
        }
      }
      const next = await bridge.search(
        text,
        source?.id,
        source?.end,
        axes,
        albumScope ? JSON.parse(albumScope) : undefined,
      )
      if (token !== owner) return
      if (window.desktop?.rustEngine) {
        for (const list of [
          next.songs,
          next.sections,
          next.consistentSongs,
          next.peakSongs,
          next.consistentSections,
          next.sustainedSections,
        ]) {
          for (const hit of list ?? [])
            if (hit.occurrence) {
              playbackResolver.update({ kind: 'asset', id: hit.id }, { kind: 'native-asset', assetId: hit.id }, -1)
            }
        }
      }
      matches = next
      submitted = text || (source ? 'Similar moments' : 'Sound preferences')
    } catch {
      if (token === owner)
        failure =
          bridge.mac && text && !bridge.savedPrompts?.includes(text)
            ? 'Could not reach your Mac. Try a saved sound or a section.'
            : 'Could not search this sound. Check that the recording is still indexed and try again.'
    } finally {
      if (token === owner) searching = false
    }
  }
  function more(value: Moment) {
    weights = AXES.map(() => 0)
    advanced = false
    bySection = true
    reference = { ...value }
    query = ''
    void search()
  }
  $effect(() => {
    const value = seed
    if (value)
      untrack(() => {
        inspect = undefined
        seed = undefined
        more(value)
      })
  })
  $effect(() => {
    timelineId
    analysis++
    report = undefined
    analyzing = false
  })
  async function analyze(value: Moment) {
    if (!bridge.analyze) return
    const token = ++analysis
    const snapshot = { ...value }
    analyzing = true
    report = undefined
    try {
      const flags = await bridge.analyze(snapshot.id, snapshot.end)
      if (token === analysis) report = { seed: snapshot, flags }
    } catch {
      if (token === analysis) report = { seed: snapshot }
    } finally {
      if (token === analysis) analyzing = false
    }
  }
  onDestroy(() => {
    owner++
    analysis++
  })
</script>

{#snippet controls()}
  <div class="controls">
    {#if bridge.savedPrompts}
      <div class="saved">
        <Select.Root
          type="single"
          items={bridge.savedPrompts.map((value) => ({ value, label: value }))}
          value={bridge.savedPrompts.includes(query) ? query : ''}
          allowDeselect={false}
          onValueChange={(value) => {
            query = value
            void search()
          }}
        >
          <Select.Trigger class="sound-trigger" aria-label="Saved sounds">
            <span>
              {bridge.mac?.()?.online
                ? 'Saved sounds'
                : bridge.savedPrompts.includes(query)
                  ? query
                  : 'Choose a saved sound'}
            </span><Chevron />
          </Select.Trigger>
          <Select.Portal>
            <Select.Content class="library-select-menu mood-menu" align="start" sideOffset={6} collisionPadding={10}>
              <Select.Viewport>
                {#each bridge.savedPrompts as prompt (prompt)}
                  <Select.Item value={prompt} label={prompt} class="library-select-item">
                    <span>{prompt}</span>{#if query === prompt}<span aria-hidden="true">✓</span>{/if}
                  </Select.Item>
                {/each}
              </Select.Viewport>
            </Select.Content>
          </Select.Portal>
        </Select.Root>
      </div>
    {/if}
    {#if !bridge.savedPrompts || bridge.mac?.()?.paired}
      <form
        onsubmit={(e) => {
          e.preventDefault()
          if (!offlinePhrase) void search()
        }}
      >
        <Icon name="search" size={17} />
        <input
          type="search"
          aria-label="Describe a sound"
          placeholder="Describe a sound"
          maxlength={TEXT_LIMIT}
          autocomplete="off"
          spellcheck="false"
          bind:value={query}
        />
        <button
          aria-label="Search"
          title="Search"
          class="primary"
          disabled={offlinePhrase || (!query.trim() && !reference && !adjusted)}
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M4 12h16m-7-7 7 7-7 7" />
          </svg>
        </button>
      </form>
    {/if}
    {#if progress && progress.state !== 'ready'}
      <div class="index-progress" style:--match={MATCH_COLOR}>
        <div class="index-row">
          <strong role="status">
            {#if progress.state === 'paused'}Sound analysis paused{:else if progress.state === 'playback'}Paused for
              playback{:else if progress.state === 'failed'}Indexing stopped{:else if progress.state === 'partial'}Index
              incomplete{:else if progress.state === 'retry'}Waiting to retry{:else if !progress.total || progress.state === 'waiting'}Preparing
              sound index{:else}Indexing sound{/if}
          </strong>
          {#if progress.total}<span>{completed} of {progress.total}</span>{/if}
        </div>
        {#if progress.total}
          <progress
            aria-label="Songs analyzed"
            max={progress.total}
            value={Math.min(progress.total, completed + fraction)}
          ></progress>
        {/if}
        {#if progress.state === 'failed'}Rescan to retry.
        {:else if progress.state === 'partial'}Some recordings could not be decoded.
        {:else if progress.state === 'indexing' && progress.total}
          <div class="index-row">
            <span>
              {#if completed === progress.total}Finishing…{:else}Song {songProgress}{/if}
            </span>
            {#if completed < progress.total}<span>{soundEta(windowProgress?.etaSeconds)}</span>{/if}
          </div>
        {/if}
        {#if queued}<span>{waiting}</span>
        {:else if waitingForSound(progress) && threshold > 1}<span>Search opens at {threshold} songs.</span>
        {:else if progress.state === 'indexing' || progress.indexed > 0}<span>
            {progress.indexed} searchable
          </span>{/if}
      </div>
    {/if}
    {#if bridge.mac?.()?.paired}<small class="assisted">
        {bridge.mac?.()?.online ? 'New phrases go to your Mac.' : 'Mac offline · Local search available'}
      </small>{/if}
    {#if bridge.assisted}<small class="assisted">New searches and moments use your paired computer.</small>{/if}
    <div class="suggestions">
      {#if reference}
        <button
          class="anchor"
          aria-label="Clear reference moment"
          onclick={() => {
            reference = undefined
            void search()
          }}
        >
          <span>{reference.title}</span><small>
            {bridge.savedPrompts ? 'Indexed section' : rangeOf(reference.end)}
          </small><Icon name="close" size={15} />
        </button>
      {:else if !submitted && !bridge.savedPrompts}
        {#each PROMPTS as prompt, i}
          <button
            onclick={() => {
              query = prompt
              void search()
            }}
          >
            <svg
              width="17"
              height="17"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.7"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d={PROMPT_ICONS[i]} />
            </svg>
            {prompt}
            <svg
              class="go"
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="M5 19 19 5M6 5h13v13" />
            </svg>
          </button>
        {/each}
      {/if}
    </div>
    {#if !bySection && failure}<p role="alert">{failure}</p>{/if}
    <div class="options">
      <button
        class="advanced"
        aria-expanded={advanced}
        aria-controls="sound-advanced"
        onclick={() => (advanced = !advanced)}
      >
        <Icon name="filter" size={15} /> Advanced{#if adjusted}<span class="count">
            ({weights.filter(Boolean).length})
          </span>{/if}<span class="caret"></span>
      </button>
      {#if submitted || reference || query || adjusted || failure || queued || searching}<button onclick={reset}>
          Clear
        </button>{/if}
    </div>
    {#if advanced}
      <div id="sound-advanced">
        {#each AXES as label, index}
          <label>
            <span>{label}</span><output>
              {weights[index] === 0 ? 'Any' : (weights[index] > 0 ? 'More +' : 'Less −') + Math.abs(weights[index])}
            </output>
            <input
              type="range"
              style:--position={(weights[index] + SCALE) / 2 + '%'}
              min={-SCALE}
              max={SCALE}
              aria-label={label}
              bind:value={weights[index]}
            />
          </label>
        {/each}
        <button
          class="primary"
          disabled={offlinePhrase || (!query.trim() && !reference && !adjusted)}
          onclick={() => void search()}
        >
          Apply
        </button>
      </div>
    {/if}
    {#if songId && !submitted && !searching}
      <button
        class="player-link"
        onclick={() => {
          bySection = !bySection
          if (bySection) onsubmit?.()
        }}
      >
        {bySection ? 'Hide timeline' : 'Show playing track timeline'}
      </button>
    {/if}
  </div>
{/snippet}
{#if dock}
  {@render dock(controls)}
{:else}
  {@render controls()}
{/if}
{#if open && bySection && hasContent()}
  <section class="sound-dig" aria-label="Sound results" bind:this={results}>
    <div class="inner">
      {#if timelineId}
        <section bind:this={panel} class="timeline" aria-label="Musical timeline">
          <div class="row">
            <div class="name">
              <small>{inspect ? 'Selected passage' : player.playing ? 'Now playing' : 'Paused'}</small><strong>
                {title}
              </strong>
            </div>
            {#if inspect}
              <button
                onclick={() => {
                  if (inspect) listen(inspect)
                }}
              >
                Play here
              </button>
              <button onclick={() => (inspect = undefined)}>{songId ? 'Back to player' : 'Close'}</button>
            {/if}
          </div>
          <Timeline {bridge} id={timelineId} {at} onseek={move} onjump={jump} ranges={matches?.ranges[timelineId]} />
          <div class="row">
            <button
              class="primary"
              disabled={!focus?.end}
              onclick={() => {
                if (focus) more(focus)
              }}
            >
              {bridge.savedPrompts ? 'More like this section' : 'More like this moment'}
            </button>
            {#if bridge.analyze}<button
                disabled={!focus?.end || analyzing}
                onclick={() => {
                  if (focus) void analyze(focus)
                }}
              >
                {analyzing ? 'Listening locally…' : 'Analyze with MOSS'}
              </button>
            {/if}
            <small>
              {bridge.savedPrompts
                ? 'Uses the indexed section'
                : focus?.end
                  ? rangeOf(focus.end)
                  : 'Choose a point on the timeline'}
            </small>
          </div>
        </section>
      {/if}
      {#if report}
        <div class="note" role="status">
          <small>MOSS · {report.seed.title} · {rangeOf(report.seed.end)}</small>
          {#if report.flags}
            <p>
              {Object.entries(report.flags)
                .filter(([, on]) => on)
                .map(([name]) => name)
                .join(' · ') || 'No clear instrument matches'}
            </p>
            <small>Local estimate. Quiet instruments can be missed.</small>
          {:else}
            <p>Analysis unavailable. Try this moment again.</p>{/if}
        </div>
      {/if}
      <div role="status" class="status">
        {#if searching}Searching your library…{:else if queued}{waiting}{:else if failure}{failure}{:else if submitted}{hits.length
            ? 'Best passages · ' + submitted
            : 'No other matching recordings'}{:else if bridge.savedPrompts}Choose a saved sound or a section of the
          current song.{:else}Search by sound or pause a song to use its last {LOOKBACK} seconds.{/if}
      </div>
      {#each hits as hit (hit.id)}
        <div class="hit">
          <button class="art" aria-label={'Play ' + hit.title + ' at ' + clock(hit.at)} onclick={() => listen(hit)}>
            {#if artwork(hit)}<img
                alt=""
                loading="lazy"
                src={coverUrl(artwork(hit), ART_SIZE)}
                onerror={(event) => event.currentTarget.toggleAttribute('hidden', true)}
                onload={(event) => event.currentTarget.toggleAttribute('hidden', false)}
              />{/if}
            <Icon name="play" size={18} />
          </button>
          <button class="name" onclick={() => inspectHit(hit)}>
            <strong>{hit.title}</strong><small>{[hit.artist, hit.album].filter(Boolean).join(' · ')}</small>
          </button>
          <button class="time" title="Play matching passage" onclick={() => listen(hit)}>▶ {clock(hit.at)}</button>
          <button aria-label={'Timeline for ' + hit.title} onclick={() => inspectHit(hit)}> Timeline </button>
          <button aria-label={'Queue ' + hit.title} onclick={() => enqueue([track(hit)])}>+ Queue</button>
        </div>
      {/each}
    </div>
  </section>
{/if}

<style>
  .saved :global(.sound-trigger) {
    display: flex;
    align-items: center;
    width: 100%;
    padding: 0 12px;
    min-height: 42px;
    gap: 8px;
    cursor: pointer;
    border: 1px solid var(--ui-border);
    border-radius: var(--ui-radius);
    background: var(--ui-muted);
    color: var(--ui-text);
    font: inherit;
  }
  .saved :global(.sound-trigger span) {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .index-progress {
    display: grid;
    gap: 6px;
    margin-top: 12px;
    color: var(--ui-text-muted);
    font-size: 0.8rem;
    font-variant-numeric: tabular-nums;
  }
  .index-row {
    display: flex;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 4px;
  }
  .index-row strong {
    color: var(--ui-text);
    font-weight: 600;
  }
  .index-progress progress {
    width: 100%;
    height: 5px;
    border: 0;
    appearance: none;
    border-radius: 6px;
    overflow: hidden;
    background: var(--ui-border);
    accent-color: var(--match);
  }
  progress::-webkit-progress-bar {
    background: var(--ui-border);
  }
  progress::-webkit-progress-value {
    background: var(--match);
  }
  progress::-moz-progress-bar {
    background: var(--match);
  }
  .saved + form {
    margin-top: 10px;
  }
  .assisted {
    display: block;
    margin-top: 8px;
    color: var(--ui-text-muted);
  }

  .sound-dig {
    position: fixed;
    inset: var(--filter-height, 0px) var(--sidebar, 0px) calc(var(--botbar, 60px) + var(--sheet-height, 0px))
      var(--dig-width, 0px);
    overflow: auto;
    overscroll-behavior: contain;
    background: var(--ui-surface);
    z-index: 3;
  }
  .controls {
    padding: 0 18px 12px;
    color: var(--ui-text);
    font: 14px/1.45 var(--ui-font);
  }
  form:focus-within {
    border-color: var(--ui-accent);
  }
  form .primary {
    display: grid;
    place-items: center;
    padding: 6px;
    border-radius: var(--ui-radius);
  }
  form .primary:disabled {
    background: transparent;
    color: var(--ui-text-muted);
    opacity: 1;
  }
  .controls button:focus-visible,
  .controls input[type='range']:focus-visible {
    outline: 2px solid var(--ui-accent);
    outline-offset: 2px;
  }
  .controls input[type='search']:focus {
    outline: none;
  }
  .controls input::placeholder {
    color: var(--ui-text-muted);
    opacity: 1;
  }
  .options {
    border-top: 1px solid var(--ui-border);
    margin-top: 10px;
    padding-top: 6px;
    gap: 12px;
  }
  .options .advanced {
    gap: 10px;
    flex: 1;
    justify-content: flex-start;
    font-weight: 600;
    min-height: 36px;
    color: var(--ui-text);
  }
  .caret {
    margin: 0 4px 3px auto;
    border: solid currentColor;
    border-width: 0 1.5px 1.5px 0;
    width: 6px;
    height: 6px;
    transform: rotate(45deg);
  }
  .advanced[aria-expanded='true'] .caret {
    transform: translateY(3px) rotate(225deg);
  }
  .count {
    font-size: 12px;
    color: var(--ui-text-muted);
  }
  .controls .options button:hover {
    color: var(--ui-accent);
  }
  .controls .options .advanced :global(svg) {
    margin-left: 2px;
  }
  .controls .options button:last-child:not(.advanced) {
    padding-inline: 6px;
  }
  .player-link {
    margin-top: 8px;
    width: 100%;
  }
  .options,
  .options button,
  label {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .options button {
    border: 0;
    gap: 7px;
    padding: 5px 0;
    color: var(--ui-text-muted);
  }
  .options button[aria-expanded='true'],
  .options button:hover {
    color: var(--ui-text);
    background: transparent;
  }
  label {
    flex-wrap: wrap;
    font-size: 13px;
    margin: 10px 0;
  }
  output {
    font-variant-numeric: tabular-nums;
    color: var(--ui-text-muted);
    font-size: 12px;
  }
  input[type='range'] {
    width: 100%;
    margin: 2px 0;
    height: 24px;
    padding: 0;
    border: none;
    appearance: none;
    background:
      linear-gradient(
          to right,
          transparent 0,
          transparent min(50%, var(--position)),
          var(--ui-accent) min(50%, var(--position)),
          var(--ui-accent) max(50%, var(--position)),
          transparent max(50%, var(--position))
        )
        center / 100% 4px no-repeat,
      linear-gradient(var(--ui-border), var(--ui-border)) center / 100% 4px no-repeat,
      linear-gradient(var(--ui-text-muted), var(--ui-text-muted)) center / 1px 12px no-repeat;
    accent-color: var(--ui-text);
    cursor: pointer;
  }
  input[type='range']::-webkit-slider-thumb {
    appearance: none;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: var(--ui-text);
  }
  #sound-advanced .primary {
    width: 100%;
  }
  @media (max-width: 650px) {
    .suggestions:not(:has(.anchor)) {
      display: none;
    }
    .controls {
      padding-bottom: 8px;
    }
    .options {
      margin-top: 5px;
    }
  }

  .inner {
    margin: 0 auto;
    width: min(960px, 100%);
    box-sizing: border-box;
    padding: 24px;
    color: var(--ui-text);
    font: 14px/1.45 var(--ui-font);
  }
  .row,
  .hit,
  form {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .row {
    flex-wrap: wrap;
  }
  button,
  input {
    color: inherit;
    font: inherit;
    border: 1px solid var(--ui-border);
    background: transparent;
    padding: 7px 12px;
    border-radius: 10px;
  }
  button {
    cursor: pointer;
    font-size: 13px;
  }
  button:hover,
  .anchor,
  .note,
  .timeline {
    background: var(--ui-muted);
  }
  button:disabled {
    cursor: default;
    opacity: 0.5;
  }
  form {
    padding: 5px 5px 5px 12px;
    gap: 6px;
    border: 1px solid var(--ui-border);
    border-radius: calc(var(--ui-radius) + 4px);
    background: var(--ui-muted);
  }
  form :global(svg) {
    flex: none;
  }
  form > :global(svg) {
    color: var(--ui-text-muted);
  }
  input[type='search'] {
    padding: 4px;
    border: 0;
    flex: 1;
    min-width: 0;
    font-size: 15px;
  }
  .primary {
    background: var(--ui-text);
    color: var(--ui-surface);
    font-weight: 600;
  }
  .primary:hover {
    background: var(--ui-text);
    opacity: 0.85;
  }
  .suggestions:not(:empty) {
    margin: 10px -6px 4px;
  }
  .suggestions button {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    min-height: 36px;
    padding: 6px 8px;
    text-align: left;
    border: 0;
    border-radius: var(--ui-radius);
  }
  .suggestions svg {
    color: var(--ui-text-muted);
    flex: none;
  }
  .suggestions .go {
    margin-left: auto;
    opacity: 0;
  }
  .suggestions button:is(:hover, :focus-visible) .go {
    opacity: 1;
  }
  .suggestions .anchor span {
    flex: 1;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .suggestions small {
    font-size: 12px;
    font-variant-numeric: tabular-nums;
  }
  @media (prefers-reduced-motion: no-preference) {
    .controls button,
    .caret,
    .go {
      transition:
        background-color 120ms,
        color 120ms,
        transform 120ms,
        opacity 120ms;
    }
  }
  .timeline,
  .note {
    border-radius: 14px;
    padding: 16px;
    margin-bottom: 12px;
    display: grid;
    gap: 12px;
    grid-template-columns: minmax(0, 1fr);
  }
  .name {
    display: grid;
    gap: 2px;
    min-width: 0;
    flex: 1;
    text-align: left;
    border: none;
    padding: 0;
  }
  strong,
  small {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  small,
  .status {
    font-size: 13px;
    color: var(--ui-text-muted);
  }
  .status {
    padding: 10px 0;
  }
  .hit {
    border-top: 1px solid var(--ui-border);
    padding: 10px 0;
  }
  .art {
    position: relative;
    width: 48px;
    height: 48px;
    display: grid;
    place-items: center;
    overflow: hidden;
    background: #222;
    color: white;
    padding: 0;
  }
  img {
    position: absolute;
    width: 100%;
    height: 100%;
    opacity: 0.48;
    object-fit: cover;
  }
  .art :global(svg) {
    position: relative;
  }
  .time {
    font-variant-numeric: tabular-nums;
    border: 0;
  }
  p {
    margin: 0;
  }
  @media (max-width: 650px) {
    .inner {
      padding: 12px;
    }
    .hit {
      display: grid;
      grid-template-columns: 48px 1fr auto;
    }
    .name {
      grid-column: 2/4;
    }
    .hit button {
      padding: 4px;
      font-size: 12px;
    }
  }
</style>
