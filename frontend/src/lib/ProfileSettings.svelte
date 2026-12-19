<script lang="ts">
  import { onMount } from 'svelte'
  import Notification from './notification.svelte'
  import Button from './ui/button.svelte'
  import SettingGroup from './setting-group.svelte'
  import SettingRow from './setting-row.svelte'
  import LibrarySelect from './ui/library-select.svelte'
  import { desktop } from './desktop.svelte'
  let { portalTarget }: { portalTarget?: Element } = $props()
  let profiles = $state<ProfileEntry[]>([]),
    name = $state(''),
    busy = $state(''),
    error = $state('')
  const status = $derived(desktop.status)
  onMount(() => {
    window.desktop
      ?.profiles()
      .then((items) => {
        profiles = items.filter((profile) => profile.name !== status?.profile.name)
        name = profiles[0]?.name || ''
      })
      .catch((failure) => {
        error = failure.message
      })
  })
  const build = $derived(
    !status
      ? ''
      : [
          status.build.version,
          status.build.commit.slice(0, 7),
          status.build.branch,
          status.build.dirty && 'local changes',
        ]
          .filter(Boolean)
          .join(' · '),
  )
  async function change(mode: 'fresh' | 'copy' | 'continue' | 'existing') {
    busy = mode
    error = ''
    try {
      await window.desktop!.switchProfile(mode, name)
      if (mode === 'existing') busy = ''
    } catch (failure) {
      error = (failure as Error).message
      busy = ''
    }
  }
</script>

{#if status}
  <SettingGroup title="This copy of Kept" name="profile-settings">
    <SettingRow label="Build" help={build} />
    <SettingRow label="Data folder" help={status.profile.directory}>
      {#snippet control()}<Button
          variant="outline"
          size="sm"
          onclick={async () => {
            const problem = await window.desktop!.showData()
            if (problem) error = problem
          }}
        >
          Show data folder
        </Button>{/snippet}
    </SettingRow>
    <SettingRow
      label="Profile"
      help="{status.profile.label}{status.profile.existing ? ' · Existing Kept data' : ' · Isolated data'}"
    />
    <details class="setting-disclosure">
      <summary>Preview profiles</summary>
      <div class="setting-more">
        <p class="setting-help">
          A fresh profile starts with setup. Copying keeps your normal Kept data separate. Switching profiles restarts
          the app.
        </p>
        <div class="setting-actions">
          <Button variant="outline" size="sm" disabled={!!busy} onclick={() => change('fresh')}>
            New fresh profile
          </Button>
          {#if status.canCopy}<Button variant="outline" size="sm" disabled={!!busy} onclick={() => change('copy')}>
              Copy existing profile
            </Button>{/if}
        </div>
        {#if profiles.length}
          <div class="setting-actions">
            <LibrarySelect
              {portalTarget}
              label="Preview profile"
              bind:value={name}
              options={profiles.map((profile) => ({
                value: profile.name,
                label: profile.label === profile.name ? profile.name : `${profile.label} · ${profile.name}`,
              }))}
            />
            <Button variant="outline" size="sm" disabled={!!busy || !name} onclick={() => change('continue')}>
              Switch profile
            </Button>
          </div>
        {/if}
        {#if !status.profile.existing}
          <details class="setting-disclosure">
            <summary>Use normal Kept data directly</summary>
            <div class="setting-more">
              <p class="setting-help">
                This writes to your normal profile. Quit other versions first. Older builds may not understand data
                changed by a preview.
              </p>
              <div class="setting-actions">
                <Button variant="outline" size="sm" disabled={!!busy} onclick={() => change('existing')}>
                  Use existing profile
                </Button>
              </div>
            </div>
          </details>
        {/if}
        {#if busy}<Notification
            inline
            state="running"
            title={busy === 'copy' ? 'Copying profile…' : 'Opening profile…'}
          />{/if}
      </div>
    </details>
    {#if error}<Notification inline state="failed" title="Profile error" {error} expanded />{/if}
  </SettingGroup>
{/if}
