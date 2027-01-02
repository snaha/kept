import { loadLookupConsent } from './consent.svelte'
export const desktop = $state<{ status: DesktopStatus | null; error: string }>({ status: null, error: '' })

export function initDesktop() {
  const api = window.desktop
  if (!api) return () => {}
  let active = true
  let acknowledged = false
  function acknowledge(status: DesktopStatus) {
    if (acknowledged || !active || !['ready', 'setup'].includes(status.phase)) return
    acknowledged = true
    void api?.nativeUpdate?.('healthy').catch(() => {})
  }
  const dispose = api.onChange((status) => {
    if (active) desktop.status = status
    acknowledge(status)
  })
  void loadLookupConsent()
  api
    .status()
    .then((status) => {
      if (active) desktop.status = status
      acknowledge(status)
    })
    .catch((error) => {
      if (active) desktop.error = error.message
    })
  return () => {
    active = false
    dispose()
  }
}
