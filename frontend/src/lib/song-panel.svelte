<script lang="ts">
  import SongSuggestions from './song-suggestions.svelte'
  import Button from './ui/button.svelte'
  import SongField from './song-field.svelte'
  import SongMenu from './song-menu.svelte'
  import { coverUrl } from './api.svelte'
  import { STATE_LABELS } from './song-columns'
  import type { SongEditorState } from './song-editor.svelte'
  import type { SongField as FieldName } from '../../../shared/song-rows'
  import { compareField } from '../../../shared/field-comparison.js'
  import { ask, canStartTidy } from './tidy.svelte'
  import { LOOKUP_FIELDS, editValue } from '../../../shared/song-rows.js'

  let {
    editor,
    saveCover,
    onclose,
  }: { editor: SongEditorState; saveCover?: (bytes: Uint8Array) => Promise<string>; onclose: () => void } = $props()
  const COVER_SIZE = 600,
    MAX_TEXT = 1000
  const selection = $derived(editor.selection),
    many = $derived((selection?.songs ?? 0) > 1),
    row = $derived(selection?.song)
  const countText = $derived(`${(selection?.songs ?? 0).toLocaleString()} ${many ? 'songs' : 'song'}`)
  let enlarged = $state(false)
  let invalid = $state.raw<FieldName[]>([]),
    coverFile = $state<HTMLInputElement>(),
    coverError = $state(''),
    savingCover = $state(false)
  let fieldsPane = $state<HTMLDivElement>()
  $effect(() => {
    void editor.selected
    if (editor.reviewing && fieldsPane) fieldsPane.scrollTop = 0
  })
  // The artist box opens once the user says the artist is somebody else.
  let ownArtist = $state(false)
  $effect(() => {
    void editor.selected
    enlarged = false
    invalid = []
    coverError = ''
    ownArtist = false
  })
  // What the sources say about one song that is not shown: to use or to leave. Asked once the selection rests, since asking
  // sets lookups going.
  const OFFER_DELAY_MS = 400
  type Offer = { value: string; by: string }
  let offers = $state.raw<{ title?: Offer; artist?: Offer }>({}),
    offersRun = 0
  const offered = $derived(many || !row?.available ? '' : row.assetId),
    names = $derived(`${row?.values.title}\n${row?.values.artist}`)
  async function loadOffers(assetId: string) {
    const run = ++offersRun,
      catalog = window.musicCatalog
    if (!catalog?.trackReview) return
    try {
      const { fields } = await catalog.trackReview({ assetId })
      if (run !== offersRun) return
      offers = Object.fromEntries(
        fields
          .filter((field) => field.origin !== 'user')
          .flatMap((field) => {
            const { suggested, options } = compareField(field.candidates, field.value)
            return suggested === undefined
              ? []
              : [
                  [
                    field.field,
                    {
                      value: suggested,
                      by:
                        options
                          .find((option) => option.value === suggested)
                          ?.sources.map((source) => source.label)
                          .join(', ') ?? '',
                    },
                  ],
                ]
          }),
      )
    } catch {
      /* nothing to offer */
    }
  }
  $effect(() => {
    const assetId = offered
    void names
    offersRun++
    offers = {}
    if (!assetId) return
    const timer = setTimeout(() => void loadOffers(assetId), OFFER_DELAY_MS)
    const unwatch = window.musicCatalog?.onSuggestionsChange?.((changed) => {
      if (changed === assetId) void loadOffers(assetId)
    })
    return () => {
      clearTimeout(timer)
      unwatch?.()
    }
  })
  const compilation = $derived(editor.drafts.compilation ?? selection?.fields.compilation.value)
  const compilationState = $derived(
    editor.drafts.compilation === undefined ? (selection?.fields.compilation.state ?? 'file') : 'file',
  )
  const sameArtist = $derived(
    compilation !== true &&
      !ownArtist &&
      editor.drafts.artist === undefined &&
      (editor.drafts.sameArtist === true || selection?.sameArtist === 'yes'),
  )
  const cover = $derived(selection?.fields.cover)
  // What is found for an album changes all of it, so it is only looked up for whole albums.
  const isMissing = (names: readonly FieldName[]) => names.some((name) => selection?.fields[name].missing)
  const wholeAlbum = $derived(selection?.albums.some((album) => album.selected === album.total) ?? false)
  const findable = $derived(isMissing(LOOKUP_FIELDS.song) || (wholeAlbum && isMissing(LOOKUP_FIELDS.album)))
  const needsAlbum = $derived(!findable && isMissing(LOOKUP_FIELDS.album))

  function commit() {
    const wrong = Object.entries(editor.drafts)
      .filter(
        ([name, value]) =>
          name !== 'sameArtist' && value !== undefined && editValue(name as FieldName, value, MAX_TEXT) === undefined,
      )
      .map(([name]) => name as FieldName)
    invalid = wrong
    if (!wrong.length) {
      ownArtist = false
      void editor.applyDrafts()
    }
  }
  function setCompilation(value: boolean) {
    editor.setDraft(
      'compilation',
      value === selection?.fields.compilation.value && !selection.fields.compilation.mixed ? undefined : value,
    )
    if (!many) commit()
  }
  function setSameArtist(value: boolean) {
    ownArtist = !value
    editor.setDraft('artist', undefined)
    editor.setDraft('sameArtist', value && selection?.sameArtist !== 'yes' ? true : undefined)
    if (!many && editor.dirty) commit()
  }
  async function upload(file: File | undefined) {
    if (!file || !saveCover || savingCover) return
    const target = editor.selected
    coverError = ''
    savingCover = true
    try {
      const id = await saveCover(new Uint8Array(await file.arrayBuffer()))
      // Another selection since: the picture was not meant for it.
      if (target !== editor.selected) return
      editor.setDraft('cover', id)
      if (!many) commit()
    } catch (reason) {
      coverError = reason instanceof Error ? reason.message : 'The picture could not be saved.'
    } finally {
      savingCover = false
    }
  }
  const shownCover = $derived(String(editor.drafts.cover ?? cover?.value ?? ''))
</script>

<aside class="panel" aria-label="Edit metadata" inert={editor.stale}>
  {#if !selection}
    <div class="empty"><p>{editor.selectedCount ? '' : 'Select songs to edit metadata'}</p></div>
  {:else}
    <header>
      <h2>{selection.songs ? `Editing ${countText}` : 'Not connected'}</h2>
      {#if selection.songs}
        <SongMenu label="Data" align="end" width={340}>
          {#snippet button()}<svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
              aria-hidden="true"
            >
              <path d="M12 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-6M18 3l3 3-9 9H9v-3Z" />
            </svg>Data<svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              aria-hidden="true"
            >
              <path d="m7 10 5 5 5-5" />
            </svg>{/snippet}
          {#snippet children(close)}
            <div class="data">
              <p><strong>Your music files are never modified.</strong><br />Changes are saved in the app only.</p>
              <Button
                variant="outline"
                disabled={!selection.confirmable}
                onclick={() => {
                  close()
                  void editor.change({ action: 'confirm' })
                }}
              >
                Confirm all
              </Button>
              <p class="help">
                {selection.confirmable
                  ? 'Mark every field that has a value as confirmed. Kept will no longer change them.'
                  : 'Nothing to confirm.'}
              </p>
              {#if window.musicTidy}
                <Button
                  variant="outline"
                  disabled={!findable || !canStartTidy()}
                  onclick={() => {
                    const { listId, selected } = editor
                    close()
                    void ask((bridge) =>
                      bridge.start({ listId, ranges: selected.map(([from, to]) => [from, to] as [number, number]) }),
                    )
                  }}
                >
                  Look up missing information
                </Button>
                <p class="help">
                  {findable
                    ? 'Fill empty fields where your files and the services you allow are sure. Fields with a value stay as they are.'
                    : needsAlbum
                      ? 'Album, track and year are looked up for whole albums. Select all songs of the album.'
                      : 'Nothing is missing that Kept could look up.'}
                </p>
              {/if}
              <Button
                variant="outline"
                class="danger"
                disabled={!selection.edited}
                onclick={() => {
                  close()
                  void editor.change({ action: 'revert' })
                }}
              >
                Revert to file data
              </Button>
              <p class="help">
                {selection.edited
                  ? 'Reset every field to the data in your original file. This also removes confirmed edits and suggestions.'
                  : 'Already using file data.'}
              </p>
            </div>
          {/snippet}
        </SongMenu>
      {/if}
      <button class="close" aria-label="Close the editor panel" onclick={onclose}>
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.7"
          aria-hidden="true"
        >
          <path d="m6 6 12 12M18 6 6 18" />
        </svg>
      </button>
    </header>
    {#if !selection.songs}
      <div class="empty"><p>These songs are on a folder that is not connected. Connect it to edit them.</p></div>
    {:else}
      <div class="fields" bind:this={fieldsPane}>
        {#if selection.suggestions}
          {#key selection.suggestions.token}
            <SongSuggestions {editor} {selection} review={selection.suggestions} />
          {/key}
        {/if}
        {#if selection.away}<p class="note">
            {selection.away === 1 ? '1 song is' : `${selection.away.toLocaleString()} songs are`} not connected and left out.
          </p>{/if}
        <div class="cover" class:enlarged class:mixed={cover?.mixed && !editor.drafts.cover}>
          {#if cover?.mixed && !editor.drafts.cover}<span>Multiple covers</span>
          {:else if shownCover}<button
              class="preview"
              aria-label={enlarged ? 'Reduce cover' : 'Enlarge cover'}
              aria-expanded={enlarged}
              onclick={() => (enlarged = !enlarged)}
            >
              <img
                src={coverUrl(shownCover, COVER_SIZE)}
                alt={`Cover of ${selection.fields.album.value ?? 'the album'}`}
              />
            </button>
          {:else}<span class="sr">No cover</span>{/if}
          {#if saveCover}
            <input
              bind:this={coverFile}
              hidden
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onchange={(event) => {
                const file = event.currentTarget.files?.[0]
                event.currentTarget.value = ''
                void upload(file)
              }}
            />
            <button
              class="upload"
              aria-label="Choose a cover"
              title="Choose a cover"
              disabled={savingCover}
              onclick={() => coverFile?.click()}
            >
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.7"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="M12 15V4M7 9l5-5 5 5M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4" />
              </svg>
            </button>
          {/if}
        </div>
        {#if coverError}<p class="error" role="alert">{coverError}</p>{/if}
        {#if !many}<SongField {editor} name="title" offer={offers.title} oncommit={commit} />{/if}
        <div class="artist">
          <div class="same">
            <input
              id="song-same-artist"
              type="checkbox"
              checked={sameArtist}
              indeterminate={selection.sameArtist === 'mixed' &&
                editor.drafts.sameArtist === undefined &&
                !ownArtist &&
                compilation !== true}
              disabled={compilation === true}
              onchange={(event) => setSameArtist(event.currentTarget.checked)}
            />
            <label for="song-same-artist">Same as Album artist</label>
            <span
              class="tip"
              title="Turn this off for a song by somebody else, such as a guest. It is always off for a compilation."
              aria-hidden="true"
            >
              i
            </span>
          </div>
          <SongField
            {editor}
            name="artist"
            disabled={sameArtist}
            offer={sameArtist ? undefined : offers.artist}
            oncommit={commit}
          />
        </div>
        <SongField {editor} name="album" oncommit={commit} hint={!many && row?.folder ? `Folder: ${row.folder}` : ''} />
        <div class="check" class:suggested={compilationState === 'suggested'}>
          <input
            id="song-compilation"
            type="checkbox"
            checked={compilation === true}
            indeterminate={selection.fields.compilation.mixed && editor.drafts.compilation === undefined}
            aria-describedby="song-compilation-help"
            onchange={(event) => setCompilation(event.currentTarget.checked)}
          />
          <div>
            <label
              for="song-compilation"
              title={compilationState === 'file' ? undefined : STATE_LABELS[compilationState]}
            >
              Compilation{#if compilationState === 'confirmed'}<svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2.4"
                  role="img"
                  aria-label="Confirmed"
                >
                  <path d="m5 13 4 4L19 7" />
                </svg>{/if}
            </label>
            <p id="song-compilation-help">Album is a compilation of songs by various artists</p>
          </div>
        </div>
        <SongField {editor} name="albumArtist" oncommit={commit} />
        <div class="line">
          {#if !many}<SongField {editor} name="track" invalid={invalid.includes('track')} oncommit={commit} />{/if}
          <SongField {editor} name="disc" invalid={invalid.includes('disc')} oncommit={commit} />
          {#if !many}<SongField {editor} name="bpm" invalid={invalid.includes('bpm')} oncommit={commit} />{/if}
        </div>
        <div class="line wide">
          <SongField {editor} name="genre" oncommit={commit} />
          <SongField {editor} name="year" invalid={invalid.includes('year')} oncommit={commit} />
        </div>
        <SongField {editor} name="composer" oncommit={commit} />
        <SongField {editor} name="comment" oncommit={commit} />
        {#if row}
          <details>
            <summary>File details</summary>
            <dl>
              <dt>Filename</dt>
              <dd>{row.filename}</dd>
              <dt>Path</dt>
              <dd>{row.path}</dd>
            </dl>
          </details>
        {/if}
      </div>
      {#if many && editor.dirty}
        <footer>
          <Button onclick={commit}>Apply to {countText}</Button><Button
            variant="outline"
            onclick={() => {
              invalid = []
              ownArtist = false
              editor.discard()
            }}
          >
            Discard
          </Button>
        </footer>
      {/if}
    {/if}
  {/if}
</aside>

<style>
  .panel {
    display: flex;
    flex-direction: column;
    width: 320px;
    flex-shrink: 0;
    min-height: 0;
    box-sizing: border-box;
    border-left: 1px solid var(--song-line);
    background: var(--ui-surface);
  }
  .empty {
    display: grid;
    place-items: center;
    flex: 1;
    padding: 24px;
    color: var(--ui-text-muted);
    text-align: center;
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    height: 60px;
    flex-shrink: 0;
    box-sizing: border-box;
    padding: 0 16px;
    border-bottom: 1px solid var(--song-line);
  }
  h2 {
    flex: 1;
    min-width: 0;
    margin: 0;
    font: 600 14px/20px var(--ui-font);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .close {
    display: none;
    place-items: center;
    width: 32px;
    height: 32px;
    padding: 0;
    border: 0;
    background: none;
    color: var(--ui-text);
    cursor: pointer;
  }
  .fields {
    display: flex;
    flex-direction: column;
    gap: 14px;
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 16px;
    scrollbar-width: thin;
    scrollbar-color: #ffffff40 transparent;
    overscroll-behavior: contain;
  }
  .fields > :global(*) {
    flex-shrink: 0;
  }
  summary {
    cursor: pointer;
    padding: 10px 0;
    font-weight: 500;
  }
  .preview {
    position: absolute;
    inset: 0;
    padding: 0;
    border: 0;
    background: none;
    cursor: zoom-in;
  }
  .enlarged .preview {
    cursor: zoom-out;
  }
  .cover {
    position: relative;
    display: grid;
    place-items: center;
    width: min(100%, 136px);
    flex: none;
    aspect-ratio: 1;
    background: var(--cover-blank);
    color: var(--ui-text-muted);
  }
  .cover.enlarged {
    width: 100%;
  }
  @media (max-width: 700px) {
    .cover:not(.enlarged) {
      width: 96px;
    }
  }
  .cover.mixed {
    box-sizing: border-box;
    border: 1px solid var(--song-line);
    background: none;
  }
  .cover img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: contain;
    top: 0;
    left: 0;
  }
  .upload {
    position: absolute;
    top: 8px;
    right: 8px;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    padding: 0;
    border: 0;
    border-radius: 9px;
    background: #1b1b1b;
    color: var(--ui-text);
    cursor: pointer;
  }
  .upload:hover {
    background: #303030;
  }
  .upload:disabled {
    opacity: 0.5;
  }
  .check {
    display: flex;
    gap: 10px;
  }
  .check label {
    display: flex;
    align-items: center;
    gap: 4px;
    min-height: 20px;
    font-weight: 500;
  }
  .check p {
    margin: 2px 0 0;
    color: var(--ui-text-muted);
  }
  .check.suggested label {
    color: var(--song-suggested);
  }
  .artist {
    position: relative;
  }
  .same {
    position: absolute;
    top: 0;
    right: 0;
    z-index: 1;
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 20px;
  }
  .tip {
    display: grid;
    place-items: center;
    width: 16px;
    height: 16px;
    box-sizing: border-box;
    border: 1.4px solid currentColor;
    border-radius: 50%;
    font: 600 11px/1 var(--ui-font);
    cursor: help;
  }
  .line {
    display: grid;
    grid-auto-flow: column;
    grid-auto-columns: minmax(0, 1fr);
    gap: 8px;
    align-items: start;
  }
  .line.wide {
    grid-template-columns: minmax(0, 2fr) minmax(0, 1fr);
  }
  dl {
    margin: 0;
  }
  dt {
    font-weight: 500;
  }
  dd {
    margin: 4px 0 14px;
    color: var(--ui-text-muted);
    overflow-wrap: anywhere;
    user-select: text;
    -webkit-user-select: text;
  }
  footer {
    display: flex;
    gap: 8px;
    padding: 12px 16px;
    border-top: 1px solid var(--song-line);
  }
  .data {
    display: flex;
    flex-direction: column;
    padding: 4px;
  }
  .data p {
    margin: 0 0 14px;
    text-align: center;
    color: var(--ui-text-muted);
  }
  .data p strong {
    color: var(--ui-text);
  }
  .data .help {
    margin-top: 8px;
  }
  .data .help:last-child {
    margin-bottom: 0;
  }
  .data :global(.danger) {
    color: var(--song-danger) !important;
  }
  .note {
    margin: 0;
    color: var(--ui-text-muted);
  }
  .error {
    margin: 0;
    color: var(--song-danger);
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
  @media (max-width: 700px) {
    .panel {
      width: 100% !important;
    }
  }
  @media (max-width: 900px) {
    .panel {
      position: absolute;
      inset: 0 0 0 auto;
      z-index: 4;
      width: min(360px, 100%);
      box-shadow: -16px 0 40px #000a;
    }
    .panel:has(> .empty:only-child) {
      display: none;
    }
    .close {
      display: grid;
    }
  }
</style>
