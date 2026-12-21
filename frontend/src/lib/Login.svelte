<script lang="ts">
  import { login, session } from './api.svelte'
  const appliance = import.meta.env.VITE_KEPT_PI === '1'
  let url = $state(appliance ? location.origin : 'http://localhost:4533'),
    username = $state(appliance ? 'admin' : ''),
    password = $state(''),
    error = $state('')
  async function submit(e: SubmitEvent) {
    e.preventDefault()
    error = ''
    try {
      await login({ url, username, password })
    } catch (err) {
      error = (err as Error).message || 'Login failed'
    }
  }
</script>

<form onsubmit={submit}>
  {#if !appliance}<label>Navidrome URL<input bind:value={url} placeholder="Navidrome URL" /></label>{/if}
  <label>Username<input bind:value={username} autocomplete="username" /></label>
  <label>Password<input bind:value={password} type="password" autocomplete="current-password" /></label>
  {#if error || session.error}<p role="alert">{error || session.error}</p>{/if}
  <button>Enter</button>
</form>

<style>
  form {
    position: fixed;
    inset: 0;
    display: grid;
    align-content: safe center;
    gap: 16px;
    width: min(320px, 100% - 32px);
    margin: auto;
    padding-block: 16px;
    overflow-y: auto;
    color: var(--ui-text);
    font: 14px/1.4 var(--ui-font);
  }
  label {
    display: grid;
    gap: 6px;
    min-width: 0;
  }
  input,
  button {
    box-sizing: border-box;
    min-width: 0;
    width: 100%;
    min-height: 44px;
    padding: 10px 12px;
    border: 1px solid var(--ui-border);
    border-radius: var(--ui-radius);
    background: var(--ui-muted);
    color: inherit;
    font: inherit;
    font-size: 16px;
  }
  input:focus,
  button:focus-visible {
    outline: 2px solid var(--ui-accent);
    outline-offset: -2px;
  }
  button {
    cursor: pointer;
    background: var(--ui-accent);
    color: #111;
    font-weight: 600;
  }
  button:focus-visible {
    outline-color: #111;
    outline-offset: -4px;
  }
  p {
    color: #ff9393;
    margin: 0;
    overflow-wrap: anywhere;
  }
</style>
