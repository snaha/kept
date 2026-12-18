import { MediaQuery } from 'svelte/reactivity'

// Keep the same transport when a phone turns sideways.
export const phone = new MediaQuery(
  '(max-width: 700px), (pointer: coarse) and (max-height: 500px) and (max-width: 999px)',
)
export const mobileLibrary = $state({ searching: false, returnToSong: false })
