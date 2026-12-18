<script lang="ts">
  import SongMenu from './song-menu.svelte'
  import { EDIT_LABELS, FIELD_LABELS, GROUP_LABELS } from './song-columns'
  import type { SongEditorState } from './song-editor.svelte'
  import type { EditKind, MissingField, MissingGroup } from '../../../shared/song-rows'
  import { EDIT_KINDS, MISSING_FIELDS } from '../../../shared/song-rows.js'

  let { editor }: { editor: SongEditorState } = $props()
  const groups = Object.entries(MISSING_FIELDS) as [MissingGroup, readonly MissingField[]][]
  let unfolded = $state<MissingGroup[]>([])
  const missing = $derived(editor.query.missing),
    edits = $derived(editor.query.edits)
  const count = (value: number | undefined) => (value ?? 0).toLocaleString()
  const chosen = (names: readonly MissingField[]) => names.filter((name) => missing.includes(name)).length
  // A whole group is one chip, a part of it names its fields.
  const chips = $derived(
    groups.flatMap(([group, names]) =>
      chosen(names) === names.length
        ? [GROUP_LABELS[group]]
        : names.filter((name) => missing.includes(name)).map((name) => FIELD_LABELS[name]),
    ),
  )
  const MAX_CHIPS = 2
  function toggleGroup(names: readonly MissingField[]) {
    const rest = missing.filter((name) => !names.includes(name))
    editor.filterMissing(chosen(names) === names.length ? rest : [...rest, ...names])
  }
  const toggleField = (name: MissingField) =>
    editor.filterMissing(missing.includes(name) ? missing.filter((item) => item !== name) : [...missing, name])
  const toggleEdit = (kind: EditKind) =>
    editor.filterEdits(edits.includes(kind) ? edits.filter((item) => item !== kind) : [...edits, kind])
</script>

{#snippet chipRow(labels: string[])}
  {#each labels.slice(0, MAX_CHIPS) as label (label)}<span class="chip">{label}</span>{/each}
  {#if labels.length > MAX_CHIPS}<span class="chip">+{labels.length - MAX_CHIPS}</span>{/if}
{/snippet}

<SongMenu label={`Missing${chips.length ? `: ${chips.join(', ')}` : ''}`}>
  {#snippet button()}Missing {@render chipRow(chips)}{/snippet}
  {#snippet children()}
    {#each groups as [group, names] (group)}
      {@const some = chosen(names)}
      <div class="line">
        <label>
          <input
            type="checkbox"
            checked={some === names.length}
            indeterminate={some > 0 && some < names.length}
            onchange={() => toggleGroup(names)}
          />
          {GROUP_LABELS[group]} <span class="count">{count(editor.counts?.missingGroups[group])}</span>
        </label>
        {#if names.length > 1}
          {@const open = unfolded.includes(group)}
          <button
            class="fold"
            aria-label={`${open ? 'Hide' : 'Show'} the fields of ${GROUP_LABELS[group]}`}
            aria-expanded={open}
            onclick={() => (unfolded = open ? unfolded.filter((item) => item !== group) : [...unfolded, group])}
          >
            <svg
              class:open
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              aria-hidden="true"
            >
              <path d="m7 10 5 5 5-5" />
            </svg>
          </button>
        {/if}
      </div>
      {#if names.length > 1 && unfolded.includes(group)}
        <div class="fields">
          {#each names as name (name)}
            <label>
              <input type="checkbox" checked={missing.includes(name)} onchange={() => toggleField(name)} />
              {FIELD_LABELS[name]} <span class="count">{count(editor.counts?.missing[name])}</span>
            </label>
          {/each}
        </div>
      {/if}
    {/each}
    {#if missing.length}<button class="clear" onclick={() => editor.filterMissing([])}>Clear filters</button>{/if}
  {/snippet}
</SongMenu>
<SongMenu label={`Edits${edits.length ? `: ${edits.map((kind) => EDIT_LABELS[kind]).join(', ')}` : ''}`}>
  {#snippet button()}Edits {@render chipRow(edits.map((kind) => EDIT_LABELS[kind]))}{/snippet}
  {#snippet children()}
    {#each EDIT_KINDS as kind (kind)}
      <label>
        <input type="checkbox" checked={edits.includes(kind)} onchange={() => toggleEdit(kind)} />
        {EDIT_LABELS[kind]} <span class="count">{count(editor.counts?.edits[kind])}</span>
      </label>
    {/each}
    {#if edits.length}<button class="clear" onclick={() => editor.filterEdits([])}>Clear filters</button>{/if}
  {/snippet}
</SongMenu>

<style>
  .chip {
    padding: 0 6px;
    border-radius: 5px;
    background: var(--song-suggested-soft);
    color: var(--song-suggested);
    font-size: 13px;
    white-space: nowrap;
  }
  .line {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  label {
    display: flex;
    flex: 1;
    align-items: center;
    gap: 8px;
    min-height: 32px;
    padding: 0 6px;
    border-radius: 6px;
    cursor: pointer;
  }
  label:hover {
    background: #ffffff0a;
  }
  .count {
    color: var(--ui-text-muted);
    font-variant-numeric: tabular-nums;
  }
  .fields {
    margin-left: 13px;
    padding-left: 10px;
    border-left: 1px solid var(--song-line);
  }
  .fold {
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    padding: 0;
    border: 1px solid var(--song-line);
    border-radius: 7px;
    background: none;
    color: var(--ui-text);
    cursor: pointer;
  }
  .fold svg {
    transition: transform 120ms ease-out;
  }
  .fold svg.open {
    transform: rotate(180deg);
  }
  .clear {
    width: 100%;
    min-height: 32px;
    margin-top: 10px;
    border: 1px solid var(--song-line);
    border-radius: 8px;
    background: none;
    color: var(--ui-text);
    font: inherit;
    cursor: pointer;
  }
  .clear:hover,
  .fold:hover {
    background: #ffffff0a;
  }
  @media (prefers-reduced-motion: reduce) {
    .fold svg {
      transition: none;
    }
  }
</style>
