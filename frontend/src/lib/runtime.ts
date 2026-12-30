import { startUpdates } from './updates.svelte'
import { startNowPlaying } from './now-playing.svelte'
import { refreshOnFocus } from './server-favorites.svelte'
import { initPlayback, disposePlayback } from './player.svelte'
import { watchScan, watchCatalog, disposeLibrary } from './library.svelte'
import { disposeCatalogSearch } from './catalog-search.svelte'
import { startDiscovery } from './discovery.svelte'
import { startBackground } from './background.svelte'
import { startUiStyle } from './ui-style.svelte'
import { startPreferenceStatus } from './preferences-status.svelte'
import { watchQueueMetadata } from './queue-metadata.svelte'
import { syncChoices } from './sleeve-preferences.svelte'
import { disposeSleeves } from './sleeves.svelte'
import { disposeHistory } from './listening-history.svelte'
import { startControlHost } from './control-host.svelte'
import { startControlClient } from './control-client.svelte'
let dispose: (() => void) | undefined
export function startRuntime() {
  if (dispose) return dispose
  initPlayback()
  window.addEventListener('focus', refreshOnFocus)
  window.addEventListener('storage', syncChoices)
  const subscriptions = [
    startPreferenceStatus(),
    startUiStyle(),
    startBackground(),
    startDiscovery(),
    watchScan(),
    watchCatalog(),
    watchQueueMetadata(),
    startControlHost(),
    startControlClient(),
    startNowPlaying(),
    startUpdates(),
  ]
  let active = true
  dispose = () => {
    if (!active) return
    active = false
    for (const stop of subscriptions.reverse()) stop()
    window.removeEventListener('focus', refreshOnFocus)
    window.removeEventListener('storage', syncChoices)
    disposeSleeves()
    disposeCatalogSearch()
    disposeLibrary()
    disposeHistory()
    disposePlayback()
    dispose = undefined
  }
  return dispose
}
if (import.meta.hot) import.meta.hot.dispose(() => dispose?.())
