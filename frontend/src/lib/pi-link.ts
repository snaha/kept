export type PairState = { paired: boolean; online: boolean; indexed: boolean; prompts?: string[] }
export async function piLink(base: string, auth: string, kind: 'status' | 'invite' | 'forget', signal: AbortSignal) {
  if (location.protocol !== 'https:' || base !== location.origin) throw new Error('Use the Pi HTTPS address.')
  const response = await fetch(base + '/sound-pair?' + auth, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    cache: 'no-store',
    redirect: 'error',
    signal,
    body: JSON.stringify({ kind }),
  })
  if (!response.ok) throw new Error('Could not reach Kept on the Pi.')
  return response.json() as Promise<PairState & { code?: string }>
}
