<script lang="ts">
  import { onMount, tick, untrack } from 'svelte'
  import { keyboardScope } from './keyboard'
  import { isElementVisible } from './dom'
  import Button from './ui/button.svelte'
  import ProfileSettings from './ProfileSettings.svelte'
  import LocalPlaylists from './local-playlists.svelte'
  import EngineSwitch from './engine-switch.svelte'
  import LibraryFolders from './library-folders.svelte'
  import { MediaQuery } from 'svelte/reactivity'
  import { DEFAULT_APP_ICON } from '../../../shared/contracts'
  import AppIconPicker from './app-icon-picker.svelte'
  import SettingGroup from './setting-group.svelte'
  import SettingRow from './setting-row.svelte'
  import LookupToggle from './lookup-toggle.svelte'
  import AssistantSettings from './assistant-settings.svelte'
  import PluginManager from './plugin-manager.svelte'
  import ProviderSettings from './provider-settings.svelte'
  import { installedProviders } from './providers.svelte'
  import AnalysisSettings from './analysis-settings.svelte'
  import { assistantAvailable } from './assistant.svelte'
  import { consent, setLookupConsent } from './consent.svelte'
  import ActivityPanel from './activity-panel.svelte'
  import { activity, loadActivity, loadOlderActivity, undoActivity } from './activity.svelte'
  import ThirdPartyNotices from './third-party-notices.svelte'
  import { THIRD_PARTY_NOTICES } from './third-party'
  import { desktop } from './desktop.svelte'
  import { session } from './api.svelte'
  import { catalogSource, setCatalogEnabled, type CatalogFallback } from './catalog-source.svelte'
  import SoundSettings from './sound-settings.svelte'
  import { library, setMode } from './library.svelte'
  import Notification from './notification.svelte'
  import { downloadPlaybackLog } from './playback-log'
  import { bg, clearBackground, importBackground } from './background.svelte'

  let {
    coversOnly = $bindable(),
    motion = $bindable(),
    initialTab = '',
    onclose,
    onmanage,
    onpair,
  }: {
    coversOnly: boolean
    motion: boolean
    initialTab?: string
    onclose: () => void
    onmanage?: () => void
    onpair?: () => void
  } = $props()
  let dialog = $state<HTMLDialogElement>(null!)
  let content = $state<HTMLDivElement>(null!)
  let paste = $state('')
  let backgroundError = $state<'paste' | 'file' | 'save' | 'clear'>()
  let savingBackground = $state(false)
  let backgroundFile = $state<HTMLInputElement>(null!)
  const manageOffered = $derived(Boolean(onmanage && window.musicCatalog?.openSongs))
  const tabs = $derived([
    // The folders and their metadata belong to the desktop app. A browser uses what the server has.
    ...(window.desktop || manageOffered || window.musicJobs ? [{ id: 'library', label: 'Library' }] : []),
    // Everything that can send something to a service is in one place.
    { id: 'online', label: 'Online' },
    ...(window.desktop?.plugin ? [{ id: 'plugins', label: 'Plugins' }] : []),
    { id: 'appearance', label: 'Appearance' },
    // The change ledger lives in the desktop library, so there is nothing to list in a browser.
    ...(window.musicCatalog ? [{ id: 'activity', label: 'Activity' }] : []),
    { id: 'about', label: 'About' },
  ])
  // The width at which the sections move above the settings, as in the styles below.
  const narrow = new MediaQuery('max-width: 720px')
  // What people come for first: their music where there is a library to set up, else how it looks.
  const firstTab = () => [initialTab, 'library'].find((id) => tabs.some((tab) => tab.id === id)) ?? 'appearance'
  let activeTab = $state(untrack(firstTab))
  // The library's own catalog exists in the desktop app. Turning it on or off loads the library again, as the user asked.
  const catalogOffered = typeof window.musicCatalog?.catalogAlbums === 'function'
  const CATALOG_STATUS: Record<CatalogFallback, string> = {
    // Nothing to say while the switch tells the truth.
    '': '',
    off: '',
    unavailable: '',
    empty: "Nothing has been read yet, so the music server's list is shown for now.",
    'catching-up': "Your files are still being read, so the music server's list is shown for now.",
    failed: "Your library could not be read, so the music server's list is shown.",
  }
  function chooseCatalogSetting(enabled: boolean) {
    setCatalogEnabled(enabled)
    void setMode(library.mode)
  }
  const ACTIVITY_REFRESH_DELAY_MS = 300
  $effect(() => {
    if (activeTab !== 'activity') return
    untrack(() => void loadActivity())
    let timer: ReturnType<typeof setTimeout> | undefined
    let needsRefresh = false
    let disposed = false
    function scheduleRefresh() {
      needsRefresh = true
      if (timer !== undefined) return
      timer = setTimeout(async () => {
        needsRefresh = false
        await loadActivity()
        timer = undefined
        if (needsRefresh && !disposed) scheduleRefresh()
      }, ACTIVITY_REFRESH_DELAY_MS)
    }
    const unwatch = window.musicCatalog?.onChange(scheduleRefresh)
    return () => {
      disposed = true
      clearTimeout(timer)
      unwatch?.()
    }
  })
  async function showOlder(event: MouseEvent) {
    const button = event.currentTarget
    await loadOlderActivity()
    await tick()
    if (button instanceof HTMLElement && !button.isConnected && document.activeElement === document.body) {
      content?.focus({ preventScroll: true })
    }
  }
  // The Undo button that was pressed gives way to "Undone". Focus stays in the panel instead of falling out of it.
  async function undo(id: string, operation?: number) {
    const done = undoActivity(id, operation)
    await tick()
    if (!dialog.contains(document.activeElement) || document.activeElement === document.body)
      content.focus({ preventScroll: true })
    await done
  }

  onMount(() => {
    const previous = document.activeElement as HTMLElement | null
    dialog.showModal()
    document.getElementById(`settings-tab-${activeTab}`)?.focus({ preventScroll: true })
    return () => {
      dialog.close()
      const target =
        previous?.isConnected && !previous.closest('[inert]')
          ? previous
          : document.querySelector<HTMLElement>('[aria-label="Display"]')
      target?.focus({ preventScroll: true })
    }
  })

  // a picked file, or SVG / CSS pasted from a generator (fffuel's "copy SVG" or eeencode output)
  async function load(src?: File | string) {
    if (savingBackground) return
    savingBackground = true
    backgroundError = undefined
    try {
      if (src === undefined) {
        const opener = document.activeElement
        await clearBackground()
        if (opener?.isConnected === false && document.activeElement === document.body && dialog?.open)
          dialog.querySelector<HTMLButtonElement>('[data-choose-background]')?.focus()
        paste = ''
      } else {
        const saved = await importBackground(src)
        if (saved) paste = ''
        else if (saved === false) backgroundError = typeof src === 'string' ? 'paste' : 'file'
      }
    } catch {
      backgroundError = src === undefined ? 'clear' : 'save'
    } finally {
      savingBackground = false
    }
  }

  function close() {
    dialog.close()
  }
  function containFocus(event: KeyboardEvent) {
    const controls = [
      ...dialog.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], summary, [tabindex]:not([tabindex="-1"])',
      ),
    ].filter((control) => control.tabIndex >= 0 && isElementVisible(control) && !control.closest('[inert]'))
    const first = controls[0],
      last = controls.at(-1)
    if (!first || !last) return
    const active = document.activeElement
    if (!dialog.contains(active) || (event.shiftKey ? active === first : active === last)) {
      event.preventDefault()
      const destination = event.shiftKey ? last : first
      destination.focus({ preventScroll: true })
      if (content.contains(destination)) destination.scrollIntoView({ block: 'nearest' })
    }
  }
  function selectTab(id: string) {
    if (activeTab === id) return
    activeTab = id
    content.scrollTop = 0
  }
  async function showAccount(source: string) {
    selectTab('online')
    await tick()
    if (!dialog.open || activeTab !== 'online') return
    const heading = document.getElementById(`account-${source}`)
    const target = heading ?? content
    target.focus({ preventScroll: true })
    if (heading) heading.scrollIntoView({ block: 'start' })
  }
  function tabKeys(event: KeyboardEvent) {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    event.stopPropagation()
    const current = tabs.findIndex((tab) => tab.id === activeTab)
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? tabs.length - 1
          : (current + (event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1) + tabs.length) % tabs.length
    selectTab(tabs[next].id)
    document.getElementById(`settings-tab-${tabs[next].id}`)?.focus()
  }
  let requestedLog = $state(false)
</script>

<!-- For the few who need it: under Advanced with the music sources, or on its own while those are not known. -->
{#snippet albumChoice()}
  <SettingRow
    label="Browse albums as Kept identified them"
    state={catalogSource.enabled ? CATALOG_STATUS[catalogSource.fallback] : ''}
    checked={catalogSource.enabled}
    onchange={chooseCatalogSetting}
    help="Off shows the music server's own list."
    details="Albums follow your files, so they keep their tags when the music server renames them, and corrections can be undone."
  />
{/snippet}

<dialog
  bind:this={dialog}
  class="settings-dialog"
  aria-labelledby="settings-title"
  onkeydown={(event) => {
    if (event.defaultPrevented) return
    if (event.key === 'Tab') containFocus(event)
    if (event.key === 'Escape' && dialog.querySelector('[role="combobox"][aria-expanded="true"]')) return
    event.stopPropagation()
    if (event.key === 'Escape') {
      event.preventDefault()
      close()
    }
  }}
  onclick={(event) => {
    if (event.target === dialog) close()
  }}
  {onclose}
>
  <div class="frame">
    <div class="rail">
      <h1 id="settings-title">Settings</h1>
      <div
        class="tabs"
        role="tablist"
        aria-label="Settings categories"
        aria-orientation={narrow.current ? 'horizontal' : 'vertical'}
        use:keyboardScope={tabKeys}
      >
        {#each tabs as tab (tab.id)}
          <button
            id="settings-tab-{tab.id}"
            role="tab"
            aria-selected={activeTab === tab.id}
            aria-controls="settings-panel"
            tabindex={activeTab === tab.id ? 0 : -1}
            onclick={() => selectTab(tab.id)}
          >
            {tab.label}
          </button>
        {/each}
      </div>
    </div>
    <button class="close" aria-label="Close settings" title="Close settings" onclick={close}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
    </button>
    <div class="pane">
      <h2>{tabs.find((tab) => tab.id === activeTab)?.label}</h2>
      <div
        bind:this={content}
        id="settings-panel"
        class="content"
        role="tabpanel"
        aria-labelledby="settings-tab-{activeTab}"
        tabindex="0"
      >
        {#if activeTab === 'library'}
          {#if window.desktop}<LibraryFolders advanced={catalogOffered ? albumChoice : undefined} />{/if}
          {#if manageOffered || (catalogOffered && !desktop.status)}
            <SettingGroup title="Songs & albums">
              {#if manageOffered}
                <SettingRow
                  label="Song information"
                  help="Find and fix missing details. Your music files are never modified."
                  details="See every song with its metadata, and correct one song or many at once. Changes are listed in Activity, where you can undo them."
                >
                  {#snippet control()}<Button size="sm" onclick={() => onmanage?.()}>Manage library</Button>{/snippet}
                </SettingRow>
              {/if}
              {#if catalogOffered && !desktop.status}
                <details class="setting-disclosure"><summary>Advanced</summary>{@render albumChoice()}</details>
              {/if}
            </SettingGroup>
          {/if}
          {#if desktop.status?.engine}<EngineSwitch {onpair} />{/if}
          {#if desktop.status?.phase === 'ready' && window.desktop?.localPlaylists}<LocalPlaylists />{/if}
          <!-- Sound analysis runs in the desktop app's background worker. -->
          {#if window.musicJobs}<AnalysisSettings />{/if}
        {:else if activeTab === 'online'}
          <SettingGroup title="Album and song details">
            <LookupToggle value={consent.lookup} onchange={setLookupConsent} />
            {#if consent.error}<p class="setting-error" role="alert">{consent.error}</p>{/if}
            <SoundSettings />
          </SettingGroup>
          {#if assistantAvailable()}<AssistantSettings />{/if}
          {#each installedProviders() as provider (provider.source)}
            <ProviderSettings {provider} />
          {/each}
        {:else if activeTab === 'plugins'}
          <PluginManager onaccount={showAccount} />
        {:else if activeTab === 'activity'}
          <ActivityPanel entries={activity.entries} onundo={undo} />
          {#if activity.error}<p class="setting-error" role="alert">{activity.error}</p>{/if}
          {#if activity.entries.length < activity.total}
            <div class="activity-pagination">
              <Button variant="outline" size="sm" aria-disabled={activity.loadingOlder} onclick={showOlder}>
                {activity.loadingOlder ? 'Loading…' : 'Show older'}
              </Button>
            </div>
          {/if}
        {:else if activeTab === 'about'}
          <ProfileSettings portalTarget={dialog} />
          <SettingGroup title="Help and licences">
            <SettingRow label="Server" help={session.base} />
            <SettingRow
              label="Playback diagnostics"
              help="The last 100 playback events stay on this device. Includes track IDs and playback state, without credentials or account details."
            >
              {#snippet control()}<Button
                  variant="outline"
                  size="sm"
                  onclick={() => {
                    downloadPlaybackLog()
                    requestedLog = true
                  }}
                >
                  Download playback log
                </Button>{/snippet}
            </SettingRow>
            {#if requestedLog}
              <Notification inline title="Playback log download requested" expanded>
                {#snippet actions()}<button onclick={() => (requestedLog = false)}>Close</button>{/snippet}
              </Notification>
            {/if}
            <details class="setting-disclosure licences">
              <summary>Third-party licences</summary>
              <div class="setting-more"><ThirdPartyNotices notices={THIRD_PARTY_NOTICES} /></div>
            </details>
          </SettingGroup>
        {:else}
          <SettingGroup>
            <SettingRow
              label="Only show albums with cover"
              checked={coversOnly}
              onchange={(checked) => (coversOnly = checked)}
            />
            <SettingRow
              label="Motion"
              help="The covers drift slightly as the pointer moves."
              checked={motion}
              onchange={(checked) => (motion = checked)}
            />
            {#if window.desktop}<SettingRow
                label="Native window frame"
                help="Show your system's title bar around Kept."
                checked={desktop.status?.frame ?? true}
                onchange={(checked) => void window.desktop!.setFrame(checked)}
              />{/if}
          </SettingGroup>
          {#if window.desktop?.setIcon}
            <AppIconPicker selected={desktop.status?.appIcon ?? DEFAULT_APP_ICON} choose={window.desktop.setIcon} />
          {/if}
          <SettingGroup title="Background">
            <SettingRow
              label="Custom image"
              help="Choose an SVG, PNG, JPEG or WebP file. Or paste SVG markup or CSS with an embedded image data URL."
            >
              {#snippet control()}
                {#if bg.custom}<Button
                    variant="ghost"
                    size="sm"
                    aria-disabled={savingBackground}
                    onclick={() => load()}
                  >
                    Clear
                  </Button>{/if}
                <Button
                  variant="outline"
                  size="sm"
                  data-choose-background
                  aria-disabled={savingBackground}
                  onclick={() => !savingBackground && backgroundFile.click()}
                >
                  Choose file
                </Button>
              {/snippet}
              <div class="setting-more">
                <input
                  bind:this={backgroundFile}
                  hidden
                  type="file"
                  accept="image/svg+xml,image/png,image/jpeg,image/webp"
                  onchange={(event) => {
                    const file = event.currentTarget.files?.[0]
                    if (file) load(file)
                    event.currentTarget.value = ''
                  }}
                />
                <input
                  class="setting-input"
                  type="text"
                  aria-label="Paste SVG or CSS background"
                  placeholder="Or paste SVG / CSS"
                  aria-invalid={backgroundError === 'paste'}
                  aria-describedby={backgroundError === 'paste' ? 'background-error' : undefined}
                  readonly={savingBackground}
                  oninput={() => (backgroundError = undefined)}
                  bind:value={paste}
                  spellcheck="false"
                  onkeydown={(event) => {
                    if (event.key === 'Enter' && !event.isComposing && paste.trim()) {
                      event.preventDefault()
                      void load(paste)
                    }
                  }}
                  onchange={() => paste.trim() && load(paste)}
                />
              </div>
              {#if savingBackground}<p class="setting-help" role="status">Saving background…</p>{/if}
              {#if backgroundError}<p class="setting-error" id="background-error" role="alert">
                  {backgroundError === 'clear'
                    ? 'Couldn’t remove the background. Your image is still saved. Please try again.'
                    : backgroundError === 'save'
                      ? 'Couldn’t save this background. Check the image and available storage. Press Enter to retry pasted text or choose the file again.'
                      : backgroundError === 'paste'
                        ? 'Paste SVG markup or an image data URL. CSS gradients and external links aren’t supported.'
                        : 'Choose an SVG, PNG, JPEG or WebP image.'}
                </p>{/if}
            </SettingRow>
            <SettingRow
              label="Tile the image"
              checked={bg.tile}
              disabled={bg.material !== 'custom' && bg.material !== 'noise'}
              onchange={(checked) => (bg.tile = checked)}
            />
            <SettingRow
              label="Scroll with the covers"
              checked={bg.scroll}
              onchange={(checked) => (bg.scroll = checked)}
            />
          </SettingGroup>
        {/if}
      </div>
    </div>
  </div>
</dialog>

<style>
  .settings-dialog {
    color: var(--ui-text);
    background: var(--ui-surface);
    border: 0;
    border-radius: calc(var(--ui-radius) + 4px);
    box-shadow: 0 24px 72px #0009;
    box-sizing: border-box;
    width: min(860px, calc(100vw - 32px));
    max-width: none;
    height: min(720px, calc(100dvh - 48px));
    max-height: none;
    padding: 0;
    overflow: visible;
    font: 14px/20px var(--ui-font);
  }
  .settings-dialog::backdrop {
    background: #08080db8;
  }
  .frame {
    position: relative;
    display: flex;
    height: 100%;
    overflow: hidden;
    border-radius: inherit;
  }
  .rail {
    display: flex;
    flex: 0 0 176px;
    flex-direction: column;
    gap: 14px;
    box-sizing: border-box;
    padding: 18px 10px;
    border-right: 1px solid var(--ui-border);
    background: color-mix(in srgb, var(--ui-muted) 32%, var(--ui-surface));
  }
  h1 {
    margin: 0;
    padding: 0 10px;
    font-size: 18px;
    line-height: 24px;
    font-weight: 650;
    letter-spacing: -0.02em;
  }
  .tabs {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .tabs button {
    min-height: 34px;
    padding: 0 10px;
    border: 0;
    border-radius: var(--ui-radius);
    background: transparent;
    color: var(--ui-text-muted);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .tabs button:hover {
    color: var(--ui-text);
    background: color-mix(in srgb, var(--ui-muted) 60%, transparent);
  }
  .tabs button[aria-selected='true'] {
    color: var(--ui-text);
    background: var(--ui-muted);
    font-weight: 600;
  }
  .pane {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
  }
  h2 {
    flex-shrink: 0;
    margin: 0;
    padding: 18px 64px 10px 24px;
    font-size: 16px;
    line-height: 24px;
    font-weight: 600;
    letter-spacing: -0.015em;
  }
  .close {
    position: absolute;
    top: 12px;
    right: 14px;
    z-index: 1;
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    padding: 0;
    border: 0;
    border-radius: var(--ui-radius);
    background: transparent;
    color: var(--ui-text-muted);
    cursor: pointer;
  }
  .close:hover {
    background: var(--ui-muted);
    color: var(--ui-text);
  }
  .close svg {
    width: 19px;
    height: 19px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.8;
    stroke-linecap: round;
  }
  .close:focus-visible,
  .tabs button:focus-visible {
    outline: 2px solid var(--ui-accent);
    outline-offset: -2px;
  }
  .content {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: 20px;
    min-height: 0;
    box-sizing: border-box;
    padding: 4px 12px 20px 24px;
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-gutter: stable;
    scrollbar-width: thin;
    scrollbar-color: var(--ui-border) var(--ui-surface);
    scroll-padding-block: 18px;
  }
  .content:focus-visible {
    outline: 2px solid var(--ui-accent);
    outline-offset: -2px;
  }
  .content > :global(*) {
    flex-shrink: 0;
  }
  /* Settings are read, not glanced at: their quiet text is brighter than elsewhere. */
  .content {
    --ui-text-muted: color-mix(in srgb, var(--ui-text) 86%, var(--ui-surface));
  }
  .activity-pagination {
    overflow-anchor: none;
  }
  /* The sections move above the settings. */
  @media (max-width: 720px) {
    .settings-dialog {
      width: calc(100vw - 20px);
      height: min(680px, calc(100dvh - 20px));
    }
    .frame {
      flex-direction: column;
    }
    .rail {
      flex: none;
      gap: 8px;
      padding: 14px 8px 0;
      border-right: 0;
      border-bottom: 1px solid var(--ui-border);
    }
    .tabs {
      flex-direction: row;
      flex-wrap: wrap;
      gap: 0;
    }
    .tabs button {
      position: relative;
      flex: 1 1 auto;
      min-height: 44px;
      padding: 0 4px;
      text-align: center;
    }
    .tabs button[aria-selected='true'] {
      background: transparent;
    }
    .tabs button[aria-selected='true']::after {
      position: absolute;
      right: 6px;
      bottom: -1px;
      left: 6px;
      height: 2px;
      background: var(--ui-accent);
      content: '';
    }
    .close {
      top: 4px;
      right: 4px;
      width: 44px;
      height: 44px;
    }
    /* The selected section says the same right above. */
    h2 {
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
    .content {
      padding: 14px 8px 20px 16px;
    }
  }
  @media (max-width: 400px) {
    .tabs:has(> :nth-child(6)) {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
    .tabs button {
      overflow-wrap: anywhere;
    }
  }
</style>
