<script lang="ts">
  import { onMount } from 'svelte'
  import { player } from './player.svelte'
  import Button from './ui/button.svelte'
  let { version }: { version: string } = $props()
  const call = window.desktop!.nativeUpdate!
  const MIB = 1024 * 1024
  const POLL_MS = 500
  const PERCENT = 100
  const MINUTE = 60
  let job = $state<Awaited<ReturnType<typeof call>>>()
  let busy = $state(false)
  let alive = true
  let timer: ReturnType<typeof setTimeout>
  const playing = $derived(player.playing || player.pending)
  async function send(action: Parameters<typeof call>[0]) {
    if (busy || !alive) return
    clearTimeout(timer)
    busy = true
    try {
      const response = await call(action, version)
      if (!alive) return
      job = response
      if (['checking', 'downloading', 'verifying', 'confirming'].includes(response.phase))
        timer = setTimeout(() => void send('status'), POLL_MS)
    } catch {
      job = { phase: 'failed' }
    } finally {
      busy = false
    }
  }
  onMount(() => {
    void send('status')
    return () => {
      alive = false
      clearTimeout(timer)
    }
  })
</script>

{#if job && job.phase !== 'unsupported'}
  <div class="native">
    {#if job.phase === 'ready'}
      <Button size="sm" disabled={!!playing || busy} onclick={() => send('install')}>Restart & Update</Button>
      <span>
        {playing ? 'Pause playback to restart.' : 'Signature verified. Ready to install Kept ' + job.version + '.'}
      </span>
    {:else if job.phase === 'downloading' && job.total}
      {@const received = job.received ?? 0}
      <progress aria-label="Update download" max={job.total} value={received}></progress>
      <span>
        {job.patch ? 'Reusing sound models · ' : ''}{Math.floor((PERCENT * received) / job.total)}% · {Math.ceil(
          received / MIB,
        )} of {Math.ceil(job.total / MIB)} MB
        {#if job.speed}
          {@const seconds = Math.ceil((job.total - received) / job.speed)}
          · {(job.speed / MIB).toFixed(1)} MB/s · {seconds >= MINUTE
            ? Math.ceil(seconds / MINUTE) + ' min'
            : seconds + ' s'} left
        {/if}
      </span>
      <Button variant="outline" size="sm" onclick={() => send('pause')}>Pause download</Button>
    {:else if job.phase === 'changed'}
      <span role="status">The release changed. Choose Check for updates above to refresh this download.</span>
    {:else if job.phase === 'saved'}
      <span>Checksum verified. Open {job.file} to install.</span>
    {:else if ['checking', 'verifying', 'confirming', 'restarting'].includes(job.phase)}
      <span role="status">
        {job.phase === 'checking'
          ? 'Finding download…'
          : job.phase === 'verifying'
            ? 'Verifying update…'
            : job.phase === 'confirming'
              ? 'Waiting for confirmation…'
              : 'Restarting…'}
      </span>
    {:else}
      <Button size="sm" disabled={busy} onclick={() => send('download')}>
        {job.phase === 'paused' ? 'Resume download' : job.phase === 'failed' ? 'Retry download' : 'Download in Kept'}
      </Button>
      <span>
        {job.phase === 'failed'
          ? 'Couldn’t download or verify the update. Check your connection and free space, or use the browser download.'
          : job.phase === 'rolledBack'
            ? 'The previous version was restored after startup failed.'
            : 'Installation requires your approval.'}
      </span>
    {/if}
  </div>
{/if}

<style>
  .native {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.6rem;
    font-variant-numeric: tabular-nums;
  }
  .native span {
    font-size: 0.875rem;
    overflow-wrap: anywhere;
  }
  progress {
    width: 100%;
    height: 0.4rem;
    accent-color: currentColor;
  }
</style>
