<script lang="ts" module>
  import type { WithElementRef } from './utils'
  import type { HTMLAnchorAttributes, HTMLButtonAttributes } from 'svelte/elements'

  export type ButtonVariant = 'default' | 'outline' | 'secondary' | 'ghost' | 'destructive' | 'link'
  export type ButtonSize = 'default' | 'xs' | 'sm' | 'lg' | 'icon' | 'icon-xs' | 'icon-sm' | 'icon-lg'

  export type ButtonProps = WithElementRef<HTMLButtonAttributes> &
    WithElementRef<HTMLAnchorAttributes> & {
      variant?: ButtonVariant
      size?: ButtonSize
    }
</script>

<script lang="ts">
  let {
    class: className,
    variant = 'default',
    size = 'default',
    ref = $bindable(null),
    href = undefined,
    type = 'button',
    disabled,
    children,
    ...restProps
  }: ButtonProps = $props()
  const classes = $derived(['cn-button', `cn-button-variant-${variant}`, `cn-button-size-${size}`, className])
</script>

{#if href}
  <a
    bind:this={ref}
    data-slot="button"
    class={classes}
    href={disabled ? undefined : href}
    aria-disabled={disabled}
    role={disabled ? 'link' : undefined}
    tabindex={disabled ? -1 : undefined}
    {...restProps}
  >
    {@render children?.()}
  </a>
{:else}
  <button bind:this={ref} data-slot="button" class={classes} {type} {disabled} {...restProps}>
    {@render children?.()}
  </button>
{/if}
