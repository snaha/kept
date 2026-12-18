import { opendir } from 'node:fs/promises'

// Which music folders are there right now. A folder can be a USB stick, a disc or a network share, so it is looked at
// off the main thread, never longer than a few seconds, and one that hangs is not asked again until it has answered.

export const ROOT_STATES = Object.freeze({
  checking: 'checking',
  connected: 'connected',
  empty: 'empty',
  disconnected: 'disconnected',
})
const UNRESPONSIVE = 'unresponsive'
export const PROBE_TIMEOUT_MS = 4000
// A folder that is missing is looked for more often than one that is there, so a disc appears soon after it is inserted.
export const PRESENT_POLL_MS = 10000
export const ABSENT_POLL_MS = 2500
// A drive that is being mounted or pulled out flickers: it is back only once two looks in a row found it, and a folder
// that does not answer counts as gone only the second time.
const STEADY_LOOKS = 2

// A mount point without its drive is an empty folder. Files the system leaves there do not count.
async function look(folder) {
  const directory = await opendir(folder)
  try {
    for (let entry = await directory.read(); entry; entry = await directory.read())
      if (!entry.name.startsWith('.')) return ROOT_STATES.connected
    return ROOT_STATES.empty
  } finally {
    await directory.close().catch(() => {})
  }
}

// onChange: (folder, state) after a folder's state changed, also from 'checking'.
export function createMusicRoots({
  onChange,
  lookAt = look,
  timeoutMs = PROBE_TIMEOUT_MS,
  presentMs = PRESENT_POLL_MS,
  absentMs = ABSENT_POLL_MS,
}) {
  const roots = new Map()

  const settle = (root, state) => {
    root.looks = root.seen === state ? root.looks + 1 : 1
    root.seen = state
    const first = root.state === ROOT_STATES.checking
    if (state === UNRESPONSIVE) {
      if (!first && root.looks < STEADY_LOOKS) return
      state = ROOT_STATES.disconnected
    } else if (state === ROOT_STATES.connected && !first && root.state !== state && root.looks < STEADY_LOOKS) return
    if (root.state === state) return
    root.state = state
    onChange?.(root.folder, state)
  }
  const check = async (root) => {
    if (root.stopped) return
    if (!root.pending) {
      root.pending = Promise.resolve()
        .then(() => lookAt(root.folder))
        .catch(() => ROOT_STATES.disconnected)
      void root.pending.finally(() => {
        root.pending = undefined
      })
    }
    let timer
    const late = new Promise((resolve) => {
      timer = setTimeout(() => resolve(UNRESPONSIVE), timeoutMs)
    })
    const state = await Promise.race([root.pending, late])
    clearTimeout(timer)
    if (root.stopped) return
    settle(root, state)
    root.timer = setTimeout(() => void check(root), root.state === ROOT_STATES.connected ? presentMs : absentMs)
    root.timer.unref?.()
  }
  const drop = (root) => {
    root.stopped = true
    clearTimeout(root.timer)
    roots.delete(root.folder)
  }

  return {
    // Follows these folders and no others. Resolves once every one of them was looked at.
    async follow(folders) {
      for (const root of [...roots.values()]) if (!folders.includes(root.folder)) drop(root)
      for (const folder of folders) {
        if (roots.has(folder)) continue
        const root = { folder, state: ROOT_STATES.checking, looks: 0 }
        roots.set(folder, root)
        root.first = check(root)
      }
      await Promise.all([...roots.values()].map((root) => root.first))
    },
    states: () => Object.fromEntries([...roots.values()].map((root) => [root.folder, root.state])),
    isConnected: (folder) => roots.get(folder)?.state === ROOT_STATES.connected,
    stop() {
      for (const root of [...roots.values()]) drop(root)
    },
  }
}
