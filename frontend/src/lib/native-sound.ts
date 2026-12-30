import type { MomentBridge, SoundIndexProgress, SoundMatches, Timeline } from './moments'

export async function nativeSound(
  base: string,
  auth: string,
  owner: AbortSignal,
  mac?: MomentBridge['mac'],
): Promise<MomentBridge> {
  let active: AbortController | undefined
  async function call<T>(kind: string, params: Record<string, unknown> = {}, signal = owner): Promise<T> {
    const response = await fetch(base + '/sound?' + auth, {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({ kind, ...params }),
    })
    if (!response.ok) throw new Error('Sound index unavailable')
    return response.json()
  }
  const status = await call<{ encoder: boolean; assisted: boolean; prompts: string[]; state?: string }>('status')
  const remote = status.encoder ? undefined : mac
  const prompts = () => remote?.()?.prompts ?? status.prompts
  return {
    native: true,
    mac: remote,
    progress: status.state ? () => call<SoundIndexProgress>('status') : undefined,
    assisted: status.assisted,
    get savedPrompts() {
      return status.encoder ? undefined : prompts()
    },
    status: async () => true,
    timeline: (id) => call<Timeline>('timeline', { id }),
    search: (text, id, end, weights, albumIds) => {
      active?.abort()
      active = new AbortController()
      const useMac = !!(
        remote?.()?.paired &&
        text.trim() &&
        !prompts().some((prompt) => prompt.toLowerCase() === text.trim().toLowerCase())
      )
      return call<SoundMatches>(
        'search',
        { text, id, end, weights, albumIds, ...(useMac ? { useMac } : {}) },
        AbortSignal.any([owner, active.signal]),
      )
    },
  }
}
