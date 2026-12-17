const OFFSET = 2166136261
const PRIME = 16777619
const RANGE = 2 ** 32
const STEP = 1664525
const INCREMENT = 1013904223
export function randomFor(key: string) {
  let seed = OFFSET
  for (const char of key) seed = Math.imul(seed ^ char.codePointAt(0)!, PRIME)
  return () => {
    seed = (Math.imul(seed, STEP) + INCREMENT) >>> 0
    return seed / RANGE
  }
}

// Numeric preferences were generated using this exact five-style order.
const original = ['landscape', 'orbit', 'press', 'jazz', 'exposure'] as const
export const sleeveStyles = [...original, 'silk'] as const
export type SleeveStyle = typeof sleeveStyles[number]

export function sleeveChoice(id: string, saved: string) {
  const [counter, name] = saved.split(':')
  const value = Number(counter)
  const version = Number.isSafeInteger(value) && value > 0 ? value : 0
  const chosen = sleeveStyles.find(style => style === (name === 'prism' ? 'silk' : name))
  if (chosen) return { version, style: chosen }

  const random = randomFor(id)
  const first = Math.floor(random() * original.length)
  // Give Silk one share of the defaults without remapping the other five shares.
  const style = !version && random() < 1 / sleeveStyles.length
    ? 'silk'
    : original[(first + version) % original.length]
  return { version, style } as const
}

export function nextSleeve(id: string, saved: string) {
  const { version, style } = sleeveChoice(id, saved)
  const next = (sleeveStyles.indexOf(style) + 1) % sleeveStyles.length
  return `${version + 1}:${sleeveStyles[next]}`
}
