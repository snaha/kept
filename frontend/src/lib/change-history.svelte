<script lang="ts">
  import { tick, untrack } from 'svelte'
  import Button from './ui/button.svelte'
  import ActivityPanel from './activity-panel.svelte'
  import { activity, loadActivity, loadOlderActivity, undoActivity } from './activity.svelte'
  let { content, onundone }: { content?: HTMLElement; onundone?: (batch: string) => void } = $props()
  const ACTIVITY_REFRESH_DELAY_MS = 300
  $effect(() => {
    untrack(() => void loadActivity())
    let timer: ReturnType<typeof setTimeout> | undefined
    let needsRefresh = false
    let disposed = false
    function scheduleRefresh() {
      needsRefresh = true
      if (timer !== undefined) return
      timer = setTimeout(async () => {
        needsRefresh = false
        await loadActivity()
        timer = undefined
        if (needsRefresh && !disposed) scheduleRefresh()
      }, ACTIVITY_REFRESH_DELAY_MS)
    }
    const unwatch = window.musicCatalog?.onChange(scheduleRefresh)
    return () => {
      disposed = true
      clearTimeout(timer)
      unwatch?.()
    }
  })
  async function showOlder(event: MouseEvent) {
    const button = event.currentTarget
    await loadOlderActivity()
    await tick()
    if (button instanceof HTMLElement && !button.isConnected && document.activeElement === document.body) {
      content?.focus({ preventScroll: true })
    }
  }
  // The Undo button that was pressed gives way to "Undone". Focus stays in the panel instead of falling out of it.
  async function undo(id: string, operation?: number) {
    const done = undoActivity(id, operation)
    await tick()
    if (document.activeElement === document.body || document.activeElement?.matches('dialog'))
      content?.focus({ preventScroll: true })
    const batch = await done
    if (batch) onundone?.(batch)
  }
</script>

<ActivityPanel entries={activity.entries} onundo={undo} />
{#if activity.error}<p class="setting-error" role="alert">{activity.error}</p>{/if}
{#if activity.entries.length < activity.total}
  <div class="activity-pagination">
    <Button variant="outline" size="sm" aria-disabled={activity.loadingOlder} onclick={showOlder}>
      {activity.loadingOlder ? 'Loading…' : 'Show older'}
    </Button>
  </div>
{/if}

<style>
  .activity-pagination {
    overflow-anchor: none;
  }
</style>
