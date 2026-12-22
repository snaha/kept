import { call } from 'platform'

export const randomBytes = (size) => ({ toString: () => call({ op: 'random', size }) })
export const createHash = (algorithm) => ({
  update: (value) => ({ digest: () => call({ op: 'hash', algorithm, value }) }),
})
