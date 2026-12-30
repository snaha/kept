<script lang="ts">
  import NotificationStack, { provideNotifications } from './lib/notification-stack.svelte'
  import Notification from './lib/notification.svelte'
  import { onMount, tick, untrack } from 'svelte'
  import { connectLocalServer, restore, session } from './lib/api.svelte'
  import { mountCollections, library, BROWSE_MODES, pick, setMode, tileIdOf } from './lib/library.svelte'
  import { next, player, prev, toggle } from './lib/player.svelte'
  import { initProviders, providers } from './lib/providers.svelte'
  import { phone, mobileLibrary } from './lib/mobile.svelte'
  import { wideQueue } from './lib/queue-layout'
  import Bar from './lib/Bar.svelte'
  import Login from './lib/Login.svelte'
  import { startRuntime } from './lib/runtime'
  import { preferenceStatus } from './lib/preferences-status.svelte'
  import { retryPreferences, dismissPreferenceError } from './lib/preferences'
  import { catalog } from './lib/discovery.svelte'
  import { restoreFocusOnClose, wrapArtworkTab } from './lib/artwork-focus'
  import { toolbar } from './lib/ui-style.svelte'
  import { piLink } from './lib/pi-link'
  import { nativeSound } from './lib/native-sound'
  import Grid from './lib/Grid.svelte'
  import Visualizer from './lib/Visualizer.svelte'
  import { bg } from './lib/background.svelte'
  import Startup from './lib/Startup.svelte'
  import AssistantBar from './lib/assistant-bar.svelte'
  import { assistantAvailable, openAssistant } from './lib/assistant.svelte'
  import { desktop, initDesktop } from './lib/desktop.svelte'

  let ready = $state(false),
    idle = $state(false)
  let dismissedStartupWarning = $state('')
  let idleTimer: ReturnType<typeof setTimeout>

  onMount(() => {
    if (!window.desktop) restore().finally(() => (ready = true))
    return startRuntime()
  })
  onMount(initDesktop)
  onMount(() => initProviders(mountCollections))
  onMount(() => {
    wake()
    return () => clearTimeout(idleTimer)
  })
  $effect(() => {
    if (session.api) untrack(() => setMode('albums'))
  })
  const PAIR_REFRESH_MS = 5000
  $effect(() => {
    if (!session.api || !session.pairable) return
    const base = session.base,
      auth = session.authQs
    const owner = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    async function refresh() {
      try {
        const result = await piLink(base, auth, 'status', owner.signal)
        if (owner.signal.aborted) return
        session.pairState = result
        if (result.indexed) session.sound = true
      } catch {
        if (!owner.signal.aborted && session.pairState) session.pairState = { ...session.pairState, online: false }
      }
      if (!owner.signal.aborted) timer = setTimeout(refresh, PAIR_REFRESH_MS)
    }
    void refresh()
    return () => {
      owner.abort()
      clearTimeout(timer)
    }
  })
  let moments = $state<Window['musicMoments']>()
  const momentScope = $derived.by(() => {
    const status = desktop.status
    if (status?.phase === 'ready' && status.url === session.base && status.username === session.username)
      return JSON.stringify([status.profile?.directory, status.musicFolders, status.username, status.url])
    return undefined
  })
  $effect(() => {
    moments = undefined
    if (session.api && session.sound) {
      const owner = new AbortController()
      void nativeSound(
        session.base,
        session.authQs,
        owner.signal,
        session.pairable ? () => session.pairState : undefined,
      )
        .then((bridge) => {
          if (!owner.signal.aborted) moments = bridge
        })
        .catch(() => {})
      return () => owner.abort()
    }
    const bridge = window.musicMoments
    if (!bridge || !session.api || !momentScope) return
    let active = true
    void bridge
      .status()
      .then((enabled) => {
        if (active && enabled) moments = bridge
      })
      .catch(() => {})
    return () => {
      active = false
    }
  })
  let retry = $state(0)
  const connection = $derived.by(() => {
    const status = desktop.status
    if (status?.phase !== 'ready' || status.onboarding) return
    return JSON.stringify([status.profile?.directory, status.url, status.username, status.password, retry])
  })
  $effect(() => {
    if (!window.desktop) return
    ready = false
    if (!connection) return
    const status = untrack(() => desktop.status)
    if (!status) return
    const controller = new AbortController()
    desktop.error = ''
    void connectLocalServer(status, controller.signal).then(
      () => {
        if (!controller.signal.aborted) ready = true
      },
      (error) => {
        if (!controller.signal.aborted) desktop.error = error.message || 'Login failed'
      },
    )
    return () => controller.abort()
  })

  // Touch must finish activating its target before returning chrome can cover it.
  // A canceled touch/scroll does not wake chrome; scrolling to the top still reveals it in Grid.
  function wakeFromPointer(event: PointerEvent) {
    if (event.pointerType !== 'touch') wake()
  }
  function wake() {
    idle = false
    player.topHidden = false
    clearTimeout(idleTimer)
    idleTimer = setTimeout(() => (idle = true), 2500)
  }

  function focusHelp(node: HTMLButtonElement) {
    const active = document.activeElement as HTMLElement | null
    const previous = active?.closest('[aria-label="Playback options"]')
      ? document.querySelector<HTMLButtonElement>('button[aria-label="Playback options"]')
      : active
    const restore = restoreFocusOnClose(node, previous)
    node.focus({ preventScroll: true })
    return { destroy: restore }
  }
  let grid = $state.raw<Grid>()
  let searchReturn: HTMLElement | null = null
  async function focusSearch() {
    library.details = undefined
    if (!wideQueue.current) player.queueOpen = false
    player.view = ''
    player.shortcutsOpen = false
    wake()
    toolbar.mode = 'library'
    toolbar.selecting = false
    grid?.leaveDig()
    mobileLibrary.searching = phone.current
    await tick()
    // closing details has restored focus to its opener by now
    searchReturn = document.activeElement as HTMLElement
    const input = document.querySelector<HTMLInputElement>('[aria-label="Search library"]')
    input?.focus({ preventScroll: true })
    input?.select()
  }
  function onkeydown(e: KeyboardEvent) {
    if (e.defaultPrevented || e.isComposing || !session.api) return
    const target = e.target as HTMLElement
    const editing = !!target.closest(
      'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="combobox"]',
    )
    // the visualizer, open and closed: ctrl/cmd-T as in iTunes, and V, since a browser tab keeps ctrl-T for itself
    const combo = e.metaKey || e.ctrlKey,
      key = e.key.toLowerCase()
    if (!e.altKey && !e.repeat && (combo ? key === 't' : key === 'v' && !editing)) {
      e.preventDefault()
      player.visOpen = !player.visOpen
      wake()
      return
    }
    if (player.visOpen) return // the visualizer owns the keys while open
    if (e.key === 'Tab') {
      wrapArtworkTab(e)
      return
    }
    // Ask for music: opened by this shortcut or its button, never by itself.
    if (
      combo &&
      !e.altKey &&
      !e.shiftKey &&
      !e.repeat &&
      key === 'j' &&
      assistantAvailable() &&
      (!window.desktop || (ready && desktop.status?.phase === 'ready' && !desktop.status.onboarding))
    ) {
      e.preventDefault()
      openAssistant(document.activeElement)
      return
    }
    if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') {
      e.preventDefault()
      void focusSearch()
      return
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return
    if (e.key === 'Escape') {
      if (player.shortcutsOpen) player.shortcutsOpen = false
      else if (player.view) player.view = ''
      else if (player.queueOpen) {
        player.queueOpen = false
        player.topHidden = true
      } else if (target.matches('[aria-label="Search library"]')) {
        mobileLibrary.searching = false
        target.blur()
        if (searchReturn?.isConnected) searchReturn.focus({ preventScroll: true })
      } else return
      e.preventDefault()
      return
    }
    if (editing) return
    if (e.key === '/') {
      e.preventDefault()
      void focusSearch()
      return
    }
    if (target.closest('[role="menu"], [role="radiogroup"], [role="tablist"]')) return
    if (
      target.closest('[role="slider"]') &&
      [
        'ArrowLeft',
        'ArrowRight',
        'ArrowUp',
        'ArrowDown',
        'Home',
        'End',
        ' ',
        ...BROWSE_MODES.map((_, i) => String(i + 1)),
      ].includes(e.key)
    )
      return
    if (e.repeat) return
    if (e.key === 'ArrowRight') next()
    else if (e.key === 'ArrowLeft') prev()
    else if (e.key.toLowerCase() === 'q') {
      player.queueOpen = !player.queueOpen
    } else if (e.key.toLowerCase() === 's') {
      player.viewFrom = 'right'
      player.view = player.view === 'settings' ? '' : 'settings'
    } else if (e.key === '?') player.shortcutsOpen = !player.shortcutsOpen
    else if (e.key === ' ' && !target.closest('button, summary, a')) toggle()
    else {
      const n = Number(e.key)
      if (n >= 1 && n <= BROWSE_MODES.length && !target.closest('button, summary, a'))
        grid?.chooseMode(BROWSE_MODES[n - 1])
      else return
    }
    e.preventDefault()
    wake()
  }
  const notices = provideNotifications()
</script>

<svelte:window {onkeydown} onpointermove={wakeFromPointer} onpointerdown={wakeFromPointer} onclick={wake} />
{#if preferenceStatus.error || catalog.error}
  <Notification state="failed" title="Couldn’t save changes" expanded>
    <p role="alert">{preferenceStatus.error || catalog.error}</p>
    {#snippet actions()}
      <button class="primary" onclick={retryPreferences}>Retry saving</button>
      <button
        aria-label="Dismiss saving notice"
        onclick={() => {
          dismissPreferenceError()
          catalog.error = ''
        }}
      >
        Dismiss
      </button>
    {/snippet}
  </Notification>
{/if}
{#each providers as provider (provider.source)}
  {@const notice = provider.libraryNotice}
  {#if notice}
    <Notification title={provider.state.info.name + ' sync paused'} expanded>
      <p role="status">{notice}</p>
      {#snippet actions()}
        <button onclick={provider.dismissLibraryNotice}>Dismiss</button>
      {/snippet}
    </Notification>
  {/if}
{/each}
{#if desktop.status?.warning && dismissedStartupWarning !== desktop.status.warning}
  <Notification title="Startup warning" state="failed" expanded>
    <p role="alert">{desktop.status?.warning}</p>
    {#snippet actions()}<button onclick={() => (dismissedStartupWarning = desktop.status?.warning || '')}>
        Dismiss
      </button>{/snippet}
  </Notification>
{/if}

{#if window.desktop && (!ready || desktop.status?.phase !== 'ready' || desktop.status?.onboarding)}
  <Startup onretry={() => retry++} />
{:else if !ready}
  <!-- black until we know whether a session exists -->
{:else if !session.api}
  <Login />
{:else}
  <Grid
    {moments}
    bind:this={grid}
    tiles={library.tiles}
    onpick={pick}
    activeId={tileIdOf(player.song?.albumId)}
    hidden={idle}
  />
  {#if player.shortcutsOpen}
    <aside class="hint" aria-label="Keyboard shortcuts">
      <div class="hint-title">
        <strong>Keyboard shortcuts</strong><button
          use:focusHelp
          onclick={() => (player.shortcutsOpen = false)}
          aria-label="Close keyboard shortcuts"
        >
          ×
        </button>
      </div>
      <dl>
        <div>
          <dt><kbd>Space</kbd></dt>
          <dd>Play / pause</dd>
        </div>
        <div>
          <dt><kbd>←</kbd> <kbd>→</kbd></dt>
          <dd>Previous / next track</dd>
        </div>
        <div>
          <dt><kbd>/</kbd> <kbd>⌘ / Ctrl K</kbd></dt>
          <dd>Search library</dd>
        </div>
        {#if assistantAvailable()}<div>
            <dt><kbd>⌘ / Ctrl J</kbd></dt>
            <dd>Ask for music in words</dd>
          </div>{/if}
        <div>
          <dt><kbd>L</kbd></dt>
          <dd>Show playing album in library</dd>
        </div>
        <div>
          <dt><kbd>Q</kbd></dt>
          <dd>Open / close queue</dd>
        </div>
        <div>
          <dt><kbd>S</kbd></dt>
          <dd>Settings</dd>
        </div>
        <div>
          <dt><kbd>V</kbd> <kbd>⌘ / Ctrl T</kbd></dt>
          <dd>Open / close the visualizer</dd>
        </div>
        <div>
          <dt><kbd>Esc</kbd></dt>
          <dd>Close the active view or menu</dd>
        </div>
        <div>
          <dt><kbd>↑</kbd> <kbd>↓</kbd> in queue</dt>
          <dd>Navigate queued tracks</dd>
        </div>
        <div>
          <dt><kbd>Tab</kbd></dt>
          <dd>Navigate controls</dd>
        </div>
        <div>
          <dt><kbd>←</kbd> <kbd>→</kbd> on seek</dt>
          <dd>Seek 10 seconds</dd>
        </div>
        {#each BROWSE_MODES as m, i (m)}<div>
            <dt><kbd>{i + 1}</kbd></dt>
            <dd>{m}</dd>
          </div>{/each}
        <div>
          <dt><kbd>?</kbd></dt>
          <dd>Show this help</dd>
        </div>
      </dl>
      <p>While typing, keys enter text. Space activates focused buttons.</p>
    </aside>
  {/if}
  {#if assistantAvailable()}<AssistantBar />{/if}
  <Bar
    onmoment={moments ? (seed) => grid?.openMoment(seed) : undefined}
    hidden={idle}
    onshowinlibrary={() => grid?.showPlayingAlbum()}
  />
  <!-- one visualizer for both places: behind the grid as the background material, and fullscreen. Opening it fullscreen
    carries on from the picture the background shows -->
  {#if player.visOpen || bg.material === 'viz'}<Visualizer background={!player.visOpen} />{/if}
{/if}

{#if player.view !== 'songs'}<NotificationStack {notices} />{/if}

<style>
  .hint {
    position: fixed;
    right: 20px;
    bottom: calc(var(--botbar, 76px) + 16px);
    z-index: 8;
    box-sizing: border-box;
    width: min(420px, calc(100vw - 32px));
    max-height: calc(100dvh - var(--botbar, 76px) - 32px);
    overflow-y: auto;
    padding: 20px;
    border-radius: var(--ui-radius);
    background: var(--ui-surface);
    color: var(--ui-text);
    font: 14px/1.5 var(--ui-font);
    box-shadow: 0 12px 32px #0005;
  }
  .hint-title {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .hint button {
    background: transparent;
    border: 0;
    color: inherit;
    font: inherit;
    width: 44px;
    height: 44px;
    cursor: pointer;
  }
  .hint button:focus-visible {
    outline: 2px solid var(--ui-accent);
  }
  dl {
    margin: 8px 0 16px;
  }
  dl > div {
    display: grid;
    grid-template-columns: 45% 1fr;
    gap: 12px;
    padding: 8px 0;
    border-bottom: 1px solid var(--ui-border);
  }
  dd {
    margin: 0;
  }
  dt,
  p {
    color: var(--ui-text-muted);
  }
  p {
    margin: 0;
    font-size: 12px;
  }
  kbd {
    font: inherit;
    color: var(--ui-text);
  }
</style>
