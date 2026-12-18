// Existing profiles and saved queues keep the Spotify bridge and source identifier.
import { spotifyProvider } from './providers.svelte'
export type {
  ProviderBridge as SpotifyBridge,
  ProviderDevice as SpotifyDevice,
  ProviderStatus as SpotifyStatus,
} from './providers.svelte'
export const {
  state: spotify,
  bridge: spotifyBridge,
  init: initSpotify,
  refresh: refreshSpotifyLibrary,
  disconnect: disconnectSpotify,
  findDevices: refreshSpotifyDevices,
} = spotifyProvider
