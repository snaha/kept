<script module lang="ts">
  export type NoticeState = 'running' | 'finished' | 'stopped' | 'failed' | 'info'
</script>

<script lang="ts">
  import { onMount, tick, type Snippet } from 'svelte'
  import Icon from './ui/icon.svelte'
  import { notificationHost } from './notification-stack.svelte'

  let {
    title,
    state: phase = 'info',
    percent,
    error,
    summary,
    meterLabel,
    quick,
    children,
    actions,
    onclose,
    pinned = false,
    inline = false,
    covered = false,
    expanded: open = $bindable(false),
    className = '',
  }: {
    title: string
    state?: NoticeState
    percent?: number
    error?: string
    summary?: string
    meterLabel?: string
    quick?: Snippet
    children?: Snippet
    actions?: Snippet
    onclose?: () => void
    pinned?: boolean
    inline?: boolean
    covered?: boolean
    expanded?: boolean
    className?: string
  } = $props()

  const host = notificationHost()
  const id = $props.id()
  const MAX = 100
  const value = $derived(percent === undefined ? undefined : Math.min(MAX, Math.max(0, Math.floor(percent))))
  const suffix = $derived(phase === 'running' && value !== undefined ? ' • ' + value + '%' : '')
  const details = $derived(!!(error || summary || children || actions))
  let trigger = $state<HTMLButtonElement>()
  let section: HTMLElement
  const item = {
    card,
    get pinned() {
      return pinned
    },
    get label() {
      return title + suffix
    },
    get covered() {
      return covered
    },
    focus: () => trigger?.focus({ preventScroll: true }),
  }
  const minimized = $derived(!!host?.minimized.has(item))
  $effect.pre(() => {
    if (phase === 'failed') host?.minimized.delete(item)
    // A phase change can replace the focused action with a different set of buttons.
    if (section?.contains(document.activeElement))
      void tick().then(() => {
        if (document.activeElement === document.body && section?.isConnected) item.focus()
      })
  })
  function keys(event: KeyboardEvent) {
    if (event.key !== 'Escape' || !open || !trigger) return
    event.preventDefault()
    event.stopPropagation()
    open = false
    trigger?.focus({ preventScroll: true })
  }
  onMount(() => {
    if (inline || !host) return
    host.items.add(item)
    return () => {
      const focused = section?.contains(document.activeElement)
      host.remove(item)
      if (focused)
        void tick().then(() => {
          if (document.activeElement !== document.body) return
          for (const selector of [
            '.notifications button.head, .notifications .restore',
            '.manage [role="grid"]',
            '.browse:not(.hidden) .bar-modes > button',
            '.bar .btns button.primary',
          ]) {
            const target = Array.from(document.querySelectorAll<HTMLElement>(selector)).find(
              (el) => el.checkVisibility() && !el.closest('[inert], :disabled'),
            )
            if (target) {
              target.focus({ preventScroll: true })
              break
            }
          }
        })
    }
  })
</script>

{#snippet heading(bar: boolean, expandable: boolean)}
  <svg
    class:spin={phase === 'running'}
    width="20"
    height="20"
    viewBox="0 0 24 24"
    stroke="currentColor"
    fill="none"
    stroke-linecap="round"
    stroke-linejoin="round"
    stroke-width="1.7"
    aria-hidden="true"
  >
    {#if phase === 'running'}<path d="M21 12a9 9 0 1 1-9-9" />
    {:else if phase === 'finished'}<path d="m4 12 5 5L20 6" />
    {:else if phase === 'stopped'}<path
        d="M6 13V5a1.7 1.7 0 0 1 3.4 0v5-7a1.7 1.7 0 0 1 3.4 0v7-5a1.7 1.7 0 0 1 3.4 0v6-3a1.7 1.7 0 0 1 3.4 0v6a8 8 0 0 1-14 5L2 14a1.8 1.8 0 0 1 2.6-2.4L6 13Z"
      />
    {:else if phase === 'failed'}<path
        class="danger"
        d="M10.3 4a2 2 0 0 1 3.4 0l8 14a2 2 0 0 1-1.7 3H4a2 2 0 0 1-1.7-3ZM12 9v4m0 4v.1"
      />
    {:else}<circle cx="12" cy="12" r="9" /><path d="M12 11v5m0-9v.1" />{/if}
  </svg>
  <!-- Announce the task without reading every percentage tick. -->
  <span>
    <span aria-live={phase === 'failed' ? 'assertive' : 'polite'} aria-atomic="true">
      {title}
    </span>{suffix}
  </span>
  {#if bar}{@render progress()}{/if}
  {#if expandable}<svg
      class="chevron"
      class:open
      width="24"
      height="24"
      viewBox="0 0 24 24"
      stroke="currentColor"
      stroke-width="1.5"
      fill="none"
      aria-hidden="true"
    >
      <path d="m8 10 4 4 4-4" />
    </svg>{/if}
{/snippet}

{#snippet progress()}
  {#if summary}
    <span class="summary">
      {summary}
      {#if value !== undefined && phase !== 'finished'}
        <span
          class="meter"
          role="progressbar"
          aria-label={meterLabel ?? title}
          aria-valuenow={value}
          aria-valuemin="0"
          aria-valuemax={MAX}
        >
          <span style:transform={'scaleX(' + value / MAX + ')'}></span>
        </span>
      {/if}
    </span>
  {/if}
{/snippet}

{#snippet card(bar: boolean)}
  {@const hidden = covered || (!bar && minimized)}
  {@const expandable = bar ? !!(error || children) : details}
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <section
    class="notification {className}"
    class:inline
    class:embedded={bar}
    bind:this={section}
    {hidden}
    inert={hidden}
    aria-label={title}
    onkeydown={keys}
  >
    <div class="row">
      <h2>
        {#if expandable}
          <button
            type="button"
            class="head"
            bind:this={trigger}
            aria-expanded={open}
            aria-controls={id}
            onclick={() => (open = !open)}
          >
            {@render heading(bar, expandable)}
          </button>
        {:else}
          <span class="head">{@render heading(bar, expandable)}</span>
        {/if}
      </h2>
      {#if bar && host && !pinned}
        {@const label = (onclose ? 'Close ' : 'Hide ') + title}
        <button
          class="minimize"
          title={label}
          aria-label={label}
          onclick={() => (onclose ? onclose() : host?.minimizeOne(item))}
        >
          <Icon name="close" size={18} />
        </button>
      {/if}
      {#if quick}<div class="quick">{@render quick()}</div>{/if}
      {#if bar && actions}<footer>{@render actions()}</footer>{/if}
      {#if host && !inline && !bar}
        <button
          class="minimize"
          title="Minimize notifications"
          aria-label="Minimize notifications"
          onclick={() => host.minimize(item)}
        >
          <svg width="18" height="18" viewBox="0 0 18 18" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
            <path d="M3 9h12" />
          </svg>
        </button>
      {/if}
    </div>
    {#if expandable}
      <div {id} hidden={!open} class="body">
        {#if error}<p class="error" role="alert">{error}</p>{/if}
        {#if !bar}{@render progress()}{/if}
        {@render children?.()}
        {#if !bar && actions}<footer>{@render actions()}</footer>{/if}
      </div>
    {/if}
  </section>
{/snippet}
{#if !host || inline}{@render card(false)}{/if}

<style>
  .embedded footer :global(.section-dismiss) {
    display: none;
  }
  .notification {
    background: #262626;
    color: #fafafa;
    border-radius: 10px;
    box-shadow:
      inset 0 0 0 1px #ffffff12,
      0 2px 5px #0003;
    font: 400 14px/20px var(--ui-font, system-ui);
    text-align: left;
    pointer-events: auto;
    overflow-wrap: anywhere;
    min-width: 0;
  }
  .notification[hidden],
  .body[hidden] {
    display: none;
  }
  .embedded {
    box-shadow: none;
    border-radius: 0;
    background: transparent;
  }
  .embedded:not(:first-child) {
    border-top: 1px solid #303030;
  }
  .embedded .row {
    align-items: center;
    justify-content: flex-end;
    flex-wrap: wrap;
    gap: 0 10px;
  }
  .embedded h2 {
    flex: 0 1 auto;
  }
  .embedded .head {
    padding: 4px;
    justify-content: flex-end;
    gap: 10px;
    font-weight: 600;
  }
  .embedded .summary {
    font-weight: 400;
    color: #ccc;
    gap: 10px;
  }
  .embedded .meter {
    order: -1;
    flex: 0 1 100px;
    width: 100px;
  }
  .embedded footer {
    margin: 0;
    padding-block: 6px;
    justify-content: flex-end;
  }
  .embedded .body:not([hidden]) {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 16px;
    justify-content: flex-end;
    align-items: center;
    padding: 10px 4px;
    border-top: 1px solid #303030;
    color: #ccc;
  }
  .embedded .body :global(.help) {
    margin: 0;
  }
  @media (max-width: 1100px) {
    .embedded .meter {
      width: 52px;
      flex-basis: 52px;
    }
  }
  @media (max-width: 860px) {
    .embedded .row,
    .embedded .body:not([hidden]) {
      justify-content: flex-start;
    }
    .embedded .head {
      flex-wrap: wrap;
      justify-content: flex-start;
      row-gap: 2px;
    }
    .embedded .summary {
      flex-wrap: wrap;
      font-size: 13px;
    }
  }
  .inline {
    margin-block: 10px;
  }
  .row {
    display: flex;
    align-items: stretch;
  }
  .quick {
    display: flex;
    align-items: center;
  }
  .quick :global(button) {
    min-height: 44px;
    background: transparent;
    color: inherit;
    font: inherit;
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
    border: 0;
    padding: 0 8px;
  }
  .quick :global(button:hover) {
    text-decoration: underline;
  }
  .minimize {
    display: grid;
    place-items: center;
    width: 44px;
    flex: none;
    background: none;
    border: 0;
    border-radius: 10px;
    color: #ccc;
    cursor: pointer;
  }
  button.head:hover,
  .minimize:hover {
    background: #ffffff0d;
  }
  button.head:active,
  .minimize:active {
    background: #ffffff1c;
  }
  h2 {
    flex: 1;
    min-width: 0;
    font: inherit;
    margin: 0;
  }
  .head {
    display: flex;
    gap: 8px;
    align-items: center;
    min-height: 44px;
    width: 100%;
    box-sizing: border-box;
    text-align: left;
    padding: 10px;
    background: none;
    border: 0;
    font: inherit;
    font-weight: 700;
    color: inherit;
    border-radius: 10px;
  }
  button.head {
    cursor: pointer;
  }
  svg {
    flex: none;
  }
  .chevron {
    color: #aaa;
    margin-left: auto;
  }
  .open {
    transform: rotate(180deg);
  }
  .body {
    padding: 6px 10px 10px;
  }
  .summary {
    display: flex;
    gap: 16px;
    align-items: center;
    font-variant-numeric: tabular-nums;
  }
  .error + .summary {
    margin-top: 16px;
  }
  .meter {
    flex: 1;
    min-width: 42px;
    height: 4px;
    border-radius: 2px;
    background: #3a3a3a;
    overflow: hidden;
  }
  .meter span {
    display: block;
    height: 100%;
    background: #e5e5e5;
    transform-origin: left;
  }
  .notification :global(p) {
    margin: 0;
    color: inherit;
    font: inherit;
  }
  .notification :global(.help) {
    margin-top: 16px;
    color: #aaa;
  }
  .notification :global(.error),
  .danger {
    color: #ff7169;
  }
  footer {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 16px;
  }
  footer:first-child {
    margin-top: 0;
  }
  footer :global(button) {
    border: 1px solid #494949;
    border-radius: 10px;
    background: #303030;
    color: #fafafa;
    font: inherit;
    font-weight: 500;
    min-height: 32px;
    padding: 5px 9px;
    cursor: pointer;
  }
  footer :global(button.primary) {
    background: #e5e5e5;
    color: #161616;
    border-color: transparent;
  }
  .notification :global(button:hover) {
    filter: brightness(1.16);
  }
  .notification :global(button:focus-visible) {
    outline: 2px solid #8cc3ff;
    outline-offset: -2px;
  }
  .notification :global(button[aria-disabled='true']),
  .notification :global(button:disabled) {
    opacity: 0.6;
    cursor: progress;
  }
  @media (pointer: coarse) {
    footer :global(button) {
      min-height: 44px;
    }
  }
  @media (prefers-reduced-motion: no-preference) {
    .spin {
      animation: rotate 1s linear infinite;
    }
    .meter span {
      transition: transform 160ms linear;
    }
  }
  @keyframes rotate {
    to {
      transform: rotate(1turn);
    }
  }
</style>
