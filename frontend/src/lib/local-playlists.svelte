<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { library, setMode } from './library.svelte'
  import { player, loadRemainingQueue } from './player.svelte'
  import SettingGroup from './setting-group.svelte'
  import Button from './ui/button.svelte'

  const api = window.desktop!.localPlaylists!
  type Action = NonNullable<Parameters<typeof api>[0]>['action']
  let lists = $state<Awaited<ReturnType<typeof api>>['lists']>([])
  let selected = $state('')
  let name = $state('')
  let busy = $state(false)
  let loading = $state(true)
  let editing = $state(false)
  let message = $state('')
  let picker = $state<HTMLSelectElement>()
  let empty = $state<HTMLParagraphElement>()
  let actions = $state<HTMLDivElement>()
  let confirm = $state<Action>()
  const current = $derived(lists.find((item) => item.id === selected))
  const ready = $derived(
    !player.incompleteQueue && !!player.queue.length && player.queue.every((song) => song.source === 'local'),
  )
  function choose(id: string) {
    selected = id
    name = lists.find((item) => item.id === id)?.name ?? ''
    confirm = undefined
    message = ''
  }
  async function cancel() {
    const action = confirm
    choose(selected)
    await tick()
    const opener = actions?.querySelector<HTMLButtonElement>(`[data-action="${action}"]:enabled`)
    const target = opener ?? picker ?? empty
    target?.focus()
  }
  async function update(action?: Action) {
    if (busy) return
    if ((action === 'delete' || action === 'replace') && confirm !== action) {
      confirm = action
      message = action === 'delete' ? 'Delete this playlist permanently?' : 'Replace all songs with the current queue?'
      await tick()
      actions?.querySelector<HTMLButtonElement>('[data-action="cancel"]')?.focus()
      return
    }
    if ((action === 'replace' || action === 'create') && !ready) return
    const restoreFocus = action && actions?.contains(document.activeElement)
    busy = true
    message = action ? 'Saving playlist…' : 'Loading playlists…'
    try {
      const result = await api(
        action
          ? {
              action,
              name,
              id: current?.id,
              revision: current?.revision,
              ids: action === 'create' || action === 'replace' ? player.queue.map((track) => track.rawId) : undefined,
            }
          : undefined,
      )
      lists = result.lists
      choose(action === 'create' ? lists.at(-1)!.id : action === 'delete' ? '' : selected)
      if (action) {
        message = result.warning ?? (action === 'delete' ? 'Playlist deleted.' : 'Playlist saved.')
        if (library.mode === 'playlists') await setMode('playlists', true)
      }
    } catch (error) {
      message = (error as Error).message
    } finally {
      loading = false
      busy = false
      await tick()
      if (restoreFocus && document.activeElement === document.body) {
        const target = picker ?? empty
        target?.focus()
      }
    }
  }
  onMount(() => {
    void update()
  })
</script>

<SettingGroup title="Local playlists">
  {#if loading || ready || lists.length || name || confirm || editing}
    <div
      class="editor"
      onfocusin={() => (editing = true)}
      onfocusout={(event) => {
        if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) editing = false
      }}
    >
      <select
        bind:this={picker}
        class="setting-input"
        aria-label="Local playlist"
        disabled={busy}
        value={selected}
        onchange={(e) => choose(e.currentTarget.value)}
      >
        <option value="">New playlist</option>
        {#each lists as list (list.id)}
          <option value={list.id}>{list.name} · {list.count}</option>
        {/each}
      </select>
      <input
        class="setting-input"
        aria-label="Playlist name"
        placeholder="Playlist name"
        maxlength="120"
        bind:value={name}
        disabled={busy}
        oninput={() => {
          confirm = undefined
          message = ''
        }}
      />
      <div class="actions" bind:this={actions}>
        {#if confirm}
          <Button
            size="sm"
            variant="destructive"
            disabled={busy || (confirm === 'replace' && !ready)}
            onclick={() => update(confirm)}
          >
            Confirm {confirm}
          </Button>
          <Button size="sm" variant="outline" data-action="cancel" disabled={busy} onclick={cancel}>Cancel</Button>
        {:else}
          {#if player.canLoadRemaining && player.queue.every((song) => song.source === 'local')}
            <Button size="sm" disabled={busy} onclick={loadRemainingQueue}>Load all songs</Button>
          {:else}
            <Button
              size="sm"
              data-action="replace"
              disabled={busy || !ready || !name.trim()}
              onclick={() => update(current ? 'replace' : 'create')}
            >
              {current ? 'Replace with queue' : 'Save queue'}
            </Button>
          {/if}
          {#if current}
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !name.trim() || name.trim() === current.name}
              onclick={() => update('rename')}
            >
              Rename
            </Button>
            <Button size="sm" variant="ghost" data-action="delete" disabled={busy} onclick={() => update('delete')}>
              Delete
            </Button>
          {/if}
        {/if}
      </div>
      <span role="status">
        {message ||
          (player.incompleteQueue
            ? 'Only a fully loaded queue can be saved.'
            : ready
              ? 'Saves the current order, including repeated songs.'
              : 'Queue local songs only to save a playlist.')}
      </span>
    </div>
  {:else}
    <p bind:this={empty} tabindex="-1" class="setting-help" role="status">
      {message || 'Queue local songs to save them as a playlist.'}
    </p>
  {/if}
</SettingGroup>

<style>
  p:focus-visible {
    outline: 2px solid var(--ui-accent);
    outline-offset: 3px;
  }
  .editor {
    display: grid;
    gap: 8px;
    padding: 12px 0;
    font-size: 13px;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
</style>
