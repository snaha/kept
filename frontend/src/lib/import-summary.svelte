<script lang="ts">
  import Notification from './notification.svelte'

  let {
    result,
    covered = false,
    inline = false,
  }: { result: NonNullable<DesktopStatus['importSummary']>; covered?: boolean; inline?: boolean } = $props()
  let busy = $state(false)
  let error = $state('')
  const count = (n: number, label: string) => n.toLocaleString() + ' ' + label + (n === 1 ? '' : 's')
  const issues = $derived(
    [
      result.skipped &&
        result.skipped.toLocaleString() +
          (result.skipped === 1 ? ' file or cover skipped' : ' files or covers skipped'),
      result.unavailable && count(result.unavailable, 'track') + ' unavailable',
      result.offline && count(result.offline, 'folder') + ' offline',
    ].filter(Boolean),
  )
  const title = $derived(
    !result.songs ? 'No songs ready' : issues.length ? 'Import needs attention' : 'Library imported',
  )
  async function acknowledge() {
    busy = true
    try {
      await window.desktop!.acknowledgeImport!(result.id)
    } catch {
      error = 'Could not dismiss this summary. Try again.'
    } finally {
      busy = false
    }
  }
</script>

{#snippet exceptions()}
  {#if issues.length}<p>{issues.join(' · ')}</p>{/if}
  <p>Check your folders and scan again in Settings → Library.</p>
{/snippet}
<Notification
  {covered}
  {inline}
  {title}
  pinned
  expanded
  state={issues.length || !result.songs ? 'info' : 'finished'}
  {error}
  summary={count(result.songs, 'song') + ' ready · ' + count(result.albums, 'album')}
  children={issues.length || !result.songs ? exceptions : undefined}
>
  {#snippet actions()}<button class="primary" disabled={busy} onclick={acknowledge}>Got it</button>{/snippet}
</Notification>

<style>
  p {
    margin: 0;
  }
  p + p {
    margin-top: 6px;
  }
</style>
