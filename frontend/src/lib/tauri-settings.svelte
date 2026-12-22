<script lang="ts">
  import { session } from './api.svelte'
  import { library, requestScan } from './library.svelte'
  import Button from './ui/button.svelte'
  import SettingGroup from './setting-group.svelte'
  import SettingRow from './setting-row.svelte'

  let { spotify = false }: { spotify?: boolean } = $props()
  let busy = $state(false)
  let changed = $state(false)
  let error = $state('')

  const scanning = $derived(library.scan.pending || library.scan.scanning)
  const scanError = $derived(library.scan.error || library.scan.startError)

  async function choose() {
    if (busy || !window.__TAURI__) return
    busy = true
    error = ''
    try {
      if (await window.__TAURI__.core.invoke(spotify ? 'import_spotify' : 'choose_library', {})) changed = true
    } catch (reason) {
      error = String(reason)
    } finally {
      busy = false
    }
  }
</script>

<SettingGroup title={spotify ? 'Spotify plugin' : 'Music folder'}>
  <SettingRow
    label={spotify ? 'Import an enabled plugin' : 'Current folder'}
    help={spotify
      ? 'Choose adapter.mjs from an enabled Kept Spotify plugin. Your sign-in stays separate.'
      : window.keptLite?.folder}
  >
    {#snippet control()}
      <Button size="sm" disabled={busy} onclick={choose}>{spotify ? 'Import plugin' : 'Change folder'}</Button>
    {/snippet}
  </SettingRow>
  {#if !spotify}
    <SettingRow
      label="Library index"
      state={scanError || (scanning ? 'Indexing…' : library.scan.checked ? library.scan.count + ' tracks' : '')}
      stateRole={scanError ? 'alert' : 'status'}
    >
      {#snippet control()}
        <Button size="sm" disabled={!session.api || scanning} onclick={() => requestScan(false)}>
          Scan for changes
        </Button>
      {/snippet}
    </SettingRow>
  {/if}
  {#if changed}<p role="status">Saved. Quit and reopen Kept to use the new {spotify ? 'plugin' : 'folder'}.</p>{/if}
  {#if error}<p class="setting-error" role="alert">{error}</p>{/if}
</SettingGroup>
