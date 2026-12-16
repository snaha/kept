<script lang="ts">
  import './settings.css'
  import type { Snippet } from 'svelte'
  // One setting. With onchange it is a switch; otherwise control holds what acts on it. state: what is true now, said
  // beside the label and announced when it changes.
  type Props = { label: string; help?: string; state?: string; stateRole?: 'status' | 'alert'; checked?: boolean; disabled?: boolean; onchange?: (checked: boolean) => unknown; control?: Snippet; children?: Snippet; helpId?: string }
  let { label, help, state, stateRole = 'status', checked = false, disabled = false, onchange, control, children, helpId }: Props = $props()
  const id = $props.id()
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
    <svelte:element this={onchange ? 'label' : 'div'} class="setting-label" for={onchange ? id : undefined}><span>{label}</span>{#if state !== undefined}<span class="setting-state" role={stateRole}>{state}</span>{/if}</svelte:element>
    {#if help}<p class="setting-help" id={describedBy}>{help}</p>{/if}
    {#if onchange}<div class="setting-control"><input {id} class="setting-switch" type="checkbox" role="switch" {checked} {disabled} aria-describedby={describedBy} onchange={event => void choose(event.currentTarget)} /></div>
    {:else if control}<div class="setting-control">{@render control()}</div>{/if}
  </div>
  {@render children?.()}
</div>
