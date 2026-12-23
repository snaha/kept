<script lang="ts">
  import Button from './ui/button.svelte'
  import { FIELD_LABELS } from './song-columns'
  import type { SongEditorState } from './song-editor.svelte'
  import type { SongField, SongReview, SongSelection } from '../../../shared/song-rows'

  let { editor, selection, review }: { editor: SongEditorState; selection: SongSelection; review: SongReview } =
    $props()
  let skipped = $state.raw<SongField[]>([])
  let saving = $state(false)
  const fields = $derived(review.fields.filter((name) => !skipped.includes(name)))
  const bulk = $derived(selection.songs > 1)
  const all = $derived(
    bulk && editor.reviewing && selection.songs === editor.total && editor.matching === editor.total && !skipped.length,
  )
  const disabled = $derived(
    !fields.length || saving || !!editor.busy || editor.stale || editor.dirty || !!editor.choice,
  )
  function display(name: SongField) {
    const { value, mixed } = selection.fields[name]
    if (mixed) return 'Multiple values'
    if (name === 'cover') return 'Artwork below'
    if (typeof value === 'boolean') return value ? 'Yes' : 'No'
    return value ?? 'Empty'
  }
  async function decide(action: 'confirm' | 'revert') {
    if (disabled) return
    saving = true
    try {
      await editor.change({ action, review: { token: review.token, fields: [...fields] } })
    } finally {
      saving = false
    }
  }
</script>

{#snippet actions()}
  <div>
    <Button {disabled} onclick={() => decide('confirm')}>{all ? 'Accept all' : 'Accept'}</Button>
    <Button {disabled} variant="outline" onclick={() => decide('revert')}>{all ? 'Reject all' : 'Reject'}</Button>
  </div>
{/snippet}

<section aria-label="Suggested changes">
  <strong>Suggested changes{selection.songs > 1 ? ' · ' + selection.songs.toLocaleString() + ' songs' : ''}</strong>
  {#if bulk}{@render actions()}{/if}
  {#each review.fields as name (name)}
    <label>
      <input
        type="checkbox"
        checked={fields.includes(name)}
        disabled={saving}
        onchange={(event) =>
          (skipped = event.currentTarget.checked ? skipped.filter((field) => field !== name) : [...skipped, name])}
      />
      <span>{FIELD_LABELS[name]}</span>
      <b>{display(name)}</b>
    </label>
  {/each}
  <p>{editor.dirty ? 'Save or discard your edits first.' : 'Reject restores file data for checked suggestions.'}</p>
  {#if !bulk}{@render actions()}{/if}
</section>

<style>
  section {
    padding: 12px;
    background: var(--song-suggested-soft);
    border-radius: 8px;
    font-size: 14px;
  }
  strong {
    display: block;
    margin-bottom: 6px;
  }
  label {
    display: grid;
    grid-template-columns: auto 1fr;
    align-items: center;
    gap: 2px 8px;
    padding: 6px 0;
    cursor: pointer;
  }
  input {
    grid-row: span 2;
    width: 16px;
    height: 16px;
    margin: 0;
    accent-color: var(--song-suggested);
  }
  b {
    overflow-wrap: anywhere;
  }
  span,
  p {
    font-size: 13px;
    color: var(--ui-text-muted);
  }
  p {
    margin: 6px 0 12px;
  }
  strong + div {
    margin: 12px 0 6px;
  }
  div {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }
</style>
