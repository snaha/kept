<script lang="ts">
  import type { Snippet } from 'svelte'
  import { tick } from 'svelte'
  // A button with a panel under it. Escape, a click elsewhere and leaving it with Tab close it. The panel takes the focus
  // of a click on its text, which would otherwise leave for what is around it.
  let {
    label,
    open = $bindable(false),
    accessible = undefined,
    align = 'start',
    width = 320,
    button,
    children,
  }: {
    label: string
    open?: boolean
    accessible?: string
    align?: 'start' | 'end'
    width?: number
    button: Snippet
    children: Snippet<[() => void]>
  } = $props()

  let root = $state<HTMLDivElement>(),
    trigger = $state<HTMLButtonElement>(),
    panel = $state<HTMLDivElement>()
  const id = $props.id()
  async function toggle() {
    open = !open
    if (!open) return
    await tick()
    if (trigger && panel) panel.style.setProperty('--menu-top', trigger.getBoundingClientRect().bottom + 'px')
    // A choice rather than a button that clears or resets them.
    const first =
      panel?.querySelector<HTMLElement>('input:not(:disabled)') ??
      panel?.querySelector<HTMLElement>('button:not(:disabled)')
    first?.focus({ preventScroll: true })
  }
  function close(refocus = true) {
    open = false
    if (refocus) trigger?.focus({ preventScroll: true })
  }
  // A button that goes away when it is pressed, such as Clear filters, leaves the focus in the panel.
  async function keepFocus() {
    await tick()
    if (open && !root?.contains(document.activeElement)) panel?.focus({ preventScroll: true })
  }
  function keys(event: KeyboardEvent) {
    if (event.key !== 'Escape' || !open) return
    event.preventDefault()
    event.stopPropagation()
    close()
  }
</script>

<svelte:window
  onpointerdown={(event) => {
    if (open && !root?.contains(event.target as Node)) close(false)
  }}
/>
<div
  class="menu"
  bind:this={root}
  onkeydown={keys}
  onclick={keepFocus}
  onfocusout={(event) => {
    if (open && event.relatedTarget instanceof Node && !root?.contains(event.relatedTarget)) close(false)
  }}
  role="presentation"
>
  <button
    bind:this={trigger}
    class="trigger"
    title={label}
    aria-label={accessible ?? label}
    aria-expanded={open}
    aria-controls={open ? id : undefined}
    onclick={toggle}
  >
    {@render button()}
  </button>
  {#if open}<div
      bind:this={panel}
      {id}
      class="panel {align}"
      role="group"
      aria-label={label}
      tabindex="-1"
      style:width="{width}px"
    >
      {@render children(close)}
    </div>{/if}
</div>

<style>
  .menu {
    position: relative;
    flex-shrink: 0;
  }
  .trigger {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 32px;
    box-sizing: border-box;
    padding: 0 11px;
    border: 1px solid var(--song-line);
    border-radius: 8px;
    background: var(--song-raised);
    color: var(--ui-text);
    font: 500 14px/20px var(--ui-font);
    cursor: pointer;
  }
  .trigger:hover,
  .trigger[aria-expanded='true'] {
    background: #ffffff14;
  }
  .panel {
    position: absolute;
    top: calc(100% + 6px);
    z-index: 5;
    max-width: calc(100vw - 24px);
    max-height: min(640px, calc(100vh - 200px));
    overflow-y: auto;
    scrollbar-width: thin;
    scrollbar-color: #ffffff40 transparent;
    box-sizing: border-box;
    padding: 10px;
    border: 1px solid var(--song-line);
    border-radius: 10px;
    background: var(--song-raised);
    box-shadow: 0 12px 32px #0009;
    font: 14px/20px var(--ui-font);
  }
  .panel:focus {
    outline: none;
  }
  .start {
    left: 0;
  }
  .end {
    right: 0;
  }
  @media (max-width: 700px) {
    .trigger {
      min-height: 44px;
      min-width: 44px;
      justify-content: center;
    }
    .panel {
      position: fixed;
      left: 12px;
      right: 12px;
      top: var(--menu-top, 110px);
    }
  }
</style>
