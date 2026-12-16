<script lang="ts">
  import { untrack } from 'svelte'
  import Button from './ui/button.svelte'
  import SettingGroup from './setting-group.svelte'
  import SettingRow from './setting-row.svelte'
  import { spotify, spotifyBridge, connectSpotify, cancelSpotifySignIn, disconnectSpotify, refreshSpotifyDevices, chooseSpotifyDevice, refreshSpotifyLibrary, searchSpotify } from './spotify.svelte'
  import { play, enqueue } from './player.svelte'

  // Opt-in, playback only. Kept supplies its Spotify client ID when it has one; anyone can use their own app
  // instead (Spotify developer dashboard, PKCE: no secret).
  // Tokens stay in the desktop process. Spotify tracks play on a Spotify device and are never analysed.
  let clientIdOverride = $state<string>(), query = $state('')
  const clientId = $derived(clientIdOverride ?? spotify.clientId)
  $effect(() => { if (spotify.connected) clientIdOverride = undefined })
  // The device list is ready before the picker opens: a native dropdown does not update while it is open.
  $effect(() => { if (spotify.connected) untrack(() => void refreshSpotifyDevices()) })
</script>

{#snippet ownClientId()}
  <label class="setting-field"><span>Spotify client ID</span>
    <input class="setting-input" type="text" value={clientId} oninput={event => { clientIdOverride = event.currentTarget.value }} spellcheck="false" autocomplete="off" placeholder="32 characters from your Spotify app" /></label>
  <p class="setting-help">Create an app in the Spotify developer dashboard with the redirect URI http://127.0.0.1:8888/callback, then paste its client ID. Never the client secret.</p>
{/snippet}

{#if spotifyBridge()}
  <SettingGroup title="Spotify" name="spotify">
    <SettingRow label="Play from Spotify" state={spotify.connected ? `Signed in as ${spotify.account}.` : undefined}
      help="Off until you sign in. Playback happens on your Spotify device and requires Spotify Premium. Kept retains track details in your queue and listening history after sign-out. Spotify tracks never feed Dig, similar albums or the assistant.">
      {#snippet control()}
        {#if spotify.connected}<Button variant="outline" size="sm" disabled={spotify.busy} onclick={disconnectSpotify}>Sign out</Button>
        {:else}
          {#if spotify.connecting}<Button variant="ghost" size="sm" onclick={cancelSpotifySignIn}>Cancel</Button>{/if}
          <Button variant="outline" size="sm" disabled={spotify.busy || !clientId.trim()} onclick={() => connectSpotify(clientId)}>{spotify.connecting ? 'Waiting for Spotify…' : 'Connect Spotify'}</Button>
        {/if}
      {/snippet}
      {#if !spotify.connected}
        <div class="setting-more">
          {#if spotify.clientId}
            <p class="setting-help">Sign in with your Spotify account in the browser, then come back here.</p>
            <details>
              <summary>Use your own Spotify app</summary>
              <div class="setting-more">{@render ownClientId()}</div>
            </details>
          {:else}{@render ownClientId()}{/if}
        </div>
      {/if}
    </SettingRow>
    {#if spotify.connected}
      <SettingRow label="Spotify library" state={spotify.collectionCount === 1 ? '1 collection' : `${spotify.collectionCount} collections`} help="Saved albums appear in Albums. Find Liked Songs and your playlists in Playlists. Signing out hides them.">
        {#snippet control()}
          <Button variant="outline" size="sm" disabled={spotify.refreshing || spotify.signingOut} onclick={refreshSpotifyLibrary}>{spotify.refreshing ? 'Refreshing…' : 'Refresh library'}</Button>
        {/snippet}
        {#if spotify.libraryError}<p class="setting-error" role="alert">{spotify.libraryError} If you previously connected, sign out and reconnect to grant library access.</p>{/if}
      </SettingRow>
      <SettingRow label="Play on" help={spotify.deviceId ? undefined : 'Open Spotify on a device, then choose it to play. Not listed? Play something in Spotify once, then choose Find devices.'}>
        {#snippet control()}
          <select class="setting-input device" aria-label="Play on" value={spotify.deviceId} onchange={event => chooseSpotifyDevice(event.currentTarget.value)} disabled={spotify.busy}>
            <option value="" disabled>{spotify.deviceName || 'Choose a Spotify device'}</option>
            {#each spotify.devices as device (device.id)}<option value={device.id}>{device.name} ({device.type})</option>{/each}
            {#if spotify.deviceId && !spotify.devices.some(device => device.id === spotify.deviceId)}<option value={spotify.deviceId}>{spotify.deviceName}</option>{/if}
          </select>
          <Button variant="ghost" size="sm" disabled={spotify.findingDevices} onclick={refreshSpotifyDevices}>{spotify.findingDevices ? 'Finding devices…' : 'Find devices'}</Button>
        {/snippet}
        {#if spotify.devicesError}<p class="setting-error" role="alert">{spotify.devicesError}</p>{/if}
      </SettingRow>
      <div class="setting">
        <form class="search" onsubmit={event => { event.preventDefault(); if (query.trim()) void searchSpotify(query) }}>
          <input class="setting-input" type="search" aria-label="Search Spotify tracks" placeholder="Search Spotify tracks" bind:value={query} spellcheck="false" autocomplete="off" />
          <Button variant="outline" size="sm" type="submit" disabled={spotify.busy || !query.trim()}>Search</Button>
        </form>
        <ul class="results">
          {#each spotify.results as track (track.id)}
            <li><span class="t">{track.title}<small>{track.artist}</small></span>
              <Button variant="outline" size="sm" onclick={() => play([track])}>Play</Button>
              <Button variant="outline" size="sm" onclick={() => enqueue([track])}>Queue</Button></li>
          {/each}
        </ul>
      </div>
    {/if}
    {#if spotify.error}<p class="setting-error" role="alert">{spotify.error}</p>{/if}
  </SettingGroup>
{/if}

<style>
  .device { width: 220px; }
  .search { display: flex; align-items: center; gap: 8px; }
  .results { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; max-height: 240px; overflow: auto; }
  .results:not(:empty) { margin-top: 8px; }
  .results li { display: flex; align-items: center; gap: 8px; min-height: 44px; }
  .t { flex: 1; min-width: 0; display: flex; flex-direction: column; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  small { color: var(--ui-text-muted); }
  summary { width: fit-content; color: var(--ui-text-muted); font-size: 13px; cursor: pointer; }
  summary:focus-visible { outline: 2px solid var(--ui-accent); outline-offset: 3px; }
  @media (max-width: 600px) { .device { width: 100%; } }
</style>
