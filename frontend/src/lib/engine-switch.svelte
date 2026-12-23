<script lang="ts">
  import { desktop } from './desktop.svelte'
  import Button from './ui/button.svelte'
  import SettingGroup from './setting-group.svelte'
  import SettingRow from './setting-row.svelte'

  let { onpair }: { onpair?: () => void } = $props()
  let confirmation = $state<HTMLDialogElement>()
  const selectable = $derived(desktop.status?.canSwitchEngine)
  const rust = $derived(desktop.status?.engine === 'rust')
  const needsFolder = $derived(!rust && !desktop.status?.musicFolders.length)
  let pending = $state(false)
  let error = $state('')

  async function switchEngine(reset = false) {
    const api = window.desktop
    if (pending || !api) return
    pending = true
    error = ''
    try {
      if (reset && api.resetPhoneAccess) await api.resetPhoneAccess()
      else if (!reset && api.switchEngine) await api.switchEngine(rust ? 'navidrome' : 'rust')
      else throw new Error('This action is unavailable. Reopen Settings and try again.')
    } catch (failure) {
      error = (failure as Error).message
      pending = false
    }
  }
</script>

<SettingGroup title="Music engine">
  <SettingRow
    label={rust ? 'Kept Native (Rust)' : 'Navidrome'}
    state={error || (pending ? (rust ? 'Restarting Kept…' : 'Preparing your library and artwork…') : '')}
    stateRole={error ? 'alert' : 'status'}
    help={!selectable
      ? 'Native playback and gapless local queues.'
      : needsFolder
        ? 'Add a music folder to try Rust.'
        : 'Switching stops playback and restarts Kept. Both engines read the same folders and keep separate queues.'}
    details="Use Share to listen on a phone or control this computer. Scan for changes while music plays."
  >
    {#snippet control()}
      {#if selectable}
        <Button size="sm" disabled={pending || needsFolder} onclick={() => switchEngine()}>
          Restart with {rust ? 'Navidrome' : 'Rust'}
        </Button>
      {/if}
    {/snippet}
  </SettingRow>
  {#if rust && window.desktop?.resetPhoneAccess}
    <SettingRow label="Phone access" help="Scan a QR code to control this computer or listen on your phone.">
      {#snippet control()}
        {#if onpair}<Button size="sm" variant="outline" disabled={pending} onclick={onpair}>Pair a phone</Button>{/if}
      {/snippet}
      <div class="setting-actions">
        <Button size="sm" variant="ghost" aria-disabled={pending} onclick={() => !pending && confirmation?.showModal()}>
          Disconnect all phones…
        </Button>
      </div>
    </SettingRow>
    <dialog
      bind:this={confirmation}
      aria-labelledby="disconnect-title"
      aria-describedby="disconnect-detail"
      onkeydown={(event) => {
        event.stopPropagation()
        if (event.key === 'Tab') {
          event.preventDefault()
          const [cancel, disconnect] = event.currentTarget.querySelectorAll('button')
          const destination = document.activeElement === cancel ? disconnect : cancel
          destination.focus()
        }
      }}
    >
      <h3 id="disconnect-title">Disconnect all phones?</h3>
      <p class="setting-help" id="disconnect-detail">
        Kept will stop playback, expire both QR codes and restart. You’ll need to pair each phone again.
      </p>
      <div class="setting-actions">
        <Button size="sm" variant="outline" onclick={() => confirmation?.close()}>Cancel</Button>
        <Button
          size="sm"
          variant="destructive"
          onclick={() => {
            confirmation?.close()
            void switchEngine(true)
          }}
        >
          Disconnect and restart
        </Button>
      </div>
    </dialog>
  {/if}
</SettingGroup>

<style>
  .setting-actions {
    margin-top: 8px;
  }
  dialog {
    box-sizing: border-box;
    width: min(420px, calc(100vw - 32px));
    padding: 22px;
    background: var(--ui-surface);
    color: var(--ui-text);
    border: 1px solid var(--ui-border);
    border-radius: calc(var(--ui-radius) + 4px);
    font: inherit;
  }
  dialog::backdrop {
    background: #08080db8;
  }
  h3 {
    margin: 0 0 8px;
    font-size: 16px;
  }
  dialog .setting-actions {
    justify-content: flex-end;
    margin-top: 20px;
  }
</style>
