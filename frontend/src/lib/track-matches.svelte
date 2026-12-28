<script lang="ts">
  import { clock, coverage, MATCH_COLOR, PERCENT, type MatchRange } from './moments'
  let {
    ranges,
    duration,
    title,
    disabled,
    onjump,
  }: {
    ranges: MatchRange[]
    duration: number
    title: string
    disabled: boolean
    onjump: (offset: number) => void
  } = $props()
  const match = $derived(coverage(ranges, duration))
  const strong = $derived(match.seconds > duration / 2)
</script>

<div
  class="track-matches"
  class:strong
  style:--mint={MATCH_COLOR}
  role="group"
  aria-label="{title}, {match.percent}% of the song matches"
>
  <span title="{clock(match.seconds)} of {clock(duration)} matches">{match.percent}%</span>
  <div class="rail">
    {#each ranges as [from, to] (from)}
      {@const interval = clock(from) + ' – ' + clock(to)}
      <button
        {disabled}
        aria-label="Jump to {interval} in {title}"
        title="Jump to {interval}"
        style:left={(from / duration) * PERCENT + '%'}
        style:width={((to - from) / duration) * PERCENT + '%'}
        onclick={() => onjump(from)}
      ></button>
    {/each}
  </div>
</div>

<style>
  .track-matches {
    display: flex;
    align-items: center;
    width: clamp(150px, 27cqw, 260px);
    gap: 10px;
    color: var(--play-muted);
    font: 500 13px/1.25 var(--ui-font);
    font-variant-numeric: tabular-nums;
    margin-inline: 6px;
  }
  .strong {
    color: var(--play-text);
    font-weight: 650;
  }
  span {
    width: 5ch;
    text-align: right;
  }
  .rail {
    position: relative;
    flex: 1;
    height: 32px;
  }
  .rail::before,
  button::before {
    content: '';
    position: absolute;
    inset: calc(50% - 3px) 0;
    border-radius: 3px;
    background: color-mix(in srgb, var(--play-text) 17%, transparent);
  }
  button {
    position: absolute;
    top: 0;
    bottom: 0;
    border: none;
    background: transparent;
    padding: 0;
    cursor: pointer;
  }
  button::before {
    background: var(--mint);
    box-shadow: 0 0 0 1px #0002;
    opacity: 0.68;
  }
  .strong button::before {
    opacity: 1;
  }
  button:is(:hover, :focus-visible)::before {
    inset-block: calc(50% - 5px);
    box-shadow: 0 0 0 1px var(--play-text);
    opacity: 1;
  }
  button:disabled {
    cursor: default;
  }
  @container (max-width:580px) {
    .track-matches {
      order: 1;
      flex-basis: 100%;
      margin-inline: 0 6px;
    }
    span {
      width: calc(24px + 1ch);
    }
    .rail {
      height: 36px;
    }
  }
</style>
