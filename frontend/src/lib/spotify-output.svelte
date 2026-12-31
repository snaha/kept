<script lang="ts">
  import { Popover } from 'bits-ui'
  import { spotifyProvider } from './providers.svelte'
  const { state: output, select, findDevices } = spotifyProvider
  let open = $state(false)
  function show(value: boolean) {
    open = value
    if (value && !output.findingDevices) void findDevices(true)
  }
  async function choose(id: string) {
    if ((await select(id)) && output.deviceId === id) open = false
  }
</script>

<Popover.Root {open} onOpenChange={show}>
  <Popover.Trigger
    class="spotify-target"
    aria-label="Spotify playback device, {output.deviceName || 'Choose a device'}"
    title="Choose where the next Spotify track plays"
  >
    <svg
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      stroke-width="1.7"
      aria-hidden="true"
    >
      <rect x="3" y="3" width="18" height="13" rx="2" /><path d="M12 16v5m-5 0h10" />
    </svg>
    <span>{output.deviceName || 'Spotify output'}</span>
  </Popover.Trigger>
  <Popover.Portal>
    <Popover.Content
      side="top"
      align="end"
      sideOffset={12}
      class="spotify-outputs"
      aria-label="Spotify playback device"
    >
      <strong>Play Spotify on</strong>
      <p>Changes apply to the next track.</p>
      {#each output.devices as device (device.id)}
        <button disabled={output.busy} aria-pressed={device.id === output.deviceId} onclick={() => choose(device.id)}>
          <span>{device.name}</span>
          {device.id === output.deviceId ? '✓' : device.id === output.suggestedMac?.id ? 'This Mac' : device.type}
        </button>
      {:else}
        {#if !output.findingDevices}<p>Open Spotify on your device, then try again.</p>{/if}
      {/each}
      {#if output.devicesError || output.error}<p role="alert">{output.devicesError || output.error}</p>{/if}
      <button disabled={output.findingDevices} onclick={() => findDevices(true)}>
        {output.findingDevices ? 'Finding devices…' : 'Find devices'}
      </button>
    </Popover.Content>
  </Popover.Portal>
</Popover.Root>

<style>
  :global(.spotify-target) {
    position: relative;
    z-index: 1;
    display: flex;
    align-items: center;
    gap: 6px;
    margin-left: auto;
    max-width: 120px;
    height: 40px;
    color: inherit;
    border: 0;
    background: transparent;
    font: inherit;
    cursor: pointer;
  }
  :global(.spotify-target) svg {
    flex: none;
  }
  :global(.spotify-target) span {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  :global(.spotify-outputs) {
    z-index: 100;
    background: #232325;
    color: #fafafa;
    font: 14px/1.4 var(--ui-font);
    padding: 14px;
    border: 1px solid #ffffff26;
    border-radius: 14px;
    width: min(282px, 90vw);
    max-height: 60vh;
    overflow: auto;
    overflow-wrap: anywhere;
    box-shadow: 0 8px 26px #0005;
  }
  :global(.spotify-outputs) p {
    color: #ccc;
    margin: 4px 0 10px;
  }
  :global(.spotify-outputs) button {
    display: flex;
    gap: 12px;
    justify-content: space-between;
    align-items: center;
    color: #ccc;
    background: transparent;
    border: 0;
    border-radius: 8px;
    padding: 10px 8px;
    width: 100%;
    text-align: left;
    font: inherit;
    cursor: pointer;
  }
  :global(.spotify-outputs) button:hover,
  :global(.spotify-outputs) button[aria-pressed='true'] {
    background: #ffffff14;
  }
  :global(.spotify-outputs) button span {
    color: white;
    min-width: 0;
  }
</style>
