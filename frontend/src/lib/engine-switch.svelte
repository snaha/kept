<script lang="ts">
  import { desktop } from './desktop.svelte'
  import Button from './ui/button.svelte'
  import SettingGroup from './setting-group.svelte'
  import SettingRow from './setting-row.svelte'

  const rust = $derived(desktop.status?.capabilities?.nativeAudio ?? desktop.status?.engine === 'rust')
  const needsFolder = $derived(!rust && !desktop.status?.musicFolders.length)
  let pending = $state(false)
  let error = $state('')

  async function switchEngine(reset = false) {
    if (pending || !window.desktop?.switchEngine) return
    pending = true
    error = ''
    try {
      if (reset) await window.desktop.resetPhoneAccess?.()
      else await window.desktop.switchEngine(rust ? 'navidrome' : 'rust')
    } catch (failure) {
      error = (failure as Error).message
      pending = false
    }
  }
</script>

<SettingGroup title="Music engine">
  <SettingRow
    label={rust ? 'Rust (preview)' : 'Navidrome'}
    state={error || (pending ? (rust ? 'Restarting Kept…' : 'Preparing your library and artwork…') : '')}
    stateRole={error ? 'alert' : 'status'}
    help={needsFolder
      ? 'Add a music folder to try Rust.'
      : 'Switching stops playback and restarts Kept. Both engines read the same folders and keep separate queues.'}
    details="Rust scans your folders and plays on this Mac. Use Share to listen on a phone or control this Mac. Folder changes and scans restart Kept and stop playback. Switch to Navidrome for metadata editing, plugins and server playlists."
  >
    {#snippet control()}
      <Button size="sm" disabled={pending || needsFolder} onclick={() => switchEngine()}>
        Restart with {rust ? 'Navidrome' : 'Rust'}
      </Button>
    {/snippet}
  </SettingRow>
  {#if rust && window.desktop?.resetPhoneAccess}
    <SettingRow
      label="Phone access"
      help="Open Share to pair a phone. Resetting disconnects all phones, expires both QR codes and restarts Kept."
    >
      {#snippet control()}
        <Button size="sm" variant="outline" disabled={pending} onclick={() => switchEngine(true)}>
          Reset and restart
        </Button>
      {/snippet}
    </SettingRow>
  {/if}
</SettingGroup>
