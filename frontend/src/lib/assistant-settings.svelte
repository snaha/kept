<script lang="ts">
  import Button from './ui/button.svelte'
  import SettingGroup from './setting-group.svelte'
  import SettingRow from './setting-row.svelte'
  import { assistant, loadAssistantStatus, saveAssistantSettings, type AssistantProvider } from './assistant.svelte'
  import { onMount } from 'svelte'

  // Opt-in for the optional assistant. The key is sent to the desktop process once, stored there with the system's
  // secure storage, and cleared from this field. The window is only ever told that a key exists.
  let error = $state(''),
    saving = $state(false),
    saved = $state(false)
  const status = $derived(assistant.status)
  onMount(() => {
    void loadAssistantStatus()
  })
  // Drafts stay local to this settings view. Never send a key to a different provider.
  let provider = $state<AssistantProvider>('anthropic')
  let models = $state({ anthropic: '', local: '' })
  let keys = $state({ anthropic: '', local: '' })
  let baseUrl = $state('')
  let initialized = $state(false)
  $effect(() => {
    if (!status || initialized) return
    initialized = true
    provider = status.provider
    models = { ...status.models }
    baseUrl = status.baseUrl
  })
  const dirty = $derived(
    status &&
      (provider !== status.provider ||
        models[provider] !== status.model ||
        (provider === 'local' && baseUrl !== status.baseUrl) ||
        !!keys[provider]),
  )
  function edit() {
    saved = false
    error = ''
  }

  async function apply(change: Parameters<typeof saveAssistantSettings>[0]) {
    saving = true
    error = ''
    saved = false
    try {
      const result = await saveAssistantSettings(change)
      if (!result) throw new Error('Assistant settings are unavailable.')
      if (change.model !== undefined) {
        models[provider] = result.model
        keys[provider] = ''
        if (provider === 'local') baseUrl = result.baseUrl
        saved = true
      }
    } catch (failure) {
      error = failure instanceof Error ? failure.message : String(failure)
    } finally {
      saving = false
    }
  }
  function choose(next: AssistantProvider) {
    edit()
    provider = next
  }
  function save() {
    const apiKey = keys[provider].trim()
    return apply({
      provider,
      model: models[provider],
      ...(provider === 'local' ? { baseUrl } : {}),
      ...(apiKey ? { apiKey } : {}),
    })
  }
</script>

{#if status}
  <SettingGroup title="Assistant" name="assistant">
    <SettingRow
      label="Ask for music in words"
      checked={status.enabled}
      disabled={saving}
      onchange={(enabled) => apply({ enabled })}
      help="Off by default. Open it with the button next to Settings or {navigator.platform.startsWith('Mac')
        ? '⌘'
        : 'Ctrl'} J. It chooses between the library's own tools; it does not play anything itself."
    >
      {#if status.enabled}
        <div class="setting-more">
          <div class="radios" role="radiogroup" aria-label="Where the model runs">
            <label>
              <input
                type="radio"
                name="assistant-provider"
                checked={provider === 'anthropic'}
                disabled={saving}
                onchange={() => choose('anthropic')}
              /> Anthropic, with your own key
            </label>
            <label>
              <input
                type="radio"
                name="assistant-provider"
                checked={provider === 'local'}
                disabled={saving}
                onchange={() => choose('local')}
              /> Model server (OpenAI-compatible, such as Ollama)
            </label>
          </div>
          <div class="setting-fields">
            {#if provider === 'local'}
              <label class="setting-field">
                <span>Model server address</span><input
                  class="setting-input"
                  type="url"
                  bind:value={baseUrl}
                  oninput={edit}
                  disabled={saving}
                  spellcheck="false"
                  autocomplete="off"
                  aria-describedby="model-server-help"
                />
              </label>
            {/if}
            <label class="setting-field">
              <span>Model</span><input
                class="setting-input"
                type="text"
                bind:value={models[provider]}
                oninput={edit}
                disabled={saving}
                spellcheck="false"
                autocomplete="off"
                placeholder={provider === 'local' ? 'for example llama3.1' : 'claude-sonnet-5-5'}
              />
            </label>
            <label class="setting-field">
              <span>{provider === 'local' ? 'Key (only if the server asks for one)' : 'API key'}</span>
              <input
                class="setting-input"
                type="password"
                bind:value={keys[provider]}
                oninput={edit}
                autocomplete="off"
                spellcheck="false"
                placeholder={provider === status.provider && status.hasKey
                  ? 'A key is saved. Type to replace it.'
                  : provider === 'local'
                    ? ''
                    : 'sk-ant-…'}
                disabled={saving || !status.canStoreKey}
              />
            </label>
          </div>
          {#if provider === 'local'}<p id="model-server-help" class="setting-help">
              Requests and any server key go to this address. HTTP sends them unencrypted.
            </p>{/if}
          {#if !status.canStoreKey}<p class="setting-error" role="alert">
              {status.storeKeyReason || 'Secure storage is not available on this computer, so a key cannot be saved.'}
            </p>{/if}
          <p class="setting-help">
            What leaves your computer: the text you type, the tool names and their results (IDs, scores, titles and
            artist names). Never audio, lyrics or file paths. Your key is kept encrypted by this app and is never shown
            again.
          </p>
          <div class="setting-actions">
            <Button variant="outline" size="sm" disabled={saving} onclick={save}>Save</Button>
            {#if provider === status.provider && status.hasKey}<Button
                variant="ghost"
                size="sm"
                disabled={saving}
                onclick={() => apply({ provider: status.provider, clearKey: true })}
              >
                Remove key
              </Button>{/if}
            <span class="setting-state" role="status">
              {saving ? 'Saving…' : dirty ? 'Unsaved changes' : saved && !error ? 'Saved.' : ''}
            </span>
          </div>
        </div>
      {/if}
      {#if error}<p class="setting-error" role="alert">{error}</p>{/if}
    </SettingRow>
  </SettingGroup>
{/if}

<style>
  .radios {
    display: flex;
    flex-wrap: wrap;
    gap: 0 16px;
  }
  .radios label {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 32px;
    cursor: pointer;
  }
  input[type='radio'] {
    flex-shrink: 0;
    width: 16px;
    height: 16px;
    margin: 0;
    accent-color: var(--ui-accent);
  }
  input[type='radio']:focus-visible {
    outline: 2px solid var(--ui-accent);
    outline-offset: 3px;
  }
  @media (max-width: 600px) {
    .radios label {
      min-height: 44px;
    }
  }
</style>
