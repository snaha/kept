import { readPreference, writePreference } from './preferences'
import type { ShareMode } from './sharing.svelte'

// Whether this phone browses its own library or controls the computer that shared it. Kept apart from
// the control client so signing in can choose Control mode without loading the player.
const KEY = 'share.phone'
export const shareMode = $state({ mode: 'library' as ShareMode })

export function readShareMode() {
  shareMode.mode = readPreference(KEY) === 'control' ? 'control' : 'library'
}
export function rememberShareMode(mode: ShareMode) {
  writePreference(KEY, mode)
  shareMode.mode = mode
}
