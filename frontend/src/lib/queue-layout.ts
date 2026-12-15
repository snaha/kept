import { MediaQuery } from 'svelte/reactivity'

// Leave enough room for both the transport and library controls beside the queue.
export const wideQueue = new MediaQuery('(min-width: 1000px)')
