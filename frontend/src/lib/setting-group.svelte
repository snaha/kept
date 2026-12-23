<script lang="ts">
  import './settings.css'
  import type { Snippet } from 'svelte'
  // Settings that belong together, under a heading. name: for the section, where its content needs one.
  let {
    title,
    headingId,
    name = '',
    action,
    children,
  }: { headingId?: string; title?: string; name?: string; action?: Snippet; children: Snippet } = $props()
  const id = $props.id()
</script>

<section class="setting-group {name}" aria-labelledby={title ? (headingId ?? id) : undefined}>
  {#if title}<div class="setting-head">
      {#if headingId}<h3 id={headingId} tabindex="-1">{title}</h3>{:else}<h3 {id}>{title}</h3>{/if}
      {@render action?.()}
    </div>{/if}
  {@render children()}
</section>
