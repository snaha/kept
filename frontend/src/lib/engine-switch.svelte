<script lang="ts">
  import { desktop } from './desktop.svelte'
  import Button from './ui/button.svelte'
  import SettingGroup from './setting-group.svelte'
  import SettingRow from './setting-row.svelte'

  const rust = $derived(desktop.status?.capabilities?.nativeAudio ?? desktop.status?.engine === 'rust')
  const needsFolder = $derived(!rust && !desktop.status?.musicFolders.length)
  let pending = $state(false)
  let error = $state('')

  async function switchEngine() {
    if (pending || !window.desktop?.switchEngine) return
    pending = true
    error = ''
    try {
      await window.desktop.switchEngine(rust ? 'navidrome' : 'rust')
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
    details="Rust plays audio directly on this Mac. Switch to Navidrome to edit folders, manage metadata, use plugins or share over the network. Rust uses your saved Kept metadata, album order and artwork. Rescan new files in Navidrome."
  >
    {#snippet control()}
      <Button size="sm" disabled={pending || needsFolder} onclick={switchEngine}>
        Restart with {rust ? 'Navidrome' : 'Rust'}
      </Button>
    {/snippet}
  </SettingRow>
</SettingGroup>
