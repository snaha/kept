<script lang="ts">
  import { tick, untrack } from 'svelte'
  import type { AlbumSuggestionItem, SuggestedTrack, TrackReviewField } from './catalog'
  import { randomId } from './random-id'
  import { keyboardScope } from './keyboard'
  // Every track of the album whose sources suggest another value, reviewed first and accepted as one
  // change: one receipt and one Undo in Activity. A value the user set by hand is never suggested over.
  // Desktop only: the album is one of the library's own catalog, named by its anchor.
  let { albumId, title }: { albumId: string; title: string } = $props()

  const LABELS: Record<TrackReviewField, string> = { title: 'Title', artist: 'Artist' }
  const CHECKING = 'Asking the sources…'
  const NONE = 'No suggestions for this album: nothing differs from what is shown, or the sources are not sure enough.'
  const WAITING = 'No suggestions yet. The sources are still being asked, and any they find appear here.'
  // Answers arrive one track at a time: the album is read again at most this often.
  const RELOAD_MS = 500
  const LOAD_ERROR = 'The suggestions could not be loaded.'
  const SAVE_ERROR = 'That could not be saved. Nothing was changed.'
  const PARTIAL = 'Some services could not be asked, so there may be more suggestions later.'

  let tracks = $state.raw<SuggestedTrack[]>([]),
    checking = $state(true),
    complete = $state(true),
    refreshing = $state(false)
  let open = $state(false),
    busy = $state(false),
    note = $state(''),
    failed = $state(false)
  let heading = $state<HTMLHeadingElement>(),
    trigger = $state<HTMLButtonElement>()
  // Every load takes a turn, and only the latest for the album on screen may change what is shown.
  let turn = 0
  // Each album the panel shows is one session of it, and closing the panel ends it. Each accept is one
  // operation: only the latest owns the focus watch.
  let session = 0,
    operation = 0

  const items = $derived<AlbumSuggestionItem[]>(
    tracks.flatMap((track) =>
      track.changes.map((change) => ({
        assetId: track.assetId,
        field: change.field,
        value: change.to,
        from: change.from,
      })),
    ),
  )
  const count = $derived(items.length)
  const reason = $derived(checking && !tracks.length ? CHECKING : !count ? (refreshing ? WAITING : NONE) : '')
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

  // quiet: a source answered. Under an open summary its answer waits until the summary closes.
  async function load(quiet = false) {
    const bridge = window.musicCatalog,
      mine = ++turn,
      asked = albumId
    if (!bridge) return
    try {
      const found = await bridge.albumSuggestions({ albumId: asked })
      if (mine !== turn || asked !== albumId) return
      if (quiet && open) {
        answered = true
        return
      }
      tracks = found.tracks
      complete = found.complete
      refreshing = found.refreshing === true
      if (failed && note === LOAD_ERROR) say('')
    } catch {
      if (mine === turn && !note) say(LOAD_ERROR, true)
    }
    if (mine === turn) checking = false
    // Nothing left to accept closes the summary. Focus that was in it moves to the heading; focus elsewhere stays there.
    if (mine === turn && open && !tracks.length) {
      const owned = within()
      open = false
      await tick()
      if (owned && lost()) heading?.focus({ preventScroll: true })
    }
  }
  // A background refresh hands over the same album again: what is on screen stays, only another album starts over.
  let shownFor: string | undefined
  $effect(() => {
    const asked = albumId
    untrack(() => {
      if (asked !== shownFor) {
        shownFor = asked
        session++
        tracks = []
        checking = true
        complete = true
        refreshing = false
        answered = false
        open = false
        busy = false
        note = ''
        failed = false
      }
      void load()
    })
    // A scan, a repair or an undo elsewhere: the list is replaced in place, and an open summary stays open.
    const unwatch = window.musicCatalog?.onChange(() => void load())
    const unwatchSuggestions = window.musicCatalog?.onSuggestionsChange?.(() => {
      answered = true
      reloadSoon()
    })
    return () => {
      unwatch?.()
      unwatchSuggestions?.()
      clearTimeout(reloading)
      reloading = undefined
    }
  })
  // A source answered for some track. An open summary is what the user is reading, so it waits until it closes.
  let answered = $state(false),
    reloading: ReturnType<typeof setTimeout> | undefined
  function reloadSoon() {
    if (open || reloading !== undefined) return
    reloading = setTimeout(() => {
      reloading = undefined
      if (!open) {
        answered = false
        void load(true)
      }
    }, RELOAD_MS)
  }
  $effect(() => {
    if (!open && answered) untrack(reloadSoon)
  })

  function say(text: string, error = false) {
    note = text
    failed = error
  }
  // Where focus goes while an accept is saved. The listener is the panel's: it goes with the accept, or with the panel.
  let focusWatch: ((event: FocusEvent) => void) | undefined
  function watchFocus(next: typeof focusWatch) {
    if (focusWatch) document.removeEventListener('focusin', focusWatch)
    focusWatch = next
    if (next) document.addEventListener('focusin', next)
  }
  $effect(() => () => {
    session++
    watchFocus(undefined)
  })
  // Whether focus is in this panel, and whether it was lost when a control it was on went away or was disabled.
  const within = () => !!panel && panel.contains(document.activeElement)
  const lost = () => !document.activeElement || document.activeElement === document.body || within()
  async function accept() {
    const bridge = window.musicCatalog,
      chosen = items
    if (!bridge || busy || !chosen.length) return
    busy = true
    const started = session,
      mine = ++operation
    // Focus is the panel's to move afterwards only if the user leaves it in the panel meanwhile.
    let owned = within()
    watchFocus((event) => {
      if (!panel?.contains(event.target as Node)) owned = false
    })
    try {
      // The review names its own change, so sending it again after a lost reply saves nothing twice.
      const request = { albumId, items: chosen, changeId: `change:${randomId()}` }
      // Only the session that asked sends it again: another album, or a closed panel, does not.
      const result = await bridge.applyAlbumSuggestions(request).catch((error) => {
        if (started !== session) throw error
        return bridge.applyAlbumSuggestions(request)
      })
      if (!result.applied) throw new Error(result.reason)
      if (started === session) {
        const left = result.skipped
          ? ` ${plural(result.skipped, 'change was', 'changes were')} left as it is: changed since you reviewed ${result.skipped === 1 ? 'it' : 'them'}.`
          : ''
        say(
          `${plural(result.changes, 'change', 'changes')} to ${plural(result.tracks, 'track', 'tracks')} saved as one change. One Undo in Settings, Activity brings back all of it. The files are untouched.${left}`,
        )
        open = false
      }
    } catch {
      if (started === session) say(SAVE_ERROR, true)
    }
    // Another album is on screen, or the panel closed: its answer is not shown there.
    if (started !== session) {
      if (mine === operation) watchFocus(undefined)
      return
    }
    busy = false
    // The toggle stays in place while it is saved. With nothing left to accept it is disabled: focus moves to the heading.
    await load()
    await tick()
    if (mine !== operation) return
    watchFocus(undefined)
    // Focus the user moved elsewhere while it was saved stays where they put it.
    if (owned && trigger?.disabled && lost()) heading?.focus({ preventScroll: true })
  }
  let panel = $state<HTMLElement>()
  function cancel() {
    open = false
    trigger?.focus({ preventScroll: true })
  }
  // Escape closes the summary. With it closed it is left to the album view.
  function keys(event: KeyboardEvent) {
    if (event.key === 'Escape' && open) {
      event.preventDefault()
      event.stopPropagation()
      cancel()
    }
  }
</script>

<!-- It listens itself, before the album view does, so an Escape that closes the summary never closes the album. -->
<section bind:this={panel} class="suggest" aria-label="Suggested details for {title}" use:keyboardScope={keys}>
  <h3 bind:this={heading} tabindex="-1">Suggested details</h3>
  <button
    bind:this={trigger}
    class="toggle"
    aria-expanded={open}
    aria-controls="album-suggestions-summary"
    aria-describedby="album-suggestions-note"
    disabled={!count}
    onclick={() => {
      open = !open
    }}
  >
    Accept all suggested{count ? ` (${count})` : ''}
  </button>
  {#if open && count}
    <div id="album-suggestions-summary" class="summary" role="group" aria-label="Review the suggested changes">
      <p class="total">
        {plural(count, 'field', 'fields')} on {plural(tracks.length, 'track', 'tracks')} will change. Values you set by hand
        and tracks with no suggestion stay as they are.
      </p>
      <ul>
        {#each tracks as track (track.assetId)}
          <li>
            <strong>{track.title ?? 'A track'}</strong>
            {#each track.changes as change (change.field)}
              <span class="change">
                <span class="field">{LABELS[change.field]}</span> <span class="from">{change.from ?? 'Not set'}</span>
                <span aria-hidden="true">→</span><span class="visually-hidden"> to </span>
                <span class="to">{change.to}</span> <span class="by">{change.by.join(', ')}</span>
              </span>
            {/each}
          </li>
        {/each}
      </ul>
      <div class="confirm">
        <button class="go" disabled={busy} onclick={() => void accept()}>
          {count > 1 ? `Accept ${count} changes` : 'Accept 1 change'}
        </button>
        <button onclick={cancel}>Cancel</button>
      </div>
    </div>
  {/if}
  <p id="album-suggestions-note" class="note" class:failed role="status">
    {note || reason || (complete ? '' : PARTIAL)}
  </p>
</section>

<style>
  .suggest {
    width: 100%;
    box-sizing: border-box;
    border-top: 1px solid var(--play-line);
    margin-top: 16px;
    padding: 16px 8px 4px;
    font: 12px/1.5 var(--ui-font);
  }
  h3 {
    font-size: 13px;
    margin: 0 0 12px;
    outline: none;
  }
  button {
    box-sizing: border-box;
    min-width: 64px;
    min-height: 34px;
    padding: 0 10px;
    font: inherit;
    color: inherit;
    background: transparent;
    border: 1px solid var(--play-line);
    border-radius: 3px;
    cursor: pointer;
  }
  button:hover:not(:disabled) {
    background: var(--play-line);
  }
  button:disabled {
    opacity: 0.4;
    cursor: default;
  }
  .toggle {
    width: 100%;
    font-weight: 600;
  }
  .toggle[aria-expanded='true'] {
    background: var(--play-line);
  }
  .summary {
    margin-top: 12px;
  }
  .total {
    margin: 0 0 8px;
    color: var(--play-muted);
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    max-height: 16em;
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-width: thin;
    border: 1px solid var(--play-line);
    border-radius: 3px;
  }
  li {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 6px 8px;
  }
  li + li {
    border-top: 1px solid var(--play-line);
  }
  strong {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .change {
    display: block;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .field {
    color: var(--play-muted);
  }
  .from {
    color: var(--play-muted);
    text-decoration: line-through;
  }
  .by {
    color: var(--play-muted);
  }
  .confirm {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 8px;
    margin-top: 8px;
  }
  .go {
    font-weight: 600;
  }
  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  p {
    margin: 0;
  }
  /* Reserved, so a message never moves the rows. */
  .note {
    min-height: 3em;
    margin-top: 8px;
    color: var(--play-muted);
  }
  .note.failed {
    color: var(--play-text);
  }
  @media (max-width: 700px) {
    button {
      min-height: 44px;
    }
  }
</style>
