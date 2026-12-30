<script lang="ts">
  import { onDestroy } from 'svelte'
  import { session } from './api.svelte'
  import { piLink } from './pi-link'
  import SettingGroup from './setting-group.svelte'
  import SettingRow from './setting-row.svelte'
  import Button from './ui/button.svelte'
  const EXPIRY_MS = 5 * 60 * 1000
  const owner = new AbortController()
  let code = $state('')
  let error = $state('')
  let busy = $state(false)
  let copied = $state(false)
  let timer: ReturnType<typeof setTimeout> | undefined
  async function change(action: 'invite' | 'forget') {
    busy = true
    error = ''
    try {
      const answer = await piLink(session.base, session.authQs, action, owner.signal)
      if (owner.signal.aborted) return
      if (answer.code) {
        code = answer.code
        copied = false
        clearTimeout(timer)
        timer = setTimeout(() => {
          code = ''
        }, EXPIRY_MS)
      } else {
        session.pairState = answer
        code = ''
      }
    } catch {
      error = 'Could not update pairing. Try again.'
    } finally {
      busy = false
    }
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(code)
      copied = true
    } catch {
      error = 'Select the code and copy it manually.'
    }
  }
  $effect(() => {
    if (session.pairState?.paired) code = ''
  })
  onDestroy(() => {
    clearTimeout(timer)
    owner.abort()
  })
</script>

<SettingGroup title="By sound">
  {#if session.pairState?.paired}
    <SettingRow
      label="Paired Mac"
      state={session.pairState.online ? 'Online' : 'Offline'}
      help="Only new search phrases go to the Mac. Disconnecting keeps your local index."
    >
      {#snippet control()}<Button size="sm" variant="outline" disabled={busy} onclick={() => void change('forget')}>
          Disconnect Mac
        </Button>{/snippet}
    </SettingRow>
  {:else}
    <SettingRow
      label="Pair a Mac"
      help="Sync sound analysis and use the Mac for free-form searches. Saved sounds work offline."
    >
      {#snippet control()}<Button size="sm" disabled={busy || !session.pairState} onclick={() => void change('invite')}>
          {code ? 'New code' : 'Create code'}
        </Button>{/snippet}
      {#if code}
        <p class="setting-help">
          On your Mac, open Settings → Library and enter {location.origin} with this private code. It expires in five minutes.
        </p>
        <div class="setting-actions">
          <input
            class="setting-input"
            readonly
            aria-label="Pairing code"
            value={code}
            onclick={(e) => e.currentTarget.select()}
          />
          <Button size="sm" variant="outline" onclick={copy}>{copied ? 'Copied' : 'Copy code'}</Button>
        </div>
      {/if}
    </SettingRow>
  {/if}
  {#if error}<p role="alert" class="setting-error">{error}</p>{/if}
</SettingGroup>

<style>
  .setting-actions {
    margin-top: 10px;
  }
  input.setting-input {
    flex: 1 1 150px;
  }
</style>
