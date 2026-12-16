<script lang="ts">
  import { tick } from 'svelte';
  import Button from './ui/button.svelte';
  import ConsentDialog from './consent-dialog.svelte';
  import { desktop } from './desktop.svelte';
  import { session } from './api.svelte';
  import { library, requestScan } from './library.svelte';
  // The folders the library is made of, and reading them again.
  let busy = $state(false), error = $state('');
  let root = $state<HTMLElement>();
  let consentStep = $state<ReturnType<typeof ConsentDialog>>(null!);
  const status = $derived(desktop.status);
  // Songs of a folder that is not there are out of the library until it is. Kept notices by itself.
  const FOLDER_NOTES: Record<string, string> = {
    disconnected: 'Not connected. Its songs are hidden and return when you connect it.',
    empty: 'Nothing here. If this is a drive, connect it and its songs will return.',
  };
  const folderNote = (path: string) => FOLDER_NOTES[status?.folderStates?.[path] ?? ''];
  async function folder(mode: 'add' | 'replace' | 'remove', path?: string) {
    const opener = document.activeElement;
    busy = true; error = '';
    try { await window.desktop!.changeFolder(mode, path); }
    catch (failure) { error = (failure as Error).message; }
    finally { busy = false; }
    // The pressed button was disabled meanwhile, or left with its folder.
    await tick();
    if (document.activeElement !== document.body) return;
    const target = opener instanceof HTMLElement && root?.contains(opener) ? opener : root?.querySelector<HTMLElement>('[data-add-folder]');
    target?.focus({ preventScroll: true });
  }
  // adding a library is where Kept asks, once, whether it may look album details up online
  function addFolder(from: HTMLElement) { if (!consentStep.ask(from)) void folder('add'); }
  // the library owns the scan request and its polling; the buttons stay in place and keep focus while they wait
  const scanBlocked = $derived(!session.api || library.scan.pending || library.scan.scanning);
  // what the scan is doing, or why it could not start or be checked, on a line that is always there so the sections below never move
  const scanStatus = $derived(!session.api ? '' : library.scan.error || (library.scan.scanning ? 'Indexing…' : library.scan.pending ? 'Starting a scan…' : library.scan.startError));
  const scanFailed = $derived(!!library.scan.error || (!library.scan.scanning && !library.scan.pending && !!library.scan.startError));
  function scan(full: boolean) { if (!scanBlocked) void requestScan(full); }
</script>

{#if status}
  <section class="library-folders" aria-labelledby="folders-title" bind:this={root}>
    <h2 id="folders-title">Music folders</h2>
    {#if status.musicFolders.length}
      <ul>
        {#each status.musicFolders as path (path)}
          <li><span>{path}{#if folderNote(path)}<small>{folderNote(path)}</small>{/if}</span><Button variant="ghost" size="sm" disabled={busy} aria-label="Remove {path}" onclick={() => folder('remove', path)}>Remove</Button></li>
        {/each}
      </ul>
    {:else}<p>No folders selected</p>{/if}
    <div class="actions">
      <Button variant="outline" data-add-folder disabled={busy} onclick={(event: MouseEvent) => addFolder(event.currentTarget as HTMLElement)}>Add music folder</Button>
      <Button variant="ghost" disabled={busy} onclick={() => folder('replace')}>Replace music folders</Button>
    </div>
    {#if error}<p class="error" role="alert">{error}</p>{/if}
    <div class="actions scans">
      <Button variant="outline" aria-describedby="scan-help" aria-disabled={scanBlocked} onclick={() => scan(false)}>Scan for changes</Button>
      <Button variant="ghost" aria-describedby="scan-help" aria-disabled={scanBlocked} onclick={() => scan(true)}>Full rescan</Button>
    </div>
    <p id="scan-help">Kept reads a folder when you add it. Scan for changes after adding or removing files. Use Full rescan after editing tags or artwork in another app; it reads every file again and keeps your edits.</p>
    <p class="scan-status" class:error={scanFailed} role={scanFailed ? 'alert' : 'status'}>{scanStatus}</p>
    <ConsentDialog bind:this={consentStep} onanswered={() => folder('add')} />
  </section>
{/if}

<style>
  .library-folders { display: flex; flex-direction: column; gap: 12px; }
  h2 { margin: 0; font-size: 16px; font-weight: 600; letter-spacing: -.015em; }
  ul { display: flex; flex-direction: column; margin: 0; padding: 0; list-style: none; border: 1px solid var(--ui-border); border-radius: var(--ui-radius); }
  li { display: flex; align-items: center; gap: 12px; min-height: 44px; box-sizing: border-box; padding: 4px 6px 4px 12px; }
  li + li { border-top: 1px solid var(--ui-border); }
  li > span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  small { display: block; margin-top: 2px; font-size: 13px; color: var(--ui-text-muted); }
  .actions { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
  .scans { margin-top: 12px; }
  .actions :global([aria-disabled="true"]) { opacity: .5; cursor: default; }
  p { margin: 0; max-width: 72ch; color: var(--ui-text-muted); line-height: 1.6; font-size: 13px; }
  .scan-status { min-height: 21px; }
  .error { color: #ffb8ad; }
</style>
