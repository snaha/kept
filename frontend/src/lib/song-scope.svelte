<script lang="ts">
  import Button from './ui/button.svelte'
  import type { SongEditorState } from './song-editor.svelte'
  import type { SongScope } from '../../../shared/song-rows'

  // The questions an edit can raise: what a change to an album reaches, and what becomes of a draft that is left behind.
  let {
    editor,
    closing,
    onclosing,
  }: { editor: SongEditorState; closing: boolean; onclosing: (leave: boolean) => void } = $props()
  let dialog = $state<HTMLDialogElement>()
  const choice = $derived(editor.choice),
    leaving = $derived(editor.leaving),
    open = $derived(!!choice || leaving || closing)
  $effect(() => {
    if (open) dialog?.showModal()
    else dialog?.close()
  })
  const songs = (count: number) => (count === 1 ? '1 song' : `${count.toLocaleString()} songs`)
  const these = $derived(
    choice ? (choice.songs === 1 ? 'this song' : `these ${choice.songs.toLocaleString()} songs`) : '',
  )
  const named = $derived(String(choice?.change.values?.album ?? ''))
  const isNaming = $derived(named !== '')
  const only = $derived(choice?.albumCount === 1 ? choice.albums[0] : undefined)
  const question = $derived.by(() => {
    if (!choice) return ''
    if (choice.change.review) return 'Some checked suggestions affect other songs on the same album.'
    if (choice.change.action === 'confirm')
      return `The album’s title, artist and cover are shared, and ${these} ${choice.songs === 1 ? 'is' : 'are'} only a part of it.`
    if (choice.change.action === 'revert')
      return `Some of what you are reverting belongs to the whole album, and ${these} ${choice.songs === 1 ? 'is' : 'are'} only a part of it.`
    if (only)
      return `${these.charAt(0).toUpperCase()}${these.slice(1)} ${choice.songs === 1 ? 'is' : 'are'} part of ${only.title ? `“${only.title}”` : 'an album'}, which has ${songs(only.total)}. What should change?`
    return `${these.charAt(0).toUpperCase()}${these.slice(1)} are in ${choice.albumCount.toLocaleString()} albums, which have ${songs(choice.albumSongs)} together. What should change?`
  })
  function cancel() {
    if (choice) void editor.answerChoice()
    else if (leaving) void editor.leave('stay')
    else onclosing(false)
  }
  const answer = (scope: SongScope) => void editor.answerChoice(scope)
</script>

<dialog
  bind:this={dialog}
  aria-labelledby="scope-title"
  oncancel={(event) => {
    event.preventDefault()
    cancel()
  }}
  onkeydown={(event) => event.stopPropagation()}
>
  {#if choice}
    <!-- The focus starts on the question: no answer is chosen in advance. -->
    <!-- svelte-ignore a11y_autofocus -->
    <h2 id="scope-title" tabindex="-1" autofocus>
      {choice.change.review
        ? 'Include shared album details?'
        : choice.change.action === 'revert'
          ? 'Revert the album too?'
          : choice.change.action === 'confirm'
            ? 'Confirm the album too?'
            : 'Change the album'}
    </h2>
    <p>{question}</p>
    <div class="options">
      {#each choice.existing as album (album.albumId)}
        <button onclick={() => answer({ kind: 'into', albumId: album.albumId })}>
          <strong>Add to the “{album.title}” you have</strong><span>
            {album.artist ? `By ${album.artist}, ` : ''}{songs(album.total)}. {these
              .charAt(0)
              .toUpperCase()}{these.slice(1)} join{choice.songs === 1 ? 's' : ''} it.
          </span>
        </button>
      {/each}
      {#if choice.kinds.includes('own')}
        <button onclick={() => answer({ kind: 'own' })}>
          <strong>
            {isNaming && !only
              ? `Make one album, “${named}”`
              : choice.songs === 1
                ? 'Give this song its own album'
                : `Give these ${choice.songs.toLocaleString()} songs their own album`}
          </strong><span>The other songs stay as they are.</span>
        </button>
      {/if}
      {#if choice.kinds.includes('songs')}<button onclick={() => answer({ kind: 'songs' })}>
          <strong>Only {these}</strong><span>
            {choice.change.action === 'confirm'
              ? 'What belongs to the album stays unconfirmed.'
              : 'The album keeps its title, artist and cover.'}
          </span>
        </button>{/if}
      <button onclick={() => answer({ kind: 'album' })}>
        <strong>
          {choice.change.review
            ? choice.change.action === 'confirm'
              ? 'Accept shared suggestions too'
              : 'Reject shared suggestions too'
            : choice.change.action === 'confirm'
              ? 'Confirm the album as well'
              : only || choice.change.action === 'revert'
                ? 'Change the whole album'
                : `Change all ${choice.albumCount.toLocaleString()} albums`}
        </strong><span>
          {choice.albumCount === 1
            ? `All ${songs(choice.albumSongs)} of it.`
            : `All ${songs(choice.albumSongs)} in them${isNaming ? ', as separate albums with one title' : ''}.`}
        </span>
      </button>
    </div>
    <div class="actions"><Button variant="outline" onclick={cancel}>Cancel</Button></div>
  {:else if open}
    <!-- svelte-ignore a11y_autofocus -->
    <h2 id="scope-title" tabindex="-1" autofocus>Apply your changes first?</h2>
    <p>What you typed is not applied to the selected songs yet.</p>
    <div class="actions">
      {#if leaving}<Button onclick={() => void editor.leave('apply')}>
          Apply to {songs(editor.selectedCount)}
        </Button>{/if}
      <Button
        variant="outline"
        onclick={() => {
          if (leaving) void editor.leave('discard')
          else onclosing(true)
        }}
      >
        Discard
      </Button>
      <Button variant="ghost" onclick={cancel}>Keep editing</Button>
    </div>
  {/if}
</dialog>

<style>
  dialog {
    width: min(480px, calc(100vw - 32px));
    box-sizing: border-box;
    padding: 20px;
    border: 1px solid #ffffff1f;
    border-radius: 14px;
    background: #262626;
    color: var(--ui-text);
    font: 14px/20px var(--ui-font);
    box-shadow: 0 24px 64px #000c;
  }
  dialog::backdrop {
    background: #0009;
  }
  h2 {
    outline: none;
    margin: 0 0 8px;
    font: 600 16px/22px var(--ui-font);
  }
  p {
    margin: 0 0 16px;
    color: var(--ui-text-muted);
    overflow-wrap: anywhere;
  }
  .options {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .options button {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 12px 14px;
    border: 1px solid #ffffff1f;
    border-radius: 10px;
    background: #ffffff08;
    color: var(--ui-text);
    font: inherit;
    text-align: left;
    cursor: pointer;
    overflow-wrap: anywhere;
  }
  .options button:hover {
    background: #ffffff14;
  }
  .options span {
    color: var(--ui-text-muted);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 16px;
  }
</style>
