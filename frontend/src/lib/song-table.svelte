<script lang="ts">
  import { coverUrl } from './api.svelte'
  import { untrack } from 'svelte'
  import {
    STATE_LABELS,
    cellText,
    isFixed,
    type Column,
    type ColumnId,
    type ColumnWidths,
    type Side,
  } from './song-columns'
  import { createColumnDrag } from './song-column-drag.svelte'
  import type { SongEditorState } from './song-editor.svelte'
  import type { SongField } from '../../../shared/song-rows'

  let {
    editor,
    columns,
    widths,
    onresize,
    onmove,
    onleave,
  }: {
    editor: SongEditorState
    columns: Column[]
    widths: ColumnWidths
    onleave: () => void
    onresize: (widths: ColumnWidths, done: boolean) => void
    onmove: (id: ColumnId, neighbour: ColumnId, side: Side) => void
  } = $props()
  const ROW_HEIGHT = 36,
    HEADER_HEIGHT = 40,
    OVERSCAN = 8,
    COVER_SIZE = 64,
    LOAD_DELAY_MS = 40
  let scroller = $state<HTMLDivElement>(),
    scrollTop = $state(0),
    height = $state(0)
  const drag = createColumnDrag({
    scroller: () => scroller,
    columns: () => columns,
    widths: () => widths,
    onresize: (next, done) => onresize(next, done),
    onmove: (id, neighbour, side) => onmove(id, neighbour, side),
  })
  $effect(() => () => untrack(drag.dispose))
  // Columns share the window until one is resized. Then each has its own width and resizing one leaves the others alone.
  const sized = $derived(Object.keys(widths).length > 0)
  const widthOf = (column: Column) => widths[column.id] ?? column.width
  const template = $derived(
    columns
      .map((column, at) =>
        sized || isFixed(column.id)
          ? `${widthOf(column)}px`
          : `minmax(${column.width}px, ${at === columns.length - 1 ? 1.5 : 1}fr)`,
      )
      .join(' '),
  )
  const tableWidth = $derived(
    Math.max(
      drag.floor,
      columns.reduce((sum, column) => sum + widthOf(column), 0),
    ),
  )
  const first = $derived(Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN))
  const last = $derived(Math.min(editor.total, Math.ceil((scrollTop + height) / ROW_HEIGHT) + OVERSCAN))
  const positions = $derived(Array.from({ length: Math.max(0, last - first) }, (_, at) => first + at))
  // A fast scroll asks only for where it stops.
  $effect(() => {
    const from = first,
      to = last,
      ready = editor.total > 0
    const timer = setTimeout(() => {
      if (ready) void editor.loadRows(from, to)
    }, LOAD_DELAY_MS)
    return () => clearTimeout(timer)
  })
  // A new list starts at its top, or at the song that is still selected.
  let query: unknown
  $effect(() => {
    const next = editor.query,
      { current, total, loading } = editor
    if (loading || next === query || !total) return
    const isFirst = query === undefined
    query = next
    if (!isFirst) scroller?.scrollTo({ top: editor.selectedCount ? Math.max(0, current * ROW_HEIGHT - height / 2) : 0 })
  })

  export const resizeBy = (id: ColumnId, by: number) => drag.resizeBy(id, by)
  export function focus() {
    scroller?.focus({ preventScroll: true })
  }
  function reveal(position: number) {
    if (!scroller) return
    const top = position * ROW_HEIGHT,
      room = height - HEADER_HEIGHT
    if (top < scroller.scrollTop) scroller.scrollTop = top
    else if (top + ROW_HEIGHT > scroller.scrollTop + room) scroller.scrollTop = top + ROW_HEIGHT - room
  }
  function press(event: MouseEvent, position: number) {
    if (event.shiftKey) editor.extend(position, event.metaKey || event.ctrlKey)
    else if (event.metaKey || event.ctrlKey) editor.toggle(position)
    else editor.select(position)
  }
  function keys(event: KeyboardEvent) {
    if (event.target !== scroller || event.altKey) return
    const combo = event.metaKey || event.ctrlKey,
      page = Math.max(1, Math.floor((height - HEADER_HEIGHT) / ROW_HEIGHT) - 1)
    const move: Record<string, number> = {
      ArrowDown: 1,
      ArrowUp: -1,
      PageDown: page,
      PageUp: -page,
      Home: -editor.total,
      End: editor.total,
    }
    if (combo && event.key.toLowerCase() === 'a') editor.selectAll()
    else if (event.key in move && editor.total) {
      const start =
        editor.selectedCount || event.shiftKey
          ? editor.current + move[event.key]
          : event.key === 'End'
            ? editor.total - 1
            : editor.current
      const next = Math.min(editor.total - 1, Math.max(0, start))
      if (event.shiftKey) editor.extend(next)
      else editor.select(next)
      reveal(next)
    } else if (event.key === ' ' && editor.total) editor.toggle(editor.current)
    else if (event.key === 'Escape' && editor.selectedCount) editor.clearSelection()
    else if (event.key === 'Escape') onleave()
    else return
    event.preventDefault()
    event.stopPropagation()
  }
  const stateOf = (position: number, column: Column) => editor.rowAt(position)?.states[column.id as SongField]
  const sortLabel = (column: Column) =>
    editor.query.sort === column.sort ? (editor.query.descending ? 'descending' : 'ascending') : 'none'
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div
  class="songs"
  class:resizing={drag.resizing}
  class:moving={drag.moving}
  bind:this={scroller}
  bind:clientHeight={height}
  onscroll={() => (scrollTop = scroller?.scrollTop ?? 0)}
  onkeydown={keys}
  tabindex="0"
  role="grid"
  aria-label="Songs"
  aria-multiselectable="true"
  aria-rowcount={editor.total + 1}
  aria-colcount={columns.length}
  aria-busy={editor.loading}
  aria-activedescendant={editor.total && editor.rowAt(editor.current) ? `song-row-${editor.current}` : undefined}
  style:--template={template}
  style:--table-width="{tableWidth}px"
  style:--row="{ROW_HEIGHT}px"
  style:--head="{HEADER_HEIGHT}px"
>
  <div class="row head" role="row" aria-rowindex="1">
    {#each columns as column (column.id)}
      {@const moved = drag.moving?.id === column.id ? drag.moving : undefined}
      <!-- svelte-ignore a11y_interactive_supports_focus -->
      <div
        role="columnheader"
        class="cell"
        class:cover={isFixed(column.id)}
        class:moved
        aria-sort={column.sort ? sortLabel(column) : undefined}
        style:transform={moved ? `translateX(${moved.offset}px)` : undefined}
        onpointerdown={(event) => drag.startMove(event, column.id)}
      >
        {#if column.sort}
          {@const sort = column.sort}
          <button
            tabindex="-1"
            onclick={() => {
              if (drag.clicked()) editor.sortBy(sort)
            }}
          >
            <span class="label">{column.label}</span>{#if editor.query.sort === sort}<svg
                class:descending={editor.query.descending}
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                aria-hidden="true"
              >
                <path d="m7 14 5-5 5 5" />
              </svg>{/if}
          </button>
        {:else}<span class={isFixed(column.id) ? 'sr' : 'label'}>{column.label}</span>{/if}
        {#if !isFixed(column.id)}<span
            class="edge"
            class:held={drag.resizing === column.id}
            role="presentation"
            title="Drag to resize, double-click to fit"
            onpointerdown={(event) => drag.startResize(event, column.id)}
            ondblclick={() => drag.fit(column.id)}
          ></span>{/if}
      </div>
    {/each}
    {#if drag.moving?.mark !== undefined}<span class="mark" style:left="{drag.moving.mark}px" style:height="{height}px"
      ></span>{/if}
  </div>
  <div class="body-rows" style:height="{editor.total * ROW_HEIGHT}px">
    {#each positions as position (position)}
      {@const row = editor.rowAt(position)}
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_interactive_supports_focus -->
      <div
        id="song-row-{position}"
        class="row"
        class:selected={editor.isSelected(position)}
        class:current={position === editor.current}
        class:away={row && !row.available}
        role="row"
        aria-rowindex={position + 2}
        aria-selected={editor.isSelected(position)}
        style:transform="translateY({position * ROW_HEIGHT}px)"
        onclick={(event) => press(event, position)}
        onmousedown={(event) => {
          if (event.shiftKey) event.preventDefault()
        }}
      >
        {#each columns as column (column.id)}
          {#if column.id === 'cover'}
            <div class="cell cover" role="gridcell">
              {#if row?.hasCover && row.values.cover}<img
                  src={coverUrl(String(row.values.cover), COVER_SIZE)}
                  alt=""
                  loading="lazy"
                  draggable="false"
                />{:else if row}<span class="blank" aria-label="No cover"></span>{/if}
            </div>
          {:else if row}
            {@const state = stateOf(position, column)}
            {@const text =
              column.id === 'album' && !row.values.album && row.folder
                ? `Folder: ${row.folder}`
                : cellText(row, column.id)}
            <div
              class="cell"
              class:muted={column.muted || (column.id === 'album' && !row.values.album)}
              class:suggested={state === 'suggested'}
              role="gridcell"
              title={text ? (state ? `${text} (${STATE_LABELS[state]})` : text) : undefined}
            >
              {text}{#if state === 'suggested'}<span class="sr"> (suggested)</span>{/if}
            </div>
          {:else}<div class="cell" role="gridcell"><span class="wait"></span></div>{/if}
        {/each}
      </div>
    {/each}
  </div>
  {#if !editor.loading && !editor.total}
    <div class="none">
      <p>
        {editor.counts?.songs ? 'No songs match.' : 'No songs yet. They appear here once your music folders are read.'}
      </p>
    </div>
  {/if}
</div>

<style>
  .songs {
    position: relative;
    flex: 1;
    min-width: 0;
    min-height: 0;
    overflow: auto;
    scrollbar-width: thin;
    scrollbar-color: #ffffff40 transparent;
    overscroll-behavior: contain;
    outline: none;
    user-select: none;
    -webkit-user-select: none;
  }
  .row {
    display: grid;
    grid-template-columns: var(--template);
    width: 100%;
    min-width: var(--table-width);
    height: var(--row);
    align-items: center;
    box-sizing: border-box;
    border-bottom: 1px solid var(--song-line);
  }
  .head {
    position: sticky;
    top: 0;
    z-index: 2;
    height: var(--head);
    background: var(--ui-surface);
  }
  .head .cell {
    position: relative;
  }
  .head .cell.cover {
    position: sticky;
  }
  .head .label {
    display: block;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    font-weight: 500;
  }
  .head button {
    display: flex;
    align-items: center;
    gap: 4px;
    width: 100%;
    padding: 8px 0;
    border: 0;
    background: none;
    color: inherit;
    font: 500 14px/20px var(--ui-font);
    text-align: left;
    cursor: pointer;
    white-space: nowrap;
  }
  .head svg {
    flex-shrink: 0;
  }
  .head svg.descending {
    transform: rotate(180deg);
  }
  .edge {
    position: absolute;
    inset: 0 0 0 auto;
    width: 10px;
    cursor: col-resize;
    touch-action: none;
  }
  .edge::after {
    position: absolute;
    inset: 10px 0 10px auto;
    width: 1px;
    background: #ffffff2e;
    opacity: 0;
    content: '';
  }
  .head:hover .edge::after {
    opacity: 1;
  }
  .edge:hover::after,
  .edge.held::after {
    inset-block: 0;
    width: 2px;
    background: var(--ui-text);
    opacity: 1;
  }
  .moving .edge::after {
    opacity: 0;
  }
  .songs.resizing,
  .songs.resizing * {
    cursor: col-resize;
  }
  .songs.moving,
  .songs.moving * {
    cursor: grabbing;
  }
  .head .cell.moved {
    z-index: 2;
    align-self: stretch;
    display: flex;
    align-items: center;
    border-radius: 6px;
    background: var(--song-raised);
    box-shadow: 0 4px 16px #0009;
  }
  .mark {
    position: absolute;
    top: 0;
    z-index: 1;
    width: 2px;
    background: var(--ui-text);
    pointer-events: none;
  }
  .body-rows {
    position: relative;
    min-width: var(--table-width);
  }
  .body-rows .row {
    position: absolute;
    inset: 0 0 auto;
    background: var(--ui-surface);
    cursor: default;
    contain: strict;
  }
  .body-rows .row:hover {
    background: var(--song-hover);
  }
  .body-rows .row.selected {
    background: var(--song-selected);
  }
  .songs:focus-visible .row.current {
    outline: 2px solid var(--ui-text);
    outline-offset: -2px;
  }
  /* The picture lies over the row while the list scrolls sideways, so it carries its part of the ring. */
  .songs:focus-visible .row.current .cell.cover {
    box-shadow:
      inset 2px 2px var(--ui-text),
      inset 0 -2px var(--ui-text);
  }
  .row.away {
    opacity: 0.45;
  }
  .cell {
    overflow: hidden;
    box-sizing: border-box;
    padding: 0 12px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .cell.muted {
    color: var(--ui-text-muted);
  }
  .cell.suggested {
    color: var(--song-suggested);
  }
  .cell.cover {
    position: sticky;
    left: 0;
    z-index: 1;
    display: grid;
    place-items: center;
    height: 100%;
    padding: 0;
    background: inherit;
  }
  .cover img,
  .blank {
    display: block;
    width: 28px;
    height: 28px;
    border-radius: 2px;
    object-fit: cover;
  }
  .blank {
    background: var(--cover-blank);
  }
  .wait {
    display: block;
    width: 60%;
    height: 10px;
    border-radius: 5px;
    background: #ffffff0f;
  }
  .none {
    position: absolute;
    inset: var(--head) 0 0;
    display: grid;
    place-items: center;
    color: var(--ui-text-muted);
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
</style>
