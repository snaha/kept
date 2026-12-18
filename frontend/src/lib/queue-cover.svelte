<script lang="ts">
  import { generatedCover } from './sleeves.svelte'
  let {
    sleeve,
    cover,
    label,
    position,
    current,
  }: {
    sleeve?: { id: string; title: string }
    cover?: string
    label: string
    position: number
    current: boolean
  } = $props()
  let failed = $state(false)
</script>

{#if cover && !sleeve && !failed}
  <img
    class:detail-cover={current}
    src={cover}
    loading="lazy"
    alt=""
    onerror={(event) => {
      if (event.currentTarget.isConnected) failed = true
    }}
  />
{:else if sleeve}
  <img
    class:detail-cover={current}
    alt=""
    decoding="async"
    {@attach generatedCover(sleeve.id, sleeve.title, current ? 'bar' : 'tile', cover)}
  />
{:else}
  <span class="empty-art" class:detail-cover={current} role="img" aria-label="Artwork unavailable for {label}">
    {position}
  </span>
{/if}

<style>
  img,
  .empty-art {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .empty-art {
    background: var(--play-bar);
    display: grid;
    place-items: center;
  }
</style>
