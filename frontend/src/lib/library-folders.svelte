<script lang="ts">
  import { tick, type Snippet } from 'svelte'
  import Button from './ui/button.svelte'
  import SettingGroup from './setting-group.svelte'
  import SettingRow from './setting-row.svelte'
  import ConsentDialog from './consent-dialog.svelte'
  import { desktop } from './desktop.svelte'
  import { session } from './api.svelte'
  import { expectScan, library, requestScan } from './library.svelte'
  // The folders the library is made of, and reading them again.
  // advanced: more rows for the end of Advanced.
  let { advanced }: { advanced?: Snippet } = $props()
  let busy = $state(false),
    error = $state('')
  let root = $state<HTMLElement>()
  let consentStep = $state<ReturnType<typeof ConsentDialog>>(null!)
  const status = $derived(desktop.status)
  // Songs of a folder that is not there are out of the library until it is. Kept notices by itself.
  const FOLDER_NOTES: Record<string, string> = {
    disconnected: 'Not connected. Its songs are hidden and return when you connect it.',
    empty: 'Nothing here. If this is a drive, connect it and its songs will return.',
  }
  // A folder is known by its own name. The path says which one it is.
  const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
  const folderNote = (path: string) => FOLDER_NOTES[status?.folderStates?.[path] ?? '']
  async function folder(mode: 'add' | 'replace' | 'remove', path?: string) {
    const opener = document.activeElement
    busy = true
    error = ''
    try {
      await window.desktop!.changeFolder(mode, path)
      if (!window.desktop?.rustEngine) expectScan()
    } catch (failure) {
      error = (failure as Error).message
    } finally {
      busy = false
    }
    // The pressed button was disabled meanwhile, or left with its folder.
    await tick()
    if (document.activeElement !== document.body) return
    const target =
      opener instanceof HTMLElement && root?.contains(opener)
        ? opener
        : root?.querySelector<HTMLElement>('[data-add-folder]')
    target?.focus({ preventScroll: true })
  }
  // adding a library is where Kept asks, once, whether it may look album details up online
  function addFolder(from: HTMLElement) {
    if (window.desktop?.rustEngine || !consentStep.ask(from)) void folder('add')
  }
  // the library owns the scan request and its polling; the buttons stay in place and keep focus while they wait
  const scanBlocked = $derived(
    !session.api || status?.nativeIndexing !== undefined || library.scan.pending || library.scan.scanning,
  )
  // what the scan is doing, or why it could not start or be checked: beside the label, so nothing below it moves
  const scanStatus = $derived(
    !session.api
      ? ''
      : library.scan.error ||
          (library.scan.scanning ? 'Indexing…' : library.scan.pending ? 'Starting a scan…' : library.scan.startError),
  )
  const scanFailed = $derived(
    !!library.scan.error || (!library.scan.scanning && !library.scan.pending && !!library.scan.startError),
  )
  async function scan(full: boolean) {
    if (status?.nativeIndexing !== undefined) return
    if (window.desktop?.scanNative) {
      if (busy) return
      busy = true
      error = ''
      try {
        await window.desktop.scanNative()
      } catch (failure) {
        error = (failure as Error).message
      } finally {
        busy = false
      }
      return
    }
    if (!scanBlocked) void requestScan(full)
  }
</script>

{#if status}
  <div class="library-folders" bind:this={root}>
    <SettingGroup title="Music sources">
      {#snippet action()}
        <Button
          variant="outline"
          size="sm"
          data-add-folder
          disabled={busy}
          onclick={(event: MouseEvent) => addFolder(event.currentTarget as HTMLElement)}
        >
          Add music folder
        </Button>
      {/snippet}
      {#if status.musicFolders.length}
        <ul>
          {#each status.musicFolders as path (path)}
            <li class="setting">
              <span class="place" class:away={folderNote(path)}>
                <span class="name">{folderName(path)}</span><span class="path" title={path}>
                  {path}
                </span>{#if folderNote(path)}<span class="note">{folderNote(path)}</span>{/if}
              </span>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                aria-label="Remove {path}"
                title="Takes it out of Kept. Its files are not deleted."
                onclick={() => folder('remove', path)}
              >
                Remove
              </Button>
            </li>
          {/each}
        </ul>
      {:else}<p class="setting setting-help">No folders selected</p>{/if}
      {#if error}<p class="setting-error" role="alert">{error}</p>{/if}
      <SettingRow
        label="Scan"
        state={window.desktop?.rustEngine && (busy || status?.nativeIndexing !== undefined) ? 'Indexing…' : scanStatus}
        stateRole={scanFailed ? 'alert' : 'status'}
        helpId="scan-help"
        help={window.desktop?.rustEngine
          ? 'Find added or removed files while music plays.'
          : 'Finds files you added or removed.'}
      >
        {#snippet control()}
          <Button
            variant="outline"
            size="sm"
            aria-describedby="scan-help"
            aria-disabled={scanBlocked}
            onclick={() => scan(false)}
          >
            Scan for changes
          </Button>
        {/snippet}
      </SettingRow>
      {#if !window.desktop?.rustEngine}<details class="setting-disclosure">
          <summary>Advanced</summary>
          <SettingRow
            label="Read every file again"
            helpId="rescan-help"
            help="For tags or artwork edited in another app. Your edits in Kept stay."
          >
            {#snippet control()}<Button
                variant="outline"
                size="sm"
                aria-describedby="rescan-help"
                aria-disabled={scanBlocked}
                onclick={() => scan(true)}
              >
                Full rescan
              </Button>{/snippet}
          </SettingRow>
          <SettingRow label="Use one folder instead" help="Replaces the folders above. No files are deleted.">
            {#snippet control()}<Button
                variant="outline"
                size="sm"
                disabled={busy}
                aria-label="Replace music folders"
                onclick={() => folder('replace')}
              >
                Replace…
              </Button>{/snippet}
          </SettingRow>
          {@render advanced?.()}
        </details>{/if}
    </SettingGroup>
    <ConsentDialog bind:this={consentStep} onanswered={() => folder('add')} />
  </div>
{/if}

<style>
  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  li {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .place {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  .name {
    font-weight: 500;
    overflow-wrap: anywhere;
  }
  .path {
    overflow: hidden;
    color: var(--ui-text-muted);
    font-size: 13px;
    line-height: 20px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .away .name,
  .away .path {
    opacity: 0.6;
  }
  .note {
    font-size: 13px;
    line-height: 20px;
  }
</style>
