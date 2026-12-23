<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { SvelteSet } from 'svelte/reactivity'
  import type { SongEditorState } from './song-editor.svelte'
  import type { TidyAlbum, TitlePage, TitleReview } from './tidy.svelte'
  import { streamUrl } from './api.svelte'
  import { NAVIDROME_SOURCE_ID } from './catalog'
  import { player } from './player.svelte'
  import { check } from './tidy.svelte'
  import Button from './ui/button.svelte'

  let {
    review,
    readyOnly = false,
    reviewScope = '',
    editor,
    onclose,
    onlookup,
    ondig,
  }: {
    readyOnly?: boolean
    reviewScope?: string
    review: TitleReview
    editor: SongEditorState
    onclose: () => void
    ondig?: () => void
    onlookup: () => void
  } = $props()
  const PAGE_SIZE = 30
  let token = ''
  let dialog: HTMLDialogElement
  let alive = false
  let page = $state.raw<TitlePage>()
  let albums = $state.raw<TidyAlbum[]>([])
  let total = $state(0)
  let group = $state('all')
  let albumId = $state('')
  let offset = $state(0)
  const selected = new SvelteSet<string>()
  const dismissed = new SvelteSet<string>()
  let scanning = $state(true)
  let busy = $state(false)
  let error = $state('')
  let applied = $state('')
  let outcome = $state('')
  let lookup = $state(false)

  const SAMPLE_SECONDS = 20
  const FULL_VOLUME = 100
  let audio: HTMLAudioElement | undefined
  let audition = $state('')
  let sampleError = $state('')
  let generation = 0
  let atOpen = $state(0)
  function stop() {
    generation++
    audition = ''
    if (audio) {
      audio.onended = audio.onerror = audio.ontimeupdate = null
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
      audio = undefined
    }
  }
  $effect(() => {
    if (player.playing || player.pending || !visible.some((row) => row.assetId === audition)) stop()
  })
  async function listen(assetId: string) {
    const same = audition === assetId
    stop()
    sampleError = ''
    if (same || player.playing || player.pending) return
    const mine = generation
    audition = assetId
    try {
      const links = (await window.musicCatalog!.playbackLinks({ assetIds: [assetId] })).links[assetId]
      if (mine !== generation || !alive) return
      const id =
        window.desktop?.rustEngine && links?.length
          ? assetId
          : links?.find((link) => link.sourceId === NAVIDROME_SOURCE_ID)?.externalId
      if (!id) throw Error()
      const sample = new Audio(streamUrl(id))
      audio = sample
      sample.volume = player.volume / FULL_VOLUME
      sample.onended = () => {
        if (generation === mine) stop()
      }
      sample.ontimeupdate = () => {
        if (mine === generation && sample.currentTime >= SAMPLE_SECONDS) stop()
      }
      sample.onerror = () => {
        if (mine === generation) {
          stop()
          sampleError = 'Preview unavailable. Check the music folder.'
        }
      }
      await sample.play()
    } catch {
      if (mine === generation) {
        stop()
        sampleError = 'Preview unavailable. Check the music folder.'
      }
    }
  }
  const changes = $derived(albums.flatMap((album) => album.items.map((item) => ({ ...item, album }))))
  const active = $derived(changes.filter((item) => !dismissed.has(item.id)))
  const recommended = $derived(active.filter((item) => item.tier === 'supported'))
  const reviewTitles = $derived(active.filter((item) => item.tier === 'review' && item.field === 'title').length)
  const reviewArtists = $derived(active.length - recommended.length - reviewTitles)
  const affected = $derived(new Set(active.map((item) => item.assetId)).size)
  const filtered = $derived(
    changes.filter(
      (item) =>
        (!albumId || item.album.albumId === albumId) &&
        (group === 'dismissed'
          ? dismissed.has(item.id)
          : !dismissed.has(item.id) &&
            (group === 'all' ||
              (group === 'recommended' ? item.tier === 'supported' : item.tier === 'review' && item.field === group))),
    ),
  )
  const start = $derived(Math.min(offset, Math.max(0, Math.floor((filtered.length - 1) / PAGE_SIZE) * PAGE_SIZE)))
  const visible = $derived(filtered.slice(start, start + PAGE_SIZE))
  const ids = $derived(filtered.filter((item) => selected.has(item.id)).map((item) => item.id))
  const selectedSongs = $derived(
    new Set(filtered.filter((item) => selected.has(item.id)).map((item) => item.assetId)).size,
  )
  const defaultSelection = $derived(
    !albumId &&
      (group === 'all' || group === 'recommended') &&
      ids.length === recommended.length &&
      recommended.every((item) => selected.has(item.id)),
  )
  function select(id: string, checked: boolean) {
    if (checked) selected.add(id)
    else selected.delete(id)
  }
  function toggleGroup() {
    const all = ids.length === filtered.length
    for (const item of filtered) select(item.id, !all)
  }
  function reset() {
    selected.clear()
    for (const item of recommended) selected.add(item.id)
    group = 'all'
    albumId = ''
    offset = 0
  }
  async function focusStep(selector: string) {
    await tick()
    if (alive) dialog.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true })
  }

  function showLookup(show: boolean) {
    lookup = show
    void focusStep(show ? '.actions button' : '.services button')
  }

  async function scan(cached = false) {
    stop()
    atOpen = check.status?.health?.at ?? 0
    scanning = true
    outcome = ''
    error = ''
    applied = ''
    page = undefined
    albums = []
    dismissed.clear()
    token = crypto.randomUUID()
    const collected: TidyAlbum[] = []
    try {
      do {
        const result: TitlePage = await review({ action: page ? 'continue' : 'scan', token, readyOnly: cached })
        if (!alive) return
        page = result
        total = result.songs ?? total
        collected.push(...result.albums)
      } while (page.more)
      if (reviewScope === 'review' || reviewScope === 'recommended') {
        const uncertain = new Set(
          collected.flatMap((a) => a.items.filter((i) => !i.dismissed && i.tier === 'review').map((i) => i.assetId)),
        )
        albums = collected
          .map((a) => ({ ...a, items: a.items.filter((i) => uncertain.has(i.assetId) === (reviewScope === 'review')) }))
          .filter((a) => a.items.length)
      } else albums = collected
      for (const album of albums) for (const item of album.items) if (item.dismissed) dismissed.add(item.id)
      reset()
    } catch {
      error = 'Could not finish checking your library. Try again.'
    } finally {
      scanning = false
    }
  }
  async function dismiss(id: string) {
    if (busy) return
    const restore = dismissed.has(id)
    busy = true
    try {
      await review({ action: restore ? 'restore' : 'dismiss', token, id })
      if (!alive) return
      if (restore) dismissed.delete(id)
      else dismissed.add(id)
      selected.delete(id)
    } catch {
      error = 'Could not save your preference. Check the library again.'
    } finally {
      busy = false
      void focusStep('.filters select')
    }
  }
  async function apply() {
    if (busy || !ids.length) return
    stop()
    busy = true
    try {
      const { batch, filled } = await review({ action: 'commit', token, ids: [...ids] })
      if (!alive) return
      outcome = `Applied ${filled} ${filled === 1 ? 'change' : 'changes'} in Kept. Your files are unchanged.`
      if (filled) {
        applied = batch
        editor.reportTitles(outcome, batch)
      }
    } catch (reason) {
      error = reason instanceof Error ? reason.message : 'Could not apply changes.'
    } finally {
      busy = false
      void focusStep(error ? '.top button' : '.actions button')
    }
  }
  async function undo() {
    if (!applied || editor.notice?.batch !== applied || busy) return
    busy = true
    try {
      await editor.undo()
      if (!alive) return
      outcome = editor.notice?.text ?? 'Check the library for the result.'
      if (editor.notice && !editor.notice.failed && !editor.notice.batch) editor.dismissNotice()
      void focusStep('.actions button')
    } finally {
      busy = false
    }
  }
  onMount(() => {
    alive = true
    const opener = document.activeElement
    dialog.showModal()
    void scan(readyOnly)
    return () => {
      alive = false
      stop()
      dialog.close()
      if (opener instanceof HTMLElement && opener.isConnected && document.activeElement === document.body)
        opener.focus({ preventScroll: true })
      void review({ action: 'close', token }).catch(() => {})
    }
  })
</script>

<dialog
  bind:this={dialog}
  aria-labelledby="preview-title"
  oncancel={(event) => {
    event.preventDefault()
    if (!busy) onclose()
  }}
>
  <div class="top">
    <h2 id="preview-title">Tidy up library</h2>
    <Button size="sm" variant="ghost" disabled={busy} onclick={onclose}>Close</Button>
  </div>
  {#if lookup}
    <h3>Look up missing information</h3>
    <p>
      This can contact the services you allow and automatically fill missing fields across your library in Kept. Music
      files stay unchanged.
    </p>
    <div class="actions">
      <Button variant="outline" onclick={() => showLookup(false)}>Back</Button>
      <Button onclick={onlookup}>Start lookup</Button>
    </div>
  {:else}
    {#if error}
      <p role="alert">{error}</p>
      <Button onclick={() => scan()}>Check again</Button>
    {:else if scanning}
      <p role="status">Checking titles and artists offline… {page?.checked ?? 0} albums checked</p>
    {:else if outcome}
      <p role="status">{outcome}</p>
      <div class="actions">
        {#if applied && editor.notice?.batch === applied}
          {#if ondig && !editor.dirty && window.musicTidy?.updatedAlbums}<Button
              variant="outline"
              disabled={busy}
              onclick={ondig}
            >
              Dig into recent updates
            </Button>{/if}
          <Button variant="outline" disabled={busy} onclick={undo}>Undo</Button>
        {/if}
        <Button variant="outline" disabled={busy} onclick={() => scan()}>Review remaining</Button>
        <Button disabled={busy} onclick={onclose}>Done</Button>
      </div>
    {:else}
      <p>
        {readyOnly ? 'Offline suggestions' : `Checked ${total.toLocaleString()} songs offline`}. Changes stay in Kept.
        Music files stay untouched.
      </p>
      {#if page?.pending}
        <p role="status">{page.pending} {page.pending === 1 ? 'album needs' : 'albums need'} a fresh check.</p>
        <Button size="sm" variant="outline" onclick={() => scan()}>Check remaining albums</Button>
      {:else if readyOnly && (check.status?.health?.at ?? 0) > atOpen}
        <Button size="sm" variant="outline" onclick={() => scan()}>Refresh for new suggestions</Button>
      {/if}
      {#if player.playing}<p>Pause playback to listen to a sample.</p>{/if}
      {#if sampleError}<p role="alert">{sampleError}</p>{/if}
      <p class="health">
        {page?.missingTitles ?? 0} missing {page?.missingTitles === 1 ? 'title' : 'titles'} · {page?.missingArtists ??
          0} missing {page?.missingArtists === 1 ? 'artist' : 'artists'}
      </p>
      {#if page?.skipped}
        <p>Skipped {page.skipped} large {page.skipped === 1 ? 'album' : 'albums'} with more than 250 songs.</p>
      {/if}
      {#if changes.length}
        <div class="summary">
          <div><strong>{affected}</strong> Songs to update</div>
          <div><strong>{recommended.length}</strong> Recommended</div>
          <div><strong>{reviewTitles + reviewArtists}</strong> Need review</div>
        </div>
        <div class="filters">
          <select aria-label="Filter changes" disabled={busy} bind:value={group} onchange={() => (offset = 0)}>
            <option value="all">All changes ({active.length})</option>
            <option value="recommended">Recommended ({recommended.length})</option>
            <option value="title">Review titles ({reviewTitles})</option>
            <option value="artist">Review artists ({reviewArtists})</option>
            <option value="dismissed">Dismissed ({dismissed.size})</option>
          </select>
          <select aria-label="Album or folder" disabled={busy} bind:value={albumId} onchange={() => (offset = 0)}>
            <option value="">All albums</option>
            {#each albums as album (album.albumId)}
              <option value={album.albumId}>{album.name}{album.artist ? ' · ' + album.artist : ''}</option>
            {/each}
          </select>
        </div>
        <div class="top controls">
          {#if group === 'dismissed'}
            <span>Restore a suggestion to review it again.</span>
          {:else}
            <span role="status">
              {ids.length} of {filtered.length} selected · {selectedSongs}
              {selectedSongs === 1 ? 'song' : 'songs'}{selected.size > ids.length
                ? ` · ${selected.size - ids.length} hidden, excluded`
                : ''}
            </span>
            <Button size="sm" variant="ghost" disabled={busy || !filtered.length} onclick={toggleGroup}>
              {ids.length === filtered.length && ids.length ? 'Clear selection' : 'Select all'}
            </Button>
          {/if}
        </div>
        {#key [start, group, albumId].join('/')}
          <div class="titles">
            {#each visible as item (item.id)}
              <div class="change">
                <label>
                  {#if group !== 'dismissed'}
                    <input
                      type="checkbox"
                      checked={selected.has(item.id)}
                      disabled={busy}
                      onchange={(event) => select(item.id, event.currentTarget.checked)}
                    />
                  {/if}
                  <span>
                    <small><bdi>{item.album.name}</bdi> · <bdi>{item.filename}</bdi></small>
                    <span class="diff">
                      <b>{item.field === 'artist' ? 'Artist' : 'Title'}</b>
                      <span class="old"><bdi>{item.before || 'Missing'}</bdi></span> →
                      <strong><bdi>{item.value}</bdi></strong>
                    </span>
                    <small>{item.tier === 'supported' ? 'Recommended' : 'Review'} · {item.reason}</small>
                  </span>
                </label>
                <div class="row-actions">
                  {#if window.musicCatalog?.playbackLinks && group !== 'dismissed'}
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy || player.playing || player.pending}
                      aria-label={`Preview ${item.filename}`}
                      onclick={() => listen(item.assetId)}
                    >
                      {audition === item.assetId ? 'Stop' : 'Listen'}
                    </Button>
                  {/if}
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    aria-label={(group === 'dismissed' ? 'Restore ' : 'Dismiss ') + item.field + ' ' + item.value}
                    onclick={() => dismiss(item.id)}
                  >
                    {group === 'dismissed' ? 'Restore' : 'Dismiss'}
                  </Button>
                </div>
              </div>
            {:else}
              <p>No suggestions in this view.</p>
            {/each}
          </div>
        {/key}
        {#if filtered.length > PAGE_SIZE}
          <div class="top paging">
            <Button
              size="sm"
              variant="ghost"
              disabled={busy || start === 0}
              onclick={() => (offset = start - PAGE_SIZE)}
            >
              Previous
            </Button>
            <span>{start + 1}–{start + visible.length} of {filtered.length}</span>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy || start + visible.length >= filtered.length}
              onclick={() => (offset = start + PAGE_SIZE)}
            >
              Next
            </Button>
          </div>
        {/if}
        <div class="actions">
          {#if !defaultSelection}
            <Button variant="ghost" disabled={busy} onclick={reset}>Reset selection</Button>
          {/if}
          {#if group !== 'dismissed'}
            <Button disabled={busy || !ids.length || !!editor.busy} onclick={apply}>
              {busy ? 'Saving…' : defaultSelection ? 'Apply recommended' : 'Apply selected'} ({ids.length})
            </Button>
          {/if}
        </div>
      {:else if !page?.pending}
        <h3>No title or artist fixes to suggest</h3>
        <p>Kept couldn’t find any more supported changes offline.</p>
      {/if}
    {/if}
    {#if !scanning}
      <div class="services">
        <Button variant="ghost" size="sm" disabled={busy} onclick={() => showLookup(true)}>
          Use allowed services…
        </Button>
      </div>
    {/if}
  {/if}
</dialog>

<style>
  .row-actions {
    display: flex;
    flex-direction: column;
    align-items: stretch;
  }
  .row-actions :global(button) {
    min-height: 36px;
  }
  @media (pointer: coarse) {
    .row-actions :global(button) {
      min-height: 44px;
    }
  }
  dialog {
    width: min(48rem, 96vw);
    max-height: 94dvh;
    box-sizing: border-box;
    background: var(--ui-surface);
    color: var(--ui-text);
    border: 1px solid var(--ui-border);
    border-radius: 16px;
    padding: clamp(14px, 3vw, 24px);
    overscroll-behavior: contain;
    overflow-wrap: anywhere;
    font: inherit;
    font-size: 14px;
    line-height: 1.45;
    font-variant-numeric: tabular-nums;
  }
  dialog::backdrop {
    background: #000a;
  }
  .top,
  .actions,
  .change,
  label {
    display: flex;
    align-items: center;
    gap: 8px;
    justify-content: space-between;
  }
  .actions {
    justify-content: flex-end;
    flex-wrap: wrap;
    margin-top: 16px;
  }
  .services {
    margin-top: 8px;
  }
  h2,
  h3 {
    font-size: 18px;
    margin: 0;
  }
  p,
  small,
  .old,
  .controls,
  .paging {
    color: var(--ui-text-muted);
  }
  p {
    margin: 6px 0 16px;
  }
  .health {
    color: var(--ui-text);
    font-weight: 550;
    margin-top: -4px;
  }
  .summary,
  .filters {
    display: grid;
    gap: 12px;
  }
  .summary {
    grid-template-columns: repeat(3, minmax(0, 1fr));
    border-top: 1px solid var(--song-line);
    padding: 16px 0;
  }
  .summary strong {
    display: block;
    font-size: 22px;
    line-height: 1.25;
  }
  .filters {
    grid-template-columns: 1fr 1fr;
  }
  select {
    min-width: 0;
    width: 100%;
    height: 38px;
    color: inherit;
    background: var(--ui-muted);
    border: 1px solid var(--ui-border);
    border-radius: 8px;
    font: inherit;
    padding: 0 8px;
    text-overflow: ellipsis;
  }
  select:focus-visible {
    outline: 2px solid currentColor;
    outline-offset: 2px;
  }
  .controls,
  .paging {
    min-height: 44px;
  }
  .titles {
    overflow: auto;
    max-height: min(38dvh, 380px);
    overscroll-behavior: contain;
    border-bottom: 1px solid var(--song-line);
  }
  .change {
    border-top: 1px solid var(--song-line);
    padding: 0 4px;
  }
  .change:hover,
  .change:focus-within {
    background: var(--ui-muted);
  }
  label {
    flex: 1;
    min-width: 0;
    gap: 12px;
    justify-content: flex-start;
    padding: 12px 0;
    cursor: pointer;
  }
  label > span {
    display: grid;
    gap: 4px;
    min-width: 0;
  }
  small {
    font-size: 13px;
  }
  .diff b {
    margin-right: 6px;
    font-weight: 600;
  }
  .diff strong {
    font-weight: 650;
  }
  label input {
    flex-shrink: 0;
  }
  .titles label input[type='checkbox']:not(:checked) {
    border-color: var(--ui-text-muted);
  }
  @media (max-width: 600px), (pointer: coarse) {
    dialog :global(button[data-slot='button']),
    select {
      min-height: 44px;
      min-width: 44px;
      max-width: 100%;
      white-space: normal;
    }
    .filters,
    .summary {
      gap: 8px;
    }
    .summary {
      font-size: 12px;
    }
    .change {
      padding: 0;
    }
    label {
      gap: 8px;
    }
    .actions {
      gap: 4px;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    dialog :global(button) {
      transition: none;
    }
  }
</style>
