<script lang="ts">
  import { onMount } from 'svelte'
  import { player } from './player.svelte'
  import SettingGroup from './setting-group.svelte'
  import SettingRow from './setting-row.svelte'
  import Button from './ui/button.svelte'
  import type { Review } from './plugin-manager'
  const manager = window.desktop?.plugin
  const peer = window.desktop?.piSound
  const SHORT = 8
  const INTERVAL = 3000
  const LIMIT = 60
  let spotify = $state('')
  let review = $state<Review>()
  let checking = $state(false)
  let paired = $state(false)
  let pi = $state('Check the paired player over HTTPS.')
  let ready = $state('')
  let working = $state(false)
  let alive = true
  let timer: ReturnType<typeof setTimeout>
  onMount(() => {
    void manager?.('list')
      .then(({ plugins }) => {
        if (alive && plugins.some((item) => item.id === 'spotify' && item.repo))
          spotify = 'Check the linked GitHub repository.'
      })
      .catch(() => {})
    void peer
      ?.status()
      .then((status) => {
        if (alive) paired = !!status.paired
      })
      .catch(() => {})
    return () => {
      alive = false
      clearTimeout(timer)
    }
  })
  async function plugin() {
    if (!manager || checking) return
    checking = true
    try {
      if (review) {
        const result = await manager('apply', review.token)
        const changed = result.plugins.some(
          (item) => item.id === 'spotify' && item.verified && item.sha === review?.sha,
        )
        spotify = changed ? 'Updated. Restart Kept to load the adapter.' : 'Update cancelled.'
        review = undefined
      } else {
        const result = await manager('update', 'spotify')
        if (result.mode === 'Update') {
          review = result
          spotify = result.repo + ' · ' + result.sha.slice(0, SHORT)
        } else spotify = result.mode === 'Current' ? 'Already up to date.' : 'Review this installation in Plugins.'
      }
    } catch {
      spotify = 'Couldn’t update Spotify. Check Plugins for details.'
      review = undefined
    } finally {
      checking = false
    }
  }
  async function software(action: 'prepare' | 'apply' | 'status', attempt = 0) {
    if (!peer?.software || !alive) return
    working = true
    const expected = ready
    ready = ''
    if (action !== 'status') pi = action === 'apply' ? 'Waiting for confirmation…' : 'Checking the Pi…'
    try {
      let result = await peer.software(action === 'prepare' ? 'status' : action, expected || undefined)
      if (!alive) return
      if (action === 'prepare' && ['idle', 'failed', 'installed', 'current', 'rolledBack'].includes(result.phase))
        result = await peer.software('prepare', undefined)
      if (!alive) return
      if (result.phase === 'ready' && result.next) {
        ready = result.next
        pi = 'Kept ' + result.next + ' verified on the Pi.'
      } else if (result.phase === 'current' || result.phase === 'installed')
        pi = 'Kept ' + result.version + ' is up to date.'
      else if (result.phase === 'disabled') pi = 'Enable paired updates on your Pi first.'
      else if (result.phase === 'rolledBack') pi = 'Startup failed. The previous Pi version was restored.'
      else if (['restarting', 'downloading'].includes(result.phase) && attempt < LIMIT) {
        pi = result.phase === 'restarting' ? 'Restarting the Pi player…' : 'Downloading and verifying on the Pi…'
        timer = setTimeout(() => void software('status', attempt + 1), INTERVAL)
        return
      } else pi = 'Couldn’t confirm the update. Check the Pi and try again.'
    } catch {
      if (action === 'status' && attempt < LIMIT && alive) {
        timer = setTimeout(() => void software('status', attempt + 1), INTERVAL)
        return
      }
      pi = 'Check that the Pi is online, idle and set up for paired updates.'
    }
    working = false
  }
</script>

{#if spotify || (paired && peer?.software)}
  <SettingGroup title="Connected updates">
    {#if spotify}
      <SettingRow label="Spotify adapter" state={spotify}>
        {#snippet control()}
          <Button size="sm" variant="outline" disabled={checking} onclick={plugin}>
            {checking ? 'Checking…' : review ? 'Review update' : 'Check Spotify'}
          </Button>
        {/snippet}
      </SettingRow>
    {/if}
    {#if paired && peer?.software}
      <SettingRow label="Raspberry Pi" state={pi}>
        {#snippet control()}
          <Button
            size="sm"
            variant="outline"
            disabled={working || !!player.pending}
            onclick={() => software(ready ? 'apply' : 'prepare')}
          >
            {ready ? 'Update Pi' : 'Check & download'}
          </Button>
        {/snippet}
      </SettingRow>
    {/if}
  </SettingGroup>
{/if}
