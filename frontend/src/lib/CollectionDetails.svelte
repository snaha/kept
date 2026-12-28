<script lang="ts">
  import { unavailableLabel } from './music'
  import { canAdoptFavorite, favoriteStatus, setFavorite, useServerFavorite } from './server-favorites.svelte'
  import { canGenerate, generatedCover } from './sleeves.svelte'
  import { coverEditions, regenerateCover, selectEdition, canSaveCover } from './sleeve-preferences.svelte'
  import { phone } from './mobile.svelte'
  import { onMount, tick, untrack } from 'svelte'
  import { fly } from 'svelte/transition'
  import { prefersReducedMotion } from 'svelte/motion'
  import { keyboardScope } from './keyboard'
  import { providerFor, providerName } from './providers.svelte'
  import { session } from './api.svelte'
  import { library, trackPages, pick, addCollection, grid, type Tile } from './library.svelte'
  import { collectionTrackIsCurrent, play, player, seek, toggle, enqueue, setOrder } from './player.svelte'
  import { artworkPalette, fallbackPalette, imageHue, cachedHue } from './artwork-palette'
  import { catalog, coverRevision, localFavorite, metadata, saveMetadata } from './discovery.svelte'
  import CollectionPlayback from './CollectionPlayback.svelte'
  import AlbumTraits from './AlbumTraits.svelte'
  import AlbumReview from './album-review.svelte'
  import TrackReview from './track-review.svelte'
  import AlbumSuggestions from './album-suggestions.svelte'
  import SimilarLane from './similar-lane.svelte'
  import { closeSimilar, findSimilarAlbums, similar, similarAvailable } from './similar-albums.svelte'
  import { isVirtualCollection } from './virtual-catalog'
  import Icon from './ui/icon.svelte'
  import AlbumView from './album-view.svelte'
  import { localSong, type SoundMatches } from './moments'
  import TrackMatches from './track-matches.svelte'
  import type { Track } from './music'
  let {
    matches,
    tile,
    onclose,
    selectedTrack = '',
    startTagging = false,
  }: {
    matches?: SoundMatches
    selectedTrack?: string
    startTagging?: boolean
    tile: Tile
    onclose: () => void
  } = $props()
  const takeFocus = untrack(() => library.focusDetailsOnOpen)
  const playlist = $derived(tile.kind === 'playlist')
  let tagPanel = $state<HTMLDivElement>()
  $effect(() => {
    if (!preferences || !tagPanel) return
    const control = tagPanel.querySelector<HTMLInputElement>('input[type=checkbox]')
    control?.focus({ preventScroll: true })
    tagPanel.scrollIntoView({ block: 'nearest' })
  })
  const info = $derived(metadata(tile))
  const starStatus = $derived(favoriteStatus(tile, localFavorite(tile)))
  function updateFavorite(favorite: boolean) {
    const target = tile
    void setFavorite(target, favorite, () => saveMetadata(target.id, { favorite }))
  }

  let artworkActive = false
  onMount(() => {
    artworkActive = true
    return () => {
      artworkActive = false
    }
  })
  const requestKey = $derived(
    `${tile.id}:${tile.available}:${tile.indexing}:${tile.count}:${tile.incomplete}:${library.revision}`,
  )
  let retryRevision = $state(0)
  let searchOpen = $state(false)
  async function toggleTrackSearch() {
    searchOpen = !searchOpen
    if (!searchOpen) query = ''
    await tick()
    if (searchOpen) trackSearch?.focus({ preventScroll: true })
  }
  let trackSearch = $state<HTMLInputElement>()
  let loadedId = ''
  let tracks = $state.raw<Track[]>([]),
    loading = $state(true),
    error = $state(''),
    query = $state(''),
    actions = $state(false),
    preferences = $state(untrack(() => startTagging)),
    reviewing = $state(false),
    palette = $state(fallbackPalette)
  const coverUrl = $derived.by(() => {
    if (tile.source === 'local' || !playlist || !tile.cover) return tile.cover
    const rendition = tracks.find((track) => track.cover && track.coverVariants?.includes(tile.cover))
    if (rendition) return rendition.cover

    // An album saved as a playlist can have a separate low-resolution release image.
    // Wait for all pages so the first album of a mix never takes over its artwork.
    const first = tracks[0]
    if (loading || error || !first?.album || !first.cover || tracks.length !== tile.count) return tile.cover
    const title = tile.title.trim().toLowerCase()
    const album = first.album.trim().toLowerCase()
    const namedForAlbum =
      title === album || [' – ', ' — ', ' - '].some((separator) => title.endsWith(separator + album))
    return namedForAlbum && tracks.every((track) => track.album === first.album && track.cover === first.cover)
      ? first.cover
      : tile.cover
  })
  let coverImage = $derived({ url: coverUrl, failed: false })
  let original = $state<HTMLImageElement>()
  const editions = $derived(coverEditions(tile.id))
  const current = $derived(editions?.current ?? 0)
  const latest = $derived(editions?.latest ?? 0)
  function remix() {
    let hue: number | undefined
    if (editions?.hue === undefined && tile.source === 'local' && tile.cover) {
      const cached = catalog.colors[tile.id]
      hue = cached?.colorRevision === coverRevision(tile) ? cached.hue : cachedHue(tile.cover)
      if (hue === undefined && original?.naturalWidth && original.getAttribute('src') === tile.cover)
        hue = imageHue(original)
    }
    chooseEdition('new', hue)
  }
  function chooseEdition(edition: number | 'new', hue?: number) {
    keepAlbum()
    selectEdition(tile.id, edition, hue)
  }
  function regenerate() {
    keepAlbum()
    regenerateCover(tile.id)
  }
  const shown = $derived(
    tracks
      .map((track, index) => ({ track, index }))
      .filter(({ track }) =>
        `${track.title} ${track.artist ?? ''}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()),
      ),
  )
  const totalSeconds = $derived(tracks.reduce((sum, track) => sum + (track.duration ?? 0), 0))
  const genreYear = $derived([...info.genres, ...(info.year ? [String(info.year)] : [])].join(' • '))
  // once the title has scrolled halfway under the top row, it sits in the row instead
  let heading = $state<HTMLElement>(),
    collapsed = $state(false)
  function onscroll() {
    if (!heading) return
    const title = heading.getBoundingClientRect(),
      row = heading.closest('.album-view')?.querySelector('header')?.getBoundingClientRect().bottom ?? 0
    collapsed = title.top + title.height / 2 <= row
  }
  $effect(() => {
    const cover = tile.source === 'local' ? tile.cover : ''
    let active = true
    void artworkPalette(cover).then((value) => {
      if (active) palette = value
    })
    return () => {
      active = false
    }
  })
  $effect(() => {
    requestKey
    retryRevision
    const selected = untrack(() => tile)
    let canceled = false
    if (selected.id !== loadedId) tracks = []
    loadedId = selected.id
    loading = true
    error = ''
    void (async () => {
      try {
        let nextTracks: Track[] = []
        for await (const page of trackPages(selected, () => !canceled)) {
          if (canceled) return
          nextTracks = [...nextTracks, ...page]
          tracks = nextTracks
        }
      } catch (e) {
        if (!canceled) error = (e as Error).message
      } finally {
        if (!canceled) loading = false
      }
    })()
    return () => {
      canceled = true
    }
  })
  let highlighted = false
  function highlight(row: HTMLElement) {
    if (highlighted) return
    highlighted = true
    const frame = requestAnimationFrame(() => row.scrollIntoView({ block: 'nearest' }))
    return () => cancelAnimationFrame(frame)
  }
  function listen(index: number, offset?: number) {
    const track = tracks[index]
    if (!track?.available) return
    if (offset !== undefined && player.duration && localSong(track) && localSong(track) === localSong(player.song)) {
      void seek(offset / player.duration)
      return
    }
    if (offset === undefined && collectionTrackIsCurrent(tile, tracks, index)) {
      void toggle()
      return
    }
    const queue = tracks.flatMap((song, position) =>
      song.available ? [{ ...song, playbackOrigin: tile, playbackOriginIndex: position }] : [],
    )
    play(
      queue,
      queue.findIndex((song) => song.playbackOriginIndex === index),
      undefined,
      offset,
    )
  }
  // A menu (including More like this), search or review belongs to the album the user chose.
  function keepAlbum() {
    if (library.followingPlayback && library.details?.id === tile.id) library.details = tile
  }
  async function toggleActions() {
    keepAlbum()
    actions = !actions
    if (actions) {
      await tick()
      document.querySelector<HTMLButtonElement>('#album-actions button')?.focus()
    }
  }
  function actionKeys(event: KeyboardEvent) {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    event.stopPropagation()
    const items = [...document.querySelectorAll<HTMLButtonElement>('#album-actions button:not(:disabled)')]
    const index = items.indexOf(document.activeElement as HTMLButtonElement)
    items[
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? items.length - 1
          : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
    ]?.focus()
  }
  let menuTrigger = $state<HTMLButtonElement>()
  function openOverlay(kind: 'share' | 'visualizer') {
    actions = false
    menuTrigger?.focus({ preventScroll: true })
    if (kind === 'share') {
      player.viewFrom = 'bottom'
      player.view = 'share'
    } else player.visOpen = true
  }
  function playOnly() {
    actions = false
    menuTrigger?.focus({ preventScroll: true })
    void pick(tile)
  }
  function keys(event: KeyboardEvent) {
    if (player.visOpen || player.view) return
    if (event.key !== 'Escape' || event.defaultPrevented) return
    event.preventDefault()
    event.stopPropagation()
    // The menu lies over the panels: it closes first, and a draft under it stays.
    if (actions) {
      actions = false
      menuTrigger?.focus({ preventScroll: true })
    } else if (preferences) {
      preferences = false
      menuTrigger?.focus({ preventScroll: true })
    } else if (reviewing) reviewing = false
    else if (reviewedTrack) closeTrackReview()
    else if (query) query = ''
    else onclose()
  }
  // Provenance, corrections and undo exist for albums of the library's own catalog, in the desktop app.
  const reviewable = $derived(
    tile.kind === 'album' && isVirtualCollection(tile) && typeof window.musicCatalog?.albumReview === 'function',
  )
  // One track at a time is compared with what the sources say. The button that opened it gets focus back.
  const trackReviewable = $derived(reviewable && typeof window.musicCatalog?.trackReview === 'function')
  let reviewedTrack = $state<Track>(),
    reviewOpener: HTMLButtonElement | undefined
  function reviewTrack(track: Track, opener: HTMLButtonElement) {
    keepAlbum()
    preferences = false
    const same = reviewedTrack?.id === track.id
    reviewedTrack = same ? undefined : track
    reviewOpener = same ? undefined : opener
    reviewing = false
  }
  // A refresh replaces the track rows: the open review names the track as the list shows it now. Only its
  // asset ID and title are handed on, so a refresh that leaves them as they were does not start the review over.
  const reviewedNow = $derived(
    reviewedTrack && (tracks.find((track) => track.id === reviewedTrack?.id) ?? reviewedTrack),
  )
  const reviewedAsset = $derived(reviewedNow?.rawId),
    reviewedTitle = $derived(reviewedNow?.title ?? '')
  function closeTrackReview() {
    reviewedTrack = undefined
    ;(reviewOpener?.isConnected ? reviewOpener : menuTrigger)?.focus({ preventScroll: true })
    reviewOpener = undefined
  }
  // Another album closes it. A background refresh hands over the same album again and leaves it open.
  const reviewedAlbum = $derived(tile.id)
  $effect(() => {
    reviewedAlbum
    untrack(() => {
      reviewedTrack = undefined
      reviewOpener = undefined
    })
  })
  // "More like this" is offered for albums of the library's own catalog, in the desktop app.
  const similarOffered = $derived(tile.kind === 'album' && isVirtualCollection(tile) && similarAvailable())
  const similarShown = $derived(similarOffered && similar.albumId === tile.rawId && similar.status !== 'idle')
  $effect(() => {
    const id = tile.rawId
    return () => {
      if (similar.albumId === id) closeSimilar()
    }
  })
  const fmt = (s = 0) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
  const total = (s: number) => {
    const m = Math.max(1, Math.round(s / 60))
    return m < 60 ? `${m} min` : `${Math.floor(m / 60)} hr ${m % 60} min`
  }
</script>

{#snippet editionControls()}
  {#if tile.kind !== 'artist' && canGenerate() && canSaveCover(tile.id)}
    <div class="editions" role="group" aria-label="Cover editions">
      {#if coverUrl || latest}
        {#if latest}
          <button aria-label="Original cover" aria-pressed={current === 0} onclick={() => chooseEdition(0)}>
            {#if tile.cover && !coverImage.failed}<img src={coverImage.url} alt="" />{/if}Original
          </button>
          <button
            class="step"
            aria-label="Previous cover"
            disabled={!current}
            onclick={() => chooseEdition(current - 1)}
          >
            <Icon name="back" size={16} />
          </button>
          <span aria-live="polite">{current ? `№ ${current}` : '—'}</span>
          <button
            class="step next"
            aria-label="Next cover"
            disabled={current === latest}
            onclick={() => chooseEdition(current + 1)}
          >
            <Icon name="back" size={16} />
          </button>
        {/if}
        <button class="remix" title="Create a new cover in Kept" onclick={remix}>
          <Icon name="shuffle" size={16} />Remix{latest ? '' : ' cover'}
        </button>
      {:else}
        <button
          class="regenerate"
          aria-label={playlist ? 'Regenerate playlist cover' : 'Regenerate album cover'}
          title="Regenerate cover"
          onclick={regenerate}
        >
          <Icon name="reset" size={18} />Regenerate cover
        </button>
      {/if}
    </div>
  {/if}
{/snippet}
<AlbumView
  {takeFocus}
  inert={player.visOpen || !!player.view}
  className={preferences || reviewing || reviewedAsset ? '' : 'compact'}
  {palette}
  label={`${tile.title} details`}
  onkeydown={keys}
  {onscroll}
>
  {#snippet header()}
    <div class="album-header">
      <div class="header-row">
        <button class="icon-btn back" onclick={onclose} aria-label="Back to music">
          <Icon name="back" size={16} />
        </button>
        {#if collapsed}<span
            class="compact-title"
            aria-hidden="true"
            transition:fly={{ y: 12, duration: prefersReducedMotion.current ? 0 : 200 }}
          >
            {tile.title}
          </span>{/if}
        <div class="menu-anchor">
          <button
            bind:this={menuTrigger}
            class="icon-btn menu-trigger"
            aria-label={playlist ? 'Playlist menu' : 'Album menu'}
            title={playlist ? 'Playlist menu' : 'Album menu'}
            aria-expanded={actions}
            aria-controls="album-actions"
            aria-haspopup="menu"
            onclick={toggleActions}
          >
            <Icon name="more-vertical" size={16} />
          </button>
          {#if actions}<div
              class="action-menu"
              id="album-actions"
              role="menu"
              aria-label={playlist ? 'Playlist actions' : 'Album actions'}
              use:keyboardScope={actionKeys}
            >
              {#if phone.current && tile.available}
                <button role="menuitem" onclick={playOnly}>Play only this {tile.kind}</button>
              {/if}
              <button
                role="menuitem"
                disabled={!tracks.some((track) => track.available)}
                onclick={() => {
                  void addCollection(tile)
                  actions = false
                }}
              >
                Add to queue
              </button>
              {#if !playlist}<button
                  role="menuitem"
                  onclick={() => {
                    preferences = !preferences
                    actions = false
                    menuTrigger?.focus({ preventScroll: true })
                  }}
                >
                  Album preferences &amp; Dig tags
                </button>{/if}
              {#if similarOffered}<button
                  role="menuitem"
                  onclick={() => {
                    actions = false
                    menuTrigger?.focus({ preventScroll: true })
                    void findSimilarAlbums(tile)
                  }}
                >
                  More like this
                </button>{/if}
              {#if reviewable}<button
                  role="menuitem"
                  onclick={() => {
                    preferences = false
                    reviewing = !reviewing
                    reviewedTrack = undefined
                    actions = false
                    menuTrigger?.focus({ preventScroll: true })
                  }}
                >
                  Album details &amp; changes
                </button>{/if}
              {#if session.admin}<button role="menuitem" onclick={() => openOverlay('share')}>Share</button>{/if}
              <button role="menuitem" onclick={() => openOverlay('visualizer')}>Visualizer</button>
            </div>{/if}
        </div>
      </div>
    </div>
  {/snippet}
  {#snippet artwork()}
    <div class="art-stack" class:editing={preferences || reviewing || !!reviewedAsset}>
      {#if tile.kind !== 'artist' && canGenerate() && (current || !coverUrl)}
        <div class="generated detail-cover">
          <img
            alt="Generated cover for {tile.title}"
            decoding="async"
            {@attach generatedCover(tile.id, tile.title, 'player', coverImage.url, tile.cover)}
          />
        </div>
      {:else if coverImage.url && !coverImage.failed}
        <img
          bind:this={original}
          class="detail-cover"
          class:provider-cover={tile.source !== 'local'}
          src={coverImage.url}
          alt="{tile.title} cover"
          onerror={(event) => {
            if (!artworkActive) return
            if (event.currentTarget.getAttribute('src') !== coverImage.url) return
            coverImage =
              coverImage.url !== tile.cover ? { url: tile.cover, failed: false } : { ...coverImage, failed: true }
          }}
        />
      {:else}<div class="no-art detail-cover" role="img" aria-label="Artwork unavailable for {tile.title}">
          {tile.title}
        </div>{/if}
      {#if !phone.current}{@render editionControls()}{/if}
      {#if preferences}
        <div class="tag-panel" bind:this={tagPanel}>
          <AlbumTraits {tile} />
          <button
            class="done"
            onclick={() => {
              if (startTagging) onclose()
              else {
                preferences = false
                menuTrigger?.focus({ preventScroll: true })
              }
            }}
          >
            {startTagging ? 'Back to Dig' : 'Done'}
          </button>
        </div>
      {/if}
      {#if reviewing && reviewable}<AlbumReview
          albumId={tile.rawId}
          title={tile.title}
        />{#if trackReviewable}<AlbumSuggestions albumId={tile.rawId} title={tile.title} />{/if}{/if}
      {#if reviewedAsset && trackReviewable}<TrackReview
          assetId={reviewedAsset}
          title={reviewedTitle}
          onclose={closeTrackReview}
        />{/if}
    </div>
  {/snippet}
  <div class="heading">
    <h1 bind:this={heading}>{tile.title}</h1>
    <div class="heading-meta">
      <p class="artist">{tile.sub}</p>
      {#if providerFor(tile.source)?.state.info.open}
        <button
          class="provider-link"
          onclick={() =>
            providerFor(tile.source)
              ?.bridge()
              ?.open?.({ kind: tile.kind, id: tile.rawId })
              .catch((reason) => {
                error = reason.message
              })}
        >
          Open in {providerName(tile.source)} ↗
        </button>
      {/if}
      {#if genreYear}<p class="genre-year">{genreYear}</p>{/if}
    </div>
  </div>
  <div class="actions">
    {#if loading || tracks.some((track) => track.available)}<CollectionPlayback
        collection={tile}
        onplay={() => {
          void pick(tile)
        }}
      />{/if}
    <button
      class="toggle favorite"
      aria-pressed={info.favorite}
      aria-label={info.favorite ? 'Remove from favorites' : 'Add to favorites'}
      title={info.favorite ? 'Remove from favorites' : 'Add to favorites'}
      aria-busy={starStatus === 'pending'}
      aria-disabled={starStatus === 'pending'}
      onclick={() => updateFavorite(!info.favorite)}
    >
      <Icon name="star" size={16} />
    </button>
    <!-- shuffle is the player's own order, so Play starts shuffled; there is no repeat mode in the player yet, so no repeat control -->
    <button
      class="toggle"
      aria-pressed={player.order === 'shuffle'}
      aria-label="Shuffle"
      title="Shuffle"
      onclick={() => setOrder(player.order === 'shuffle' ? 'normal' : 'shuffle', grid)}
    >
      <Icon name="shuffle" size={16} />
    </button>
    {#if phone.current}
      <button
        class="toggle search-tracks"
        aria-expanded={searchOpen}
        aria-label={searchOpen ? 'Close track search' : 'Find a track'}
        onclick={toggleTrackSearch}
      >
        <Icon name={searchOpen ? 'close' : 'search'} />
      </button>
    {/if}
    {#if !phone.current || searchOpen || query}
      <label class="track-search">
        <Icon name="search" size={16} /><input
          bind:this={trackSearch}
          aria-label="Search tracks"
          onfocus={keepAlbum}
          placeholder={tile.kind === 'playlist' ? 'Search playlist' : 'Search album'}
          bind:value={query}
        />
      </label>
    {/if}
  </div>
  {#if starStatus === 'failed' || starStatus === 'local'}
    <p role="status" class="notice">
      {starStatus === 'failed'
        ? 'Saved here. Couldn’t sync with the server.'
        : 'This device has a different favorite setting.'}
      <button onclick={() => updateFavorite(info.favorite)}>Sync to server</button>
      {#if canAdoptFavorite(tile)}
        <button onclick={() => useServerFavorite(tile, (favorite) => saveMetadata(tile.id, { favorite }))}>
          Use server
        </button>
      {/if}
    </p>
  {/if}
  {#if phone.current && !preferences && !reviewing && !reviewedAsset}{@render editionControls()}{/if}
  {#if similarShown}<SimilarLane />{/if}
  <div class="track-list">
    {#if error}<p class="notice" role="alert">
        {error} <button onclick={() => retryRevision++}>Retry loading tracks</button>
      </p>{/if}
    {#if loading && !tracks.length}<p class="notice" role="status">Loading tracks…</p>{/if}
    {#each shown as { track, index } (`${index}:${track.id}`)}
      {@const current = collectionTrackIsCurrent(tile, tracks, index)}
      {@const soundId = matches && localSong(track)}
      {@const ranges = soundId ? matches?.ranges[soundId] : undefined}
      {@const duration = (soundId ? matches?.durations?.[soundId] : undefined) ?? track.duration}
      {@const identity = playlist
        ? `${track.title} — ${track.artist || 'Unknown artist'}, track ${index + 1}`
        : track.title}
      <div
        class="track-row"
        class:highlighted={track.id === selectedTrack}
        {@attach track.id === selectedTrack ? highlight : undefined}
        class:playlist
        class:current
        class:editing-track={reviewedTrack?.id === track.id}
      >
        <button
          class="track"
          disabled={!track.available}
          aria-label={track.available
            ? (current && player.playing ? 'Pause ' : 'Play ') + identity
            : identity + ' · ' + unavailableLabel(track)}
          onclick={() => listen(index)}
        >
          <span class="number">
            {#if current && player.playing}<Icon name="listening" size={16} />
            {:else if current}<Icon name="play" size={16} />
            {:else}{index + 1}{/if}
          </span>
          <span class="track-name">
            {track.title}{#if track.artist && (tile.kind === 'playlist' || track.artist !== tile.sub)}<span
                class="track-artist"
              >
                {playlist ? '' : ' · '}{track.artist}
              </span>{/if}{#if !track.available}<span class="unavailable">{unavailableLabel(track)}</span>{/if}
          </span>
          <span class="duration">{fmt(track.duration)}</span>
        </button>
        {#if ranges && duration}
          <TrackMatches
            {ranges}
            {duration}
            title={identity}
            disabled={!track.available}
            onjump={(offset) => listen(index, offset)}
          />
        {:else if matches}
          <span class="unindexed" title="Sound analysis unavailable">—</span>
        {/if}
        {#if trackReviewable && track.catalogRef?.kind === 'asset'}<button
            class="track-add"
            aria-pressed={reviewedTrack?.id === track.id}
            aria-label="Details and suggestions for {track.title}"
            title="Details & suggestions"
            onclick={(event) => reviewTrack(track, event.currentTarget)}
          >
            <Icon name="info" size={16} />
          </button>{/if}
        <button
          class="track-add"
          disabled={!track.available}
          aria-label="Add {identity} to queue"
          title="Add to queue"
          onclick={() => enqueue([{ ...track, playbackOrigin: tile }])}
        >
          <Icon name="plus" size={16} />
        </button>
      </div>
    {/each}
    {#if !shown.length && !loading && !error}
      <p class="notice" role="status">
        {#if query}
          No tracks match your search.
          <button
            onclick={() => {
              query = ''
              trackSearch?.focus({ preventScroll: true })
            }}
          >
            Clear filter
          </button>
        {:else}
          No music tracks in this collection.
        {/if}
      </p>
    {/if}
  </div>
  {#if tracks.length}<p class="album-count">
      {tracks.length}{' '}{tracks.length === 1 ? 'song' : 'songs'} • {total(totalSeconds)}{#if loading}
        · Loading…{/if}
    </p>{/if}
</AlbumView>

<style>
  .favorite[aria-busy='true'] {
    opacity: 0.6;
    cursor: progress;
  }

  button {
    font: inherit;
    color: inherit;
    cursor: pointer;
  }
  button:disabled {
    opacity: 0.4;
    cursor: default;
  }
  .album-header {
    padding: 32px 32px 0;
  }
  .header-row {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .icon-btn {
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    flex-shrink: 0;
    padding: 0;
    border: 0;
    border-radius: 10px;
    background: transparent;
  }
  .icon-btn:hover {
    background: var(--play-line);
  }
  .back {
    border: 1px solid var(--play-line);
    background: color-mix(in srgb, var(--play-text) 12%, transparent);
  }
  .menu-anchor {
    position: relative;
    margin-left: auto;
  }
  .action-menu {
    position: absolute;
    right: 0;
    top: calc(100% + 6px);
    width: min(255px, calc(100vw - 32px));
    box-sizing: border-box;
    z-index: 1;
    background: var(--play-bar);
    padding: 6px;
    border: 1px solid var(--play-line);
    box-shadow: var(--menu-shadow);
    border: 1px solid var(--play-line);
    border-radius: var(--ui-radius);
    max-height: calc(100dvh - var(--botbar, 80px) - 100px);
    overflow-y: auto;
  }
  .action-menu button {
    display: block;
    width: 100%;
    min-height: 40px;
    padding: 8px 12px;
    border: 0;
    background: transparent;
    text-align: left;
  }
  .action-menu button:hover {
    background: var(--play-line);
  }
  .compact-title {
    min-width: 0;
    font-size: 18px;
    line-height: 28px;
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .heading {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
    padding-top: 32px;
  }
  h1 {
    margin: 0;
    font-size: 30px;
    line-height: 36px;
    font-weight: 700;
    overflow-wrap: anywhere;
  }
  .provider-link {
    background: transparent;
    border: 0;
    padding: 6px 0;
    color: var(--play-text);
    text-decoration: underline;
  }
  .heading-meta {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .artist {
    flex: 1 1 0;
    min-width: 0;
    margin: 0;
    font-size: 18px;
    line-height: 28px;
    font-weight: 500;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .genre-year {
    flex: 1 1 0;
    min-width: 0;
    margin: 0;
    text-align: right;
    font-size: 14px;
    line-height: 20px;
    color: var(--play-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .actions {
    display: flex;
    align-items: center;
    gap: 16px;
    padding-top: 32px;
  }
  .toggle {
    display: grid;
    place-items: center;
    min-width: 36px;
    height: 36px;
    padding: 0 10px;
    border: 0;
    border-radius: 10px;
    background: transparent;
  }
  .toggle:hover {
    background: var(--play-line);
  }
  .toggle[aria-pressed='true'] {
    color: var(--play-accent);
    background: var(--play-line);
  }
  .track-search {
    display: flex;
    gap: 6px;
    align-items: center;
    flex: 1 1 0;
    min-width: 0;
    max-width: 288px;
    height: 36px;
    margin-left: auto;
    box-sizing: border-box;
    padding: 0 10px;
    border: 1px solid var(--play-line);
    border-radius: 10px;
    color: var(--play-muted);
  }
  .track-search:focus-within {
    border-color: var(--play-accent);
  }
  .track-search input:focus {
    outline: none;
  }
  .track-search input {
    background: transparent;
    border: 0;
    color: var(--play-text);
    font: 400 14px/20px var(--ui-font);
    width: 100%;
    min-width: 0;
  }
  .track-search input::placeholder {
    color: var(--play-muted);
    opacity: 1;
  }
  .track-list {
    container-type: inline-size;
    margin-top: 32px;
  }
  .track-row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px;
    border-bottom: 1px solid var(--play-line);
  }
  .unindexed {
    width: clamp(150px, 27cqw, 260px);
    margin-inline: 6px;
    color: var(--play-muted);
    text-align: center;
  }
  @container (max-width: 580px) {
    .unindexed {
      display: none;
    }
    .track-row:has(:global(.track-matches)) {
      flex-wrap: wrap;
      row-gap: 0;
    }
  }
  .track-row:first-child {
    border-top: 1px solid var(--play-line);
  }
  .track-row.highlighted,
  .track-row.editing-track,
  .track-row:hover,
  .track-row:focus-within,
  .track-row.current {
    background: var(--play-line);
  }
  .track {
    flex: 1;
    min-width: 0;
    display: grid;
    grid-template-columns: 24px minmax(0, 1fr) auto;
    gap: 8px;
    align-items: center;
    min-height: 32px;
    border: 0;
    background: transparent;
    padding: 0;
    text-align: left;
  }
  .number {
    display: grid;
    place-items: center;
    min-width: 24px;
    color: var(--play-muted);
    font-size: 14px;
    font-variant-numeric: tabular-nums;
  }
  .current .number {
    color: var(--play-text);
  }
  .track-name {
    min-width: 0;
    font-size: 16px;
    line-height: 24px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .track:disabled {
    opacity: 0.75;
  }
  .unavailable {
    display: block;
    font-size: 13px;
    line-height: 18px;
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .track-artist,
  .unavailable {
    color: var(--play-muted);
  }
  .duration {
    color: var(--play-text);
    font-size: 16px;
    line-height: 24px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .track-add {
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    flex-shrink: 0;
    padding: 0;
    border: 0;
    border-radius: 10px;
    background: transparent;
  }
  .track-add:hover,
  .track-add[aria-pressed='true'] {
    background: var(--play-line);
  }
  .album-count {
    margin: 32px 0 0;
    font-size: 14px;
    line-height: 20px;
  }
  .notice button {
    min-height: 44px;
    padding: 8px 12px;
    color: var(--play-text);
    font: inherit;
    background: transparent;
    border: 1px solid var(--play-line);
    border-radius: var(--ui-radius);
    cursor: pointer;
  }
  .notice button:hover {
    background: var(--play-line);
  }
  .notice {
    overflow-wrap: anywhere;
    color: var(--play-muted);
    margin: 16px 0 0;
    line-height: 1.6;
  }
  .art-stack {
    width: 100%;
    margin: auto 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 16px;
    min-width: 0;
  }
  .detail-cover {
    display: block;
    width: min(100%, calc(100dvh - var(--botbar, 60px) - 64px));
    aspect-ratio: 1;
    object-fit: contain;
    border-radius: 2px;
  }
  .generated {
    position: relative;
    background: var(--cover-blank);
  }
  .generated img {
    display: block;
    width: 100%;
    height: 100%;
    border-radius: inherit;
  }
  @media (min-width: 701px) {
    .art-stack:not(.editing):has(.editions) .detail-cover {
      width: min(100%, calc(100dvh - var(--botbar, 60px) - 124px));
    }
    .art-stack:not(.editing) .detail-cover.provider-cover {
      width: auto;
      max-width: min(100%, calc(100dvh - var(--botbar, 60px) - 124px));
    }
  }
  .editing .editions {
    display: none;
  }
  .editions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: 2px;
    font-size: 13px;
  }
  .editions button {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 44px;
    padding: 0 12px;
    border: 0;
    border-radius: 24px;
    background: var(--play-line);
    color: inherit;
    font: inherit;
    cursor: pointer;
  }
  .editions img {
    width: 24px;
    height: 24px;
    object-fit: cover;
    border-radius: 3px;
  }
  .editions .step {
    width: 44px;
    padding: 0;
    background: transparent;
  }
  .next {
    transform: rotate(180deg);
  }
  .editions span {
    min-width: 4em;
    text-align: center;
    font-variant-numeric: tabular-nums;
  }
  .editions button:disabled {
    opacity: 0.35;
    cursor: default;
  }
  .editions button:hover:not(:disabled),
  .editions button[aria-pressed='true'] {
    box-shadow: inset 0 0 0 1px currentColor;
  }
  .editions .remix,
  .editions .regenerate {
    color: var(--play-surface);
    background: var(--play-text);
    font-weight: 600;
  }
  @media (max-width: 380px) {
    .editions img {
      display: none;
    }
    .editions button {
      padding: 0 8px;
    }
  }
  .editing.art-stack {
    margin: 0;
  }
  .editing .detail-cover {
    width: min(128px, 18dvh);
    height: auto;
  }
  .editing .no-art {
    display: none;
  }
  .tag-panel {
    width: 100%;
    scroll-margin-top: 80px;
  }
  .done {
    min-height: 44px;
    padding: 0 14px;
    border: 1px solid var(--play-line);
    background: var(--play-bar);
    border-radius: var(--ui-radius);
  }
  .playlist .track-artist {
    display: block;
    font-size: 13px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  @media (min-width: 1200px) {
    .track-add {
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 0 6px;
      width: auto;
      font-size: 13px;
    }
    .track-add::after {
      content: 'Queue';
    }
    .track-add[aria-pressed]::after {
      content: 'Details';
    }
  }
  .no-art.detail-cover {
    display: grid;
    place-items: end center;
    background: var(--cover-blank);
    padding: 24px;
    box-sizing: border-box;
    text-align: center;
    overflow-wrap: anywhere;
  }
  @media (max-width: 700px) {
    .album-header {
      padding: calc(8px + env(safe-area-inset-top)) 16px 8px;
    }
    .heading {
      padding-top: 8px;
      justify-content: center;
    }
    .heading-meta {
      flex-wrap: wrap;
      gap: 2px;
    }
    .genre-year,
    .artist {
      flex-basis: 100%;
      text-align: left;
    }
    .track-list {
      margin-top: 12px;
    }
    .track {
      min-height: 44px;
    }
    .track-search input {
      font-size: 16px;
    }
    .search-tracks {
      margin-left: auto;
    }
    .actions :global(button.collection-play) {
      min-height: 44px;
    }
    h1 {
      text-wrap: balance;
      font-size: 18px;
      line-height: 24px;
    }
    .artist {
      font-size: 15px;
      line-height: 22px;
    }
    .actions {
      flex-wrap: wrap;
      gap: 8px;
      padding-top: 16px;
    }
    .track-search {
      order: 5;
      flex-basis: 100%;
      max-width: none;
    }
    .icon-btn,
    .toggle {
      min-width: 44px;
      min-height: 44px;
    }
    .track-search {
      height: 44px;
    }
    .track-add {
      width: 44px;
      height: 44px;
    }
    .editing .detail-cover {
      width: 64px;
    }
    .detail-cover {
      width: 96px;
      height: 96px;
    }
    .editions {
      margin-top: 12px;
      justify-content: space-between;
    }
    .editions button:only-child {
      margin-inline: auto;
    }
    .art-stack:not(.editing) {
      padding-top: 8px;
    }
    .track-row {
      padding: 8px 4px;
    }
  }
</style>
