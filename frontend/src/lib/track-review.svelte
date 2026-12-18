<script lang="ts">
  import { tick, untrack } from 'svelte'
  import {
    FILE_TAGS_BASIS,
    TRACK_REVIEW_FIELDS,
    USER_SOURCE_ID,
    compareField,
    type FieldAgreement,
    type FieldComparison,
    type FieldOption,
    type TrackFieldReview,
    type TrackReviewField,
  } from './catalog'
  import { randomId } from './random-id'
  import { keyboardScope } from './keyboard'
  // One track, field by field: what each source says it should be, how sure they are together and
  // where they disagree. The user picks a value or types one. Apply saves every pick as one change,
  // listed in Activity. Nothing is written to the file.
  let { assetId, title, onclose }: { assetId: string; title: string; onclose: () => void } = $props()

  type Row = TrackFieldReview & FieldComparison
  // What the user chose for a field: one of the options, or their own text.
  type Pick = { own: boolean; value: string }
  const LABELS: Record<TrackReviewField, string> = { title: 'Title', artist: 'Artist' }
  const AGREEMENT: Record<FieldAgreement, string> = {
    agree: 'The sources agree',
    single: 'One source',
    disagree: 'The sources disagree',
    none: 'No source has this',
  }
  const PERCENT = 100
  const LOAD_ERROR = 'These details could not be loaded.'
  const SAVE_ERROR = 'That could not be saved. Nothing was changed.'
  const PARTIAL = 'Some services could not be asked. These are the sources Kept already has.'
  const REFUSED = {
    'has-dependents': 'A later change builds on this one. Undo that first, in Settings, Activity.',
    'changed-since': 'This was changed again since, so it was left as it is.',
    'nothing-to-undo': 'There is nothing left to undo.',
  } as const
  const empty = (): Row[] =>
    TRACK_REVIEW_FIELDS.map((field) => ({
      field,
      undoable: false,
      candidates: [],
      options: [],
      agreement: 'none',
      confident: false,
    }))

  let rows = $state<Row[]>(empty())
  // Picks and typed text are the user's until applied or dropped. A background update never replaces them.
  let picks = $state<Partial<Record<TrackReviewField, Pick>>>({})
  let note = $state(''),
    failed = $state(false),
    busy = $state(false),
    refreshing = $state(false)
  let heading = $state<HTMLHeadingElement>(),
    panel = $state<HTMLElement>()
  // Every load takes a turn, and only the latest for the track on screen may change what is shown.
  let turn = 0
  // Each track the panel shows is one session of it: a change made in an earlier one, even of the same
  // track, does not touch what is on screen. Closing the panel ends its session.
  let session = 0
  // Where the panel was when it was brought into view. The rows arrive later and make it taller: its end is
  // brought into view again, once, unless the user has scrolled since.
  let settledTop: number | undefined,
    fitted = false

  async function load() {
    const bridge = window.musicCatalog,
      mine = ++turn,
      asked = assetId
    if (!bridge) return
    try {
      const review = await bridge.trackReview({ assetId: asked })
      if (mine !== turn || asked !== assetId) return
      rows = TRACK_REVIEW_FIELDS.map((field) => {
        const item = review.fields.find((candidate) => candidate.field === field) ?? {
          field,
          undoable: false,
          candidates: [],
        }
        return { ...item, ...compareField(item.candidates, item.value) }
      })
      // A chosen option its source no longer gives stays chosen, as the user's own text where they can see it.
      for (const row of rows) {
        const pick = picks[row.field]
        if (pick && !pick.own && !row.options.some((option) => option.value === pick.value))
          picks[row.field] = { own: true, value: pick.value }
      }
      refreshing = review.refreshing === true
      if (!fitted) {
        fitted = true
        await tick()
        if (mine === turn && panel && settledTop !== undefined && panel.getBoundingClientRect().top === settledTop)
          panel.scrollIntoView({ block: 'nearest' })
      }
      if (!review.complete && !note) say(PARTIAL)
      else if (failed && note === LOAD_ERROR) say('')
    } catch {
      if (mine === turn && !note) say(LOAD_ERROR, true)
    }
  }
  $effect(() => {
    assetId
    untrack(() => {
      rows = empty()
      picks = {}
      note = ''
      failed = false
      busy = false
      fitted = false
      settledTop = undefined
      void load()
    })
    // Opened by the user from a track row: the panel is brought into view and its heading takes focus.
    void tick().then(() => {
      heading?.focus({ preventScroll: true })
      panel?.scrollIntoView({ block: 'nearest' })
      settledTop = panel?.getBoundingClientRect().top
    })
    // A scan, a repair or an undo elsewhere: the rows are replaced in place.
    const unwatch = window.musicCatalog?.onChange(() => void load())
    // A service answered for this track: the options are replaced in place, picks and typed text stay.
    const unwatchSuggestions = window.musicCatalog?.onSuggestionsChange?.((changed) => {
      if (changed === assetId) void load()
    })
    return () => {
      unwatch?.()
      unwatchSuggestions?.()
      session++
    }
  })

  function say(text: string, error = false) {
    note = text
    failed = error
  }
  const sure = (confidence: number) => `${Math.round(confidence * PERCENT)}% sure`
  // Who says it, how sure they are together, and whether it is what is shown or what Kept would pick.
  const who = (row: Row, option: FieldOption) =>
    [
      option.sources.map((source) => source.label).join(', '),
      sure(option.confidence),
      ...(option.current ? ['Shown now'] : row.suggested === option.value ? ['Suggested'] : []),
    ].join(' · ')
  // Solid is the user's, a plain ring what the files say, a dashed ring what a service or Kept says.
  const kind = (option: FieldOption) =>
    option.sources.some((source) => source.id === USER_SOURCE_ID)
      ? 'user'
      : option.sources.some((source) => source.basis === FILE_TAGS_BASIS)
        ? 'tags'
        : 'service'
  const chosen = (row: Row) => picks[row.field]?.value.trim() ?? ''
  const pending = (row: Row) => {
    const value = chosen(row)
    return value && value !== (row.value ?? '') ? value : undefined
  }
  const changes = $derived(rows.filter((row) => pending(row) !== undefined).length)
  const checked = (row: Row, option: FieldOption) => {
    const pick = picks[row.field]
    return pick ? !pick.own && pick.value === option.value : option.current
  }

  class Refused extends Error {}
  // One change at a time. The controls stay in place while it is saved, so focus never falls out of them.
  // A change belongs to the session it was made in: once another track is on screen, or the panel closed,
  // its answer is not shown.
  async function act(change: (bridge: NonNullable<Window['musicCatalog']>, mine: () => boolean) => Promise<string>) {
    const bridge = window.musicCatalog,
      started = session
    if (!bridge || busy) return false
    busy = true
    const mine = () => started === session
    let text = '',
      refusal: string | undefined
    try {
      text = await change(bridge, mine)
    } catch (error) {
      refusal = error instanceof Refused ? error.message : SAVE_ERROR
    }
    if (!mine()) return false
    busy = false
    if (refusal === undefined) say(text)
    else say(refusal, true)
    await load()
    return mine()
  }
  function apply() {
    const values = Object.fromEntries(
      rows.flatMap((row) => {
        const value = pending(row)
        return value === undefined ? [] : [[row.field, value]]
      }),
    ) as Partial<Record<TrackReviewField, string>>
    const fields = Object.keys(values) as TrackReviewField[]
    if (!fields.length) return
    // The drafts being saved: one typed since (even a space) is another, and stays.
    const drafts = Object.fromEntries(fields.map((field) => [field, picks[field]]))
    void act(async (bridge, mine) => {
      // The review names its own change, so sending it again after a lost reply saves nothing twice. Only
      // the session that asked sends it again: a later one may have saved something newer meanwhile.
      const request = { assetId, values, changeId: `change:${randomId()}` }
      const result = await bridge.applyTrackReview(request).catch((error) => {
        if (!mine()) throw error
        return bridge.applyTrackReview(request)
      })
      if (!result.applied) throw new Error(result.reason)
      if (!mine()) return ''
      // Shown at once. The library confirms it with the next load.
      for (const row of rows)
        if (values[row.field] !== undefined) {
          row.value = values[row.field]
          row.origin = 'user'
          row.undoable = true
        }
      // What was saved is no longer a draft. Anything typed while it was being saved stays.
      for (const field of fields) if (picks[field] === drafts[field]) delete picks[field]
      return `${fields.map((field) => LABELS[field]).join(' and ')} saved as one change. Undo brings back what was there. The file is untouched.`
    })
  }
  async function undo(row: Row, button: HTMLButtonElement) {
    const field = row.field,
      draft = picks[field]
    const done = await act(async (bridge, mine) => {
      const result = await bridge.undoField({ assetId, field })
      if (result.status === 'blocked') throw new Refused(REFUSED[result.reason])
      // The draft the Undo replaces goes; one typed while it ran stays.
      if (mine() && picks[field] === draft) delete picks[field]
      return `The earlier ${field} is back.`
    })
    if (!done) return
    // With nothing left to undo the button is disabled: focus moves to the heading of the panel.
    const started = session
    await tick()
    if (
      started === session &&
      button.disabled &&
      (document.activeElement === button || document.activeElement === document.body)
    )
      heading?.focus({ preventScroll: true })
  }
  function keys(event: KeyboardEvent, row: Row) {
    if (event.key === 'Enter') {
      event.preventDefault()
      apply()
    }
    // Escape drops what was typed. With nothing typed it is left to the album view. The field listens
    // itself, before the album view does, so the album never takes an Escape that was the field's.
    else if (event.key === 'Escape' && picks[row.field]?.own) {
      event.preventDefault()
      event.stopPropagation()
      delete picks[row.field]
    }
  }
</script>

<section bind:this={panel} class="review" aria-label="Details of the track {title}">
  <div class="top">
    <h3 bind:this={heading} tabindex="-1">Track details: {title}</h3>
    <button onclick={onclose}>Done</button>
  </div>
  {#each rows as row (row.field)}
    <fieldset data-field={row.field} data-agreement={row.agreement}>
      <legend><span>{LABELS[row.field]}</span><span class="agreement">{AGREEMENT[row.agreement]}</span></legend>
      {#each row.options as option (option.value)}
        <label class="option" data-kind={kind(option)} class:suggested={row.suggested === option.value}>
          <input
            type="radio"
            name="track-review-{row.field}"
            checked={checked(row, option)}
            onchange={() => {
              picks[row.field] = { own: false, value: option.value }
            }}
          />
          <span class="value">{option.value}</span>
          <span class="who">{who(row, option)}</span>
        </label>
      {/each}
      <div class="own">
        <input
          type="radio"
          name="track-review-{row.field}"
          aria-label="Your own {row.field}"
          checked={picks[row.field]?.own ?? false}
          onchange={() => {
            picks[row.field] = { own: true, value: picks[row.field]?.value ?? row.value ?? '' }
          }}
        />
        <input
          type="text"
          aria-label="Type your own {row.field}"
          placeholder="Type your own"
          autocomplete="off"
          spellcheck="false"
          aria-describedby="track-review-note"
          value={picks[row.field]?.own ? picks[row.field]?.value : ''}
          oninput={(event) => {
            picks[row.field] = { own: true, value: event.currentTarget.value }
          }}
          use:keyboardScope={(event) => keys(event, row)}
        />
        <button
          aria-label="Undo the change to the {row.field}"
          disabled={!row.undoable}
          onclick={(event) => undo(row, event.currentTarget)}
        >
          Undo
        </button>
      </div>
    </fieldset>
  {/each}
  <button class="apply" disabled={!changes} onclick={apply}>
    {changes > 1 ? `Apply ${changes} changes` : 'Apply'}
  </button>
  <p id="track-review-note" class="note" class:failed role="status">{note || (refreshing ? 'Refreshing…' : '')}</p>
  <p>Sources that read the same file tags count once. Every change is listed in Settings, Activity.</p>
</section>

<style>
  /* Scrolled into view, the end of the panel clears the edge of the view, which stops at the player bar. */
  .review {
    scroll-margin-block-end: 2.5em;
    width: 100%;
    box-sizing: border-box;
    border-top: 1px solid var(--play-line);
    padding: 16px 8px 4px;
    font: 14px/1.5 var(--ui-font);
  }
  .top {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0 0 4px;
  }
  h3 {
    flex: 1;
    min-width: 0;
    font-size: 15px;
    margin: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    outline: none;
  }
  fieldset {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 4px;
    margin: 12px 0;
    padding: 0;
    border: 0;
    min-width: 0;
  }
  legend {
    display: flex;
    align-items: baseline;
    flex-wrap: wrap;
    justify-content: space-between;
    width: 100%;
    gap: 4px;
    padding: 0 0 4px;
    font-weight: 600;
  }
  .agreement {
    font-size: 13px;
    font-weight: 400;
    color: var(--play-muted);
  }
  [data-agreement='disagree'] .agreement {
    color: var(--play-text);
  }
  .option {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    grid-template-areas: 'radio value' '. who';
    gap: 0 8px;
    align-items: center;
    padding: 6px 8px;
    border: 1px solid var(--play-line);
    border-radius: 3px;
    cursor: pointer;
  }
  .option:hover,
  .option:focus-within {
    background: var(--play-line);
  }
  .option.suggested {
    border-color: var(--play-muted);
  }
  .option input {
    grid-area: radio;
    margin: 0;
  }
  .option:has(input:checked) {
    background: var(--play-line);
  }
  input::placeholder {
    color: var(--play-muted);
    opacity: 1;
  }
  .value {
    grid-area: value;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .who {
    grid-area: who;
    color: var(--play-muted);
    font-size: 13px;
    overflow-wrap: anywhere;
    min-width: 0;
  }
  .own {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    gap: 8px;
    align-items: center;
    padding-left: 9px;
  }
  .own input[type='radio'] {
    margin: 0;
  }
  input[type='text'] {
    box-sizing: border-box;
    min-height: 40px;
    font: inherit;
    padding: 8px;
    min-width: 0;
    color: inherit;
    background: var(--play-surface);
    border: 1px solid var(--play-line);
    border-radius: 3px;
  }
  button {
    box-sizing: border-box;
    min-width: 64px;
    min-height: 40px;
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
  .apply {
    width: 100%;
    font-weight: 600;
  }
  p {
    color: var(--play-muted);
    margin: 12px 0 0;
  }
  /* Reserved, so a message never moves the rows. */
  .note {
    min-height: 3em;
    margin-top: 4px;
  }
  .note.failed {
    color: var(--play-text);
  }
  @media (max-width: 700px) {
    input[type='text'],
    button {
      min-height: 44px;
    }
    .option {
      min-height: 44px;
    }
  }
</style>
