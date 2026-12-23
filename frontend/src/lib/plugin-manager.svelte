<script lang="ts">
  import Notification from './notification.svelte'
  import { onMount, tick } from 'svelte'
  import { providerFor } from './providers.svelte'
  import { forgetCollections } from './provider-cache'
  import Button from './ui/button.svelte'
  import SettingGroup from './setting-group.svelte'
  import type { Change, Installation, Review } from './plugin-manager'

  let { onaccount }: { onaccount?: (source: string) => void } = $props()
  const sourceFor = (id: string) => (id === 'spotify' ? 'spotify' : (`plugin:${id}` as const))
  const manage = window.desktop!.plugin!
  const SHORT_SHA = 8
  let installation = $state<Installation>()
  let review = $state<Review>()
  let repo = $state('')
  let busy = $state('')
  let error = $state('')
  let panel = $state<HTMLElement>()
  let input = $state<HTMLInputElement>()

  async function run(label: string, action: () => Promise<void>) {
    if (busy) return
    error = ''
    busy = label
    try {
      await action()
    } catch (reason) {
      error = reason instanceof Error ? reason.message : String(reason)
    } finally {
      busy = ''
    }
  }

  function inspect(action: 'review' | 'update', value: string) {
    void run(action === 'update' ? 'Checking for plugin updates…' : 'Downloading plugin for review…', async () => {
      review = undefined
      review = await manage(action, value)
      await tick()
      panel?.focus()
    })
  }

  function change(action: Change | 'list', value?: string) {
    const labels = {
      list: 'Loading plugins…',
      enable: 'Enabling plugin…',
      disable: 'Disabling plugin…',
      restore: 'Restoring plugin…',
      remove: 'Removing plugin…',
      apply:
        review?.mode === 'Link'
          ? 'Linking plugin…'
          : review?.mode === 'Update'
            ? 'Updating plugin…'
            : 'Installing plugin…',
    }
    void run(labels[action], async () => {
      review = undefined
      installation = await manage(action, value)
      // The native confirmation also returns the installation list on Cancel.
      if (action === 'remove' && value && !installation.plugins.some((item) => item.id === value)) {
        const source = sourceFor(value)
        const retiring = providerFor(source)?.removePlugin()
        if (installation.clearCache) void forgetCollections(source)
        await retiring
      }
      if (action === 'apply') repo = ''
    })
  }

  onMount(() => change('list'))
</script>

<SettingGroup title="Install from GitHub">
  <form
    class="setting"
    onsubmit={(event) => {
      event.preventDefault()
      if (repo.trim()) inspect('review', repo)
    }}
  >
    <div class="repository">
      <input
        class="setting-input"
        type="text"
        aria-label="GitHub repository"
        placeholder="github.com/owner/repository"
        autocomplete="off"
        spellcheck="false"
        disabled={!!busy}
        bind:this={input}
        bind:value={repo}
        oninput={() => {
          review = undefined
          error = ''
        }}
      />
      <Button size="sm" type="submit" disabled={!!busy || !repo.trim()}>Review</Button>
    </div>
    <p class="setting-help">
      Enter a GitHub URL or owner/repository. Private repositories use your signed-in GitHub CLI.
    </p>
  </form>
  {#if review}
    {@const candidate = review}
    <section class="setting preview" tabindex="-1" bind:this={panel} aria-label="Plugin review">
      <strong>{candidate.name}</strong>
      <p class="setting-help">{candidate.repo} · {candidate.sha.slice(0, SHORT_SHA)}</p>
      {#if candidate.mode === 'Current'}
        {#if installation?.plugins.some((item) => item.id === candidate.id && item.failed)}
          <Notification
            inline
            state="failed"
            title="The latest version failed to start"
            error="Check the recovery options below."
            expanded
          />
        {:else}
          <Notification inline state="finished" title="Already up to date." />
        {/if}
      {:else}
        {#if candidate.mode === 'Link'}<p>The installed code matches GitHub. Link it to receive updates here.</p>{/if}
        <p>Only trust code you’ve reviewed. Plugins can access files and the network with Kept’s permissions.</p>
        <div class="setting-actions">
          <Button size="sm" disabled={!!busy} onclick={() => change('apply', candidate.token)}>
            {candidate.mode}{' '}{candidate.name}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!!busy}
            onclick={() => run('Opening GitHub…', () => manage('code', candidate.token))}
          >
            View code ↗
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!!busy}
            onclick={() => {
              review = undefined
              input?.focus()
            }}
          >
            Cancel
          </Button>
        </div>
      {/if}
    </section>
  {/if}
  {#if busy}<Notification inline state="running" title={busy} />{/if}
  {#if error}<Notification inline state="failed" title="Plugin error" expanded>
      <p role="alert">{error}</p>
    </Notification>{/if}
</SettingGroup>

{#if installation}
  <SettingGroup title="Installed plugins">
    {#if installation.restart}
      <Notification inline state="finished" title="Restart to apply changes" expanded>
        <p>
          Current plugins stay loaded until Kept restarts, even if you disable or remove them. Restarting stops local
          playback and asks active plugins to stop. After restarting, connect enabled plugins in Online.
        </p>
        {#snippet actions()}
          <button class="primary" disabled={!!busy} onclick={() => run('Restarting…', () => window.desktop!.restart())}>
            Restart Kept
          </button>
        {/snippet}
      </Notification>
    {/if}
    {#each installation.plugins as item (item.id)}
      {@const provider = providerFor(sourceFor(item.id))}
      <div class="setting">
        <div class="setting-label">
          {item.name}
          <span class="setting-state">
            {item.error || item.failed || !item.verified ? 'Needs attention' : item.enabled ? 'Enabled' : 'Disabled'}
          </span>
        </div>
        <p class="setting-help">
          {item.error ??
            (item.repo
              ? `${item.repo} · ${item.sha?.slice(0, SHORT_SHA)}`
              : 'Installed locally. Review its GitHub repository above to link it.')}
        </p>
        {#if !item.error}
          {#if item.failed}<p class="setting-error" role="alert">
              This version failed to start. Disable it, check for an update or restore a previous version if available.
            </p>{/if}
          {#if item.extras}<p class="setting-help">
              Move extra files out of the plugin folder before updating, restoring or removing it.
            </p>{/if}
          {#if !item.verified}<p class="setting-error">
              The files have changed. Check for an update or reinstall.
            </p>{/if}
          <div class="setting-actions">
            {#if onaccount && item.enabled && item.verified && !item.failed && provider && !provider.removed && provider.bridge()}
              <Button size="sm" variant="outline" disabled={!!busy} onclick={() => onaccount?.(provider.source)}>
                {provider.state.connected ? 'Manage' : 'Connect'}
                {item.name}
              </Button>
            {/if}
            <Button
              size="sm"
              variant="outline"
              disabled={!!busy || !item.verified}
              onclick={() => change(item.enabled ? 'disable' : 'enable', item.id)}
            >
              {item.enabled ? 'Disable' : 'Enable'}
            </Button>
            {#if item.repo}<Button
                size="sm"
                variant="outline"
                disabled={!!busy || item.extras}
                onclick={() => inspect('update', item.id)}
              >
                Check for updates
              </Button>{/if}
            {#if item.previousSha}
              <Button
                size="sm"
                variant="outline"
                disabled={!!busy || item.extras}
                onclick={() => change('restore', item.id)}
              >
                Restore {item.previousSha.slice(0, SHORT_SHA)}
              </Button>
            {/if}
            <Button
              size="sm"
              variant="ghost"
              disabled={!!busy || item.extras}
              onclick={() => change('remove', item.id)}
            >
              Remove
            </Button>
          </div>
        {/if}
      </div>
    {:else}
      <p class="setting-help">No plugins installed in this profile.</p>
    {/each}
    {#if installation.plugins.length}
      <p class="setting-help">
        Manage accounts in Online. Removing a plugin keeps its sign-in and cached library by default. Sign out first to
        clear both.
      </p>
    {/if}
  </SettingGroup>
{/if}

<style>
  .repository {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 8px;
    margin-bottom: 8px;
  }
  .setting-actions {
    margin-top: 12px;
  }
  .setting-label,
  .preview {
    overflow-wrap: anywhere;
  }
  .preview {
    background: var(--ui-muted);
    padding: 12px;
    border: 1px solid var(--ui-border);
    border-radius: var(--ui-radius);
  }
  .preview p {
    margin: 6px 0;
  }
</style>
