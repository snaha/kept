<script lang="ts">
  import { untrack } from 'svelte'
  import Icon from './ui/icon.svelte'
  import { session, coverUrl } from './api.svelte'
  import { isUploadedCover } from '../../../shared/covers.js'
  import { readPreference, writePreference } from './preferences'
  import { portrait } from './artist-portraits'
  import type { Collection } from './music'

  let { artist, onartist }: { artist: Collection; onartist: (artist: Collection) => void } = $props()
  const MAX_BYTES = 6 * 1024 * 1024
  const save = window.musicCatalog?.saveCover
  const key = $derived(JSON.stringify(['kept.portrait', session.username, artist.id]))
  let choose = $state<HTMLButtonElement>()
  let fileInput = $state<HTMLInputElement>()
  let custom = $state('')
  let supplied = $state('')
  let broken = $state('')
  let busy = $state(false)
  let error = $state('')
  const src = $derived(custom || supplied)
  const initials = $derived(
    artist.title
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((word) => Array.from(word)[0])
      .join('')
      .toUpperCase(),
  )
  const identity = $derived(JSON.stringify([artist.id, artist.title, artist.cover]))
  $effect(() => {
    const saved = save && readPreference(key)
    custom = saved && isUploadedCover(saved) ? coverUrl(saved) : ''
    broken = ''
  })
  $effect(() => {
    identity
    session.api
    supplied = ''
    const target = untrack(() => artist)
    let active = true
    void portrait(target).then((url) => {
      if (active) supplied = url
    })
    return () => {
      active = false
    }
  })

  async function upload() {
    if (!fileInput) return
    const file = fileInput.files?.[0]
    fileInput.value = ''
    if (!file || !save || busy) return
    const target = key
    busy = true
    error = ''
    try {
      if (file.size > MAX_BYTES) throw new Error('Choose a picture up to 6 MB.')
      const id = await save(new Uint8Array(await file.arrayBuffer()))
      if (key !== target) return
      writePreference(target, id)
      custom = coverUrl(id)
      broken = ''
    } catch (reason) {
      error = reason instanceof Error ? reason.message : 'Couldn’t save the picture.'
    } finally {
      busy = false
    }
  }
</script>

{#snippet image()}
  {#if src && src !== broken}
    {#key src}<img
        {src}
        alt=""
        loading="lazy"
        decoding="async"
        onerror={(event) => {
          broken = event.currentTarget.getAttribute('src') ?? ''
        }}
      />{/key}
  {:else}
    <span aria-hidden="true">{initials}</span>
  {/if}
{/snippet}

<div class="row">
  <button class="artist" onclick={() => onartist(artist)}>
    {@render image()}
    <strong>{artist.title}<small>Local · {artist.count} {artist.count === 1 ? 'album' : 'albums'}</small></strong>
    <Icon name="back" />
  </button>
  {#if save}
    <input hidden type="file" accept="image/jpeg,image/png,image/webp" bind:this={fileInput} onchange={upload} />
    <button
      bind:this={choose}
      aria-label="Choose picture for {artist.title}"
      title="Choose artist picture"
      aria-busy={busy}
      onclick={() => {
        if (!busy) fileInput?.click()
      }}
    >
      <svg
        aria-hidden="true"
        width="18"
        height="18"
        viewBox="0 0 24 24"
        stroke="currentColor"
        stroke-width="1.6"
        fill="none"
        stroke-linejoin="round"
      >
        <rect x="3" y="4" width="18" height="16" rx="3" /><circle cx="9" cy="10" r="2" /><path
          d="m4 18 5-5 3 3 5-6 4 5"
        />
      </svg>
    </button>
    {#if custom}
      <button
        aria-label="Reset picture for {artist.title}"
        title="Reset artist picture"
        disabled={busy}
        onclick={() => {
          writePreference(key, '')
          custom = ''
          error = ''
          choose?.focus({ preventScroll: true })
        }}
      >
        <Icon name="reset" size={16} />
      </button>
    {/if}
  {/if}
  {#if error}<small role="alert">{error}</small>{/if}
</div>

<style>
  .row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    min-width: 0;
  }
  img,
  span {
    display: grid;
    place-items: center;
    width: 48px;
    height: 48px;
    border-radius: 50%;
    flex-shrink: 0;
  }
  img {
    object-fit: cover;
  }
  span {
    font-size: 15px;
    font-weight: 600;
    color: var(--ui-text-muted);
    background: var(--ui-muted);
    overflow: hidden;
  }
  button {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    padding: 0;
    border: 0;
    border-radius: var(--ui-radius);
    color: inherit;
    font: inherit;
    background: transparent;
    cursor: pointer;
  }
  button:hover {
    background: var(--ui-muted);
  }
  button:focus-visible {
    outline: 2px solid var(--ui-accent);
    outline-offset: -2px;
  }
  .artist {
    min-width: 0;
    flex: 1;
    display: flex;
    gap: 10px;
    padding: 6px;
    height: auto;
    text-align: left;
  }
  .artist :global(svg) {
    transform: rotate(180deg);
  }
  strong {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
    font-weight: 500;
  }
  small {
    display: block;
    flex-basis: 100%;
    font-weight: 400;
    color: var(--ui-text-muted);
    font-size: 12px;
    overflow-wrap: anywhere;
  }
</style>
