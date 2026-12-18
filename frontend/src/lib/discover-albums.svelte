<script lang="ts">
  import { onDestroy } from 'svelte'

  let { albumId }: { albumId: string } = $props()
  let titles = $state<string[]>()
  let loading = $state(false)
  let failed = $state('')
  let active = true
  onDestroy(() => {
    active = false
    if (loading) void window.desktop?.cancelDiscovery?.().catch(() => {})
  })

  async function discover() {
    if (!window.desktop?.discoverAlbums || loading) return
    loading = true
    failed = ''
    try {
      const result = await window.desktop.discoverAlbums(albumId)
      if (active) titles = result
    } catch (error) {
      if (!active) return
      const message = error instanceof Error ? error.message : ''
      if (message === 'Missing artist.') failed = 'No searchable artist name for this album.'
      else if (message === 'Online lookups are off.') failed = message
      else failed = 'Couldn’t finish searching MusicBrainz.'
    } finally {
      if (active) loading = false
    }
  }
</script>

<section aria-label="Beyond your library">
  <h3>More by this artist</h3>
  {#if titles}
    {#if titles.length}
      <p>From MusicBrainz · Similar titles may be different editions</p>
      <ul>
        {#each titles as title (title)}<li>{title}</li>{/each}
      </ul>
    {:else}
      <p role="status">No other albums found on MusicBrainz.</p>
    {/if}
  {:else}
    <p>This search sends the artist name to MusicBrainz.</p>
    {#if failed}<p role="alert">{failed}</p>{/if}
    <button disabled={loading} onclick={discover}>
      {loading ? 'Looking up albums…' : failed ? 'Try again' : 'Explore more albums'}
    </button>
  {/if}
</section>

<style>
  section {
    margin-block: 20px;
    overflow-wrap: anywhere;
  }
  h3 {
    margin: 0;
    font-size: 18px;
    font-weight: 600;
  }
  p {
    color: var(--play-muted);
    margin: 6px 0;
  }
  ul {
    padding: 0;
    list-style: none;
  }
  li {
    border-top: 1px solid var(--play-line);
    padding-block: 10px;
  }
  button {
    padding: 10px 14px;
    color: inherit;
    background: var(--play-line);
    border: 0;
    border-radius: 10px;
    cursor: pointer;
  }
</style>
