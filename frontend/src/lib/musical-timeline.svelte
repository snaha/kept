<script lang="ts">
  import {
    coverage,
    MATCH_COLOR as MATCH,
    PERCENT,
    clock,
    STEP,
    type MatchRange,
    type MomentBridge,
    type Timeline,
  } from './moments'
  let {
    bridge,
    id,
    at,
    onseek,
    onjump,
    ranges,
  }: {
    bridge: MomentBridge
    id: string
    at: number
    onseek: (time: number) => void
    onjump: (time: number) => void
    ranges?: MatchRange[]
  } = $props()
  const before = $derived(ranges?.findLast(([from]) => from < at - 1))
  const after = $derived(ranges?.find(([from]) => from > at))
  const LANES = ['#c291fa', '#52c7dd', '#f8a96f']
  const HEIGHT = 92
  const WAVE = 44
  const LANE = 16
  const MIN_OPACITY = 0.1
  const ZOOM = 120
  let data = $state.raw<Timeline>()
  const covered = $derived(coverage(ranges ?? [], data?.duration ?? 0))
  let canvas = $state<HTMLCanvasElement>()
  let width = $state(0)
  let failed = $state(false)
  let retry = $state(0)
  let draft = $state<number>()
  let anchor = $state<number>()
  const position = $derived(draft ?? at)
  function release() {
    draft = undefined
    anchor = undefined
  }
  const recording = $derived(id)
  const provider = $derived(bridge)
  let zoom = $state(false)
  $effect(() => {
    retry
    release()
    let active = true
    failed = false
    data = undefined
    zoom = false
    void provider
      .timeline(recording)
      .then((value) => {
        if (active) data = value
      })
      .catch(() => {
        if (active) failed = true
      })
    return () => {
      active = false
    }
  })
  const span = $derived(zoom ? ZOOM : data?.duration || 1)
  const start = $derived(
    zoom && data ? Math.max(0, Math.min(Math.floor((anchor ?? at) / ZOOM) * ZOOM, data.duration - ZOOM)) : 0,
  )
  const previous = $derived(data?.points.findLast((p) => p < at - 1) ?? 0)
  const next = $derived(data?.points.find((p) => p > at + 1))
  $effect(() => {
    if (!data || !canvas || !width) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const ratio = devicePixelRatio
    canvas.width = width * ratio
    canvas.height = HEIGHT * ratio
    ctx.scale(ratio, ratio)
    const scale = width / span
    ctx.fillStyle = '#95999e'
    for (let i = Math.floor(start); i < Math.min(data.wave.length, start + span); i++) {
      const h = (WAVE * data.wave[i]) / PERCENT
      ctx.fillRect((i - start) * scale, (WAVE - h) / 2, Math.max(scale, 1), h)
    }
    if (ranges?.length) {
      ctx.fillStyle = MATCH
      for (const [from, to] of ranges) {
        if (to <= start || from >= start + span) continue
        ctx.globalAlpha = MIN_OPACITY
        ctx.fillRect((from - start) * scale, 0, (to - from) * scale, WAVE)
        ctx.globalAlpha = 1
        for (let i = Math.max(from, Math.floor(start)); i < Math.min(to, data.wave.length, start + span); i++) {
          const h = (WAVE * data.wave[i]) / PERCENT
          ctx.fillRect((i - start) * scale, (WAVE - h) / 2, Math.max(scale, 1), h)
        }
      }
    }
    const traits = data.traits
    for (let i = Math.floor(start / STEP); i < Math.min(data.traits.length, (start + span) / STEP); i++) {
      LANES.forEach((color, index) => {
        ctx.fillStyle = color
        ctx.globalAlpha = Math.max(MIN_OPACITY, traits[i][index] / PERCENT || 0)
        ctx.fillRect((i * STEP - start) * scale, WAVE + index * LANE, Math.max(1, STEP * scale - 1), LANE - 1)
      })
    }
    ctx.globalAlpha = 1
    ctx.fillStyle = '#8888'
    for (const point of data.points) ctx.fillRect((point - start) * scale, 0, 1, HEIGHT)
  })
</script>

{#if failed}
  <button onclick={() => retry++}>Timeline unavailable · Retry</button>
{:else if data}
  <div class="key">
    {#each ['Vocals', 'Drums', 'Bass'] as name, i}<span style:--lane={LANES[i]}>{name}</span>{/each}
    <small>{data.apple ? 'Apple sections' : 'Estimated changes'}{data.bpm ? ' · ~' + data.bpm + ' BPM' : ''}</small>
  </div>
  {#if ranges}
    <div class="matches" style:--match={MATCH}>
      <div class="times">
        <span title="Estimated from the strongest quarter of ten-second windows in your library">
          <strong>{covered.percent}% of track</strong> · {clock(covered.seconds)} of {clock(data.duration)}
        </span>
        {#if ranges.length}
          <button aria-label="Previous match" disabled={!before} onclick={() => before && onjump(before[0])}>
            ‹ Match
          </button>
          <button aria-label="Next match" disabled={!after} onclick={() => after && onjump(after[0])}>Match ›</button>
        {/if}
      </div>
    </div>
  {/if}
  <div class="strip">
    {#if ranges?.length}
      <div class="rail" style:--match={MATCH} role="group" aria-label="Matching passages">
        {#each ranges as [from, to] (from)}
          {#if from < start + span && to > start}
            {@const label = 'Jump to match ' + clock(from) + ' – ' + clock(to)}
            <button
              aria-label={label}
              title={label}
              style:left={Math.max(0, ((from - start) / span) * PERCENT) + '%'}
              style:right={Math.max(0, ((start + span - to) / span) * PERCENT) + '%'}
              onclick={() => onjump(from)}
            ></button>
          {/if}
        {/each}
      </div>
    {/if}
    <canvas bind:this={canvas} bind:clientWidth={width}></canvas>
    <input
      aria-label="Seek through timeline"
      aria-valuetext={clock(position)}
      type="range"
      min={start}
      max={start + span}
      step="0.1"
      value={position}
      onpointerdown={() => {
        anchor = at
        draft = at
      }}
      oninput={(e) => {
        draft = e.currentTarget.valueAsNumber
      }}
      onpointercancel={release}
      onblur={release}
      onpointerup={() => {
        if (draft === anchor) release()
      }}
      onchange={(e) => {
        const time = e.currentTarget.valueAsNumber
        release()
        onseek(time)
      }}
    />
    <i style:left={Math.min(PERCENT, Math.max(0, ((position - start) / span) * PERCENT)) + '%'}></i>
  </div>
  <div class="times">
    <span>{clock(position)} / {clock(data.duration)}</span>
    <button onclick={() => onseek(previous)}>‹ Section</button>
    <button
      disabled={next === undefined}
      onclick={() => {
        if (next !== undefined) onseek(next)
      }}
    >
      Section ›
    </button>
    {#if data.duration > ZOOM}<button onclick={() => (zoom = !zoom)}>{zoom ? 'Full track' : 'Zoom in'}</button>{/if}
  </div>
{:else}<small role="status">Loading timeline…</small>{/if}

<style>
  .matches {
    margin-top: 12px;
  }
  .matches strong {
    color: var(--ui-text);
    font-weight: 600;
  }
  .matches strong::before {
    content: '';
    display: inline-block;
    width: 9px;
    height: 9px;
    border-radius: 2px;
    background: var(--match);
    margin-right: 6px;
  }
  .rail {
    position: relative;
    height: 26px;
    margin-top: -10px;
  }
  .rail::before,
  .rail button::before {
    content: '';
    position: absolute;
    inset: 9px 0;
    background: var(--ui-border);
    border-radius: 3px;
  }
  .rail button {
    position: absolute;
    top: 0;
    bottom: 0;
    padding: 0;
  }
  .rail button::before {
    background: var(--match);
  }
  .rail button:is(:hover, :focus-visible)::before {
    inset-block: 6px;
    box-shadow: 0 0 0 1px var(--ui-text);
  }
  .strip {
    position: relative;
    margin: 10px 0;
  }
  .strip:has(input:focus-visible) {
    outline: 2px solid currentColor;
  }
  canvas,
  input {
    width: 100%;
    height: 92px;
    display: block;
  }
  input {
    position: absolute;
    inset: auto 0 0;
    cursor: crosshair;
    margin: 0;
    opacity: 0;
  }
  i {
    position: absolute;
    width: 2px;
    top: 0;
    bottom: 0;
    background: var(--ui-text);
    pointer-events: none;
  }
  .key,
  .times {
    display: flex;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
  }
  .key span:before {
    content: '';
    display: inline-block;
    width: 8px;
    height: 8px;
    border-radius: 2px;
    background: var(--lane);
    margin-right: 5px;
  }
  small,
  .times span {
    color: var(--ui-text-muted);
    font-size: 12px;
  }
  small {
    margin-left: auto;
  }
  .times span {
    margin-right: auto;
  }
  button {
    background: none;
    border: none;
    color: inherit;
    cursor: pointer;
    font: inherit;
    padding: 5px 0;
  }
  button:hover {
    text-decoration: underline;
  }
  button:disabled {
    opacity: 0.4;
  }
</style>
