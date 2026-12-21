<script lang="ts">
  import { unavailableLabel } from './music'
  import { canGenerate, hasRemix, generatedCover } from './sleeves.svelte'
  import { tick, untrack, type Snippet } from 'svelte'
  import { catalogSearch, startCatalogSearch, moreCatalogSearch } from './catalog-search.svelte'
  import { player, toggle, enqueue } from './player.svelte'
  import type { Collection, Track } from './music'
  import { playDisplayed } from './library.svelte'
  import type { BrowseItem } from './browse-source'
  import ArtistPortrait from './artist-portrait.svelte'
  import Icon from './ui/icon.svelte'
  let {
    inline = false,
    scope,
    broaderSearch,
    searchResults = $bindable([]),
    kind = $bindable('all'),
    top,
    card,
    onartist,
    onclear,
  }: {
    inline?: boolean
    scope: string
    broaderSearch: boolean
    searchResults?: BrowseItem[]
    kind: string
    top: number
    card: Snippet<[Collection]>
    onartist: (artist: Collection) => void
    onclear: () => void
  } = $props()
  const albums = $derived(catalogSearch.collections.filter((tile) => tile.kind === 'album'))
  const playlists = $derived(catalogSearch.collections.filter((tile) => tile.kind === 'playlist'))
  const tracks = $derived(kind === 'all' ? catalogSearch.tracks.slice(0, 5) : catalogSearch.tracks)
  const PREVIEW_SONGS = 5
  const remote = $derived(
    catalogSearch.providerResults.filter(
      (result) =>
        result.offered ||
        result.loading ||
        result.tracks.length ||
        result.error ||
        result.skipped ||
        result.next !== undefined ||
        result.provider.coverage.total > result.provider.coverage.loaded,
    ),
  )
  const sourceLabel = $derived(
    catalogSearch.source === 'all' && remote.length
      ? 'Your music and ' + remote.map((result) => result.provider.state.info.name).join(', ')
      : scope,
  )
  const providerTracks = (items: Track[]) => (kind === 'all' ? items.slice(0, PREVIEW_SONGS) : items)
  const artists = $derived(kind === 'all' ? catalogSearch.artists.slice(0, 6) : catalogSearch.artists)
  const groups = $derived([
    { type: 'album', label: 'Albums', items: albums },
    { type: 'playlist', label: 'Playlists', items: playlists },
  ])
  let resultsElement: HTMLElement
  let groupOrder = $state<string[]>([])
  let layoutKey = '',
    layoutRevision = 0
  const PREVIEW_COVERS = 12
  function changeKind(value: string) {
    kind = value
    resultsElement.closest('.scroll')?.scrollTo({ top: 0 })
    resultsElement.focus({ preventScroll: true })
  }
  $effect.pre(() => {
    const key = JSON.stringify([catalogSearch.query, catalogSearch.source, kind, inline])
    const available = [
      ...((kind === 'all' || kind === 'album') && albums.length ? ['album'] : []),
      ...((kind === 'all' || kind === 'playlist') && playlists.length ? ['playlist'] : []),
      ...((kind === 'all' || kind === 'song') && tracks.length ? ['song'] : []),
      ...((kind === 'all' || kind === 'artist') && artists.length ? ['artist'] : []),
      ...(kind === 'all' || kind === 'song'
        ? remote.filter((result) => result.tracks.length).map((result) => result.provider.source)
        : []),
    ]
    // Keep groups in their first-seen order as provider responses settle.
    const previous = untrack(() => groupOrder),
      changed = key !== layoutKey
    groupOrder = changed
      ? available
      : [
          ...previous.filter((group) => available.includes(group)),
          ...available.filter((group) => !previous.includes(group)),
        ]
    layoutKey = key
    const revision = ++layoutRevision
    if (changed || !resultsElement) return
    const scroller = resultsElement.closest<HTMLElement>('.scroll')
    // A wrapping toolbar must leave the count visible at the start of results.
    if (!scroller || scroller.scrollTop === 0) return
    const bounds = scroller.getBoundingClientRect()
    const focused = document.activeElement?.closest<HTMLElement>('.song-row, .tile-wrap, .artist')
    const focusedBox = focused?.getBoundingClientRect()
    const anchor =
      focused &&
      focusedBox &&
      resultsElement.contains(focused) &&
      focusedBox.bottom > bounds.top + top &&
      focusedBox.top < bounds.bottom
        ? focused
        : [...resultsElement.querySelectorAll<HTMLElement>('.song-row, .tile-wrap, .artist')].find((element) => {
            const box = element.getBoundingClientRect()
            return box.bottom > bounds.top + top && box.top < bounds.bottom
          })
    if (!anchor) return
    const before = anchor.getBoundingClientRect().top
    void tick().then(() => {
      if (revision !== layoutRevision || !anchor.isConnected) return
      const delta = anchor.getBoundingClientRect().top - before
      if (Math.abs(delta) > 0.5) scroller.scrollTop += delta
    })
  })
  const remoteCount = $derived(kind === 'all' || kind === 'song' ? catalogSearch.providerCount : 0)
  const count = $derived(
    remoteCount +
      (kind === 'song'
        ? catalogSearch.tracks.length
        : kind === 'album'
          ? albums.length
          : kind === 'playlist'
            ? playlists.length
            : kind === 'artist'
              ? catalogSearch.artists.length
              : catalogSearch.tracks.length + catalogSearch.collections.length + catalogSearch.artists.length),
  )
  const searching = $derived(catalogSearch.loading || catalogSearch.providerLoading)
  const fmt = (duration = 0) => `${Math.floor(duration / 60)}:${String(Math.floor(duration % 60)).padStart(2, '0')}`
  const covers = (items: Collection[]) => (kind === 'all' ? items.slice(0, PREVIEW_COVERS) : items)
  $effect(() => {
    searchResults = groupOrder.flatMap<BrowseItem>((group) => {
      if (group === 'song') return tracks
      const result = remote.find((result) => result.provider.source === group)
      if (result) return providerTracks(result.tracks)
      if (group === 'artist') return []
      return covers(group === 'album' ? albums : playlists)
    })
  })
  function listen(track: Track) {
    if (player.song?.id === track.id) void toggle()
    else void playDisplayed(track)
  }
  function retry() {
    startCatalogSearch(catalogSearch.query, catalogSearch.source)
  }
</script>

<section
  tabindex="-1"
  class="results"
  class:overview={!inline && kind === 'all'}
  bind:this={resultsElement}
  style:--toolbar-height="{top}px"
  aria-label="Catalog search results"
>
  {#if !inline}
    <header>
      <p class="search-status" role="status">
        {searching
          ? `Searching ${sourceLabel}…`
          : `${count} ${count === 1 ? 'result' : 'results'}${catalogSearch.moreLocal ? ' loaded' : ''} · ${sourceLabel}`}
        {broaderSearch ? ' · Ignoring collection filters' : ''}
      </p>
      <button class="clear" onclick={onclear}>Clear search</button>
    </header>
  {:else if searching}
    <p class="search-status" role="status">Searching…</p>
  {/if}
  {#each Object.entries(catalogSearch.errors) as [source, message]}
    <p class="notice" role="alert">
      {source} could not be searched: {message} <button onclick={retry}>Retry search</button>
    </p>
  {/each}
  {#each remote as result (result.provider.source)}
    {#if result.provider.coverage.total > result.provider.coverage.loaded && (!inline || result.offered)}
      <p class="search-status">
        {result.provider.state.info.name} library · {result.provider.coverage.loaded} of {result.provider.coverage
          .total} collections loaded.
        {result.provider.state.info.cache?.indexIntervalMs
          ? result.provider.state.indexStatus
          : 'Load tracks in Online settings.'}
      </p>
    {/if}
    {#if result.offered && !result.skipped}
      <p class="search-status">
        <button onclick={() => result.requestCatalog()}>Search all of {result.provider.state.info.name}</button>
      </p>
    {/if}
    {#if result.skipped}
      <p class="search-status">{result.provider.state.info.name} · {result.skipped}</p>
    {/if}
    {#if result.error}<p class="notice" role="alert">
        {result.failure}
        <button disabled={result.cooling} onclick={() => result.retry()}>Retry search</button>
      </p>{/if}
  {/each}
  {#each groupOrder as group (group)}
    {#if group === 'song'}{@render songResults()}
    {:else if group === 'spotify' || group.startsWith('plugin:')}
      {@const result = remote.find((item) => item.provider.source === group)}
      {#if result}{@render providerResults(result.provider.state.info.name, result.tracks, result.known.length)}{/if}
    {:else if group === 'artist'}{@render artistResults()}
    {:else}{@const category = groups.find((item) => item.type === group)!}{@render collectionResults(
        category.type,
        category.label,
        category.items,
      )}{/if}
  {/each}
  {#each remote as result (result.provider.source)}
    {#if result.next !== undefined && !result.skipped && !result.error && (kind === 'song' || kind === 'all')}
      <button
        class="more"
        disabled={result.loading}
        onclick={() => {
          if (kind !== 'song') changeKind('song')
          result.more()
        }}
      >
        More from {result.provider.state.info.name}
      </button>
    {/if}
  {/each}
  {#if !count && !searching && !Object.keys(catalogSearch.errors).length && !remote.some((result) => result.offered || result.error || result.skipped || result.next !== undefined)}
    <div class="notice">
      {#if kind !== 'all'}
        <p>
          No {kind === 'song' ? 'songs' : kind === 'artist' ? 'artists' : kind === 'album' ? 'albums' : 'playlists'} match
          “{catalogSearch.query}”.
        </p>
        <button onclick={() => changeKind('all')}>Show all results</button>
      {:else}
        <p>No matches for “{catalogSearch.query}”. Try a shorter name or check the spelling.</p>
      {/if}
    </div>
  {/if}
  {#if !inline && catalogSearch.moreLocal}<button
      class="more"
      onclick={moreCatalogSearch}
      disabled={catalogSearch.loading}
    >
      {catalogSearch.loading ? 'Loading results…' : 'Load more results'}
    </button>{/if}
</section>

{#snippet browse(type: string, label: string)}
  {#if !inline && kind === 'all'}
    <button class="browse-all" onclick={() => changeKind(type)}>Browse {label} <Icon name="back" /></button>
  {/if}
{/snippet}
{#snippet songResults()}
  {#if kind === 'all' || kind === 'song'}
    {#if tracks.length}
      <section aria-label="Song results">
        <h2>
          Songs <span>{catalogSearch.tracks.length}{catalogSearch.moreLocal ? '+' : ''}</span>{@render browse(
            'song',
            'songs',
          )}
        </h2>
        <div class="songs">
          {#each tracks as track (track.id)}{@render songRow(track, 'Local')}{/each}
        </div>
      </section>
    {/if}
  {/if}
{/snippet}
{#snippet songRow(track: Track, source: string, saved = false)}
  {@const current = player.song?.id === track.id}
  {@const listening = current && player.playing && !player.pending}
  {@const restriction = track.available ? undefined : unavailableLabel(track)}
  <div class="song-row" class:current>
    <button
      class="song"
      title={restriction ?? (current ? 'Toggle playback' : 'Play from here and continue through these results')}
      onclick={() => listen(track)}
      disabled={!track.available}
      aria-label={restriction
        ? track.title + ' · ' + restriction
        : (current && (player.playing || player.pending) ? 'Pause ' : 'Play ') + track.title}
    >
      <span class="song-cover" class:blank={!track.cover}>
        {#if track.cover && (!track.albumId || !hasRemix(track.albumId))}<img
            src={track.cover}
            alt=""
            loading="lazy"
          />{:else if track.albumId && canGenerate()}<img
            alt=""
            decoding="async"
            {@attach generatedCover(track.albumId, track.album || 'Album', 'tile', track.cover)}
          />{/if}<span class="song-state">
          {#if current && player.pending}<svg
              class="pending"
              width="20"
              height="20"
              viewBox="0 0 24 24"
              aria-hidden="true"
            >
              <circle
                cx="12"
                cy="12"
                r="8"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-dasharray="28 22"
              />
            </svg>{:else}{#if listening}<span class="listening"><Icon name="listening" /></span><span class="pause">
                <Icon name="pause" />
              </span>{:else}<Icon name="play" />{/if}{/if}
        </span>
      </span>
      <span class="song-name">
        {track.title}<small>
          {#if saved}<strong>In library</strong> ·
          {/if}{track.artist || 'Unknown artist'}{#if track.album}
            · {track.album}{/if}
        </small>
        {#if restriction}<span class="restriction">{restriction}</span>{/if}
      </span>
      <span class="song-source">{source}</span><span class="duration">{fmt(track.duration)}</span>
    </button>
    <button
      class="add"
      onclick={() => enqueue([track])}
      disabled={!track.available}
      aria-label="Add {track.title} to queue"
      title="Add to queue"
    >
      <Icon name="plus" />
    </button>
  </div>
{/snippet}
{#snippet providerResults(name: string, items: Track[], known: number)}
  <section aria-label="{name} song results">
    <h2>On {name} <span>{items.length}</span>{@render browse('song', `${name} songs`)}</h2>
    <div class="songs">
      {#each providerTracks(items) as track, i (track.id)}{@render songRow(track, name, i < known)}{/each}
    </div>
  </section>
{/snippet}
{#snippet collectionResults(type: string, label: string, items: Collection[])}
  {#if (kind === 'all' || kind === type) && items.length}
    <section aria-label="{label} results">
      <h2>{label} <span>{items.length}</span>{@render browse(type, label.toLocaleLowerCase())}</h2>
      <div class="covers">
        {#each covers(items) as tile (tile.id)}{@render card(tile)}{/each}
      </div>
    </section>
  {/if}
{/snippet}
{#snippet artistResults()}
  {#if (kind === 'all' || kind === 'artist') && artists.length}
    <section aria-label="Artist results">
      <h2>Artists <span>{catalogSearch.artists.length}</span>{@render browse('artist', 'artists')}</h2>
      <div class="artists">
        {#each artists as artist (artist.id)}<ArtistPortrait {artist} {onartist} />{/each}
      </div>
    </section>
  {/if}{/snippet}

<style>
  .results {
    overflow-anchor: none;
    min-height: 100%;
    box-sizing: border-box;
    max-width: var(--search-width);
    margin-inline: auto;
    padding: calc(var(--toolbar-height) + 12px) var(--search-gutter) calc(var(--botbar, 60px) + 32px);
    color: var(--ui-text);
    background: var(--ui-surface);
    font: 14px/1.5 var(--ui-font);
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
  }
  .results:focus {
    outline: none;
  }
  .browse-all {
    display: inline-flex;
    gap: 6px;
    align-items: center;
    margin-left: 6px;
    padding: 6px;
    font: 500 13px/1.4 var(--ui-font);
    letter-spacing: normal;
    color: var(--ui-text-muted);
  }
  .browse-all :global(svg) {
    width: 16px;
    height: 16px;
    transform: rotate(180deg);
  }
  .results > section {
    margin-top: 16px;
  }
  .results > section + section {
    padding-top: 24px;
    border-top: 1px solid var(--ui-border);
  }
  h2 {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0 0 12px;
    font-size: 20px;
    letter-spacing: -0.02em;
  }
  h2 span {
    padding: 2px 6px;
    background: var(--ui-accent);
    color: #111;
    border-radius: 12px;
    font: 600 12px/16px var(--ui-font);
    font-variant-numeric: tabular-nums;
  }
  @media (min-width: 701px) {
    .overview .songs {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(288px, 1fr));
      gap: 8px;
    }
    .overview .song-row {
      min-width: 0;
      border: 0;
      background: var(--ui-chrome);
      border-radius: var(--ui-radius);
    }
    .overview .song-row.current {
      background: var(--ui-muted);
    }
    .overview .song-source {
      display: none;
    }
    .overview .song-name,
    .overview small {
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
  }
  button {
    color: inherit;
    font: inherit;
    border: 0;
    background: transparent;
    cursor: pointer;
    border-radius: var(--ui-radius);
  }
  button:hover {
    background: var(--ui-muted);
  }
  button:focus-visible {
    outline: 2px solid var(--ui-accent);
    outline-offset: -2px;
  }
  button:disabled {
    opacity: 0.45;
    cursor: default;
  }
  .clear,
  .more,
  .notice button,
  .search-status button {
    min-height: 40px;
    padding: 8px 12px;
    border: 1px solid var(--ui-border);
    white-space: nowrap;
  }
  .search-status {
    color: var(--ui-text-muted);
    font-size: 12px;
  }
  .search-status {
    min-height: 18px;
    margin: 0;
  }
  .song-row {
    display: flex;
    align-items: center;
    border-bottom: 1px solid var(--ui-border);
    min-width: 0;
  }
  .song-row.current {
    background: var(--ui-muted);
  }
  .song {
    min-height: 64px;
    padding: 8px;
    display: flex;
    align-items: center;
    flex: 1;
    min-width: 0;
    gap: 12px;
    text-align: left;
  }
  .song-cover {
    position: relative;
    display: grid;
    place-items: center;
    width: 48px;
    height: 48px;
    flex-shrink: 0;
    background: var(--ui-muted);
  }
  .song-cover.blank {
    background: var(--cover-blank);
  }
  img {
    display: block;
    width: 48px;
    height: 48px;
    object-fit: cover;
  }
  .song-state {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    color: white;
    background: #0009;
    opacity: 0;
  }
  .song:hover .song-state,
  .song:focus-visible .song-state,
  .current .song-state {
    opacity: 1;
  }
  .pause {
    display: none;
  }
  .song:hover .listening,
  .song:focus-visible .listening {
    display: none;
  }
  .song:hover .pause,
  .song:focus-visible .pause {
    display: flex;
  }
  .song-name {
    font-weight: 600;
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  small {
    font-weight: 400;
    display: block;
    color: var(--ui-text-muted);
    font-size: 12px;
    margin-top: 3px;
  }
  .restriction {
    display: block;
    margin-top: 3px;
    font-size: 12px;
    line-height: 1.3;
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .song:disabled {
    opacity: 0.75;
    cursor: not-allowed;
  }
  .song:disabled .song-state {
    display: none;
  }
  .song-source,
  .duration {
    color: var(--ui-text-muted);
    font-size: 12px;
    flex-shrink: 0;
  }
  .duration {
    font-variant-numeric: tabular-nums;
  }
  .add {
    display: grid;
    place-items: center;
    min-width: 44px;
    min-height: 44px;
    padding: 0;
    flex-shrink: 0;
  }
  .covers {
    display: grid;
    gap: 12px;
    grid-template-columns: repeat(auto-fill, minmax(min(144px, 100%), 1fr));
  }
  .overview .covers {
    grid-auto-flow: column;
    grid-auto-columns: clamp(108px, 12vw, 128px);
    grid-template-columns: none;
    overflow-x: auto;
    margin: -8px;
    padding: 8px;
    scrollbar-width: thin;
    scrollbar-color: var(--ui-border) transparent;
  }
  .artists {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 260px), 1fr));
    gap: 8px;
  }
  .notice {
    color: var(--ui-text-muted);
    line-height: 1.6;
    max-width: 72ch;
    overflow-wrap: anywhere;
  }
  .more {
    margin-top: 20px;
  }
  @media (max-width: 700px) {
    .browse-all {
      min-height: 44px;
    }
    h2 {
      font-size: 18px;
      flex-wrap: wrap;
    }
    .clear,
    .more,
    .notice button {
      min-height: 44px;
    }
    .song {
      padding: 10px 4px;
      gap: 8px;
    }
    small {
      display: -webkit-box;
      line-clamp: 2;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .song-source {
      display: none;
    }
    .song-state {
      opacity: 1;
    }
  }
  @keyframes reveal {
    from {
      opacity: 0.7;
      transform: translateY(4px);
    }
  }
  @media (prefers-reduced-motion: no-preference) {
    .results {
      animation: reveal 150ms var(--ui-ease);
    }
    .pending {
      animation: spin 900ms linear infinite;
    }
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
</style>
