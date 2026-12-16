<script lang="ts">
  import { onMount } from 'svelte'
  import Button from './ui/button.svelte'
  // Recognising songs by their sound, through AcoustID. It needs the user's own key and their agreement, given in one step.
  // Not shown where this build cannot do it.
  type Status = { available: boolean; hasKey: boolean; canStoreKey: boolean; storeKeyReason?: string }
  const CONSENT = 'acoustid'
  let status = $state<Status>()
  let allowed = $state(false)
  let key = $state('')
  let busy = $state(false)
  let error = $state('')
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
    try { await step(); await load() } catch (failure) { error = failure instanceof Error ? failure.message : 'That could not be saved. Try again.' } finally { busy = false }
  }
  // The key first: agreeing is what starts asking.
  const turnOn = () => change(async () => { status = await window.musicSound!.save(key); key = ''; await window.musicCatalog!.setConsent({ consent: CONSENT, value: 'granted' }) })
  const turnOff = () => change(async () => { await window.musicCatalog!.setConsent({ consent: CONSENT, value: 'denied' }); status = await window.musicSound!.clear() })
  onMount(() => { if (window.musicSound && window.musicCatalog) void load().catch(() => {}) })
</script>

{#if status?.available}
  <section class="sound" aria-labelledby="sound-title">
    <h3 id="sound-title">Recognise songs by their sound</h3>
    <p class="help" id="sound-help">For songs with little or no information. AcoustID receives a fingerprint of the audio and its length, never the audio, its name or its folder. You need a free key of your own from acoustid.org/api-key.</p>
    {#if on}
      <div class="row"><span role="status">On</span><Button variant="outline" disabled={busy} onclick={turnOff}>Turn off and remove key</Button></div>
    {:else if !status.canStoreKey}
      <p class="help">{status.storeKeyReason}</p>
    {:else}
      <form class="row" onsubmit={event => { event.preventDefault(); void turnOn() }}>
        <input type="password" autocomplete="off" spellcheck="false" aria-label="Your AcoustID key" aria-describedby="sound-help" placeholder="Your AcoustID key" bind:value={key} />
        <Button type="submit" disabled={busy || !key.trim()}>{busy ? 'Checking…' : 'Turn on'}</Button>
      </form>
    {/if}
    <p class="error" role="alert">{error}</p>
  </section>
{/if}

<style>
  .sound { display: flex; flex-direction: column; gap: 8px; margin-top: 24px; }
  h3 { margin: 0; font-size: 14px; font-weight: 600; }
  .help { margin: 0; max-width: 72ch; color: var(--ui-text-muted); font-size: 13px; line-height: 1.6; }
  .row { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
  input { box-sizing: border-box; flex: 1 1 220px; max-width: 360px; height: 36px; padding: 0 12px; color: var(--ui-text); background: var(--ui-surface); border: 1px solid var(--ui-border); border-radius: 6px; font: inherit; }
  input:focus-visible { outline: 2px solid var(--ui-accent); outline-offset: 2px; }
  .error { margin: 0; color: var(--ui-danger); font-size: 13px; }
  .error:empty { display: none; }
</style>
