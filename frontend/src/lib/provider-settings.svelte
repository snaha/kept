<script lang="ts">
  import { unavailableLabel } from './music'
  import { untrack } from 'svelte'
  import Button from './ui/button.svelte'
  import SettingGroup from './setting-group.svelte'
  import SettingRow from './setting-row.svelte'
  import { spotifyProvider, type Provider } from './providers.svelte'
  import { play, enqueue } from './player.svelte'

  let { provider = spotifyProvider }: { provider?: Provider } = $props()
  const {
    state: session,
    bridge,
    connect,
    disconnect,
    cancel,
    findDevices,
    select,
    refresh,
    search,
  } = untrack(() => provider)
  const USAGE_REFRESH_MS = 2_000
  const MS_PER_SECOND = 1000
  const MS_PER_HOUR = 3_600_000
  let now = $state(Date.now())
  const MIN_SAMPLE_MS = 60_000
  const rate = (reads: number, ms: number) =>
    ms >= MIN_SAMPLE_MS ? ' · ' + Math.round((reads * MS_PER_HOUR) / ms) + ' reads/hour' : ''
  let paired = $state.raw<{
    account: string
    listeningMs: number
    idleMs: number
    active: number
    idle: number
    control: number
  }>()
  const stats = $derived(session.playbackStats)
  const cooldown = $derived(stats ? Math.max(0, stats.blockedMs - Math.max(0, stats.blockedUntil - now)) : 0)
  const usage = $derived(session.usage)
  const total = $derived(
    usage
      ? usage.inventory + usage.tracks + usage.saved + usage.search + usage.playback + usage.devices + usage.other
      : 0,
  )
  const timestamp = (time: number) =>
    new Date(time).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })
  $effect(() => {
    const account = session.account
    if (!session.connected) return
    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    const update = async () => {
      try {
        now = Date.now()
        if (!session.usage) return
        const sample = session.playbackStats
        const status = await bridge()?.status()
        if (
          !disposed &&
          session.connected &&
          session.account === account &&
          status?.connected &&
          status.account === account &&
          status.usage
        ) {
          session.usage = status.usage
          const { sessionPlayback, sessionActiveReads: active, sessionIdleReads: idle } = status.usage
          if (sample === session.playbackStats && sample) {
            paired =
              sessionPlayback !== undefined &&
              active !== undefined &&
              idle !== undefined &&
              active + idle <= sessionPlayback
                ? {
                    account,
                    listeningMs: sample.listeningMs,
                    idleMs: sample.idleMs,
                    active,
                    idle,
                    control: sessionPlayback - active - idle,
                  }
                : undefined
          }
        }
      } catch {
        // A transient bridge failure must not disturb sign-in or playback.
      } finally {
        if (!disposed) timer = setTimeout(update, USAGE_REFRESH_MS)
      }
    }
    paired = undefined
    untrack(() => void update())
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  })
  let healthOpen = $state(false)
  let healthFilter = $state('')
  const health = $derived(provider.collectionHealth)
  const totals = $derived(
    health.reduce(
      (sum, row) => ({
        indexed: sum.indexed + (row.loaded ?? 0),
        playable: sum.playable + (row.playable ?? 0),
        excluded: sum.excluded + (row.received ?? 0) - (row.loaded ?? 0),
        unexplained: sum.unexplained + row.unexplained,
      }),
      { indexed: 0, playable: 0, excluded: 0, unexplained: 0 },
    ),
  )
  const estimate = $derived(health.reduce((total, row) => total + (row.remaining ?? 0), 0))
  const nextRenewal = $derived(Math.min(...health.map((row) => row.due ?? Infinity)))
  const matching = $derived(
    health.filter((row) =>
      [row.title, row.kind, row.status, ...row.reasons]
        .join(' ')
        .toLowerCase()
        .includes(healthFilter.trim().toLowerCase()),
    ),
  )
  const name = $derived(session.info.name)
  const legacy = $derived(provider.source === 'spotify')
  let clientIdOverride = $state<string>(),
    query = $state('')
  const clientId = $derived(clientIdOverride ?? session.clientId)
  $effect(() => {
    if (session.connected) clientIdOverride = undefined
  })
  let picker = $state<HTMLSelectElement>()
  // The device list is ready before the picker opens: a native dropdown does not update while it is open.
  $effect(() => {
    if (session.connected && session.info.devices)
      untrack(() => {
        if (!session.findingDevices && !session.connecting) void findDevices()
      })
  })
</script>

{#snippet ownClientId()}
  <label class="setting-field">
    <span>Spotify client ID</span>
    <input
      class="setting-input"
      type="text"
      value={clientId}
      oninput={(event) => {
        clientIdOverride = event.currentTarget.value
      }}
      spellcheck="false"
      autocomplete="off"
      placeholder="32 characters from your Spotify app"
    />
  </label>
  <p class="setting-help">
    Create an app in the Spotify developer dashboard with the redirect URI http://127.0.0.1:8888/callback, then paste
    its client ID. Never the client secret.
  </p>
{/snippet}

{#if bridge()}
  <SettingGroup headingId={`account-${provider.source}`} title={name} name={legacy ? 'spotify' : 'provider'}>
    <SettingRow
      label="Play from {name}"
      state={session.connected ? (session.account ? `Signed in as ${session.account}.` : 'Connected') : undefined}
      help={legacy
        ? 'Off until you sign in. Playback happens on your Spotify device and requires Spotify Premium. Kept retains track details in your queue and listening history after sign-out. Spotify tracks never feed Dig, similar albums or the assistant.'
        : 'The plugin handles playback. Signing out hides its library and keeps queue and history references.'}
    >
      {#snippet control()}
        {#if session.connected}<Button variant="outline" size="sm" disabled={session.busy} onclick={disconnect}>
            Sign out
          </Button>
        {:else}
          {#if session.connecting}<Button variant="ghost" size="sm" onclick={cancel}>Cancel</Button>{/if}
          <Button
            variant="outline"
            size="sm"
            disabled={session.busy || (legacy && !clientId.trim())}
            onclick={() => connect(clientId)}
          >
            {session.connecting ? `Waiting for ${name}…` : `Connect ${name}`}
          </Button>
        {/if}
      {/snippet}
      {#if legacy && !session.connected}
        <div class="setting-more">
          {#if session.clientId}
            <p class="setting-help">Sign in with your Spotify account in the browser, then come back here.</p>
            <details>
              <summary>Use your own Spotify app</summary>
              <div class="setting-more">{@render ownClientId()}</div>
            </details>
          {:else}{@render ownClientId()}{/if}
        </div>
      {/if}
    </SettingRow>
    {#if session.connected && session.info.devices}
      <SettingRow
        label="Play on"
        help={session.deviceId
          ? 'Changes apply the next time you start a track.'
          : session.suggestedMac
            ? 'Spotify found this Mac. Choose it or another device to start listening.'
            : 'Open the player on your device, then choose Find devices.'}
      >
        {#snippet control()}
          {#if session.suggestedMac && !session.deviceId}
            {@const mac = session.suggestedMac}
            <Button
              size="sm"
              disabled={session.busy}
              onclick={() => {
                picker?.focus()
                void select(mac.id)
              }}
            >
              Use this Mac
            </Button>
          {/if}
          <select
            bind:this={picker}
            class="setting-input device"
            aria-label="Play on"
            value={session.deviceId}
            onchange={(event) => {
              const id = event.currentTarget.value
              event.currentTarget.value = session.deviceId
              void select(id)
            }}
            disabled={session.busy}
          >
            <option value="" disabled>{session.deviceName || 'Choose a device'}</option>
            {#each session.devices as device (device.id)}<option value={device.id}>
                {device.name}{session.devices.some((other) => other.name === device.name && other.id !== device.id)
                  ? ' (' + device.type + ')'
                  : ''}
              </option>{/each}
            {#if session.deviceId && !session.devices.some((device) => device.id === session.deviceId)}<option
                value={session.deviceId}
              >
                {session.deviceName}
              </option>{/if}
          </select>
          <Button variant="ghost" size="sm" disabled={session.findingDevices} onclick={() => findDevices(true)}>
            {session.findingDevices ? 'Finding devices…' : 'Find devices'}
          </Button>
        {/snippet}
        {#if session.devicesError}<p class="setting-error" role="alert">{session.devicesError}</p>{/if}
      </SettingRow>
    {/if}
    {#each session.settings as setting (setting.key)}
      <SettingRow
        label={setting.label}
        help={setting.help}
        checked={setting.value}
        disabled={session.busy}
        onchange={(checked) => provider.setSetting(setting.key, checked)}
      />
    {/each}
    {#if session.connected}
      <SettingRow
        label="{name} library"
        state={session.collectionCount === 1 ? '1 collection' : `${session.collectionCount} collections`}
        help="Collections appear in your library until you sign out."
      >
        {#snippet control()}
          <Button variant="outline" size="sm" disabled={session.refreshing || session.signingOut} onclick={refresh}>
            {session.refreshing ? 'Refreshing…' : 'Refresh library'}
          </Button>
        {/snippet}
        {#if session.libraryError}<p class="setting-error" role="alert">{session.libraryError}</p>{/if}
      </SettingRow>
      {#if session.info.cache?.tracksMs && session.account && provider.coverage.total}
        <SettingRow
          label="Library search"
          state={provider.coverage.loaded + ' of ' + provider.coverage.total + ' collections loaded'}
          help={session.info.cache?.indexIntervalMs
            ? [provider.indexDetails, session.indexStatus].filter(Boolean).join('. ')
            : 'Load tracks in batches. Hiding this window stops loading.'}
        >
          {#snippet control()}
            {#if session.info.cache?.indexIntervalMs}
              <Button variant="outline" size="sm" disabled={session.signingOut} onclick={provider.toggleIndex}>
                {session.indexPaused ? 'Resume loading' : 'Pause loading'}
              </Button>
            {:else}
              <Button
                variant="outline"
                size="sm"
                disabled={session.refreshing || session.signingOut}
                onclick={() => (session.indexing ? provider.stopIndexing() : provider.indexLibrary())}
              >
                {session.indexing
                  ? 'Stop loading'
                  : provider.coverage.loaded === provider.coverage.total
                    ? 'Refresh tracks'
                    : 'Load tracks'}
              </Button>
            {/if}
          {/snippet}
          {#if session.info.cache.indexIntervalMs}
            <details bind:open={healthOpen}>
              <summary>
                Collection details · {estimate}{health.some((row) => row.remaining === undefined) ? '+' : ''} estimated track
                requests
              </summary>
              {#if healthOpen}
                <p class="setting-help">
                  {totals.indexed} indexed · {totals.playable} playable · {totals.indexed - totals.playable} unavailable ·
                  {totals.excluded} excluded · {totals.unexplained} unexplained
                </p>
                <p class="setting-help">
                  Unavailable songs remain searchable. Excluded entries have no usable song record. Older lists may have
                  unexplained gaps until normal renewal. Request estimates exclude inventory checks, retries and
                  unavailable lists.
                </p>
                {#if Number.isFinite(nextRenewal)}
                  <p class="setting-help">
                    {nextRenewal <= now ? 'Renewals due' : 'Next scheduled renewal ' + timestamp(nextRenewal)}
                  </p>
                {/if}
                <input
                  type="search"
                  aria-label="Filter collections by name or status"
                  placeholder="Filter by name or status"
                  bind:value={healthFilter}
                />
                <ul class="health">
                  {#each matching as row (row.id)}
                    <li>
                      <strong>{row.title}</strong> · {row.kind}
                      <div class="setting-help">
                        {row.renewal ? 'Renewal · ' : ''}{row.status}
                        {#if row.loaded !== undefined}
                          · {row.received} accounted for{row.count ? ' of ' + row.count : ''} · {row.loaded} indexed · {row.playable}
                          playable{/if}
                        {#if row.offset}
                          · {row.offset} entries processed{/if}
                        {#if row.remaining}
                          · ~{row.remaining} {row.remaining === 1 ? 'request' : 'requests'}{/if}
                        {#if row.reasons.length}
                          · {row.reasons.join(' · ')}{/if}
                        {#if row.due && Number.isFinite(row.due)}
                          · Renewal {timestamp(row.due)}{/if}
                      </div>
                    </li>
                  {:else}<li>No matching collections</li>{/each}
                </ul>
              {/if}
            </details>
          {/if}
        </SettingRow>
      {/if}
      {#if usage}
        <SettingRow
          label="API usage today"
          state={total + (total === 1 ? ' request' : ' requests')}
          help="Local counts for this installation. Remaining provider quota is unknown."
        >
          <details class="setting-more">
            <summary>Request breakdown</summary>
            <p class="setting-help">
              Library discovery {usage.inventory} · Track pages {usage.tracks} · Saved songs {usage.saved} · Search {usage.search}
            </p>
            <p class="setting-help">
              Playback {usage.playback} · Devices {usage.devices} · Other {usage.other} · Rate or quota responses {usage.limited}
            </p>
            <p class="setting-help">
              Plugin cache hits {usage.reused} · Shared requests {usage.shared} · Library cache hits this session {session.cacheHits}
            </p>
            {#if usage.stateReads !== undefined}
              <p class="setting-help">
                Playback reads {usage.stateReads} · Commands {usage.commands} · Device cache hits {usage.deviceHits}
                · Shared playback reads {usage.sharedPlayback} · Playback limits {usage.playbackLimited}
                · Of those, quota responses {usage.playbackQuota}
              </p>
            {/if}
            {#if session.lastSync}<p class="setting-help">Last successful check {timestamp(session.lastSync)}</p>{/if}
            {#if session.nextSync}<p class="setting-help">Next library check {timestamp(session.nextSync)}</p>{/if}
          </details>
        </SettingRow>
      {/if}
      <details class="setting">
        <summary>Playback diagnostics</summary>
        {#if stats}
          <p class="setting-help">
            {stats.mode}{#if stats.interval}
              · Next interval {stats.interval / MS_PER_SECOND}s{/if}
            {#if stats.observedAt}
              · Last confirmed {new Date(stats.observedAt).toLocaleTimeString()}{/if}
            {#if stats.mode === 'Waiting to retry'}
              · Retry after {timestamp(stats.blockedUntil)}{/if}
          </p>
          <p class="setting-help">
            This app session · Listening {Math.round(stats.listeningMs / MS_PER_SECOND)}s · Paused {Math.round(
              stats.idleMs / MS_PER_SECOND,
            )}s · State checks {stats.checks} · Active checks {stats.playingChecks} · Idle checks {stats.idleChecks} · Command
            checks {stats.confirmations} · Track-end checks {stats.boundaries}
          </p>
          {#if paired && paired.account === session.account}
            <p class="setting-help">
              Active playback · {paired.active} API reads{rate(paired.active, paired.listeningMs)}<br />
              Paused · {paired.idle} API reads{rate(paired.idle, paired.idleMs)}<br />
              Commands and verification · {paired.control} API requests<br />
              Rates appear after one minute in each state. Command traffic is excluded from both rates.
            </p>
          {/if}
          <p class="setting-help">
            Confirmed commands {stats.confirmedCommands} · Failed confirmations {stats.failedConfirmations}
            · Missing reports {stats.missing} · Recoveries {stats.recoveries} · Unavailable devices {stats.unavailable}
            · Mismatches {stats.mismatches} · Transfers {stats.transfers} · Position corrections {stats.corrections}
            · Time in cooldown {Math.round(cooldown / MS_PER_SECOND)}s
            {#if stats.confirmedCommands}
              · Average confirmation {Math.round(stats.latencyMs / stats.confirmedCommands)}ms{/if}
            {#if stats.ends}
              · Average end delay {Math.round(stats.endDelayMs / stats.ends)}ms{/if}
            {#if stats.transitions}
              · Estimated average transition gap {Math.round(stats.gapMs / stats.transitions)}ms ({stats.transitions} transitions){/if}
          </p>
        {:else}
          <p class="setting-help">No playback checks this session.</p>
        {/if}
        <label>
          <input
            type="checkbox"
            checked={session.tracing}
            onchange={(event) => provider.setTracing(event.currentTarget.checked)}
          /> Record recent playback events
        </label>
        <p class="setting-help">
          Only timing, command numbers and playback events are kept in memory. Turn off to clear.
        </p>
        {#if session.tracing}<pre>{session.timeline.join('\n')}</pre>{/if}
      </details>
      {#if session.info.search}
        <div class="setting">
          <form
            class="search"
            onsubmit={(event) => {
              event.preventDefault()
              if (query.trim()) void search(query)
            }}
          >
            <input
              class="setting-input"
              type="search"
              aria-label="Search {name} tracks"
              placeholder="Search {name} tracks"
              bind:value={query}
              spellcheck="false"
              autocomplete="off"
            />
            <Button variant="outline" size="sm" type="submit" disabled={session.busy || !query.trim()}>Search</Button>
          </form>
          <ul class="results">
            {#each session.results as track (track.id)}
              <li>
                <span class="t">
                  {track.title}<small>
                    {track.artist}{#if !track.available}
                      · {unavailableLabel(track)}{/if}
                  </small>
                </span>
                <Button variant="outline" size="sm" disabled={!track.available} onclick={() => play([track])}>
                  Play
                </Button>
                <Button variant="outline" size="sm" disabled={!track.available} onclick={() => enqueue([track])}>
                  Queue
                </Button>
              </li>
            {/each}
          </ul>
        </div>
      {/if}
    {/if}
    {#if session.error}<p class="setting-error" role="alert">{session.error}</p>{/if}
  </SettingGroup>
{/if}

<style>
  .health {
    list-style: none;
    padding: 0;
    max-height: 18rem;
    overflow: auto;
    overflow-wrap: anywhere;
  }
  .health li {
    padding: 0.4rem 0;
    content-visibility: auto;
    contain-intrinsic-size: auto 4rem;
  }
  pre {
    max-height: 12rem;
    overflow: auto;
    font-size: 12px;
  }
  .device {
    width: 220px;
    text-overflow: ellipsis;
  }
  .search {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .results {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-height: 240px;
    overflow: auto;
  }
  .results:not(:empty) {
    margin-top: 8px;
  }
  .results li {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
  }
  .t {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  small {
    color: var(--ui-text-muted);
  }
  summary {
    width: fit-content;
    color: var(--ui-text-muted);
    font-size: 13px;
    cursor: pointer;
  }
  summary:focus-visible {
    outline: 2px solid var(--ui-accent);
    outline-offset: 3px;
  }
  @media (max-width: 600px) {
    .device {
      width: 100%;
    }
  }
</style>
