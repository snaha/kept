<script lang="ts">
  import { Combobox } from 'bits-ui'
  let {
    value = $bindable(''),
    options,
    label,
    summary,
    covered = false,
    onchange,
    portalTarget,
  }: {
    covered?: boolean
    value?: string
    options: { value: string; label: string; disabled?: boolean; group?: string; checked?: boolean }[]
    summary?: string
    label: string
    onchange?: () => void
    portalTarget?: Element
  } = $props()
  let field = $state<HTMLDivElement>()
  let open = $state(false),
    query = $state('')
  const items = $derived(options.map((item) => ({ ...item, value: item.value || '__all__' })))
  const selected = $derived(value || '__all__')
  const selectedLabel = $derived(summary ?? options.find((item) => item.value === value)?.label ?? label)
  const matches = $derived(items.filter((item) => item.label.toLocaleLowerCase().includes(query.toLocaleLowerCase())))
  const PAGE_SIZE = 60
  let limit = $state(PAGE_SIZE)
  let inputValue = $state('')
  $effect.pre(() => {
    if (covered && open) {
      open = false
      query = ''
      limit = PAGE_SIZE
    }
  })
  $effect(() => {
    inputValue = open ? query : selectedLabel
  })
</script>

<Combobox.Root
  disabled={covered}
  type="single"
  allowDeselect={false}
  {items}
  bind:open
  {inputValue}
  onOpenChange={() => {
    query = ''
    limit = PAGE_SIZE
  }}
  bind:value={
    () => selected,
    (next) => {
      value = next === '__all__' ? '' : next
      onchange?.()
    }
  }
>
  <div class="library-select-field" bind:this={field}>
    <Combobox.Input
      aria-label={label}
      placeholder={selectedLabel}
      title={summary}
      onclick={() => {
        open = true
      }}
      oninput={(event) => {
        const text = event.currentTarget.value
        open = true
        query = text
        limit = PAGE_SIZE
      }}
    />
    <Combobox.Trigger tabindex={-1} aria-label="Open {label}">
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
        <path
          d="m4 6 4 4 4-4"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
    </Combobox.Trigger>
  </div>
  <Combobox.Portal to={portalTarget}>
    <Combobox.Content customAnchor={field} class="library-select-menu" sideOffset={6} align="start">
      <Combobox.Viewport>
        {#each matches.slice(0, limit) as item, index (item.value)}
          {#if item.group && item.group !== matches[index - 1]?.group}
            <div class="group-title" aria-hidden="true">{item.group}</div>
          {/if}
          <Combobox.Item
            aria-label={item.group && `${item.label}, ${item.group}${item.checked ? ', selected' : ''}`}
            disabled={item.disabled}
            value={item.value}
            label={item.label}
            class="library-select-item"
          >
            <span>{item.label}</span><span aria-hidden="true">
              {item.checked || selected === item.value ? '✓' : ''}
            </span>
          </Combobox.Item>
        {/each}
        {#if !matches.length}<p class="library-select-note">No matches</p>{/if}
        {#if matches.length > limit}<button
            class="library-select-more"
            onpointerdown={(event) => event.preventDefault()}
            onclick={() => (limit += PAGE_SIZE)}
          >
            Show more · {matches.length - limit} remaining
          </button>{/if}
      </Combobox.Viewport>
    </Combobox.Content>
  </Combobox.Portal>
</Combobox.Root>

<style>
  .group-title {
    font-size: 12px;
    color: var(--ui-text-muted);
    font-weight: 600;
    padding: 6px 10px 3px;
  }
  .group-title:not(:first-child) {
    border-top: 1px solid var(--ui-border);
    margin-top: 4px;
    padding-top: 10px;
  }
</style>
