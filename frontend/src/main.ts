import { providerBridge } from '../../shared/provider-bridge'
import type { ProviderStatus } from './lib/providers.svelte'
import { mount } from 'svelte'
import './app.css'
import '@fontsource-variable/inter/wght.css'
import './components.css'
import App from './App.svelte'

if (window.keptLite?.spotify && window.__TAURI__) {
  const { Channel, invoke } = window.__TAURI__.core
  const changes = new Channel()
  const listeners = new Set<(status: ProviderStatus) => void>()
  changes.onmessage = (status) => {
    for (const listener of listeners) listener(status)
  }
  const watching = invoke('watch_spotify', { changes })
  window.musicProviders = {
    spotify: providerBridge(
      async (operation, request) => {
        await watching
        return (await invoke('spotify', { operation, request })) ?? undefined
      },
      (callback) => {
        listeners.add(callback)
        return () => listeners.delete(callback)
      },
    ),
  }
}

const app = mount(App, {
  target: document.getElementById('app')!,
})

export default app
