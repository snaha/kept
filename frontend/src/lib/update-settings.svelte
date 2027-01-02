<script lang="ts">
  import { untrack } from 'svelte'
  import { releaseUrl } from '../../../shared/updates'
  import { downloadLabel, installHint, summary, type Preference } from './update-policy'
  import type { createUpdates } from './updates.svelte'
  import NativeUpdate from './native-update.svelte'
  import CompanionUpdates from './companion-updates.svelte'
  import SettingGroup from './setting-group.svelte'
  import SettingRow from './setting-row.svelte'
  import Button from './ui/button.svelte'
  import LibrarySelect from './ui/library-select.svelte'

  let { client, portalTarget }: { client: ReturnType<typeof createUpdates>; portalTarget?: Element } = $props()
  const choices = [
    { value: 'recommended', label: 'Recommended' },
    { value: 'every', label: 'Every release' },
    { value: 'manual', label: 'Manual only' },
  ]
  const descriptions = {
    recommended: 'Check GitHub daily. Show a dot for new features and critical fixes. Group routine fixes for a week.',
    every: 'Check GitHub daily and show a dot for each new stable version.',
    manual: 'Only contact GitHub for updates when you choose Check for updates.',
  }
  const install = $derived(client.install)
  const release = $derived(client.available)
  const native = $derived(
    !!window.desktop?.nativeUpdate && install.automatic && !install.target.startsWith('portable-'),
  )
  const host = $derived(install.target === 'web')
  const highlights = $derived(summary(release?.highlights ?? []))
  const MIB = 1_048_576
  let openError = $state('')
  const date = (time: number) =>
    new Date(time).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
  $effect(() => {
    if (release && !client.skipped && (!client.later || client.notify)) untrack(() => client.remember('seen'))
  })
  function choose(action: 'seen' | 'skip' | 'later') {
    // All three actions remove their own button.
    document.getElementById('check-kept-updates')?.focus({ preventScroll: true })
    client.remember(action)
  }
  async function open(version: string, file?: string) {
    openError = ''
    try {
      if (window.desktop) {
        if (!window.desktop.openRelease) throw new Error()
        await window.desktop.openRelease(version, file)
      } else window.open(releaseUrl(version, install.target, file), '_blank', 'noopener,noreferrer')
    } catch {
      openError = 'Couldn’t open the release in your browser.'
    }
  }
</script>

<SettingGroup title="Updates">
  <SettingRow
    label="{host ? 'Kept web' : 'Kept'} {install.version}"
    state={client.checking
      ? 'Checking…'
      : client.error
        ? 'Check failed'
        : client.skipped
          ? 'Update skipped'
          : release
            ? 'Update available'
            : client.checked
              ? 'Up to date'
              : undefined}
    help={client.error ||
      (client.checked ? 'Last checked ' + date(client.checked) : 'Updates are always installed manually.')}
  >
    {#snippet control()}
      <Button
        size="sm"
        variant="outline"
        id="check-kept-updates"
        aria-disabled={client.checking}
        onclick={() => {
          if (!client.checking) void client.check()
        }}
      >
        Check for updates
      </Button>
    {/snippet}
    {#if release}
      {#if client.skipped}
        <div class="actions">
          <Button size="sm" variant="link" onclick={() => choose('seen')}>Show Kept {release.version}</Button>
        </div>
      {:else}
        <div class="release">
          <h4>Kept {release.version}</h4>
          {#if highlights.length}
            <p class="setting-help">What’s new since {install.version}</p>
            <ul>
              {#each highlights as item}
                <li><strong>{item.category}</strong> {item.text}</li>
              {/each}
            </ul>
          {/if}
          {#if release.file && native}
            {#key release.version}<NativeUpdate version={release.version} />{/key}
          {/if}
          <div class="actions">
            {#if release.file}
              <Button
                size="sm"
                variant={native ? 'outline' : 'default'}
                onclick={() => release && open(release.version, release.file)}
              >
                {native ? 'Download in browser' : downloadLabel(install.target)}
              </Button>
              {#if release.size}<span class="setting-help">{Math.ceil(release.size / MIB)} MB</span>{/if}
            {/if}
            <Button
              size="sm"
              variant={release.file ? 'link' : 'outline'}
              onclick={() => release && open(release.version)}
            >
              {release.file ? 'Full notes & downloads' : 'View release & downloads'} ↗
            </Button>
          </div>
          <p class="setting-help">
            {native && install.target === 'mac'
              ? 'For a browser download, ' + installHint(install.target).replace('Quit', 'quit')
              : installHint(install.target)}
          </p>
          {#if release.file?.includes('not-notarized')}
            <p class="setting-help">
              This Mac build isn’t notarized by Apple. See the release notes for installation steps.
            </p>
          {/if}
          {#if openError}<p role="alert">{openError}</p>{/if}
          {#if client.mode !== 'manual'}
            <div class="actions reminders">
              {#if client.later}
                <span role="status" class="setting-help">Reminder set for {date(client.later)}</span>
              {:else}
                <Button size="sm" variant="ghost" onclick={() => choose('later')}>Remind me in a week</Button>
              {/if}
              <Button size="sm" variant="ghost" onclick={() => choose('skip')}>Skip this version</Button>
            </div>
          {/if}
        </div>
      {/if}
    {:else if host}
      <p class="setting-help">{installHint(install.target)}</p>
    {/if}
  </SettingRow>
  {#if install.automatic}
    <SettingRow
      label="Update reminders"
      help={descriptions[client.mode]}
      details="Kept requests the latest public release from GitHub. No music, library details or account information are sent. This preference is saved on this device."
    >
      {#snippet control()}
        <div class="picker">
          <LibrarySelect
            {portalTarget}
            label="Update reminders"
            options={choices}
            bind:value={() => client.mode, (value) => client.setMode(value as Preference)}
          />
        </div>
      {/snippet}
    </SettingRow>
  {/if}
  {#if client.savedError}<p role="alert" class="setting-help">Couldn’t save update preferences on this device.</p>{/if}
</SettingGroup>
{#if window.desktop?.plugin || window.desktop?.piSound?.software}<CompanionUpdates />{/if}

<style>
  .release {
    margin-top: 16px;
    padding: 16px;
    background: var(--ui-surface);
    border: 1px solid var(--ui-border);
    border-radius: 12px;
  }
  h4 {
    margin: 0;
    font-size: 17px;
    line-height: 24px;
  }
  ul {
    display: grid;
    gap: 8px;
    margin: 12px 0 0;
    padding: 0;
    list-style: none;
  }
  li {
    text-wrap: pretty;
    overflow-wrap: anywhere;
  }
  strong {
    margin-right: 4px;
    font-weight: 600;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 10px;
    margin: 14px 0 8px;
  }
  .reminders {
    border-top: 1px solid var(--ui-border);
    padding-top: 10px;
    margin-bottom: 0;
    justify-content: space-between;
  }
  .picker {
    width: 174px;
    max-width: 100%;
  }
  .release p + p {
    margin-top: 6px;
  }
  @media (max-width: 540px) {
    .release {
      padding: 12px;
    }
    .reminders {
      gap: 4px;
    }
  }
</style>
