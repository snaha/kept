<script lang="ts">
  import { generatedCover, trackSleeve } from './sleeves.svelte'
  import { control } from './control-client.svelte'
  import { keyboardScope } from './keyboard'
  import { onMount, tick, untrack, type Snippet } from 'svelte'
  import { artworkFocusScope } from './artwork-focus'
  import { wideQueue } from './queue-layout'
  import { canDiscoverMusic, grid } from './library.svelte'
  import QueueCover from './queue-cover.svelte'
  import Icon from './ui/icon.svelte'
  import {
    loadRemainingQueue,
    jumpRandom,
    jump,
    moveQueue,
    removeQueue,
    replayHistory,
    toggle,
    player,
  } from './player.svelte'
  import {
    listeningHistory,
    loadHistory,
    clearHistory,
    historyTrack,
    searchHistory,
    retryHistory,
  } from './listening-history.svelte'
  let historyInput = $state<HTMLInputElement>()
  let historyQuery = $state('')
  let searchTimer: ReturnType<typeof setTimeout> | undefined
  onMount(() => () => clearTimeout(searchTimer))
  const recent = $derived(listeningHistory.entries)
  let closeButton: HTMLButtonElement
  let wasDocked = wideQueue.current
  $effect(() => {
    const docked = wideQueue.current
    const active = document.activeElement
    if (
      wasDocked &&
      !docked &&
      !document.querySelector('dialog[open]') &&
      (active === document.body || active?.closest('.browse, .scroll, .library-select-menu'))
    ) {
      closeButton.focus({ preventScroll: true })
    }
    wasDocked = docked
  })
  const playedAt = (time: number) =>
    new Date(time).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  let { onclose, options }: { onclose: () => void; options: Snippet } = $props()
  let listElement = $state<HTMLDivElement>()
  // The sleeve is 48px, plus 8px padding on each side and a divider.
  const ROW_HEIGHT = 65
  const OVERSCAN = 8
  const SMALL_QUEUE = 80
  let viewportHeight = $state(0)
  let scrollTop = $state(0)
  const windowSize = $derived(Math.ceil(viewportHeight / ROW_HEIGHT) + 2 * OVERSCAN)
  const first = $derived(
    player.queue.length <= SMALL_QUEUE
      ? 0
      : Math.max(0, Math.min(player.queue.length - windowSize, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN)),
  )
  // Keep the focused occurrence mounted when the user scrolls past it.
  let focusedId = $state<string>()
  const focused = $derived(focusedId ? player.queue.findIndex((song) => song.queueEntryId === focusedId) : -1)
  const end = $derived(
    player.queue.length <= SMALL_QUEUE ? player.queue.length : Math.min(player.queue.length, first + windowSize),
  )
  const rows = $derived.by(() => {
    const indices = Array.from({ length: end - first }, (_, offset) => first + offset)
    if (focused >= 0) {
      if (focused < first) indices.unshift(focused)
      else if (focused >= end) indices.push(focused)
    }
    return indices
  })
  const bottomGap = $derived(player.queue.length - (rows.at(-1) ?? -1) - 1)
  async function focusTrack(index: number, direction = 1) {
    const list = listElement
    if (!list || player.queueTab !== 'queue') return
    while (player.queue[index] && !player.queue[index].available) index += direction
    if (!player.queue[index]) return
    if (index < first || index >= end) {
      list.scrollTop = index * ROW_HEIGHT
      scrollTop = list.scrollTop
      await tick()
    }
    if (list.isConnected && player.queueTab === 'queue')
      list.querySelector<HTMLButtonElement>(`[data-queue-index="${index}"]`)?.focus()
  }
  const canDig = $derived(canDiscoverMusic())
  const tabScroll: Partial<Record<'queue' | 'history', number>> = {}
  // Enqueue, replay and the playback menu can also switch tabs.
  let previousTab = player.queueTab
  $effect.pre(() => {
    const tab = player.queueTab
    if (tab === previousTab) return
    untrack(() => {
      const menu = openActionId ? document.getElementById(openActionId) : undefined
      if (menu) dismissActions(menu, false)
      openActionId = ''
      tabScroll[previousTab] = listElement?.scrollTop ?? 0
      if (tab === 'queue') scrollTop = tabScroll.queue ?? 0
      focusedId = undefined
      previousTab = tab
    })
    void tick().then(() => {
      if (player.queueTab === tab && listElement?.isConnected) listElement.scrollTop = tabScroll[tab] ?? 0
    })
  })
  const nativePopovers =
    typeof HTMLElement.prototype.showPopover === 'function' && typeof HTMLElement.prototype.hidePopover === 'function'
  let openActionId = $state('')
  const actionTrigger = (id: string) => document.querySelector<HTMLElement>(`[data-actions-for="${id}"]`)
  function positionMenu(menu: HTMLElement) {
    const trigger = actionTrigger(menu.id)
    if (!trigger) return
    const bounds = trigger.getBoundingClientRect()
    menu.style.left = `${Math.max(8, Math.min(innerWidth - 168, bounds.right - 160))}px`
    menu.style.top = `${Math.max(8, Math.min(innerHeight - 164, bounds.bottom + 4))}px`
  }
  function positionActions(event: ToggleEvent) {
    if (event.newState === 'open') positionMenu(event.currentTarget as HTMLElement)
  }
  function dismissActions(menu: HTMLElement, restoreFocus = true) {
    if (nativePopovers) menu.hidePopover()
    if (openActionId === menu.id) openActionId = ''
    if (restoreFocus) actionTrigger(menu.id)?.focus({ preventScroll: true })
  }
  async function toggleFallbackActions(id: string) {
    if (nativePopovers) return
    if (openActionId === id) {
      openActionId = ''
      return
    }
    openActionId = id
    await tick()
    const menu = document.getElementById(id)
    if (!menu || openActionId !== id) return
    positionMenu(menu)
    menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true })
  }
  function closeActions(event: MouseEvent) {
    const menu = (event.currentTarget as HTMLElement).closest<HTMLElement>('[data-queue-actions]')
    if (menu) dismissActions(menu)
  }
  function actionKeys(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      dismissActions(event.currentTarget as HTMLElement)
      return
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    event.stopPropagation()
    const items = [...(event.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
    const index = items.indexOf(document.activeElement as HTMLButtonElement)
    items[
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? items.length - 1
          : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
    ]?.focus()
  }
  function listen(index: number) {
    if (index === player.index && player.song?.id === player.queue[index]?.id) void toggle()
    else jump(index)
  }
  const fmt = (s = 0) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
  function close() {
    onclose()
    player.topHidden = true
  }
  $effect(() => {
    if (player.queueTab === 'history' && window.musicHistory) {
      const refresh = () => untrack(() => void searchHistory(listeningHistory.query, false, true))
      refresh()
      if (window.desktop?.rustEngine) return window.musicCatalog?.onChange(refresh)
    }
  })
  onMount(() => {
    loadHistory()
    historyQuery = listeningHistory.query
  })
</script>

<svelte:window
  onclick={(event) => {
    if (
      nativePopovers ||
      !openActionId ||
      (event.target instanceof Element && event.target.closest('[data-queue-actions], [data-actions-for]'))
    )
      return
    const menu = document.getElementById(openActionId)
    if (menu) dismissActions(menu, false)
  }}
/>

<section
  id="player-view"
  class="now-playing"
  class:docked={wideQueue.current}
  class:artwork-view={!wideQueue.current}
  aria-label="Now playing and queue"
  {@attach artworkFocusScope}
  use:keyboardScope={(event) => {
    if (event.defaultPrevented) return
    if (
      (event.target as HTMLElement).closest('.select-song') &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      ['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)
    ) {
      event.preventDefault()
      event.stopPropagation()
      if (player.queueTab === 'queue') {
        const index = Number((event.target as HTMLElement).closest<HTMLElement>('.select-song')?.dataset.queueIndex)
        const last = player.queue.length - 1
        const direction = event.key === 'End' || event.key === 'ArrowUp' ? -1 : 1
        void focusTrack(event.key === 'Home' ? 0 : event.key === 'End' ? last : index + direction, direction)
        return
      }
      const tracks = [...(event.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('.select-song')]
      const index = tracks.indexOf(document.activeElement as HTMLButtonElement)
      const next =
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? tracks.length - 1
            : Math.max(0, Math.min(tracks.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))
      tracks[next]?.focus()
      return
    }
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    if (player.shortcutsOpen) {
      player.shortcutsOpen = false
      return
    }
    const expanded = openActionId ? document.getElementById(openActionId) : null
    if (expanded) dismissActions(expanded)
    else close()
  }}
>
  <header>
    <button bind:this={closeButton} class="detail-icon" onclick={close} aria-label="Close now playing">
      <Icon name="close" />
    </button>
    <div
      class="list-tabs"
      role="tablist"
      tabindex="-1"
      aria-label="Player views"
      onkeydown={(event) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
        event.preventDefault()
        event.stopPropagation()
        player.queueTab =
          event.key === 'Home'
            ? 'queue'
            : event.key === 'End'
              ? 'history'
              : player.queueTab === 'queue'
                ? 'history'
                : 'queue'
        requestAnimationFrame(() => document.getElementById(`player-tab-${player.queueTab}`)?.focus())
      }}
    >
      <button
        id="player-tab-queue"
        role="tab"
        aria-selected={player.queueTab === 'queue'}
        aria-controls="player-track-list"
        tabindex={player.queueTab === 'queue' ? 0 : -1}
        onclick={() => (player.queueTab = 'queue')}
      >
        Playing next <span
          title={player.queueTotal > player.queue.length
            ? `${player.queue.length} ready · more load as you listen`
            : undefined}
        >
          {player.queueTotal}{player.fillingQueue && player.queueTotal === player.queue.length ? '…' : ''}
        </span>
      </button>
      <button
        id="player-tab-history"
        role="tab"
        aria-selected={player.queueTab === 'history'}
        aria-controls="player-track-list"
        tabindex={player.queueTab === 'history' ? 0 : -1}
        onclick={() => (player.queueTab = 'history')}
      >
        {control.active ? 'Phone history' : 'History'} <span>{listeningHistory.total}</span>
      </button>
    </div>
    {@render options()}
  </header>
  <div
    class="list"
    bind:this={listElement}
    bind:clientHeight={viewportHeight}
    onscroll={(event) => {
      if (player.queueTab === 'queue') scrollTop = event.currentTarget.scrollTop
    }}
    aria-label={player.queueTab === 'history' ? 'Recently played tracks' : 'Queued tracks'}
  >
    <div
      id="player-track-list"
      aria-busy={player.queueTab === 'history' ? listeningHistory.loading : player.fillingQueue}
      role="tabpanel"
      aria-labelledby={`player-tab-${player.queueTab}`}
    >
      {#if player.queueTab === 'history'}
        <div class="history-heading">
          <span class="history-loading" role="status">
            {listeningHistory.loading ? 'Loading…' : ''}
          </span>{#if recent.length}<button class="clear-history" onclick={clearHistory}>Clear history</button>{/if}
        </div>
        {#if window.musicHistory}
          <input
            bind:this={historyInput}
            class="history-search"
            type="search"
            aria-label="Search listening history"
            placeholder="Search songs, artists, albums or playlists"
            bind:value={historyQuery}
            oninput={() => {
              clearTimeout(searchTimer)
              searchTimer = setTimeout(() => void searchHistory(historyQuery), 180)
            }}
          />
        {/if}
        {#if listeningHistory.skipped}
          <p role="status" class="empty">
            Some listening history could not be saved. <button
              class="clear-history"
              onclick={() => {
                listeningHistory.skipped = false
                historyInput?.focus({ preventScroll: true })
              }}
            >
              Dismiss
            </button>
          </p>
        {/if}
        {#if listeningHistory.error}<p role="status" class="empty">
            {listeningHistory.error} <button class="clear-history" onclick={retryHistory}>Retry</button>
          </p>{/if}
        {#if !recent.length && !listeningHistory.loading && !listeningHistory.error}
          <p class="empty" role="status">
            {#if historyQuery}
              No plays match your search.
              <button
                class="clear-history"
                onclick={() => {
                  clearTimeout(searchTimer)
                  historyQuery = ''
                  void searchHistory('')
                  historyInput?.focus({ preventScroll: true })
                }}
              >
                Clear filter
              </button>
            {:else}
              Songs you play will appear here with the album or playlist they came from.
            {/if}
          </p>
        {/if}
        {#each recent as entry (entry.id)}
          {@const song = historyTrack(entry.context.queue[entry.index])}
          {@const sleeve = trackSleeve(song)}
          {@const origin = song.playbackOrigin || entry.context.origin}
          <!-- In Control mode the computer resolves catalog tracks itself, whatever the phone could reach. -->
          {@const playable = song.available || (control.active && song.catalogRef?.kind === 'asset')}
          <div class="song">
            <button
              class="select-song recent-song"
              onclick={() => replayHistory(entry)}
              disabled={!playable}
              aria-label="Play {song.title} from {origin?.title || song.album || 'your queue'}"
            >
              {#if sleeve}<img
                  class="history-cover"
                  alt=""
                  decoding="async"
                  {@attach generatedCover(sleeve.id, sleeve.title, 'tile', song.cover)}
                />{:else if song.cover}<img class="history-cover" src={song.cover} alt="" loading="lazy" />{:else}<span
                  class="history-cover placeholder"
                  aria-hidden="true"
                ></span>{/if}
              <span class="t">
                {song.title}<small>{song.artist}</small><small>
                  {origin
                    ? `${origin.kind === 'playlist' ? 'Playlist' : origin.kind === 'album' ? 'Album' : 'Artist'} · ${origin.title}`
                    : song.album || 'Queue'} · {song.source}{playable ? '' : ' · unavailable'}
                </small>
              </span>
              <time datetime={new Date(entry.playedAt).toISOString()}>{playedAt(entry.playedAt)}</time>
            </button>
          </div>
        {/each}
        {#if listeningHistory.hasMore}<button
            class="clear-history"
            disabled={listeningHistory.loading}
            onclick={() => void searchHistory(historyQuery, true)}
          >
            Load older plays
          </button>{/if}
      {:else}
        {#if !player.queue.length}<div class="empty queue-empty">
            <strong>What’s playing next?</strong>
            <p>Add songs or albums from your library, or dig up a surprise.</p>
            <button class="dig-up" disabled={!canDig} onclick={() => jumpRandom(grid, { replaceScope: true })}>
              <Icon name="dig" size={16} />Dig up songs
            </button>
          </div>{/if}
        {#each rows as i, offset (player.queue[i].queueEntryId)}
          {@const song = player.queue[i]}
          {@const gap = i - (rows[offset - 1] ?? -1) - 1}
          {#if gap}<div aria-hidden="true" style:height="{gap * ROW_HEIGHT}px"></div>{/if}
          {@const actionId = `queue-actions-${song.queueEntryId}`}
          <div
            class="song"
            style:height="{ROW_HEIGHT}px"
            class:current={i === player.index}
            onfocusin={() => (focusedId = song.queueEntryId)}
            onfocusout={() => (focusedId = undefined)}
          >
            <button
              class="select-song"
              data-queue-index={i}
              onclick={() => listen(i)}
              disabled={!song.available}
              aria-label="{i === player.index && (player.playing || player.pending) ? 'Pause' : 'Play'} {song.title}"
              aria-current={i === player.index ? 'true' : undefined}
            >
              <span class="thumb">
                {#key song.cover}
                  <QueueCover
                    sleeve={trackSleeve(song)}
                    cover={song.cover}
                    label={song.album || song.title}
                    position={i + 1}
                    current={i === player.index}
                  />
                {/key}
                {#if i === player.index && player.pending}
                  <span class="pending" aria-label="Connecting playback">
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="2"
                      aria-hidden="true"
                    >
                      <circle cx="12" cy="12" r="7" stroke-dasharray="24 20" />
                    </svg>
                  </span>
                {:else if i === player.index && player.playing && !player.suspended}
                  <span class="playing"><Icon name="listening" /></span>
                {/if}
              </span>
              <span class="t">
                {song.title}<small>
                  {song.artist}{song.album ? ` — ${song.album}` : ''}{song.available ? '' : ' · unavailable'}
                </small>
              </span>
              <span class="d">{fmt(song.duration)}</span>
            </button>
            <button
              class="track-menu"
              popovertarget={nativePopovers ? actionId : undefined}
              data-actions-for={actionId}
              aria-label="Actions for {song.title}"
              aria-haspopup="menu"
              aria-expanded={openActionId === actionId}
              aria-controls={actionId}
              onclick={() => void toggleFallbackActions(actionId)}
            >
              <Icon name="more" />
            </button>
            <div
              class="queue-actions"
              id={actionId}
              data-queue-actions
              popover={nativePopovers ? 'auto' : undefined}
              hidden={!nativePopovers && openActionId !== actionId}
              role="menu"
              aria-label="Actions for {song.title}"
              onbeforetoggle={positionActions}
              ontoggle={(event) => {
                if (event.newState === 'open') {
                  openActionId = event.currentTarget.id
                  event.currentTarget
                    .querySelector<HTMLButtonElement>('button:not(:disabled)')
                    ?.focus({ preventScroll: true })
                } else if (openActionId === event.currentTarget.id) openActionId = ''
              }}
              use:keyboardScope={actionKeys}
            >
              <button
                role="menuitem"
                onclick={(event) => {
                  moveQueue(i, i - 1)
                  closeActions(event)
                }}
                disabled={i === 0}
                aria-label="Move {song.title} up"
              >
                Move up
              </button>
              <button
                role="menuitem"
                onclick={(event) => {
                  moveQueue(i, i + 1)
                  closeActions(event)
                }}
                disabled={i === player.queue.length - 1}
                aria-label="Move {song.title} down"
              >
                Move down
              </button>
              <button
                role="menuitem"
                onclick={(event) => {
                  closeActions(event)
                  const removed = i
                  removeQueue(removed)
                  void tick().then(() => {
                    if (!listElement?.isConnected || player.queueTab !== 'queue') return
                    const following = player.queue.findIndex((song, index) => index >= removed && song.available)
                    const target = following >= 0 ? following : player.queue.findLastIndex((song) => song.available)
                    if (target >= 0) void focusTrack(target)
                    else document.getElementById('player-tab-queue')?.focus({ preventScroll: true })
                  })
                }}
                aria-label="Remove {song.title}"
              >
                Remove
              </button>
            </div>
          </div>
        {/each}
        {#if bottomGap}
          <div aria-hidden="true" style:height="{bottomGap * ROW_HEIGHT}px"></div>
        {/if}
        {#if player.queueTotal > player.queue.length}
          <p class="queue-more">
            More songs load as you listen.
            {#if player.canLoadRemaining}<button class="load-more" onclick={loadRemainingQueue}>
                Load all songs
              </button>{/if}
          </p>
        {:else if player.partialQueue}
          <p class="queue-more">This queue is incomplete. Only the loaded songs are available.</p>
        {/if}
      {/if}
    </div>
  </div>
</section>

<style>
  button {
    color: inherit;
    font: inherit;
    cursor: pointer;
  }
  button:disabled {
    opacity: 0.45;
    cursor: default;
  }
  button:focus-visible {
    outline: 2px solid var(--play-accent);
    outline-offset: -2px;
  }
  .now-playing {
    --play-text: var(--ui-text);
    --play-muted: var(--ui-text-muted);
    --play-line: #ffffff19;
    --play-bar: var(--ui-surface);
    --play-accent: var(--ui-accent);
    position: fixed;
    inset: 0 0 var(--botbar, 68px);
    z-index: 7;
    display: flex;
    flex-direction: column;
    min-width: 0;
    box-sizing: border-box;
    background: var(--ui-chrome);
    color: var(--play-text);
    font: 14px/1.4 var(--ui-font);
  }
  .docked {
    left: auto;
    bottom: 0;
    width: var(--queue-width);
    border-left: 1px solid var(--play-line);
    /* Keep the dock on its own layer. Chromium otherwise leaves stale seek
       labels in History when the playback bar shrinks beside the dock. */
    will-change: opacity;
  }
  header {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 8px 12px;
  }
  header :global(.detail-icon) {
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    padding: 0;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: inherit;
    cursor: pointer;
  }
  header :global(.detail-icon:hover) {
    background: var(--play-line);
  }
  .list {
    container-type: inline-size;
    flex: 1;
    min-height: 0;
    padding: 8px 12px 16px;
    overflow-y: auto;
    overflow-anchor: none;
    overscroll-behavior: contain;
    scrollbar-width: thin;
    scrollbar-color: var(--play-line) transparent;
  }
  .thumb {
    position: relative;
    display: grid;
    place-items: center;
    width: 48px;
    height: 48px;
    background: var(--play-line);
  }
  .playing,
  .thumb .pending {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    color: white;
    background: #0008;
  }
  .dig-up {
    display: inline-flex;
    gap: 6px;
    align-items: center;
    margin-top: 16px;
    padding: 8px 12px;
    border: 0;
    border-radius: 8px;
    color: #111;
    background: var(--play-accent);
  }
  @media (prefers-reduced-motion: no-preference) {
    .now-playing {
      animation: arrive 160ms var(--ui-ease);
    }
    @keyframes arrive {
      from {
        opacity: 0.6;
        transform: translateX(10px);
      }
    }
  }
  .list-tabs {
    display: flex;
    flex: 1;
    padding: 2px;
    border: 1px solid var(--play-line);
    border-radius: 9px;
  }
  .list-tabs button {
    display: flex;
    flex: 1 1 50%;
    justify-content: center;
    gap: 4px;
    align-items: center;
    padding: 6px 2px;
    min-height: 34px;
    font-size: 13px;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: var(--play-muted);
    font-weight: 550;
  }
  .list-tabs button span {
    color: var(--play-muted);
    font-size: 12px;
    font-weight: 400;
    font-variant-numeric: tabular-nums;
  }
  .list-tabs button[aria-selected='true'] {
    color: var(--play-text);
    background: var(--play-line);
  }
  .load-more {
    color: var(--play-text, inherit);
    text-decoration: underline;
    padding: 6px;
  }
  .queue-more {
    color: var(--play-muted);
    text-align: center;
    font-size: 13px;
  }
  @media (prefers-reduced-motion: no-preference) {
    .list-tabs button,
    .song {
      transition:
        background-color 120ms ease-out,
        color 120ms ease-out;
    }
  }
  .list-tabs button:hover {
    color: var(--play-text);
  }
  .song {
    box-sizing: border-box;
    display: flex;
    align-items: center;
    border-bottom: 1px solid var(--play-line);
    gap: 4px;
    position: relative;
  }
  .song.current,
  .song:hover,
  .song:focus-within {
    background: var(--play-line);
  }
  .select-song {
    border: 0;
    background: transparent;
    display: grid;
    grid-template-columns: 48px minmax(0, 1fr) auto;
    gap: 8px;
    min-height: 64px;
    align-items: center;
    flex: 1;
    min-width: 0;
    padding: 8px 4px;
    text-align: left;
  }
  .t,
  .t small {
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .t {
    font-size: 15px;
    font-weight: 600;
  }
  .t small {
    display: block;
    font-size: 13px;
    color: var(--play-muted);
    font-weight: 400;
    margin-top: 3px;
  }
  .d {
    color: var(--play-muted);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
  }
  .track-menu {
    display: grid;
    place-items: center;
    flex-shrink: 0;
    width: 40px;
    min-height: 40px;
    padding: 0;
    background: transparent;
    border: 0;
    border-radius: 4px;
  }
  .track-menu:hover {
    background: var(--play-line);
  }
  .queue-actions {
    position: fixed;
    margin: 0;
    border: 0;
    color: var(--play-text);
    font: inherit;
    z-index: 9;
    width: 160px;
    box-sizing: border-box;
    background: var(--play-bar);
    padding: 6px;
    box-shadow: 0 8px 24px #0003;
    border-radius: 4px;
  }
  .queue-actions button {
    display: block;
    width: 100%;
    text-align: left;
    border: 0;
    background: transparent;
    padding: 10px 12px;
    min-height: 44px;
  }
  .queue-actions button:hover,
  .clear-history:hover {
    background: var(--play-line);
  }
  .history-search {
    width: 100%;
    box-sizing: border-box;
    min-height: 40px;
    margin-bottom: 8px;
    padding: 8px 10px;
    font: inherit;
    color: var(--play-text);
    background: transparent;
    border: 1px solid var(--play-line);
    border-radius: 10px;
  }
  .history-search:focus {
    outline: none;
    border-color: var(--play-accent);
  }
  .history-search::placeholder {
    color: var(--play-muted);
    opacity: 1;
  }
  .history-loading {
    color: var(--play-muted);
    font-size: 12px;
  }
  .history-heading {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 8px;
  }
  .clear-history {
    border: 0;
    background: transparent;
    color: var(--play-muted);
    font-size: 12px;
    min-height: 44px;
    padding: 8px;
    border-radius: 4px;
  }
  .recent-song {
    grid-template-columns: 44px minmax(0, 1fr) auto;
  }
  .history-cover {
    width: 44px;
    height: 44px;
    object-fit: contain;
    border-radius: 2px;
  }
  .placeholder {
    background: var(--cover-blank);
  }
  time {
    color: var(--play-muted);
    font-size: 12px;
    max-width: 100px;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  .pending {
    display: grid;
    place-items: center;
  }
  .pending svg {
    animation: spin 900ms linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .pending svg {
      animation: none;
    }
  }
  #player-track-list:has(.queue-empty) {
    height: 100%;
  }
  .queue-empty {
    display: grid;
    place-content: center;
    justify-items: center;
    box-sizing: border-box;
    min-height: 100%;
    padding: 24px;
    text-align: center;
    border: 1px dashed var(--play-line);
    border-radius: 10px;
  }
  .queue-empty strong {
    color: var(--play-text);
  }
  .queue-empty p {
    max-width: 32ch;
    margin: 8px auto 0;
  }
  .empty {
    color: var(--play-muted);
    line-height: 1.6;
  }
  @media (max-width: 700px) {
    header :global(.detail-icon) {
      width: 44px;
      height: 44px;
    }
    .list-tabs button {
      min-height: 44px;
    }
  }
  @container (max-width: 440px) {
    .recent-song {
      grid-template-columns: 36px minmax(0, 1fr);
    }
    .history-cover {
      width: 36px;
      height: 36px;
    }
    time {
      grid-column: 2;
      max-width: none;
      text-align: left;
    }
  }
  @media (max-width: 700px) {
    .select-song {
      padding: 8px 4px;
      gap: 8px;
    }
    .track-menu {
      width: 44px;
      min-height: 44px;
    }
    .history-search {
      min-height: 44px;
    }
  }
</style>
