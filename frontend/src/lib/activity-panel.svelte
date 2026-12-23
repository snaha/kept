<script lang="ts">
  import { tick } from 'svelte'
  import Button from './ui/button.svelte'
  import type { ActivityEntry } from './activity'
  // onundo: the whole change, or one operation of it.
  let { entries, onundo }: { entries: ActivityEntry[]; onundo: (id: string, operation?: number) => void } = $props()
  // Keep the original receipt and operation index for single-field undo.
  const groups = $derived.by(() => {
    const groups: { entry: ActivityEntry; parts: ActivityEntry[] }[] = []
    const steps = new Map<string, ActivityEntry[]>()
    for (const entry of entries) {
      const existing = entry.step && steps.get(entry.step)
      if (existing) existing.push(entry)
      else {
        const parts = [entry]
        groups.push({ entry, parts })
        if (entry.step) steps.set(entry.step, parts)
      }
    }
    return groups.map(({ entry, parts }) => ({
      ...entry,
      id: parts.find((p) => !p.undone)?.id ?? entry.id,
      undone: parts.every((p) => p.undone),
      // Step undo asks the ledger to skip later edits. A dependency on one
      // song must not disable undo for every other song in the same receipt.
      undoable: parts.some((p) => !p.undone && (p.step || p.undoable !== false)),
      detail:
        entry.step && parts.some((p) => !p.undone && p.undoable === false) ? 'Undo keeps later edits.' : entry.detail,
      operations: parts.flatMap((p) =>
        (p.operations ?? []).map((op) => ({ ...op, receipt: p.id, blocked: !p.step && p.undoable === false })),
      ),
    }))
  })
  const NOT_SET = 'not set'
  // A long change shows its first parts until the rest is asked for.
  const PARTS_SHOWN = 3
  let opened = $state<string[]>([])
  const partsOf = (entry: (typeof groups)[number]) =>
    opened.includes(entry.id) || (entry.operations?.length ?? 0) <= PARTS_SHOWN + 1
      ? (entry.operations ?? [])
      : entry.operations!.slice(0, PARTS_SHOWN)
  // The button gives way to the parts, so the focus goes to the first new one.
  async function showAll(entry: ActivityEntry, event: MouseEvent) {
    const list = (event.currentTarget as HTMLElement).closest('.text')?.querySelector('.compare')
    opened = [...opened, entry.id]
    await tick()
    list?.children[PARTS_SHOWN]?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true })
  }
  // Who made the change, naming the route behind an automated one.
  const who = (entry: ActivityEntry) => (entry.actor === 'you' ? 'You' : entry.route ? `Kept (${entry.route})` : 'Kept')
  const time = (at: number) =>
    new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
</script>

<section class="activity" aria-label="Activity">
  {#if entries.length}
    <ol>
      {#each groups as entry (entry.step ?? entry.id)}
        <li class:undone={entry.undone}>
          <div class="text">
            <span class="summary">
              {entry.summary}{entry.step ? ' · ' + entry.operations.length.toLocaleString() : ''}
            </span>
            {#if entry.detail}<span class="detail">{entry.detail}</span>{/if}
            <!-- What Kept changed, before and after. A change of several parts can be taken back one part at a time. -->
            {#if entry.actor === 'kept' && entry.operations?.length}
              {@const parts = entry.operations.length > 1}
              <ul class="compare" aria-label="What changed">
                {#each partsOf(entry) as operation (operation.receipt + ':' + operation.index)}
                  <li class:undone={operation.undone}>
                    <span class="what">
                      {#if operation.of}<span class="song">{operation.of}</span>{/if}{operation.label}
                    </span>
                    <span class="values">
                      {#if !operation.beforeUnknown}<span class="before">
                          <span class="sr">{'was '}</span>{operation.before ?? NOT_SET}
                        </span><span class="arrow" aria-hidden="true">→</span>{/if}<span class="after">
                        <span class="sr">{'now '}</span>{operation.after ?? NOT_SET}
                      </span>
                    </span>
                    {#if parts && !entry.undone}
                      {#if operation.undone}<span class="state">Undone</span>
                      {:else}<Button
                          variant="outline"
                          size="sm"
                          disabled={operation.blocked}
                          aria-label="Undo only: {operation.of
                            ? `${operation.of}, `
                            : ''}{operation.label}, {operation.after ?? NOT_SET}"
                          onclick={() => onundo(operation.receipt, operation.index)}
                        >
                          Undo
                        </Button>{/if}
                    {/if}
                  </li>
                {/each}
              </ul>
              {#if partsOf(entry).length < entry.operations.length}<button
                  class="rest"
                  onclick={(event) => void showAll(entry, event)}
                >
                  Show {entry.operations.length - PARTS_SHOWN} more
                </button>{/if}
            {/if}
            <span class="meta">
              {entry.step ? 'Automatic · Offline' : who(entry)} ·
              <time datetime={new Date(entry.at).toISOString()}>{time(entry.at)}</time>
            </span>
          </div>
          {#if entry.undone}<span class="state">Undone</span>
          {:else}<Button
              variant="outline"
              size="sm"
              disabled={entry.undoable === false}
              aria-label="{entry.step ? 'Undo step' : 'Undo'}: {entry.summary}"
              onclick={() => onundo(entry.id)}
            >
              {entry.step ? 'Undo step' : (entry.operations?.length ?? 0) > 1 ? 'Undo all' : 'Undo'}
            </Button>{/if}
        </li>
      {/each}
    </ol>
  {:else}
    <p class="empty">Nothing yet. Changes Kept makes to your library will be listed here, each with an Undo.</p>
  {/if}
</section>

<style>
  .activity {
    display: flex;
    flex-direction: column;
    gap: 10px;
    color: var(--ui-text);
    font: 14px/1.4 var(--ui-font);
  }
  ol {
    display: flex;
    flex-direction: column;
    margin: 0;
    padding: 0;
    list-style: none;
    border: 1px solid var(--ui-border);
    border-radius: var(--ui-radius);
    overflow: hidden;
  }
  ol > li {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 12px;
    background: var(--ui-surface);
  }
  ol > li + li {
    border-top: 1px solid var(--ui-border);
  }
  .text {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    flex: 1;
  }
  .compare {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin: 6px 0;
    padding: 0;
    list-style: none;
    font-size: 13px;
  }
  .compare li {
    display: grid;
    grid-template-columns: minmax(72px, 2fr) minmax(0, 3fr) auto;
    align-items: center;
    gap: 10px;
  }
  .what {
    color: var(--ui-text-muted);
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .song {
    display: block;
    color: var(--ui-text);
  }
  .rest {
    align-self: flex-start;
    min-height: 30px;
    margin-bottom: 4px;
    padding: 0;
    border: 0;
    background: none;
    color: var(--ui-text);
    font: 500 13px/20px var(--ui-font);
    text-decoration: underline;
    text-underline-offset: 3px;
    cursor: pointer;
  }
  .rest:focus-visible {
    outline: 2px solid var(--ui-accent);
    outline-offset: 2px;
  }
  .values {
    display: flex;
    flex-wrap: wrap;
    gap: 2px 8px;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .before {
    color: var(--ui-text-muted);
    text-decoration: line-through;
  }
  .arrow {
    color: var(--ui-text-muted);
  }
  .compare .undone .after {
    color: var(--ui-text-muted);
    text-decoration: line-through;
  }
  .compare .undone .before {
    color: var(--ui-text);
    text-decoration: none;
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  .summary {
    overflow-wrap: anywhere;
  }
  .detail,
  .meta,
  .state,
  .empty {
    color: var(--ui-text-muted);
    font-size: 12px;
  }
  ol > .undone .summary {
    text-decoration: line-through;
    color: var(--ui-text-muted);
  }
  /* The same box as the Undo button it replaces, so undoing never moves or re-wraps a row. */
  .state {
    flex-shrink: 0;
    display: grid;
    place-items: center;
    min-width: 56px;
    min-height: 30px;
    box-sizing: border-box;
  }
  li :global([data-slot='button']) {
    flex-shrink: 0;
    min-width: 56px;
    min-height: 30px;
  }
  ol > li > :global([data-slot='button']),
  ol > li > .state {
    min-width: 72px;
  }
  .empty {
    margin: 0;
    padding: 14px 12px;
    border: 1px dashed var(--ui-border);
    border-radius: var(--ui-radius);
  }
  @media (max-width: 600px) {
    .compare li {
      grid-template-columns: minmax(0, 1fr) auto;
      gap: 2px 10px;
    }
    .values {
      grid-row: 2;
    }
    .compare li > :global([data-slot='button']),
    .compare .state {
      grid-area: 1 / 2 / span 2;
    }
    .rest {
      min-height: 44px;
    }
    li :global([data-slot='button']),
    .state {
      min-height: 44px;
      min-width: 64px;
    }
  }
</style>
