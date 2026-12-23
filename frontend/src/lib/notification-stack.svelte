<script module lang="ts">
  import { getContext, setContext, tick, type Snippet } from 'svelte'
  import { SvelteSet } from 'svelte/reactivity'

  const key = Symbol('notifications')
  type Notice = {
    readonly pinned: boolean
    readonly label: string
    card: Snippet<[boolean]>
    readonly covered: boolean
    focus: () => void
  }
  // Each producer owns its snippet and removes it when the operation or view ends.
  export function provideNotifications() {
    const items = new SvelteSet<Notice>()
    const minimized = new SvelteSet<Notice>()
    let opener: Notice | undefined
    return setContext(key, {
      items,
      get visible() {
        return [...items].filter((item) => !item.covered)
      },
      minimized,
      minimizeOne(item: Notice) {
        minimized.add(item)
        opener = item
        void tick().then(() =>
          document.querySelector<HTMLButtonElement>('.notifications.embedded .restore')?.focus({ preventScroll: true }),
        )
      },
      minimize(item: Notice) {
        opener = item
        for (const notice of items) if (!notice.covered) minimized.add(notice)
        void tick().then(() =>
          document.querySelector<HTMLButtonElement>('.notifications .restore')?.focus({ preventScroll: true }),
        )
      },
      restore() {
        const target =
          opener && minimized.has(opener) && !opener.covered ? opener : [...minimized].find((item) => !item.covered)
        minimized.clear()
        opener = undefined
        void tick().then(() => target?.focus())
      },
      remove(item: Notice) {
        if (item === opener) opener = undefined
        minimized.delete(item)
        items.delete(item)
      },
    })
  }
  export function notificationHost() {
    return getContext<ReturnType<typeof provideNotifications> | undefined>(key)
  }
</script>

<script lang="ts">
  let {
    notices,
    bar = false,
    pinned,
  }: { pinned?: boolean; notices: ReturnType<typeof provideNotifications>; bar?: boolean } = $props()
  const items = $derived(
    bar
      ? notices.visible.filter(
          (notice) =>
            (pinned === undefined || notice.pinned === pinned) && (notice.pinned || !notices.minimized.has(notice)),
        )
      : [...notices.items],
  )
  const count = $derived(
    [...notices.minimized].filter((item) => !item.covered && (!bar || (!item.pinned && pinned === false))).length,
  )
</script>

{#if items.length || count}
  <aside class="notifications" class:embedded={bar} aria-label="Notifications">
    {#each items as notice (notice)}
      {@render notice.card(bar)}
    {/each}
    {#if count}
      <button class="restore" onclick={notices.restore} aria-label={`Restore notifications (${count})`}>
        {bar ? 'Show hidden activity' : 'Activity'} · {count}
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true">
          <path d="M3 6l5 5 5-5" />
        </svg>
      </button>
    {/if}
  </aside>
{/if}

<style>
  .restore {
    pointer-events: auto;
    justify-self: end;
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
    padding: 0 12px;
    background: #262626;
    color: #fafafa;
    font: 700 14px var(--ui-font, system-ui);
    cursor: pointer;
    border: 1px solid #ffffff12;
    border-radius: 10px;
    box-shadow: 0 2px 5px #0003;
  }

  .restore:hover {
    background: #353535;
  }
  .restore:focus-visible {
    outline: 2px solid #8cc3ff;
  }
  .notifications {
    --edge: clamp(12px, 2.34vw, 32px);
    --offset: calc(var(--browsebar, 0px) + max(var(--edge), env(safe-area-inset-top)));
    position: fixed;
    z-index: 9;
    top: var(--offset);
    right: calc(var(--sidebar, 0px) + max(var(--edge), env(safe-area-inset-right)));
    width: min(
      384px,
      calc(100vw - var(--sidebar, 0px) - 2 * var(--edge) - env(safe-area-inset-left) - env(safe-area-inset-right))
    );
    max-height: calc(100dvh - var(--offset) - var(--botbar, 68px) - var(--edge));
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-width: thin;
    padding: 6px;
    margin: -6px;
    box-sizing: content-box;
    pointer-events: none;
  }
  .notifications.embedded {
    position: static;
    width: auto;
    min-width: 0;
    max-height: 32dvh;
    margin: 0;
    padding: 0;
    gap: 0;
    pointer-events: auto;
    border-right: 1px solid #393939;
    padding-right: 10px;
  }
  @media (max-width: 860px) {
    .notifications.embedded {
      order: 1;
      flex-basis: 100%;
      padding: 0;
      border-right: none;
      border-top: 1px solid #303030;
    }
  }
  @media (prefers-reduced-motion: no-preference) {
    .notifications {
      transition: top 180ms var(--ui-ease);
    }
  }
</style>
