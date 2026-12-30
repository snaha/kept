<script lang="ts">
  import { onMount } from 'svelte'
  import SettingGroup from './setting-group.svelte'
  import SettingRow from './setting-row.svelte'
  import Button from './ui/button.svelte'

  const api = window.desktop!.piSound!
  const REFRESH_MS = 2000
  let address = $state('')
  let code = $state('')
  let status = $state<PiSoundState>({ busy: false, message: '' })
  let loading = $state(true)
  const pairing = $derived(loading || status.busy)
  let timer: ReturnType<typeof setTimeout> | undefined
  let active = true
  let request = 0
  async function update(action: 'status' | 'pair' | 'forget' | 'retry' = 'status') {
    const mine = ++request
    clearTimeout(timer)
    if (action !== 'status') loading = true
    try {
      const result = await (action === 'pair' ? api.send(address.trim(), code.trim()) : api[action]())
      if (!active || mine !== request) return
      status = result
      if (result.address) address = result.address
      if (result.paired || result.busy) timer = setTimeout(() => void update(), REFRESH_MS)
    } catch (error) {
      if (active && mine === request)
        status = {
          ...status,
          busy: false,
          failed: true,
          message: error instanceof Error ? error.message : 'Check the Pi connection.',
        }
    } finally {
      if (active && mine === request) {
        loading = false
        if (action === 'pair') code = ''
      }
    }
  }
  onMount(() => {
    void update()
    return () => {
      active = false
      clearTimeout(timer)
    }
  })
</script>

<SettingGroup title="By sound on Raspberry Pi">
  {#if status.locked}
    <SettingRow label="Saved pairing" state="Locked">
      {#snippet control()}
        <Button size="sm" disabled={loading} onclick={() => void update('retry')}>Retry</Button>
        <Button size="sm" variant="outline" disabled={loading} onclick={() => void update('forget')}>Disconnect</Button>
      {/snippet}
    </SettingRow>
  {:else if status.paired}
    <SettingRow
      label={status.address ?? 'Raspberry Pi'}
      state={status.online ? 'Connected' : 'Reconnecting'}
      help="Kept syncs automatically. The Pi keeps its saved sounds, timelines and section search when this Mac sleeps."
    >
      {#snippet control()}<Button size="sm" variant="outline" disabled={loading} onclick={() => void update('forget')}>
          Disconnect
        </Button>{/snippet}
    </SettingRow>
  {:else}
    <SettingRow
      label="Pair a Raspberry Pi"
      help="On the Pi, open Settings → Library → Pair a Mac. Paste the HTTPS address and one-time code here."
    >
      <form
        class="setting-actions"
        onsubmit={(e) => {
          e.preventDefault()
          if (!pairing && address.trim() && code.trim()) void update('pair')
        }}
      >
        <input
          class="setting-input"
          type="url"
          required
          aria-label="Pi HTTPS address"
          placeholder="https://raspberrypi.local:4546"
          spellcheck="false"
          autocomplete="off"
          disabled={pairing}
          bind:value={address}
        />
        <input
          class="setting-input"
          type="password"
          required
          aria-label="One-time pairing code"
          autocomplete="one-time-code"
          placeholder="Pairing code"
          disabled={pairing}
          bind:value={code}
        />
        <Button type="submit" size="sm" disabled={pairing || !address.trim() || !code.trim()}>Pair Pi</Button>
      </form>
    </SettingRow>
  {/if}
  {#if status.message}<p class={status.failed ? 'setting-error' : 'setting-help'} role="status">
      {status.message}
    </p>{/if}
</SettingGroup>

<style>
  form {
    margin-top: 12px;
  }
  input.setting-input {
    flex: 1 1 140px;
  }
  input[type='url'].setting-input {
    flex-grow: 2;
    flex-basis: 220px;
  }
</style>
