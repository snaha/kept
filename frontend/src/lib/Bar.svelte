<script lang="ts">
  import { moment, type Moment } from './moments'
  import Notification from './notification.svelte'
  import { hasRemix, generatedCover, trackSleeve } from './sleeves.svelte'
  import { phone } from './mobile.svelte'
  import { control } from './control-client.svelte'
  import SpotifyOutput from './spotify-output.svelte'
  import { spotify } from './spotify.svelte'
  import MobileOutput from './mobile-output.svelte'
  import MobileSong from './mobile-song.svelte'
  import Icon from './ui/icon.svelte'
  import Slider from './ui/slider.svelte'
  import { tick } from 'svelte'
  import { session } from './api.svelte'
  import {
    canSeek,
    checkPlayback,
    leavePlayback,
    jumpRandom,
    next,
    prev,
    player,
    seek,
    setOrder,
    setAvoidDuplicates,
    setVolume,
    toggle,
    type Order,
  } from './player.svelte'
  import { pick, canDiscoverMusic, playDisplayed, grid, library, tileIdOf } from './library.svelte'
  import Queue from './Queue.svelte'
  import { artworkPalette, fallbackPalette } from './artwork-palette'
  let palette = $state(fallbackPalette)
  const ANNOUNCE_DELAY_MS = 1500
  let announceWait = $state(false)
  $effect(() => {
    announceWait = false
    if (!player.pending || player.error) return
    const timer = setTimeout(() => {
      announceWait = true
    }, ANNOUNCE_DELAY_MS)
    return () => clearTimeout(timer)
  })

  const playingCover = $derived(
    player.song?.cover || player.song?.playbackOrigin?.cover || player.song?.albumInfo?.cover || '',
  )
  const sleeve = $derived(player.song && trackSleeve(player.song))
  const print = $derived(sleeve && (!playingCover || hasRemix(sleeve.id)) ? sleeve : undefined)
  let thumbnail = $derived(playingCover)
  function coverFailed(event: Event & { currentTarget: Element }) {
    if (event.currentTarget.getAttribute('src') !== thumbnail) return
    const fallback = player.song?.playbackOrigin?.cover
    thumbnail = thumbnail === playingCover && fallback !== thumbnail ? fallback || '' : ''
  }
  $effect(() => {
    const cover = player.song?.source === 'local' ? playingCover : ''
    let active = true
    if (!cover) palette = fallbackPalette
    artworkPalette(cover).then((value) => {
      if (active) palette = value
    })
    return () => {
      active = false
    }
  })
  import Share from './Share.svelte'
  let {
    hidden,
    onshowinlibrary,
    onmoment,
  }: { onmoment?: (seed: Moment) => void; hidden: boolean; onshowinlibrary?: () => void } = $props()
  // publish the bar height so the song list can pad for it
  const pausedMoment = $derived(
    onmoment && !player.playing && !player.pending && !player.error ? moment(player.song, player.time) : undefined,
  )
  let barHeight = $state(0)
  $effect(() => {
    document.documentElement.style.setProperty('--botbar', `${barHeight}px`)
  })
  const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
  // random picks songs from the albums the grid shows
  // icons after VLC's: an arrow into a stop bar for in order, crossing arrows for shuffle; a die for random, which VLC lacks
  const ORDERS: Record<Order, string> = { normal: 'In order', shuffle: 'Shuffle queue', random: 'Random from the grid' }
  // Playback options live in the expanded player header; the bottom menu toggles that view.
  let menuTop = $state(70)
  let menu = $state(false),
    key = $state<HTMLElement>(),
    panel = $state<HTMLElement>()
  function focusMenu(last = false) {
    const items = panel?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')
    ;(last ? items?.[items.length - 1] : items?.[0])?.focus()
  }
  function positionMenu() {
    menuTop = (key?.getBoundingClientRect().bottom || 64) + 6
  }
  async function openMenu(last = false) {
    menu = true
    await tick()
    positionMenu()
    focusMenu(last)
  }
  function menuKeys(e: KeyboardEvent) {
    const items = [...panel!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
    const index = items.indexOf(document.activeElement as HTMLButtonElement)
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      menu = false
      key?.focus()
    } else if (['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
      e.preventDefault()
      e.stopPropagation()
      const next =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? items.length - 1
            : (index + (['ArrowDown', 'ArrowRight'].includes(e.key) ? 1 : -1) + items.length) % items.length
      items[next]?.focus()
    } else if (e.key === 'Tab') {
      menu = false
      key?.focus()
    }
  }
  function onclick(e: MouseEvent) {
    const t = e.target as Node
    if (menu && !key?.contains(t) && !panel?.contains(t)) menu = false
  }
  // a menu item that opens a view hands the screen to it
  function revealPlayer() {
    player.queueOpen = !player.queueOpen
  }
  // Desktop opens the playback origin. A phone also links to the track's own album.
  function resolveCollection(useOrigin: boolean) {
    const song = player.song
    if (!song) return undefined
    const origin = useOrigin ? (song.playbackOrigin ?? song.albumInfo) : song.albumInfo
    const shown = tileIdOf(origin?.id ?? song.albumId)
    const existing = library.tiles.find((tile) => tile.id === shown)
    if (existing) return existing
    if (origin) return { sub: song.artist ?? '', count: 0, available: true, ...origin }
    const prefix = 'local:album:'
    if (song.source !== 'local' || !song.albumId?.startsWith(prefix)) return undefined
    return {
      id: song.albumId,
      rawId: song.albumId.slice(prefix.length),
      source: 'local' as const,
      kind: 'album' as const,
      title: song.album || 'Album',
      sub: song.artist ?? '',
      cover: song.cover,
      count: 0,
      available: song.available,
    }
  }
  const playingAlbum = $derived(resolveCollection(true))
  const songAlbum = $derived(playingAlbum?.kind === 'album' ? playingAlbum : resolveCollection(false))
  const songOpen = $derived(player.view === 'now-playing')
  $effect(() => {
    if (songOpen && (!phone.current || !player.song || player.queueOpen)) player.view = ''
  })
  function toggleArtwork() {
    if (!phone.current) return showAlbum()
    if (!player.song) return
    player.queueOpen = false
    player.viewFrom = 'bottom'
    player.view = songOpen ? '' : 'now-playing'
  }
  const artworkAvailable = $derived(phone.current ? !!player.song : !!playingAlbum)
  const showingCollection = $derived(!!playingAlbum && library.details?.id === playingAlbum.id)
  const barLabel = $derived(
    phone.current && player.song
      ? `${songOpen ? 'Close' : 'Open'} now playing · ${player.song.title}`
      : playingAlbum
        ? `${showingCollection ? 'Close' : 'Show'} ${playingAlbum.kind} · ${playingAlbum.title}`
        : player.song
          ? 'Collection unavailable'
          : 'Nothing playing',
  )
  function showAlbum() {
    // Only the queue key toggles the sidebar, even while metadata is loading.
    if (!playingAlbum) return
    if (showingCollection) {
      library.details = undefined
      return
    }
    player.queueOpen = false
    player.view = ''
    library.showPlayingDetails(playingAlbum)
  }
  $effect(() => {
    // A track without a linked collection leaves the last album open until the next known one.
    if (!library.followingPlayback || !playingAlbum || showingCollection) return
    // Capture focus before the keyed album is removed and the browser falls back to the body.
    library.showPlayingDetails(playingAlbum, !!document.activeElement?.closest('#album-view'))
  })
  $effect(() => {
    if (!player.queueOpen) menu = false
  })
  function share() {
    player.viewFrom = 'bottom'
    player.queueOpen = false
    player.view = player.view === 'share' ? '' : 'share'
    menu = false
  }
  function visualize() {
    player.visOpen = true
    menu = false
  }
  const discover = $derived(!player.song && !player.queue.length)
  const selected = $derived(phone.current && discover ? library.details : undefined)
  const discoverLabel = $derived(selected ? `Play ${selected.kind}` : 'Play current view')
  const canDiscover = $derived(selected ? selected.available : canDiscoverMusic())
  function playOrDiscover() {
    if (!discover) void toggle()
    else if (selected) void pick(selected)
    else if (player.order === 'random') jumpRandom(grid, { replaceScope: true })
    else void playDisplayed()
  }
  const volume = $derived(player.volume)
  let output = $state<MobileOutput>()
  const volumeSupported = true
  let rememberedLocal = 100
  function mute() {
    if (volume > 0) {
      rememberedLocal = volume
      setVolume(0)
    } else setVolume(rememberedLocal)
  }
  let scrub = $state<{
    pointer: number
    entry: string | undefined
    fraction: number
    expanded: boolean
  }>()
  const seekable = $derived(canSeek())
  $effect(() => {
    if (scrub && (!seekable || scrub.expanded !== songOpen || scrub.entry !== player.song?.queueEntryId))
      scrub = undefined
  })
  const displayedTime = $derived(
    scrub && scrub.entry === player.song?.queueEntryId ? scrub.fraction * player.duration : player.time,
  )
  const SEEK_STEP_SECONDS = 10
  function seekKeys(event: KeyboardEvent) {
    if (!seekable || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    event.stopPropagation()
    const step = event.key === 'ArrowLeft' ? -SEEK_STEP_SECONDS : SEEK_STEP_SECONDS
    seek(event.key === 'Home' ? 0 : event.key === 'End' ? 1 : (player.time + step) / player.duration)
  }
  function fractionAt(event: PointerEvent & { currentTarget: HTMLElement }) {
    const bounds = event.currentTarget.getBoundingClientRect()
    return Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width))
  }
</script>

<svelte:window
  {onclick}
  onresize={() => {
    if (menu) void tick().then(positionMenu)
  }}
/>

{#if session.api}
  <div class="playback-world" style={palette}>
    {#snippet timeline()}
      <div
        class="progress"
        role="slider"
        aria-disabled={!seekable}
        tabindex={seekable ? 0 : -1}
        aria-label="Seek"
        aria-valuemin={0}
        aria-valuemax={player.duration || 0}
        aria-valuenow={Math.min(displayedTime, player.duration || 0)}
        aria-valuetext={`${fmt(displayedTime)} of ${fmt(player.duration)}`}
        onpointerdown={(event) => {
          if (!event.isPrimary || event.button !== 0 || !seekable) return
          event.currentTarget.setPointerCapture(event.pointerId)
          scrub = {
            expanded: songOpen,
            pointer: event.pointerId,
            entry: player.song?.queueEntryId,
            fraction: fractionAt(event),
          }
        }}
        onpointermove={(event) => {
          if (scrub?.pointer === event.pointerId) scrub.fraction = fractionAt(event)
        }}
        onpointercancel={(event) => {
          if (scrub?.pointer === event.pointerId) scrub = undefined
        }}
        onlostpointercapture={(event) => {
          if (scrub?.pointer === event.pointerId) scrub = undefined
        }}
        onpointerup={(event) => {
          if (scrub?.pointer !== event.pointerId) return
          const entry = scrub.entry
          scrub = undefined
          if (entry === player.song?.queueEntryId) void seek(fractionAt(event))
        }}
        onkeydown={seekKeys}
      >
        <span class="seek-times">
          <span>{fmt(displayedTime)}</span><span>−{fmt(Math.max(0, player.duration - displayedTime))}</span>
        </span>
        <i style:width="{player.duration ? (displayedTime / player.duration) * 100 : 0}%"></i>
      </div>
    {/snippet}
    {#if songOpen}
      <MobileSong album={songAlbum} origin={playingAlbum} cover={thumbnail} {print} onerror={coverFailed}>
        <div class="song-seek">{@render timeline()}</div>
      </MobileSong>
    {/if}
    {#if player.queueOpen}<Queue onclose={() => (player.queueOpen = false)}>
        {#snippet options()}
          <button
            class="detail-icon"
            bind:this={key}
            onclick={() => {
              if (menu) menu = false
              else void openMenu()
            }}
            onkeydown={(e) => {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault()
                void openMenu(e.key === 'ArrowUp')
              }
            }}
            aria-label="Playback options"
            aria-haspopup="menu"
            aria-expanded={menu}
            aria-controls="playback-options"
          >
            <Icon name="more" />
          </button>
        {/snippet}
      </Queue>{/if}
    {#if player.view === 'share'}<Share from={player.viewFrom} onclose={() => (player.view = '')} />{/if}
    <div
      id="playback-options"
      class="menu-panel"
      style:--options-top={`${menuTop}px`}
      class:open={menu}
      role="menu"
      aria-label="Playback options"
      aria-hidden={!menu}
      inert={!menu}
      bind:this={panel}
      onkeydown={menuKeys}
    >
      {#if session.admin}<button
          role="menuitem"
          tabindex={menu ? 0 : -1}
          class:on={player.view === 'share'}
          onclick={share}
        >
          Share
        </button>{/if}
      <button
        role="menuitem"
        tabindex={menu ? 0 : -1}
        onclick={() => {
          player.queueTab = 'history'
          player.queueOpen = true
          menu = false
        }}
      >
        Recently played
      </button>
      {#if onshowinlibrary}<button
          aria-label="Show in library"
          role="menuitem"
          tabindex={menu ? 0 : -1}
          disabled={!player.song?.albumId}
          onclick={() => {
            menu = false
            onshowinlibrary?.()
          }}
        >
          Show in library <span aria-hidden="true">L</span>
        </button>{/if}
      <button role="menuitem" tabindex={menu ? 0 : -1} onclick={visualize}>Visualizer</button>
      <button
        role="menuitem"
        tabindex={menu ? 0 : -1}
        onclick={() => {
          player.shortcutsOpen = true
          menu = false
        }}
      >
        Keyboard shortcuts <span aria-hidden="true">?</span>
      </button>
      <span class="rule"></span>
      <!-- stays open after a jump, so it can be pressed again right away -->
      <button role="menuitem" tabindex={menu ? 0 : -1} onclick={() => jumpRandom(grid, { replaceScope: true })}>
        Play a random song
      </button>
      <span class="orders" role="group" aria-label="Play order">
        {#each Object.entries(ORDERS) as [o, label] (o)}
          <button
            role="menuitemradio"
            tabindex={menu ? 0 : -1}
            aria-checked={player.order === o}
            aria-label={label}
            title={label}
            class:on={player.order === o}
            onclick={() => setOrder(o as Order, grid)}
          >
            <svg
              viewBox="0 0 24 24"
              width="20"
              height="20"
              aria-hidden="true"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              {#if o === 'normal'}<path d="M3 12h13M12 8l4 4-4 4M20 6v12" />
              {:else if o === 'shuffle'}<path
                  d="M3 7h2.5c5.5 0 7.5 10 13 10H21M3 17h2.5c2.3 0 3.9-1.8 5.2-4M13.3 11c1.3-2.2 2.9-4 5.2-4H21M18 4l3 3-3 3M18 14l3 3-3 3"
                />
              {:else}<rect x="4" y="4" width="16" height="16" rx="3" />
                {#each [[8.5, 8.5], [15.5, 8.5], [12, 12], [8.5, 15.5], [15.5, 15.5]] as [cx, cy] (`${cx}${cy}`)}<circle
                    {cx}
                    {cy}
                    r="1.1"
                    fill="currentColor"
                    stroke="none"
                  />{/each}
              {/if}
            </svg>
            <span>{label}</span>
            <svg
              class="order-check"
              viewBox="0 0 24 24"
              width="18"
              height="18"
              fill="none"
              stroke="currentColor"
              stroke-width="1.7"
              aria-hidden="true"
            >
              <path d="m5 12 4 4L19 6" />
            </svg>
          </button>
        {/each}
        {#if player.order === 'shuffle'}
          <button
            role="menuitemcheckbox"
            aria-checked={player.avoidDuplicates}
            tabindex={menu ? 0 : -1}
            title="Play each track once, even if it appears in several playlists"
            class:on={player.avoidDuplicates}
            onclick={() => setAvoidDuplicates(!player.avoidDuplicates)}
          >
            <span>Avoid duplicate songs</span>
            <svg
              class="order-check"
              viewBox="0 0 24 24"
              width="18"
              height="18"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              aria-hidden="true"
            >
              <path d="m5 12 4 4L19 6" />
            </svg>
          </button>
        {/if}
      </span>
    </div>
    {#if player.error}
      <Notification title="Playback error" state="failed" expanded>
        <p class="playback-status" role="alert">{player.error}</p>
        {#snippet actions()}
          {#if phone.current && control.active && !control.host}
            <button class="primary" onclick={() => output?.open()}>Audio output</button>
          {:else}
            <button
              class="primary"
              onclick={() => {
                player.viewFrom = 'right'
                player.view = 'settings'
              }}
            >
              Settings
            </button>
          {/if}
          <button onclick={() => (player.error = '')} aria-label="Dismiss playback message">Close</button>
        {/snippet}
      </Notification>
    {:else if player.transportNotice}
      <Notification title="Playback control" state="failed" expanded>
        <p role="status">{player.transportNotice}</p>
        {#snippet actions()}
          <button onclick={() => (player.transportNotice = '')}>Close</button>
        {/snippet}
      </Notification>
    {:else if player.checking}
      <Notification className="playback-status" state="running" title={player.checking} expanded>
        {#snippet actions()}
          <button class="primary" onclick={checkPlayback}>Check again</button>
          <button onclick={leavePlayback}>Leave playback alone</button>
        {/snippet}
      </Notification>
    {:else if player.requesting || player.randomRequesting}
      <Notification className="playback-status" state="running" title="Loading tracks…" />
    {/if}
    <div
      class="bar library-bar"
      class:phone={phone.current}
      class:discover
      class:hidden={!phone.current &&
        hidden &&
        discover &&
        !canDiscover &&
        !player.queueOpen &&
        !player.view &&
        !menu &&
        !player.pending &&
        !player.error}
      class:lit={player.queueOpen || !!player.view || menu || !!library.details}
      bind:clientHeight={barHeight}
      role="group"
      aria-label="Playback bar"
    >
      <div class="bar-content">
        <button
          class="bar-toggle"
          onclick={toggleArtwork}
          aria-label={barLabel}
          title={!phone.current && player.song ? barLabel : undefined}
          aria-disabled={!artworkAvailable}
          tabindex={artworkAvailable ? 0 : -1}
          aria-expanded={phone.current ? songOpen : showingCollection}
          aria-controls={phone.current ? 'mobile-song' : 'album-view'}
        ></button>
        {#if player.song}
          <span class="left">
            {#if print}
              <img alt="" decoding="async" {@attach generatedCover(print.id, print.title, 'bar', playingCover)} />
            {:else if thumbnail}<img src={thumbnail} alt="" onerror={coverFailed} />
            {:else}<span class="cover-fallback" aria-hidden="true"></span>{/if}
            <span class="meta">
              <b>{player.song.title}</b>
              <span>
                <span class="playback-wait" role="status">
                  {announceWait ? 'Waiting for playback…' : ''}
                </span>{#if !announceWait}{player.song.artist}{#if player.song.album}{' · '}{player.song
                      .album}{/if}{/if}
              </span>
              {#if pausedMoment && !phone.current}
                <button
                  class="more-moment"
                  aria-label="More like this moment"
                  title="Search Dig using up to the last 15 seconds"
                  onclick={() => {
                    if (pausedMoment) onmoment?.(pausedMoment)
                  }}
                >
                  ≈ More like this moment
                </button>
              {/if}
            </span>
          </span>
        {:else}
          <span class="left"></span>
        {/if}
        {#if pausedMoment && phone.current}
          <button
            class="more-moment compact"
            aria-label="More like this moment"
            title="Search the last 15 seconds"
            onclick={() => {
              if (pausedMoment) onmoment?.(pausedMoment)
            }}
          >
            ≈ Dig
          </button>
        {/if}
        <span class="ctl">
          <span class="btns">
            <button onclick={prev} disabled={!player.song} aria-label="Previous track" aria-keyshortcuts="ArrowLeft">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
                <path d="M5 5h2v14H5zM19 5v14L8 12z" />
              </svg>
            </button>
            <button
              class="primary"
              aria-busy={player.pending}
              onclick={playOrDiscover}
              disabled={discover && !canDiscover}
              aria-label={discover ? discoverLabel : player.playing || player.pending ? 'Pause' : 'Play'}
            >
              <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
                {#if player.pending}<circle
                    cx="12"
                    cy="12"
                    r="7"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-dasharray="24 20"
                  />{:else if player.playing}<path d="M7 5h4v14H7zM14 5h4v14h-4z" />{:else}<path
                    d="m8 4 13 8-13 8z"
                  />{/if}
              </svg>
              {#if discover}<span class="dig-caption">{discoverLabel}</span>{/if}
            </button>
            <button onclick={next} disabled={!player.song} aria-label="Next track" aria-keyshortcuts="ArrowRight">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
                <path d="M17 5h2v14h-2zM5 5l11 7-11 7z" />
              </svg>
            </button>
          </span>
        </span>
        {#if phone.current}
          <MobileOutput bind:this={output} {mute} />
        {:else if spotify.connected && spotify.info.devices && (player.song?.source === 'spotify' || (!player.song && !spotify.deviceId))}
          {#key spotify.account}<SpotifyOutput />{/key}
        {:else}
          <div class="volume" title={`Volume ${volume}%`}>
            <button onclick={mute} disabled={!volumeSupported} aria-label={volume === 0 ? 'Unmute' : 'Mute'}>
              <Icon name={volume === 0 ? 'mute' : 'volume'} />
            </button>
            <Slider
              type="single"
              min={0}
              max={100}
              step={1}
              value={volume}
              onValueChange={setVolume}
              disabled={!volumeSupported}
              aria-label="Local playback volume"
            />
          </div>
        {/if}
        <button
          class="key"
          class:down={player.queueOpen}
          onclick={revealPlayer}
          aria-expanded={player.queueOpen}
          aria-controls="player-view"
          aria-keyshortcuts="q"
          aria-label="Queue and history"
          title={player.queueOpen ? 'Close queue and recently played' : 'Open queue and recently played'}
        >
          {#if player.queueOpen}<Icon name="close" />{:else}<svg
              viewBox="0 0 24 24"
              width="20"
              height="20"
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
              aria-hidden="true"
            >
              <path d={phone.current ? 'M3 5h18M3 11h10M3 17h8M16 11l6 4-6 4z' : 'M4 7h16M4 12h16M4 17h16'} />
            </svg>{/if}
        </button>
        {#if player.song && !songOpen}{@render timeline()}{/if}
      </div>
    </div>
  </div>
{/if}

<style>
  .playback-world {
    color: var(--play-text);
    font-family: var(--ui-font);
  }
  .bar {
    position: fixed;
    left: 0;
    right: var(--sidebar, 0px);
    bottom: 0;
    z-index: 8;
    background: var(--ui-chrome);
    color: #fff;
    font: 12px/1.4 var(--ui-font);
    transition: opacity 180ms ease-out;
    --play-text: #fff;
    --play-muted: #b6b6b6;
    --play-accent: #eee;
    --play-bar: #121212;
    --play-line: #ffffff24;
  }
  .bar-content {
    position: relative;
    display: flex;
    align-items: center;
    height: calc(80px + env(safe-area-inset-bottom, 0px));
    padding: 0 16px env(safe-area-inset-bottom, 0px);
    gap: 16px;
  }
  .bar.hidden:not(:hover):not(:focus-within) {
    opacity: 0;
    pointer-events: none;
  }
  .bar:focus-within {
    opacity: 1;
    pointer-events: auto;
  }
  .bar button {
    border: 0;
    color: inherit;
    font: inherit;
    cursor: pointer;
    background: transparent;
    border-radius: 4px;
  }
  .bar button:not(.bar-toggle):hover,
  .bar .key.down {
    background: #ffffff18;
  }
  .bar button:disabled {
    opacity: 0.35;
    cursor: default;
  }
  .bar button:focus-visible,
  .progress:focus-visible {
    outline: 2px solid #eee;
    outline-offset: -3px;
  }
  .bar .bar-toggle {
    position: absolute;
    top: 0;
    left: 50%;
    transform: translateX(-50%);
    z-index: 0;
    width: calc(100vw - var(--sidebar));
    height: 100%;
    padding: 0;
    border-radius: 0;
  }
  .bar .bar-toggle[aria-disabled='true'] {
    cursor: default;
  }
  .bar-toggle[aria-disabled='false']:is(:hover, :focus-visible) + .left .meta b {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .bar-toggle[aria-disabled='false']:active + .left {
    opacity: 0.76;
  }
  .bar .left,
  .bar .volume,
  .bar .key {
    position: relative;
    z-index: 1;
  }
  .bar .left,
  .ctl,
  .volume {
    pointer-events: none;
  }
  .bar .btns button,
  .volume button,
  .volume :global([data-slot='slider']) {
    pointer-events: auto;
  }
  .bar .left {
    flex: 1;
    min-width: 0;
    max-width: calc(50% - min(14%, 180px) - 72px);
    display: flex;
    align-items: center;
    align-self: stretch;
    gap: 8px;
    padding: 0 8px;
    margin-left: -16px;
    text-align: left;
  }
  .bar .more-moment {
    pointer-events: auto;
    position: relative;
    z-index: 2;
    align-self: flex-start;
    font-size: 12px;
    font-weight: 600;
    color: var(--ui-accent);
    max-width: 100%;
    padding: 1px 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .bar .more-moment.compact {
    position: absolute;
    left: 56px;
    top: 50%;
    transform: translateY(-50%);
    height: 40px;
    width: 40px;
    border-radius: 8px;
    background: var(--play-line);
  }
  @media (max-width: 365px) {
    .bar .more-moment.compact {
      left: 6px;
      top: -20px;
      height: 26px;
      background: var(--ui-muted);
    }
  }
  .bar .more-moment:hover {
    text-decoration: underline;
  }
  .bar img,
  .cover-fallback {
    width: 64px;
    height: 64px;
    object-fit: cover;
    flex-shrink: 0;
    border-radius: 2px;
  }
  .cover-fallback {
    display: grid;
    place-items: center;
    background: var(--cover-blank);
  }
  .meta {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: 15px;
  }
  .meta b,
  .meta span {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .meta b {
    font-weight: 600;
  }
  .meta span {
    color: #ccc;
    font-size: 14px;
  }
  .ctl {
    position: absolute;
    z-index: 1;
    left: 50%;
    top: 6px;
    transform: translateX(-50%);
    display: grid;
    justify-items: center;
    gap: 5px;
  }
  .btns {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .discover .btns button:not(.primary) {
    display: none;
  }
  .dig-caption {
    position: absolute;
    top: 100%;
    padding-top: 6px;
    color: var(--play-text);
    font-size: 13px;
    white-space: nowrap;
  }
  .bar .btns button {
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    padding: 0;
  }

  .bar .btns .primary {
    width: 36px;
    height: 36px;
    border-radius: 10px;
    color: #111;
    background: var(--ui-accent);
  }
  @keyframes playback-pending {
    to {
      rotate: 1turn;
    }
  }
  .bar .btns .primary:hover:enabled {
    background: white;
  }
  .bar .btns .primary:focus-visible {
    outline-offset: 2px;
  }
  @media (prefers-reduced-motion: no-preference) {
    .primary[aria-busy='true'] svg {
      animation: playback-pending 1s linear infinite;
    }
    .bar button {
      transition: background-color 120ms ease-out;
    }
    .btns svg {
      transition: transform 140ms var(--ui-ease);
    }
    .btns button:active:enabled svg {
      transform: scale(0.86);
    }
  }
  .volume {
    margin-left: auto;
    display: flex;
    align-items: center;
    width: 120px;
    gap: 4px;
  }
  .volume button {
    display: grid;
    place-items: center;
    width: 36px;
    height: 40px;
    padding: 0;
    flex-shrink: 0;
  }
  .volume :global([data-slot='slider']) {
    flex: 1;
    width: auto;
    min-width: 0;
  }
  .volume :global([data-slot='slider-track']) {
    background: #555;
    height: 3px;
  }
  .volume :global([data-slot='slider-range']) {
    background: #eee;
  }
  .volume :global([data-slot='slider-thumb']) {
    background: #eee;
    border-color: #eee;
    width: 9px;
    height: 9px;
  }
  .bar .key {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    padding: 0;
    margin-right: -8px;
    flex-shrink: 0;
  }
  .bar .key svg {
    width: 20px;
    height: 20px;
  }
  .progress[aria-disabled='true'] {
    cursor: default;
    opacity: 0.6;
  }
  .progress {
    touch-action: none;
    user-select: none;
    --h: 2px;
    position: absolute;
    left: 0;
    right: 0;
    top: -9px;
    height: 18px;
    cursor: pointer;
    z-index: 1;
  }
  .progress::before {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    top: 9px;
    height: var(--h);
    background: #ffffff24;
  }
  .progress i {
    position: absolute;
    left: 0;
    top: 9px;
    height: var(--h);
    background: #bcbcbc;
  }
  .progress:hover,
  .progress:focus-visible {
    --h: 5px;
  }
  .progress:hover i,
  .progress:focus-visible i {
    background: #fff;
  }
  .seek-times {
    display: flex;
    justify-content: space-between;
    position: absolute;
    left: 16px;
    right: 16px;
    bottom: 14px;
    font-size: 11px;
    opacity: 0;
    pointer-events: none;
    font-variant-numeric: tabular-nums;
  }
  .seek-times span {
    background: #141414;
    padding: 2px 5px;
    border-radius: 2px;
  }
  .progress:hover .seek-times,
  .progress:focus-visible .seek-times {
    opacity: 1;
  }
  @media (min-width: 701px) {
    .progress {
      --h: 4px;
      top: 48px;
      height: 24px;
      width: min(28%, 360px, calc(100% - 510px));
      margin: auto;
    }
    .progress::before,
    .progress i {
      top: 50%;
      transform: translateY(-50%);
      border-radius: 4px;
    }
    .progress:focus-visible {
      outline-offset: 1px;
    }
    .seek-times {
      inset: 0 -62px;
      align-items: center;
      opacity: 1;
      font-size: 13px;
    }
    .seek-times span {
      background: transparent;
      padding: 0;
      min-width: 56px;
    }
    .seek-times span:first-child {
      text-align: right;
    }
  }
  .menu-panel {
    position: fixed;
    right: 12px;
    top: var(--options-top, 70px);
    z-index: 9;
    width: 250px;
    max-height: calc(100dvh - var(--botbar, 60px) - var(--options-top, 70px) - 16px);
    overflow-y: auto;
    box-sizing: border-box;
    padding: 8px;
    display: flex;
    flex-direction: column;
    gap: 4px;
    background: var(--play-bar);
    color: var(--play-text);
    font: 14px/1.4 var(--ui-font);
    border: 1px solid var(--play-line);
    border-radius: 6px;
    box-shadow: 0 10px 30px #0005;
    visibility: hidden;
    opacity: 0;
    pointer-events: none;
    transform: translateY(-4px);
    transition:
      opacity 140ms ease-out,
      transform 160ms var(--ui-ease),
      visibility 0s 140ms;
  }
  .menu-panel.open {
    visibility: visible;
    opacity: 1;
    pointer-events: auto;
    transform: none;
    transition-delay: 0s;
  }
  .menu-panel button {
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    min-height: 44px;
    box-sizing: border-box;
    padding: 10px 12px;
    border: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
    border-radius: 4px;
    cursor: pointer;
  }
  .menu-panel button:hover,
  .menu-panel button.on {
    background: var(--play-line);
  }
  .menu-panel button:focus-visible {
    outline: 2px solid var(--play-accent);
    outline-offset: -2px;
  }
  .rule {
    height: 1px;
    background: var(--play-line);
    margin: 4px 12px;
  }
  .orders {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .orders button svg {
    flex-shrink: 0;
  }
  .orders button span {
    flex: 1;
  }
  .order-check {
    visibility: hidden;
  }
  .on .order-check {
    visibility: visible;
  }
  .menu-panel button > span[aria-hidden] {
    margin-left: auto;
    color: var(--play-muted);
  }
  @media (max-width: 1100px) {
    .volume {
      width: 100px;
    }
    .bar .volume {
      margin-left: auto;
    }
  }
  :global(:root:has(.now-playing.docked)) .volume {
    width: 100px;
  }
  @media (max-width: 700px), (pointer: coarse) and (max-height: 500px) and (max-width: 999px) {
    .bar-content {
      height: calc(68px + env(safe-area-inset-bottom, 0px));
      padding: 0 8px env(safe-area-inset-bottom, 0px);
      gap: 4px;
    }
    .bar .left {
      max-width: none;
      padding: 0;
      margin: 0;
      font-size: 12px;
      gap: 8px;
    }
    .ctl {
      position: static;
      transform: none;
      gap: 0;
    }
    .discover .ctl {
      position: absolute;
      left: 8px;
      top: 50%;
      transform: translateY(-50%);
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .dig-caption {
      top: 50%;
      left: 100%;
      transform: translateY(-50%);
      padding: 0 0 0 8px;
      width: max-content;
      font-size: 12px;
      max-width: calc(100vw - 168px);
      white-space: normal;
    }
    .btns {
      gap: 0;
    }
    .bar .btns button,
    .bar .btns .primary {
      width: 44px;
      height: 44px;
    }
    .bar .key {
      margin: 0;
    }
    .menu-panel {
      width: min(280px, calc(100vw - 24px));
    }
  }
  .phone .bar-content {
    padding-inline: max(8px, env(safe-area-inset-left)) max(8px, env(safe-area-inset-right));
    gap: 0;
    justify-content: space-between;
  }
  .phone .left {
    flex: 0 0 44px;
    margin-right: clamp(0px, 100vw - 328px, 48px);
  }
  .phone img,
  .phone .cover-fallback {
    width: 44px;
    height: 44px;
    border-radius: 4px;
  }
  .phone .meta {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
  .phone .btns {
    gap: clamp(0px, 4vw - 12px, 14px);
  }
  .phone .btns .primary {
    width: 50px;
    height: 50px;
    border-radius: 50%;
  }
  .phone.discover .left {
    flex: 1;
    margin: 0;
  }
  .phone .progress {
    inset: -9px 0 auto;
    width: auto;
    height: 18px;
  }
  .phone .seek-times {
    opacity: 0;
  }
  .song-seek {
    padding: 6px 0 22px;
  }
  .song-seek .progress {
    position: relative;
    inset: auto;
    width: 100%;
    height: 48px;
    --h: 4px;
  }
  .song-seek .progress::before,
  .song-seek .progress i {
    top: 18px;
    border-radius: 4px;
  }
  .song-seek .progress i {
    background: var(--play-text);
  }
  .song-seek .progress i::after {
    content: '';
    position: absolute;
    right: -5px;
    top: -4px;
    width: 12px;
    height: 12px;
    background: inherit;
    border-radius: 50%;
  }
  .song-seek .seek-times {
    inset: 30px 0 auto;
    opacity: 1;
    color: var(--play-muted);
    font-size: 13px;
  }
  .song-seek .seek-times span {
    background: transparent;
    padding: 0;
  }
  @media (prefers-reduced-motion: reduce) {
    .bar,
    .menu-panel {
      transition: none;
      transform: none;
    }
  }
</style>
