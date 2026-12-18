<script lang="ts">
  import './settings.css'
  import type { Snippet } from 'svelte'
  // Settings that belong together, under a heading. name: for the section, where its content needs one.
  let {
    title,
    name = '',
    action,
    children,
  }: { title?: string; name?: string; action?: Snippet; children: Snippet } = $props()
  const id = $props.id()
</script>

<section class="setting-group {name}" aria-labelledby={title ? id : undefined}>
  {#if title}<div class="setting-head">
      <h3 {id}>{title}</h3>
      {@render action?.()}
    </div>{/if}
  {@render children()}
</section>
