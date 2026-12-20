<script lang="ts">
  import { APP_ICONS, appIconPath } from '../../../shared/contracts'
  import SettingGroup from './setting-group.svelte'

  let { selected, choose }: { selected: string; choose: (id: string) => Promise<void> } = $props()
  let pending = $state<string>()
  let failed = $state(false)
  let request = 0

  async function select(id: string) {
    const current = ++request
    pending = id
    failed = false
    try {
      await choose(id)
    } catch {
      if (current === request) failed = true
    } finally {
      if (current === request) pending = undefined
    }
  }
</script>

<SettingGroup title="App icon">
  <p class="setting-help">
    Changes the running app’s icon for this profile. Some Linux desktops use the launcher icon.
  </p>
  <div class="icons">
    {#each Object.entries(APP_ICONS) as [id, label] (id)}
      <button type="button" aria-pressed={(pending ?? selected) === id} onclick={() => select(id)}>
        <img src={'/' + appIconPath(id)} alt="" width="48" height="48" />
        {label}
      </button>
    {/each}
  </div>
  {#if failed}<p class="setting-error" role="alert">Couldn’t change the app icon. Try again.</p>{/if}
</SettingGroup>

<style>
  .icons {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 6px;
    margin-top: 12px;
  }
  button {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    padding: 8px 2px;
    background: transparent;
    border: 1px solid transparent;
    border-radius: var(--ui-radius);
    color: var(--ui-text-muted);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
  }
  button:hover,
  button[aria-pressed='true'] {
    background: var(--ui-muted);
    color: var(--ui-text);
  }
  button[aria-pressed='true'] {
    border-color: var(--ui-accent);
  }
  button:focus-visible {
    outline: 2px solid var(--ui-accent);
    outline-offset: 1px;
  }
</style>
