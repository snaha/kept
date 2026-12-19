<script lang="ts">
  import NotificationStack, { notificationHost } from './notification-stack.svelte'
  import Notification from './notification.svelte'
  import { onMount, tick, untrack } from 'svelte'
  import Button from './ui/button.svelte'
  import SongFilters from './song-filters.svelte'
  import SongMenu from './song-menu.svelte'
  import SongPanel from './song-panel.svelte'
  import SongScope from './song-scope.svelte'
  import SongTable from './song-table.svelte'
  import {
    COLUMNS,
    defaultColumns,
    defaultLayout,
    isFixed,
    placeColumn,
    readLayout,
    type ColumnId,
    type ColumnLayout,
  } from './song-columns'
  import { createSongEditor } from './song-editor.svelte'
  import { ask, tidy } from './tidy.svelte'
  import { readJsonPreference, writePreference } from './preferences'

  const notices = notificationHost()
  let { onclose }: { onclose: () => void } = $props()
  const COLUMNS_PREFERENCE = 'song-columns',
    WIDTH_STEP = 16,
    SEARCH_DELAY_MS = 150,
    NOTICE_MS = 4000
  const bridge = window.musicCatalog!
  const editor = createSongEditor(
    bridge,
    untrack(() => tidy.query),
  )
  untrack(() => {
    tidy.query = undefined
  })
  // A link of the tidy-up card while this is open.
  $effect(() => {
    const { query } = tidy
    if (query)
      untrack(() => {
        tidy.query = undefined
        editor.show(query)
        void tick().then(() => table?.focus())
      })
  })
  let layout = $state.raw<ColumnLayout>(readLayout(readJsonPreference<unknown>(COLUMNS_PREFERENCE, {})))
  let listWidth = $state(window.innerWidth)
  // Apart from the widths, so that resizing draws no cell again.
  const order = $derived(layout.order),
    picked = $derived(layout.shown)
  const shown = $derived(picked ?? defaultColumns(listWidth))
  const ordered = $derived(order.flatMap((id) => COLUMNS.find((column) => column.id === id) ?? []))
  const columns = $derived(ordered.filter((column) => shown.includes(column.id)))
  let root = $state<HTMLElement>(),
    table = $state<SongTable>(),
    searchTimer: ReturnType<typeof setTimeout> | undefined
  const count = (value: number, one: string, more: string) => `${value.toLocaleString()} ${value === 1 ? one : more}`

  onMount(() => {
    const active = document.activeElement
    const opener =
      active?.closest('.notification')?.querySelector<HTMLElement>('.head') ??
      (active instanceof HTMLElement ? active : undefined)
    void editor.open()
    void tick().then(() => table?.focus())
    return () => {
      clearTimeout(searchTimer)
      editor.dispose()
      const target =
        opener?.isConnected && opener !== document.body && !opener.closest('[inert]')
          ? opener
          : document.querySelector<HTMLElement>('.settings-trigger')
      target?.focus({ preventScroll: true })
    }
  })
  function toggleColumn(id: ColumnId) {
    arrange({ ...layout, shown: shown.includes(id) ? shown.filter((item) => item !== id) : [...shown, id] })
  }
  function arrange(next: ColumnLayout, done = true) {
    layout = next
    if (done) writePreference(COLUMNS_PREFERENCE, JSON.stringify(next))
  }
  // What dragging the header does, for the keyboard.
  async function columnKeys(event: KeyboardEvent, id: ColumnId) {
    if (!event.altKey || !event.key.startsWith('Arrow') || isFixed(id)) return
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      table?.resizeBy(id, event.key === 'ArrowLeft' ? -WIDTH_STEP : WIDTH_STEP)
      return
    }
    const box = event.currentTarget as HTMLElement,
      up = event.key === 'ArrowUp'
    const neighbour = layout.order[layout.order.indexOf(id) + (up ? -1 : 1)]
    if (!neighbour || isFixed(neighbour)) return
    arrange({ ...layout, order: placeColumn(layout.order, id, neighbour, up ? 'before' : 'after') })
    await tick()
    box.focus()
  }
  // A notice with nothing to undo goes by itself.
  $effect(() => {
    const { notice } = editor
    if (!notice || notice.batch || notice.failed) return
    const timer = setTimeout(() => editor.dismissNotice(), NOTICE_MS)
    return () => clearTimeout(timer)
  })
  let closing = $state(false)
  function close() {
    if (editor.dirty && editor.selectedCount > 1) closing = true
    else onclose()
  }
  function keys(event: KeyboardEvent) {
    // The keys of the cover wall and the player stay out of the way of the table; the media keys keep working.
    if (event.defaultPrevented) return
    if (event.key === 'Escape') {
      event.preventDefault()
      close()
    } else if (event.key !== 'Tab' && !(event.metaKey || event.ctrlKey) && event.key !== 'F11') event.stopPropagation()
    if (
      (event.metaKey || event.ctrlKey) &&
      event.key.toLowerCase() === 'z' &&
      !(event.target as HTMLElement).matches('input') &&
      editor.notice?.batch
    ) {
      event.preventDefault()
      void editor.undo()
    }
  }
</script>

<!-- Svelte hands keys out from the root, so a listener on this element itself would take them before the table and the fields. -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="manage" bind:this={root} aria-labelledby="manage-title" role="region" tabindex="-1" onkeydown={keys}>
  <header>
    <h1 id="manage-title">Manage library</h1>
    {#if notices?.visible.length}
      <NotificationStack {notices} bar />
    {:else if editor.counts}
      <p class="incomplete">
        {editor.counts.incomplete
          ? `${count(editor.counts.incomplete, 'song is', 'songs are')} missing information`
          : 'Nothing is missing'}
      </p>
    {/if}
    {#if window.musicTidy && tidy.status.state === 'idle'}
      <Button
        variant="outline"
        size="sm"
        title="Look for missing information in your files and the services you allow"
        onclick={() => {
          // Starting cleanup replaces this button. Keep Escape with the editor's draft guard.
          root?.focus({ preventScroll: true })
          void ask((tidyUp) => tidyUp.start())
        }}
      >
        Tidy up library
      </Button>
    {/if}
    <button class="close" aria-label="Close Manage library" title="Close" onclick={close}>
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.7"
        aria-hidden="true"
      >
        <path d="m6 6 12 12M18 6 6 18" />
      </svg>
    </button>
  </header>
  <div class="work">
    <div class="list" bind:clientWidth={listWidth}>
      <div class="tools">
        <input
          class="search"
          type="search"
          placeholder="Search everything…"
          aria-label="Search songs"
          autocomplete="off"
          spellcheck="false"
          maxlength="200"
          value={editor.query.text}
          oninput={(event) => {
            const text = event.currentTarget.value
            clearTimeout(searchTimer)
            searchTimer = setTimeout(() => editor.search(text), SEARCH_DELAY_MS)
          }}
        />
        <SongFilters {editor} />
        <span class="total" role="status">{editor.loading ? '' : count(editor.total, 'song', 'songs')}</span>
        {#if !editor.loading && editor.matching !== editor.total}<Button
            variant="ghost"
            size="sm"
            onclick={() => editor.reopen()}
            title="Some songs changed since this list was made"
          >
            Refresh list
          </Button>{/if}
        <span class="space"></span>
        <SongMenu label="Columns" align="end" width={280}>
          {#snippet button()}<svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.7"
              aria-hidden="true"
            >
              <rect x="4" y="4" width="16" height="16" rx="2" /><path d="M4 10h16M10 4v16M15 10v10" />
            </svg>{/snippet}
          {#snippet children()}
            <div class="menu-title">
              <span>Columns</span><Button
                variant="ghost"
                size="sm"
                aria-label="Reset columns"
                onclick={() => arrange(defaultLayout())}
              >
                Reset
              </Button>
            </div>
            {#each ordered as column (column.id)}<label class="column">
                <input
                  type="checkbox"
                  checked={shown.includes(column.id)}
                  disabled={columns.length === 1 && shown.includes(column.id)}
                  aria-describedby="columns-help"
                  onkeydown={(event) => void columnKeys(event, column.id)}
                  onchange={() => toggleColumn(column.id)}
                />
                {column.label}
              </label>{/each}
            <p class="menu-help" id="columns-help">
              Drag a column's header to move it, or its edge to resize it. With the keyboard: Alt with ↑ ↓ moves the
              column, Alt with ← → resizes it.
            </p>
          {/snippet}
        </SongMenu>
      </div>
      {#if editor.error}<p class="problem" role="alert">
          The songs could not be listed. <Button variant="outline" size="sm" onclick={() => void editor.open()}>
            Try again
          </Button>
        </p>{/if}
      <SongTable
        bind:this={table}
        {editor}
        {columns}
        widths={layout.widths}
        onleave={close}
        onresize={(widths, done) => arrange({ ...layout, widths }, done)}
        onmove={(id, neighbour, side) => arrange({ ...layout, order: placeColumn(layout.order, id, neighbour, side) })}
      />
    </div>
    <SongPanel
      {editor}
      saveCover={bridge.saveCover}
      onclose={() => {
        editor.clearSelection()
        table?.focus()
      }}
    />
    {#if editor.busy}
      <Notification
        className="edit-notice"
        state="running"
        title={editor.busy}
        percent={editor.progress?.percent}
        summary={editor.progress?.summary}
      />
    {:else if editor.notice}
      <Notification
        className="edit-notice"
        state={editor.notice?.failed ? 'failed' : 'finished'}
        title={editor.notice?.text ?? ''}
        expanded
      >
        {#snippet actions()}
          {#if editor.notice?.batch}<button class="primary" onclick={() => void editor.undo()}>Undo</button>{/if}
          <button aria-label="Dismiss" onclick={() => editor.dismissNotice()}>Close</button>
        {/snippet}
      </Notification>
    {/if}
  </div>
  <SongScope
    {editor}
    {closing}
    onclosing={(leave) => {
      closing = false
      if (leave) {
        editor.discard()
        onclose()
      }
    }}
  />
</div>

<style>
  .manage {
    --song-line: #ffffff14;
    --song-raised: #262626;
    --song-hover: #272727;
    --song-selected: #354761;
    --song-suggested: #6ea8fe;
    --song-suggested-soft: #6ea8fe1f;
    --song-danger: #f87171;
    --ui-surface: #212121;
    position: fixed;
    inset: 0 0 var(--botbar, 60px);
    z-index: 7;
    display: flex;
    flex-direction: column;
    background: var(--ui-surface);
    color: var(--ui-text);
    font: 14px/20px var(--ui-font);
    outline: none;
  }
  header {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 44px;
    flex-shrink: 0;
    padding: 0 8px 0 16px;
    background: #0c0c0c;
  }
  header:has(> :global(.notifications)) {
    align-items: flex-start;
  }
  header:has(> :global(.notifications)) > :global(button) {
    margin-top: 4px;
  }
  h1 {
    flex: 1;
    margin: 0;
    font: 600 14px/44px var(--ui-font);
    white-space: nowrap;
  }
  .incomplete {
    margin: 0;
    color: var(--ui-text-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .close {
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    padding: 0;
    border: 0;
    border-radius: 8px;
    background: none;
    color: var(--ui-text);
    cursor: pointer;
  }
  .close:hover {
    background: #ffffff14;
  }
  .work {
    position: relative;
    display: flex;
    flex: 1;
    min-height: 0;
  }
  .list {
    position: relative;
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
  }
  .tools {
    position: relative;
    z-index: 3;
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 60px;
    flex-shrink: 0;
    box-sizing: border-box;
    padding: 8px 16px;
    border-bottom: 1px solid var(--song-line);
    flex-wrap: wrap;
  }
  .search {
    width: 250px;
    min-width: 120px;
    flex-shrink: 1;
    height: 32px;
    box-sizing: border-box;
    padding: 0 10px;
    border: 1px solid var(--song-line);
    border-radius: 8px;
    background: #ffffff05;
    color: var(--ui-text);
    font: 14px/20px var(--ui-font);
  }
  .search::placeholder {
    color: var(--ui-text-muted);
    opacity: 1;
  }
  .search:focus-visible {
    outline: none;
    border-color: #8a8a8a;
    box-shadow: 0 0 0 3px #7373733d;
  }
  .total {
    color: var(--ui-text-muted);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .space {
    flex: 1;
  }
  .menu-title {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin: 0 0 6px 6px;
    color: var(--ui-text-muted);
    font-size: 13px;
  }
  .menu-help {
    margin: 8px 6px 4px;
    color: var(--ui-text-muted);
    font-size: 13px;
    line-height: 18px;
  }
  .column {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 32px;
    padding: 0 6px;
    border-radius: 6px;
    cursor: pointer;
  }
  .column:hover {
    background: #ffffff0a;
  }
  .problem {
    margin: 0;
    padding: 12px 16px;
    color: var(--song-danger);
  }
  .manage :global(input[type='checkbox']) {
    appearance: none;
    flex-shrink: 0;
    width: 16px;
    height: 16px;
    margin: 2px 0;
    border: 1px solid #ffffff2e;
    border-radius: 4px;
    background: #ffffff0a;
    cursor: pointer;
  }
  .manage :global(input[type='checkbox']:checked) {
    border-color: #f5f5f5;
    background: #f5f5f5
      url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath d='m3.5 8 3 3 6-6' fill='none' stroke='%23262626' stroke-width='1.9' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E")
      center/14px no-repeat;
  }
  .manage :global(input[type='checkbox']:indeterminate) {
    border-color: #f5f5f5;
    background: #f5f5f5
      url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath d='M4 8h8' fill='none' stroke='%23262626' stroke-width='1.9' stroke-linecap='round'/%3E%3C/svg%3E")
      center/14px no-repeat;
  }
  .manage :global(input[type='checkbox']:disabled) {
    opacity: 0.45;
    cursor: default;
  }
  .manage :global(:is(button, input[type='checkbox']):focus-visible) {
    outline: 2px solid #d4d4d4;
    outline-offset: 2px;
  }
  @media (max-width: 860px) {
    header {
      flex-wrap: wrap;
      row-gap: 0;
    }
  }
  @media (max-width: 700px) {
    .tools {
      gap: 6px;
      padding: 8px;
    }
    .search {
      width: 100%;
    }
    .incomplete {
      display: none;
    }
  }
  @media (prefers-reduced-motion: no-preference) {
    .manage {
      animation: manage-arrive 160ms var(--ui-ease, ease-out);
    }
    @keyframes manage-arrive {
      from {
        opacity: 0.6;
        transform: translateY(8px);
      }
    }
  }
</style>
