<script lang="ts">
  import './settings.css'
  import type { Snippet } from 'svelte'
  // One setting. With onchange it is a switch; otherwise control holds what acts on it. state: what is true now, said
  // beside the label and announced when it changes. help: one line that is always there. details: the longer story,
  // behind a Details button.
  type Props = {
    label: string
    help?: string
    details?: string
    state?: string
    stateRole?: 'status' | 'alert'
    checked?: boolean
    disabled?: boolean
    onchange?: (checked: boolean) => unknown
    control?: Snippet
    children?: Snippet
    helpId?: string
  }
  let {
    label,
    help,
    details,
    state: now,
    stateRole = 'status',
    checked = false,
    disabled = false,
    onchange,
    control,
    children,
    helpId,
  }: Props = $props()
  const id = $props.id()
  let explained = $state(false)
  // A choice that could not be saved goes back to what is true.
  async function choose(input: HTMLInputElement) {
    const saving = onchange?.(input.checked)
    if (!(saving instanceof Promise)) return
    await saving
    input.checked = checked
  }
  const describedBy = $derived(help ? (helpId ?? `${id}-help`) : undefined)
</script>

<div class="setting">
  <div class="setting-line">
    <svelte:element this={onchange ? 'label' : 'div'} class="setting-label" for={onchange ? id : undefined}>
      <span>{label}</span>{#if now !== undefined}<span class="setting-state" role={stateRole}>{now}</span>{/if}
    </svelte:element>
    {#if help || details}
      <p class="setting-help">
        {#if help}<span id={describedBy}>{help}</span>{/if}
        {#if details}<button
            type="button"
            class="setting-explain"
            aria-label="Details: {label}"
            aria-expanded={explained}
            aria-controls="{id}-details"
            onclick={() => (explained = !explained)}
          >
            Details
          </button>{/if}
      </p>
    {/if}
    {#if onchange}<div class="setting-control">
        <input
          {id}
          class="setting-switch"
          type="checkbox"
          role="switch"
          {checked}
          {disabled}
          aria-describedby={describedBy}
          onchange={(event) => void choose(event.currentTarget)}
        />
      </div>
    {:else if control}<div class="setting-control">{@render control()}</div>{/if}
  </div>
  {@render children?.()}
  {#if details}<p class="setting-help setting-details" id="{id}-details" hidden={!explained}>{details}</p>{/if}
</div>
