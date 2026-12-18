<script lang="ts">
  import type { Snippet } from 'svelte'
  import { artworkFocusScope } from './artwork-focus'
  import { grid, library, type Tile } from './library.svelte'
  import { favoriteStatus, setFavorite } from './server-favorites.svelte'
  import { localFavorite, metadata, saveMetadata } from './discovery.svelte'
  import { mobileLibrary } from './mobile.svelte'
  import { player, setOrder } from './player.svelte'
  import { generatedCover } from './sleeves.svelte'
  import Icon from './ui/icon.svelte'

  let {
    album,
    origin,
    cover,
    print,
    children,
    onerror,
  }: {
    album?: Tile
    origin?: Tile
    print?: { id: string; title: string }
    cover: string
    children: Snippet
    onerror: (event: Event & { currentTarget: Element }) => void
  } = $props()
  const collection = $derived(album ?? origin)
  const favorite = $derived(collection && metadata(collection).favorite)

  const starStatus = $derived(collection && favoriteStatus(collection, localFavorite(collection)))
  function toggleFavorite() {
    const target = collection
    if (!target) return
    const value = !favorite
    void setFavorite(target, value, () => saveMetadata(target.id, { favorite: value }))
  }

  function viewCollection(tile: Tile) {
    mobileLibrary.returnToSong = true
    library.details = tile
    player.view = ''
  }
</script>

{#if player.song}
  <section id="mobile-song" class="artwork-view" aria-label="Now playing" {@attach artworkFocusScope}>
    <header>
      <button aria-label="Close now playing" onclick={() => (player.view = '')}><Icon name="back" /></button>
      Now playing
      <button
        aria-label="Shuffle queue"
        aria-pressed={player.order === 'shuffle'}
        onclick={() => setOrder(player.order === 'shuffle' ? 'normal' : 'shuffle', grid)}
      >
        <Icon name="shuffle" />
      </button>
    </header>
    <div class="song">
      <div class="sleeve">
        {#if print}
          <img
            alt="Generated cover for {print.title}"
            decoding="async"
            {@attach generatedCover(print.id, print.title, 'player', cover)}
          />
        {:else if cover}<img src={cover} alt={player.song.album || 'Cover artwork'} {onerror} />
        {:else}<Icon name="listening" size={56} />{/if}
      </div>
      <div class="info">
        <h1>{player.song.title}</h1>
        {#if player.song.artist}<p>{player.song.artist}</p>{/if}
        {@render children()}
        {#if collection}
          <div class="actions">
            <button class="album" onclick={() => collection && viewCollection(collection)}>
              <span>View {collection.kind}</span>
              <strong>{collection.title}</strong>
            </button>
            {#if origin?.kind === 'playlist' && album}
              <button class="playlist" onclick={() => origin && viewCollection(origin)}>View playlist</button>
            {/if}
            <button
              aria-pressed={favorite}
              aria-label={favorite ? 'Remove from favorites' : 'Add to favorites'}
              aria-busy={starStatus === 'pending'}
              aria-disabled={starStatus === 'pending'}
              onclick={toggleFavorite}
            >
              <Icon name="star" />
            </button>
          </div>
          {#if starStatus === 'failed'}
            <p role="status">Favorite saved on this device. Open the album to retry syncing.</p>
          {/if}
        {:else if player.song.album}<p>{player.song.album}</p>{/if}
      </div>
    </div>
  </section>
{/if}

<style>
  section {
    position: fixed;
    inset: 0 0 var(--botbar, 68px);
    z-index: 7;
    background: var(--play-surface);
    color: var(--play-text);
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: env(safe-area-inset-top) max(16px, env(safe-area-inset-left)) 16px max(16px, env(safe-area-inset-right));
  }
  header,
  .actions {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  header {
    min-height: 56px;
    font-size: 15px;
    font-weight: 600;
    margin: 0 -8px;
  }
  button {
    display: grid;
    place-items: center;
    flex-shrink: 0;
    min-width: 44px;
    min-height: 44px;
    background: transparent;
    border: 0;
    padding: 0;
    color: inherit;
    font: inherit;
    border-radius: var(--ui-radius);
    cursor: pointer;
  }
  button:active,
  button[aria-pressed='true'] {
    background: var(--play-line);
    color: var(--play-accent);
  }
  button:focus-visible {
    outline: 2px solid var(--play-accent);
  }
  .song {
    display: grid;
    gap: clamp(16px, 3.5dvh, 32px);
    max-width: 480px;
    margin: auto;
    min-height: calc(100% - 56px);
    align-content: center;
  }
  .sleeve {
    width: min(100%, max(152px, calc(100dvh - var(--botbar) - 312px - env(safe-area-inset-top))));
    aspect-ratio: 1;
    margin: auto;
    display: grid;
    place-items: center;
    background: var(--play-bar);
    box-shadow: 0 10px 28px #0004;
    border-radius: 4px;
    overflow: hidden;
  }
  img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: contain;
  }
  .info {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  h1 {
    font-size: clamp(22px, 6vw, 30px);
    line-height: 1.15;
    margin: 0;
    text-wrap: balance;
  }
  p {
    margin: 5px 0 0;
    font-size: 17px;
    color: var(--play-muted);
  }
  .actions {
    border-top: 1px solid var(--play-line);
    padding-top: 10px;
  }
  .album {
    flex: 1;
    justify-items: start;
    text-align: left;
    gap: 2px;
    min-width: 0;
    font-size: 15px;
  }
  .playlist {
    font-size: 13px;
    padding-inline: 8px;
    background: var(--play-line);
  }
  .album strong {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .album span {
    color: var(--play-muted);
    font-size: 13px;
  }
  @media (max-height: 710px) {
    .song {
      gap: 16px;
    }
    h1 {
      font-size: 21px;
    }
  }
  @media (orientation: landscape) {
    .song {
      grid-template-columns: min(40%, 100dvh - var(--botbar) - 80px) 1fr;
      align-items: center;
      max-width: 820px;
    }
    .sleeve {
      width: 100%;
    }
    h1 {
      font-size: 21px;
    }
  }
</style>
