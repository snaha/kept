<script lang="ts">
  import { onMount, tick } from 'svelte'
  import Button from './ui/button.svelte'
  import SettingRow from './setting-row.svelte'
  // Recognising songs by their sound, through AcoustID. It needs the user's own key and their agreement, given in one step.
  // Not shown where this build cannot do it.
  type Status = { available: boolean; hasKey: boolean; canStoreKey: boolean; storeKeyReason?: string }
  const CONSENT = 'acoustid'
  let status = $state<Status>()
  let allowed = $state(false)
  let key = $state('')
  let busy = $state(false)
  let error = $state('')
  let adding = $state(false)
  let root = $state<HTMLElement>()
  const on = $derived(Boolean(status?.hasKey && allowed))
  async function load() {
    const [found, consents] = await Promise.all([window.musicSound!.status(), window.musicCatalog!.consent()])
    status = found
    allowed = consents[CONSENT] === 'granted'
  }
  async function change(step: () => Promise<unknown>) {
    if (busy) return
    busy = true
    error = ''
    try {
      await step()
      await load()
    } catch (failure) {
      error = failure instanceof Error ? failure.message : 'That could not be saved. Try again.'
    } finally {
      busy = false
    }
    await keepFocus()
  }
  // The pressed button gives way to what comes next.
  async function keepFocus() {
    await tick()
    if (document.activeElement === document.body)
      root?.querySelector<HTMLElement>('input, button')?.focus({ preventScroll: true })
  }
  function add() {
    adding = true
    void keepFocus()
  }
  // The key first: agreeing is what starts asking.
  const turnOn = () =>
    change(async () => {
      status = await window.musicSound!.save(key)
      key = ''
      adding = false
      await window.musicCatalog!.setConsent({ consent: CONSENT, value: 'granted' })
    })
  const turnOff = () =>
    change(async () => {
      await window.musicCatalog!.setConsent({ consent: CONSENT, value: 'denied' })
      status = await window.musicSound!.clear()
    })
  onMount(() => {
    if (window.musicSound && window.musicCatalog) void load().catch(() => {})
  })
</script>

{#if status?.available}
  <div bind:this={root}>
    <SettingRow
      label="Recognise songs by their sound"
      state={on ? 'On' : undefined}
      helpId="sound-help"
      help={!on && !status.canStoreKey && status.storeKeyReason
        ? status.storeKeyReason
        : 'For songs with little or no information. AcoustID receives a fingerprint of the audio and its length, never the audio, its name or its folder. You need a free key of your own from acoustid.org/api-key.'}
    >
      {#snippet control()}
        {#if on}<Button variant="outline" size="sm" disabled={busy} onclick={turnOff}>Turn off and remove key</Button>
        {:else if status?.canStoreKey && !adding}<Button variant="outline" size="sm" onclick={add}>
            Add key…
          </Button>{/if}
      {/snippet}
      {#if adding && !on}
        <form
          class="setting-more"
          onsubmit={(event) => {
            event.preventDefault()
            void turnOn()
          }}
        >
          <div class="entry">
            <input
              class="setting-input"
              type="password"
              autocomplete="off"
              spellcheck="false"
              aria-label="Your AcoustID key"
              aria-describedby="sound-help"
              placeholder="Your AcoustID key"
              bind:value={key}
            />
            <Button type="submit" size="sm" disabled={busy || !key.trim()}>{busy ? 'Checking…' : 'Turn on'}</Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onclick={() => {
                adding = false
                key = ''
                error = ''
                void keepFocus()
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      {/if}
      {#if error}<p class="setting-error" role="alert">{error}</p>{/if}
    </SettingRow>
  </div>
{/if}

<style>
  .entry {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .entry input {
    flex: 1 1 200px;
  }
  @media (max-width: 600px) {
    .entry input {
      flex-basis: 100%;
    }
  }
</style>
