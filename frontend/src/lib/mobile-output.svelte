<script lang="ts">
  import { session } from './api.svelte'
  import { control } from './control-client.svelte'
  import ControlSwitch from './ControlSwitch.svelte'
  import { player, setVolume } from './player.svelte'
  import Icon from './ui/icon.svelte'
  import Slider from './ui/slider.svelte'

  let { mute }: { mute: () => void } = $props()
  let sheet: HTMLDialogElement
  export function open() {
    sheet.showModal()
  }
  const offline = $derived(control.active && (!control.connected || !control.host))
  const destination = $derived(control.active ? (offline ? 'Offline' : 'Computer') : 'Phone')
</script>

<button
  class="output"
  class:offline
  aria-label={session.controlSecret ? `Audio output · ${destination}` : 'Volume'}
  aria-haspopup="dialog"
  onclick={open}
>
  <Icon name={player.volume === 0 ? 'mute' : 'volume'} />
  {#if session.controlSecret}<span>{destination}</span>{/if}
</button>
<dialog bind:this={sheet} aria-label="Audio output" onkeydown={(event) => event.stopPropagation()}>
  <header>
    Audio output<button aria-label="Close audio output" onclick={() => sheet.close()}><Icon name="close" /></button>
  </header>
  <ControlSwitch />
  <div class="level">
    <button onclick={mute} aria-label={player.volume === 0 ? 'Unmute' : 'Mute'} disabled={offline}>
      <Icon name={player.volume === 0 ? 'mute' : 'volume'} />
    </button>
    <Slider
      type="single"
      min={0}
      max={100}
      step={1}
      value={player.volume}
      onValueChange={setVolume}
      disabled={offline}
      aria-label="Playback volume"
    />
    <output>{player.volume}%</output>
  </div>
</dialog>

<style>
  button {
    display: grid;
    place-content: center;
    justify-items: center;
    min-width: 44px;
    min-height: 44px;
    color: inherit;
    font: inherit;
    cursor: pointer;
    border: 0;
    background: transparent;
    padding: 0;
  }
  .output {
    position: relative;
    font-size: 11px;
    gap: 2px;
    min-width: 56px;
  }
  .offline {
    color: #ffbc98;
  }
  dialog {
    background: var(--ui-surface);
    color: var(--ui-text);
    width: min(360px, calc(100vw - 24px));
    box-sizing: border-box;
    border: 1px solid var(--ui-border);
    border-radius: 14px;
    margin: auto auto calc(12px + env(safe-area-inset-bottom));
    padding: 8px 16px 16px;
    font: 14px var(--ui-font);
  }
  dialog::backdrop {
    background: #0008;
  }
  header,
  .level {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  header {
    font-weight: 700;
    font-size: 17px;
    margin-bottom: 8px;
  }
  .level {
    margin-top: 12px;
  }
  .level :global([data-slot='slider']) {
    flex: 1;
    min-width: 0;
  }
  dialog :global(.control-switch) {
    justify-content: center;
  }
  dialog :global(.control-switch button) {
    min-height: 44px;
  }
  output {
    min-width: 5ch;
    text-align: end;
    font-variant-numeric: tabular-nums;
  }
</style>
