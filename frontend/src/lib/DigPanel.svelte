<script lang="ts">
  import { onDestroy, type Snippet } from 'svelte'
  import { dig, digActive, resetDig, resetMood, choosePreset, presets } from './discovery.svelte'
  import { HALF_MIX, FULL_MIX } from './mixed-grid.svelte'
  import { Select } from 'bits-ui'
  import Chevron from './ui/disclosure-chevron.svelte'
  import Slider from './ui/slider.svelte'
  import Icon from './ui/icon.svelte'
  import TraitMarker from './trait-marker.svelte'
  let {
    mobile,
    embedded = false,
    covered = false,
    sheetOpen = $bindable(true),
    fineTune = $bindable(false),
    mix = $bindable(HALF_MIX),
    tagged,
    estimated = 0,
    children,
  }: {
    children?: Snippet
    mobile: boolean
    embedded?: boolean
    covered?: boolean
    sheetOpen: boolean
    fineTune: boolean
    mix?: number
    tagged: number
    estimated?: number
  } = $props()
  // The marker follows the pointer without publishing a library-wide filter change.
  let dragging = $state(false)
  let draftMood = $state(50),
    draftEnergy = $state(50)
  const mood = $derived(dragging ? draftMood : dig.mood)
  const energy = $derived(dragging ? draftEnergy : dig.energy)
  let pointerId: number | undefined
  let dragBounds: DOMRect | undefined
  let frame: number | undefined
  let pendingPoint: { mood: number; energy: number } | undefined
  function flushPoint() {
    if (frame !== undefined) cancelAnimationFrame(frame)
    frame = undefined
    if (!pendingPoint) return
    draftMood = pendingPoint.mood
    draftEnergy = pendingPoint.energy
    pendingPoint = undefined
  }
  function point(event: PointerEvent) {
    const bounds = dragBounds
    if (!bounds?.width || !bounds.height) return
    pendingPoint = {
      mood: Math.round(Math.max(0, Math.min(100, ((event.clientX - bounds.left) / bounds.width) * 100))),
      energy: Math.round(Math.max(0, Math.min(100, 100 - ((event.clientY - bounds.top) / bounds.height) * 100))),
    }
    if (frame === undefined) frame = requestAnimationFrame(flushPoint)
  }
  function startDrag(event: PointerEvent & { currentTarget: HTMLButtonElement }) {
    if (pointerId !== undefined || event.button !== 0) return
    pointerId = event.pointerId
    dragBounds = event.currentTarget.getBoundingClientRect()
    draftMood = dig.mood
    draftEnergy = dig.energy
    dragging = true
    event.currentTarget.setPointerCapture(event.pointerId)
    point(event)
  }
  function finishDrag() {
    if (pointerId === undefined) return
    flushPoint()
    pointerId = undefined
    dragBounds = undefined
    Object.assign(dig, { mood: draftMood, energy: draftEnergy, moodOn: true, preset: '' })
    dragging = false
  }
  function endDrag(event: PointerEvent) {
    if (event.pointerId !== pointerId) return
    if (event.type === 'pointerup') point(event)
    finishDrag()
  }
  onDestroy(() => {
    if (frame !== undefined) cancelAnimationFrame(frame)
  })
  function key(event: KeyboardEvent) {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home'].includes(event.key)) return
    event.preventDefault()
    event.stopPropagation()
    finishDrag()
    dig.moodOn = true
    dig.preset = ''
    if (event.key === 'Home') {
      dig.mood = 50
      dig.energy = 50
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
      dig.mood = Math.max(0, Math.min(100, dig.mood + (event.key === 'ArrowLeft' ? -5 : 5)))
    else dig.energy = Math.max(0, Math.min(100, dig.energy + (event.key === 'ArrowDown' ? -5 : 5)))
  }

  const SWIPE_THRESHOLD = 24
  let swipeStart: { id: number; y: number } | undefined
  let swiped = false
  let mixing = $state(false)
  let tagging = $state(false)
  const presetLabel = $derived(dig.preset || (digActive() ? 'Custom' : 'All moods'))
  const moods = [{ value: 'all', label: 'All moods' }, ...presets.map(([label]) => ({ label, value: label }))]
  let presetOpen = $state(false)
  const presetHidden = $derived(covered || ((mobile || embedded) && !sheetOpen))
  $effect(() => {
    if (presetHidden) presetOpen = false
  })
  function changePreset(label: string) {
    finishDrag()
    const preset = presets.find(([name]) => name === label)
    if (preset) choosePreset(preset)
    else resetMood()
  }
</script>

<section id="dig-controls" class="dig-panel" class:mobile class:embedded aria-label="Dig into your music">
  {#if mobile && !embedded}
    <button
      class="handle"
      aria-expanded={sheetOpen}
      aria-controls="mood-controls"
      onpointerdown={(e) => {
        if (swipeStart || e.button !== 0) return
        swipeStart = { id: e.pointerId, y: e.clientY }
        swiped = false
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onpointerup={(e) => {
        if (swipeStart?.id !== e.pointerId) return
        if (Math.abs(e.clientY - swipeStart.y) > SWIPE_THRESHOLD) {
          sheetOpen = e.clientY < swipeStart.y
          swiped = true
        }
        swipeStart = undefined
      }}
      onlostpointercapture={(event) => {
        if (swipeStart?.id === event.pointerId) swipeStart = undefined
      }}
      onclick={(e) => {
        if (!swiped || !e.detail) sheetOpen = !sheetOpen
        swiped = false
      }}
    >
      <strong>By mood & energy</strong><span>{sheetOpen ? 'Close' : presetLabel}</span><Icon name="back" />
    </button>
  {:else if !embedded}
    <h2>By mood & energy</h2>
  {/if}
  <div id="mood-controls" hidden={!embedded && mobile && !sheetOpen}>
    <select class="explore" aria-label="Explore albums" bind:value={dig.scope}>
      <option value="">All albums</option>
      <option value="added">Added in the last 30 days</option>
      {#if window.musicTidy?.updatedAlbums}<option value="updated">Updated in the last 30 days</option>{/if}
      <option value="forgotten">Last played over 6 months ago</option>
      <option value="unplayed">Never played in Kept</option>
    </select>
    <div class="presets">
      <Select.Root
        type="single"
        items={moods}
        bind:open={presetOpen}
        disabled={presetHidden}
        allowDeselect={false}
        bind:value={() => dig.preset || (digActive() ? 'custom' : 'all'), changePreset}
      >
        <Select.Trigger class="mood-trigger" aria-label="Mood preset">
          <span>{presetLabel}</span><Chevron />
        </Select.Trigger>
        <Select.Portal>
          <Select.Content class="library-select-menu mood-menu" align="start" sideOffset={6} collisionPadding={10}>
            <Select.Viewport>
              {#each moods as item (item.value)}
                <Select.Item value={item.value} label={item.label} class="library-select-item">
                  <span>{item.label}</span>
                  {#if presetLabel === item.label}<span aria-hidden="true">✓</span>{/if}
                </Select.Item>
              {/each}
            </Select.Viewport>
          </Select.Content>
        </Select.Portal>
      </Select.Root>
      <button
        class="reset-preset"
        onclick={() => {
          finishDrag()
          mix = HALF_MIX
          resetDig()
        }}
        disabled={!dig.scope && !digActive() && mix === HALF_MIX}
      >
        Reset
      </button>
    </div>
    <div class="mood-control" hidden={mobile && (fineTune || tagging || mixing)}>
      <button
        class="mood-map"
        class:active={dig.moodOn || dragging}
        aria-label="Mood map: {mood}% happy, {energy}% intense. Use arrow keys to adjust, Home to center."
        onkeydown={key}
        onpointerdown={startDrag}
        onpointermove={(event) => {
          if (event.pointerId === pointerId) point(event)
        }}
        onpointerup={endDrag}
        onpointercancel={endDrag}
        onlostpointercapture={endDrag}
      >
        <span class="axis left">Sad</span><span class="axis right">Happy</span><span class="axis top">
          Intense
        </span><span class="axis bottom">Calm</span>
        <span class="cross horizontal"></span><span class="cross vertical"></span>
        <span class="point" style:left="{mood}%" style:top="{100 - energy}%"></span>
      </button>
    </div>
    {#if !mobile}<p class="hint">Drag the dot to explore mood and energy.</p>{/if}
    <div class="mix" hidden={mobile && !mixing}>
      <strong>Mix</strong>
      <div class="preference">
        <span>Albums</span><Slider
          type="single"
          min={0}
          max={FULL_MIX}
          step={1}
          bind:value={mix}
          aria-label="Album and song mix"
        /><span>Songs</span>
      </div>
      {#if mobile}<p class="hint">Songs follow the mood and energy of their albums.</p>{/if}
    </div>
    {#if !mobile}
      <button class="toggle" aria-expanded={fineTune} onclick={() => (fineTune = !fineTune)}>
        Fine-tune <span>{fineTune ? '−' : '+'}</span>
      </button>{/if}
    <div class="preferences" hidden={!fineTune || (mobile && (tagging || mixing))}>
      {#each [['familiarity', 'Familiar', 'Forgotten'], ['acoustic', 'Acoustic', 'Electric'], ['vocal', 'Vocal', 'Instrumental']] as [key, left, right] (key)}
        <div class="preference">
          <span>{left}</span><Slider
            type="single"
            min={0}
            max={100}
            step={1}
            value={key === 'familiarity' ? dig.familiarity : 100 - dig[key as 'acoustic' | 'vocal']}
            onValueChange={(value) => {
              dig[key as 'familiarity' | 'acoustic' | 'vocal'] = key === 'familiarity' ? value : 100 - value
              dig.preset = ''
            }}
            aria-label="{left} to {right}"
          /><span>{right}</span>
        </div>
      {/each}
    </div>
    <div class="guide" hidden={mobile && (!tagging || mixing)}>
      {@render children?.()}
      {#if estimated}<p class="legend">
          <span><TraitMarker source="hand" /> {tagged} tagged by you</span>
          <span><TraitMarker source="estimated" /> {estimated} estimated</span>
        </p>{/if}
      <p>
        Mood and sound use your album tags ({tagged} tagged){estimated
          ? ' and Kept’s estimate of energy for the rest. Your tags always win'
          : ''}. Familiarity uses your listening history.
      </p>
    </div>
    {#if mobile}
      <div class="tabs" role="group" aria-label="Dig adjustments">
        <button
          aria-pressed={!fineTune && !tagging && !mixing}
          onclick={() => {
            mixing = false
            tagging = false
            fineTune = false
          }}
        >
          Mood map
        </button>
        <button
          aria-pressed={fineTune && !tagging && !mixing}
          onclick={() => {
            mixing = false
            tagging = false
            fineTune = true
          }}
        >
          Fine-tune
        </button>
        <button
          aria-pressed={mixing}
          onclick={() => {
            mixing = true
            tagging = false
          }}
        >
          Mix
        </button>
        <button
          aria-pressed={tagging}
          onclick={() => {
            mixing = false
            tagging = true
          }}
        >
          Tag albums
        </button>
      </div>
    {/if}
  </div>
</section>

<style>
  section {
    color: var(--ui-text);
    font: 14px/1.4 var(--ui-font);
    padding: 20px;
  }
  .mobile {
    padding: 0 16px 10px;
  }
  .embedded {
    padding: 0 18px 16px;
  }
  .embedded .presets {
    margin-top: 0;
  }
  h2,
  strong {
    font-size: 17px;
    font-weight: 600;
    letter-spacing: -0.3px;
    margin: 0;
  }
  button {
    font: inherit;
    color: inherit;
    cursor: pointer;
    background: transparent;
    border: none;
  }
  button:disabled {
    opacity: 0.5;
    cursor: default;
  }
  button:focus-visible,
  .presets :global(.mood-trigger:focus-visible) {
    outline: 2px solid var(--ui-text);
    outline-offset: 2px;
  }
  .handle,
  .presets,
  .toggle,
  .tabs {
    display: flex;
    align-items: center;
    width: 100%;
    gap: 8px;
  }
  .handle {
    position: sticky;
    top: 0;
    z-index: 1;
    background: var(--ui-surface);
    touch-action: none;
    padding: 14px 0 0;
    height: 58px;
  }
  .handle::before {
    content: '';
    position: absolute;
    top: 7px;
    left: calc(50% - 18px);
    width: 36px;
    height: 4px;
    background: var(--ui-text-muted);
    border-radius: 3px;
  }
  .handle strong {
    flex: none;
  }
  .handle span {
    margin-left: auto;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--ui-text-muted);
  }
  .handle :global(svg) {
    transform: rotate(90deg);
  }
  .handle[aria-expanded='true'] :global(svg) {
    transform: rotate(-90deg);
  }
  .explore {
    min-height: 42px;
    background: var(--ui-muted);
    border: 1px solid var(--ui-border);
    border-radius: var(--ui-radius);
    color: var(--ui-text);
    padding: 8px 10px;
    font: inherit;
    cursor: pointer;
    margin-bottom: 12px;
    width: 100%;
    flex: none;
  }
  .presets {
    margin: 12px 0;
  }
  .mobile .presets {
    margin-top: 4px;
  }
  .presets :global(.mood-trigger) {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: 1;
    min-width: 0;
    background: var(--ui-muted);
    color: var(--ui-text);
    font: inherit;
    cursor: pointer;
    padding: 0 11px 0 13px;
    border: 1px solid var(--ui-border);
    border-radius: var(--ui-radius);
    min-height: 42px;
  }
  .presets :global(.mood-trigger span) {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .presets :global(.mood-trigger:is(:hover, [aria-expanded='true'])) {
    border-color: var(--ui-text-muted);
  }
  :global(.library-select-menu.mood-menu) {
    width: max(226px, var(--bits-select-anchor-width));
    max-height: min(460px, var(--bits-select-content-available-height));
    transform-origin: var(--bits-select-content-transform-origin);
  }
  :global(.mood-menu .library-select-item[data-selected]) {
    font-weight: 600;
    color: var(--ui-text);
  }
  .mobile .presets :global(.mood-trigger) {
    min-height: 44px;
    font-size: 16px;
  }
  .mobile button:not(.mood-map) {
    min-height: 44px;
  }
  .mood-map {
    width: 100%;
    position: relative;
    display: block;
    aspect-ratio: 1.04;
    touch-action: none;
    cursor: crosshair;
    border: 1px solid var(--ui-border);
    border-radius: 9px;
    background:
      radial-gradient(#ffffff26 1px, transparent 1px) center/14px 14px,
      var(--ui-muted);
  }
  .axis {
    position: absolute;
    font-weight: 500;
    pointer-events: none;
  }
  .axis.left {
    left: 12px;
    top: calc(50% - 7px);
  }
  .axis.right {
    right: 12px;
    top: calc(50% - 7px);
  }
  .axis.top {
    top: 10px;
    left: 50%;
    transform: translateX(-50%);
  }
  .axis.bottom {
    bottom: 10px;
    left: 50%;
    transform: translateX(-50%);
  }
  .cross {
    position: absolute;
    background: #ffffff30;
    pointer-events: none;
  }
  .horizontal {
    left: 15%;
    right: 15%;
    height: 1px;
    top: 50%;
  }
  .vertical {
    top: 20%;
    bottom: 20%;
    width: 1px;
    left: 50%;
  }
  .point {
    position: absolute;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: #fff;
    transform: translate(-50%, -50%);
    box-shadow:
      0 0 0 5px #ffffff30,
      0 2px 7px #0008;
    pointer-events: none;
  }
  .mood-map:not(.active) .point {
    opacity: 0.6;
  }

  .hint,
  .guide {
    font-size: 13px;
    color: var(--ui-text-muted);
  }
  .toggle {
    border-top: 1px solid var(--ui-border);
    padding: 12px 0;
    justify-content: space-between;
    font-size: 16px;
    font-weight: 600;
  }
  .preferences:not([hidden]) {
    display: flex;
    flex-direction: column;
    justify-content: space-evenly;
    gap: 14px;
  }
  .preference {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }
  .preference > span:last-child {
    text-align: right;
  }
  .preference :global([data-slot='slider']) {
    grid-column: 1/-1;
    grid-row: 2;
    width: 100%;
  }
  .mobile .guide {
    margin: 0;
    box-sizing: border-box;
    overflow: auto;
  }
  .mix:not([hidden]) {
    display: flex;
    flex-direction: column;
    gap: 12px;
    justify-content: center;
    padding: 12px 0;
    border-top: 1px solid var(--ui-border);
    box-sizing: border-box;
  }
  .mobile .mix,
  .mobile .guide,
  .mobile .preferences,
  .mobile .mood-map {
    height: clamp(145px, 21dvh, 210px);
  }
  .tabs {
    margin-top: 12px;
    gap: 2px;
    padding: 3px;
    box-sizing: border-box;
    border-radius: 8px;
    background: var(--ui-muted);
  }
  .tabs button {
    padding: 0 3px;
    font-size: 13px;
    min-height: 44px;
    flex: 1;
    border-radius: 6px;
  }
  .tabs [aria-pressed='true'] {
    background: color-mix(in srgb, var(--ui-text) 20%, var(--ui-muted));
  }
  .guide {
    margin-top: 16px;
    border-top: 1px solid var(--ui-border);
    padding-top: 12px;
  }
  .guide :global(.library-select-field) {
    width: 100%;
    box-sizing: border-box;
  }
  .legend {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .legend span {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
</style>
