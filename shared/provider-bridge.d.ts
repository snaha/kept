import type { ProviderBridge } from '../frontend/src/lib/providers.svelte'
export function providerBridge(
  call: (operation: string, request?: unknown) => Promise<unknown>,
  onChange: ProviderBridge['onChange'],
): ProviderBridge
