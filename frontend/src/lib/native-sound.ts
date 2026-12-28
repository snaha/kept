import type { MomentBridge, SoundIndexProgress, SoundMatches, Timeline } from './moments'

export async function nativeSound(base: string, auth: string, owner: AbortSignal): Promise<MomentBridge> {
  async function call<T>(kind: string, params: Record<string, unknown> = {}): Promise<T> {
    const response = await fetch(base + '/sound?' + auth, {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      signal: owner,
      body: JSON.stringify({ kind, ...params }),
    })
    if (!response.ok) throw new Error('Sound index unavailable')
    return response.json()
  }
  const status = await call<{ encoder: boolean; assisted: boolean; prompts: string[]; state?: string }>('status')
  return {
    progress: status.state ? () => call<SoundIndexProgress>('status') : undefined,
    assisted: status.assisted,
    savedPrompts: status.encoder ? undefined : status.prompts,
    status: async () => true,
    timeline: (id) => call<Timeline>('timeline', { id }),
    search: (text, id, end, weights, albumIds) => call<SoundMatches>('search', { text, id, end, weights, albumIds }),
  }
}
