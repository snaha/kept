<script lang="ts">
  import { Slider as SliderPrimitive } from 'bits-ui'
  import type { WithoutChildrenOrChild } from './utils'

  let {
    ref = $bindable(null),
    value = $bindable(),
    orientation = 'horizontal',
    class: className,
    ...restProps
  }: WithoutChildrenOrChild<SliderPrimitive.RootProps> = $props()
</script>

<!--
Discriminated Unions + Destructing (required for bindable) do not
get along, so we shut typescript up by casting `value` to `never`.
-->
<SliderPrimitive.Root
  bind:ref
  bind:value={value as never}
  data-slot="slider"
  {orientation}
  class={['cn-slider', className]}
  {...restProps}
>
  {#snippet children({ thumbItems })}
    <span data-slot="slider-track" data-orientation={orientation} class="cn-slider-track">
      <SliderPrimitive.Range data-slot="slider-range" class="cn-slider-range" />
    </span>
    {#each thumbItems as thumb (thumb.index)}
      <SliderPrimitive.Thumb data-slot="slider-thumb" index={thumb.index} class="cn-slider-thumb" />
    {/each}
  {/snippet}
</SliderPrimitive.Root>
