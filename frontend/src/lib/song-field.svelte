<script lang="ts">
  import { FIELD_LABELS, STATE_LABELS } from './song-columns'
  import type { SongEditorState } from './song-editor.svelte'
  import type { SongField } from '../../../shared/song-rows'
  import { NUMBER_RANGES } from '../../../shared/song-rows.js'

  // One field of the panel. A song on its own is saved on leaving the field or with Enter, several only with Enter or Apply.
  let {
    editor,
    name,
    disabled = false,
    hint = '',
    offer,
    invalid = false,
    oncommit,
  }: {
    editor: SongEditorState
    name: SongField
    disabled?: boolean
    hint?: string
    offer?: { value: string; by: string }
    invalid?: boolean
    oncommit: (field: SongField) => void
  } = $props()
  const id = $props.id()
  const summary = $derived(editor.selection?.fields[name])
  const draft = $derived(editor.drafts[name])
  const value = $derived(draft === undefined ? String(summary?.value ?? '') : String(draft))
  const mixed = $derived(draft === undefined && summary?.mixed === true)
  const shown = $derived(draft === undefined ? (summary?.state ?? 'file') : 'file')
  const range = $derived(name in NUMBER_RANGES ? NUMBER_RANGES[name as keyof typeof NUMBER_RANGES] : undefined)
  let input = $state<HTMLInputElement>()
  function write(text: string) {
    editor.setDraft(name, !summary?.mixed && text === String(summary?.value ?? '') ? undefined : text)
  }
  function keys(event: KeyboardEvent) {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault()
      oncommit(name)
    } else if (event.key === 'Escape' && draft !== undefined) {
      event.preventDefault()
      event.stopPropagation()
      editor.setDraft(name, undefined)
    }
  }
</script>

<div class="field">
  <label for={id}>
    {FIELD_LABELS[name]}{#if shown === 'confirmed'}<svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2.4"
        role="img"
        aria-label="Confirmed"
      >
        <title>{STATE_LABELS.confirmed}</title><path d="m5 13 4 4L19 7" />
      </svg>{:else if shown === 'suggested'}<span class="sr">, suggested</span>{/if}
  </label>
  <div class="box" class:invalid>
    <input
      bind:this={input}
      {id}
      type="text"
      inputmode={range ? 'numeric' : undefined}
      autocomplete="off"
      spellcheck="false"
      {disabled}
      class:suggested={shown === 'suggested'}
      {value}
      placeholder={mixed ? 'Multiple values' : draft === '' && summary?.mixed ? 'Will be cleared' : ''}
      title={shown === 'file' ? undefined : STATE_LABELS[shown]}
      aria-invalid={invalid}
      aria-describedby={hint || invalid ? `${id}-hint` : undefined}
      oninput={(event) => write(event.currentTarget.value)}
      onkeydown={keys}
      onblur={() => {
        if (draft !== undefined && editor.selectedCount === 1) oncommit(name)
      }}
    />
    {#if mixed && !disabled}<button
        class="empty"
        aria-label={`Clear ${FIELD_LABELS[name]} of all selected songs`}
        title="Clear for all"
        onclick={() => {
          editor.setDraft(name, '')
          input?.focus({ preventScroll: true })
        }}
      >
        ×
      </button>{/if}
  </div>
  {#if invalid && range}<p id="{id}-hint" class="hint-line error" role="alert">
      Enter a number from {range[0]} to {range[1]}.
    </p>{:else if hint}<p id="{id}-hint" class="hint-line">{hint}</p>{/if}
  {#if offer && draft === undefined}<p class="offer">
      <span title={offer.by}>Suggested: {offer.value}</span><button
        aria-label={`Use ${offer.value} as ${FIELD_LABELS[name]}`}
        onclick={() => {
          write(offer.value)
          oncommit(name)
        }}
      >
        Use
      </button>
    </p>{/if}
</div>

<style>
  .field {
    min-width: 0;
  }
  label {
    display: flex;
    align-items: center;
    gap: 4px;
    min-height: 20px;
    margin-bottom: 4px;
    font-weight: 500;
    white-space: nowrap;
  }
  .box {
    position: relative;
  }
  input {
    width: 100%;
    height: 32px;
    box-sizing: border-box;
    padding: 0 10px;
    border: 1px solid var(--song-line);
    border-radius: 8px;
    background: #ffffff05;
    color: var(--ui-text);
    font: 14px/20px var(--ui-font);
    text-overflow: ellipsis;
    user-select: text;
    -webkit-user-select: text;
  }
  .box:has(.empty) input {
    padding-right: 30px;
  }
  input::placeholder {
    color: var(--ui-text-muted);
    opacity: 1;
  }
  input:focus-visible {
    outline: none;
    border-color: #8a8a8a;
    box-shadow: 0 0 0 3px #7373733d;
  }
  input:disabled {
    color: var(--ui-text-muted);
    opacity: 1;
  }
  @media (pointer: coarse) {
    input {
      height: 44px;
    }
  }
  input.suggested {
    color: var(--song-suggested);
  }
  .invalid input {
    border-color: var(--song-danger);
  }
  .empty {
    position: absolute;
    inset: 0 0 0 auto;
    width: 30px;
    padding: 0;
    border: 0;
    background: none;
    color: var(--ui-text);
    font: 16px/1 var(--ui-font);
    cursor: pointer;
  }
  .hint-line {
    margin: 4px 0 0;
    color: var(--ui-text-muted);
    font-size: 13px;
    overflow-wrap: anywhere;
  }
  .hint-line.error {
    color: var(--song-danger);
  }
  .offer {
    display: flex;
    align-items: baseline;
    gap: 8px;
    margin: 4px 0 0;
    color: var(--song-suggested);
    font-size: 13px;
  }
  .offer span {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .offer button {
    flex-shrink: 0;
    padding: 2px 8px;
    border: 1px solid var(--song-line);
    border-radius: 6px;
    background: none;
    color: var(--ui-text);
    font: inherit;
    cursor: pointer;
  }
  .offer button:hover {
    background: #ffffff14;
  }
  .offer button:focus-visible {
    outline: 2px solid var(--ui-accent);
    outline-offset: 1px;
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
</style>
