import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { render, cleanup } from 'vitest-browser-svelte'
import { createRawSnippet, tick } from 'svelte'
import type { SubsonicAPI } from 'subsonic-api'
import { session } from './api.svelte'
import { catalogSearch, disposeCatalogSearch, startCatalogSearch } from './catalog-search.svelte'
import CatalogSearch from './CatalogSearch.svelte'
import { spotify, type SpotifyBridge } from './spotify.svelte'
import type { SpotifySearchResult } from './spotify-track'
import type { Collection } from './music'

const SEARCH_SETTLED_MS = 600
const SPOTIFY_QUERY_LIMIT = 200
const RESULT = (id: string, title: string): SpotifySearchResult => ({
  id,
  title,
  artist: 'Fixture artist',
  album: 'Fixture album',
  duration: 200,
})
const FIRST = RESULT('keptSpotifySearch0001', 'Fixture moon song')
const SECOND = RESULT('keptSpotifySearch0002', 'Fixture moon dance')
const initialApi = session.api

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}
const settle = () => new Promise((resolve) => setTimeout(resolve, SEARCH_SETTLED_MS))
const renderSearch = () => {
  const card = createRawSnippet((tile: () => Collection) => ({ render: () => `<div>${tile().title}</div>` }))
  return render(CatalogSearch, {
    scope: 'All sources',
    broaderSearch: false,
    kind: 'all',
    top: 0,
    card,
    onartist: () => {},
    onclear: () => {},
  })
}

let search: ReturnType<typeof vi.fn<SpotifyBridge['search']>>
beforeEach(() => {
  expect(session.api, 'no local server is signed in, so only Spotify answers').toBeFalsy()
  Object.assign(spotify, { connected: true, account: 'fixture-account', signingOut: false })
  spotify.info.queryLimit = SPOTIFY_QUERY_LIMIT
  search = vi.fn(async () => ({ tracks: [FIRST, SECOND] }))
  vi.stubGlobal('musicProviders', { spotify: { search } })
})
afterEach(() => {
  cleanup()
  disposeCatalogSearch()
  session.api = initialApi
  Object.assign(spotify, { connected: false, account: '' })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('signed in and online, the library search also asks Spotify once typing settles', async () => {
  for (const query of ['m', 'mo', 'moo', 'moon']) startCatalogSearch(query, 'all')
  await vi.waitFor(() =>
    expect(catalogSearch.providerResults[0].tracks.map((track) => track.rawId)).toEqual([FIRST.id, SECOND.id]),
  )
  expect(search.mock.calls).toEqual([['moon', undefined]])
  expect(
    catalogSearch.providerResults[0].tracks.every(
      (track) => track.source === 'spotify' && track.catalogRef?.kind === 'spotify',
    ),
  ).toBe(true)
  expect(catalogSearch.providerLoading).toBe(false)
})

test('a local refresh of the same query neither cancels nor repeats the Spotify request', async () => {
  const answer = deferred<{ tracks: SpotifySearchResult[] }>()
  search.mockImplementation(() => answer.promise)
  startCatalogSearch('moon', 'all')
  await vi.waitFor(() => expect(search).toHaveBeenCalledTimes(1))
  startCatalogSearch('moon', 'all') // a scan bumped the library revision
  answer.resolve({ tracks: [FIRST] })
  await vi.waitFor(() =>
    expect(catalogSearch.providerResults[0].tracks.map((track) => track.rawId)).toEqual([FIRST.id]),
  )
  await settle()
  expect(search).toHaveBeenCalledTimes(1)
})

test('a late answer for an abandoned query never replaces the current one', async () => {
  const old = deferred<{ tracks: SpotifySearchResult[] }>()
  search.mockImplementationOnce(() => old.promise).mockImplementationOnce(async () => ({ tracks: [SECOND] }))
  startCatalogSearch('moon', 'all')
  await vi.waitFor(() => expect(search).toHaveBeenCalledTimes(1))
  startCatalogSearch('moon dance', 'all')
  await vi.waitFor(() =>
    expect(catalogSearch.providerResults[0].tracks.map((track) => track.rawId)).toEqual([SECOND.id]),
  )
  old.resolve({ tracks: [FIRST] })
  await settle()
  expect(catalogSearch.providerResults[0].tracks.map((track) => track.rawId)).toEqual([SECOND.id])
})

test('Spotify stays out when signed out, offline or browsing local music only', async () => {
  spotify.connected = false
  startCatalogSearch('moon', 'all')
  spotify.connected = true
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  startCatalogSearch('moon dance', 'all')
  vi.restoreAllMocks()
  startCatalogSearch('moon light', 'local')
  await settle()
  expect(search).not.toHaveBeenCalled()
  expect(catalogSearch.providerResults).toEqual([])
  expect(catalogSearch.providerLoading).toBe(false)
})

test('same-query local refresh preserves the Spotify failure and the Retry button asks again', async () => {
  search.mockRejectedValueOnce(new Error('Spotify is rate limiting requests.'))
  startCatalogSearch('moon', 'all')
  const results = renderSearch()
  await expect.element(results.getByRole('alert')).toHaveTextContent(/Spotify.*rate limiting/)
  startCatalogSearch('moon', 'all') // a scan bumped the library revision
  await settle()
  expect(search).toHaveBeenCalledTimes(1)
  await expect.element(results.getByRole('alert')).toHaveTextContent(/Spotify.*rate limiting/)
  startCatalogSearch('moon', 'local')
  await expect.element(results.getByRole('alert')).not.toBeInTheDocument()
  startCatalogSearch('moon', 'all')
  await expect.element(results.getByRole('alert')).toHaveTextContent(/Spotify.*rate limiting/)
  await results.getByRole('button', { name: 'Retry search' }).click()
  await vi.waitFor(() => expect(catalogSearch.providerResults[0].tracks).toHaveLength(2))
  expect(search).toHaveBeenCalledTimes(2)
  await expect.element(results.getByRole('alert')).not.toBeInTheDocument()
})

test('changing the Spotify account retries the same query after a failure', async () => {
  search.mockRejectedValueOnce(new Error('Fixture account cannot search'))
  startCatalogSearch('moon', 'all')
  await vi.waitFor(() => expect(catalogSearch.providerResults[0].error).toContain('Fixture account cannot search'))
  spotify.account = 'fixture-other-account'
  startCatalogSearch('moon', 'all')
  await vi.waitFor(() => expect(catalogSearch.providerResults[0].tracks).toHaveLength(2))
  expect(search.mock.calls).toEqual([
    ['moon', undefined],
    ['moon', undefined],
  ])
  expect(catalogSearch.providerResults[0].error).toBe('')
})

test('an overlong query reaches local search in full and offers no Spotify Retry', async () => {
  search.mockRejectedValueOnce(new Error('Enter a search of up to 200 characters.'))
  const search3 = vi.fn(async () => ({ status: 'ok', searchResult3: {} }))
  session.api = { search3, getPlaylists: async () => ({ status: 'ok', playlists: {} }) } as unknown as SubsonicAPI
  const results = renderSearch()
  const query = 'z'.repeat(SPOTIFY_QUERY_LIMIT + 1)
  startCatalogSearch(query, 'all')
  await vi.waitFor(() => expect(search3).toHaveBeenCalledWith(expect.objectContaining({ query })))
  await settle()
  expect(search).not.toHaveBeenCalled()
  await expect.element(results.getByRole('button', { name: 'Retry search' })).not.toBeInTheDocument()
})

test('Spotify songs render in their own section, labelled, with play and queue actions', async () => {
  startCatalogSearch('moon', 'all')
  await vi.waitFor(() => expect(catalogSearch.providerResults[0].tracks).toHaveLength(2))
  renderSearch()
  await tick()
  const section = document.querySelector('[aria-label="Spotify song results"]')!
  expect(section.querySelector('h2')?.textContent).toContain('On Spotify')
  expect([...section.querySelectorAll('.song-source')].map((label) => label.textContent)).toEqual([
    'Spotify',
    'Spotify',
  ])
  expect(section.querySelector(`[aria-label="Play ${FIRST.title}"]`)).not.toBeNull()
  expect(section.querySelector(`[aria-label="Add ${FIRST.title} to queue"]`)).not.toBeNull()
  expect(document.querySelector('header p')?.textContent).toContain('Your music and Spotify')
})

test('switching to Kept cancels a pending provider search', async () => {
  startCatalogSearch('moon', 'all')
  startCatalogSearch('moon', 'local')
  await settle()
  expect(search).not.toHaveBeenCalled()
})

test('filtered discovery pages remain traversable and retry preserves earlier songs', async () => {
  const offset = 10
  search
    .mockResolvedValueOnce({ tracks: [], next: offset })
    .mockResolvedValueOnce({ tracks: [FIRST], next: offset * 2 })
    .mockRejectedValueOnce(new Error('page offline'))
    .mockResolvedValueOnce({ tracks: [FIRST, SECOND] })
  startCatalogSearch('moon', 'spotify')
  const result = catalogSearch.providerResults[0]
  await vi.waitFor(() => expect(result.next).toBe(offset))
  const ui = renderSearch()
  await ui.getByRole('button', { name: 'More from Spotify' }).click()
  await vi.waitFor(() => expect(result.tracks).toHaveLength(1))
  result.more()
  await vi.waitFor(() => expect(result.error).toContain('page offline'))
  expect(result.tracks[0].rawId).toBe(FIRST.id)
  result.retry()
  await vi.waitFor(() => expect(result.tracks).toHaveLength(2))
  expect(search.mock.calls.map(([, cursor]) => cursor)).toEqual([undefined, offset, offset * 2, offset * 2])
  expect(result.next).toBeUndefined()
})

test('offline live search explains why there are no results', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  startCatalogSearch('moon', 'spotify')
  const ui = renderSearch()
  await expect.element(ui.getByText(/Offline. Showing loaded library tracks/)).toBeVisible()
  expect(search).not.toHaveBeenCalled()
})

test('a provider cooldown survives edits and enables retry when its deadline expires', async () => {
  const delay = 2 * SEARCH_SETTLED_MS
  search.mockResolvedValueOnce({ retryAfterMs: delay })
  startCatalogSearch('moon', 'spotify')
  const results = renderSearch()
  const retry = results.getByRole('button', { name: 'Retry search' })
  await expect.element(results.getByRole('alert')).toHaveTextContent(/Spotify live search paused.*Retry after/)
  await expect.element(retry).toBeDisabled()
  startCatalogSearch('moon song', 'spotify')
  await settle()
  expect(search).toHaveBeenCalledTimes(1)
  await expect.element(retry).toBeEnabled()
  await retry.click()
  await vi.waitFor(() => expect(search).toHaveBeenLastCalledWith('moon song', undefined))
  await expect.element(results.getByRole('alert')).not.toBeInTheDocument()
})

test('library-first search waits for an explicit catalog request and resets on edits', async () => {
  spotify.info.manualSearch = true
  try {
    startCatalogSearch('moon', 'spotify')
    const results = renderSearch()
    const action = results.getByRole('button', { name: 'Search all of Spotify' })
    await expect.element(action).toBeVisible()
    await settle()
    expect(search).not.toHaveBeenCalled()
    await action.click()
    await vi.waitFor(() => expect(catalogSearch.providerCount).toBe(2))
    startCatalogSearch('moon', 'spotify')
    expect(search).toHaveBeenCalledOnce()
    startCatalogSearch('moon dance', 'spotify')
    await expect.element(action).toBeVisible()
    expect(catalogSearch.providerCount).toBe(0)
    await settle()
    expect(search).toHaveBeenCalledOnce()
  } finally {
    delete spotify.info.manualSearch
  }
})

test('explicit search keeps loaded rows and cursor through an offline transition', async () => {
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  spotify.info.manualSearch = true
  try {
    search.mockResolvedValueOnce({ tracks: [FIRST], next: 1 }).mockResolvedValueOnce({ tracks: [SECOND] })
    startCatalogSearch('moon', 'spotify')
    const result = catalogSearch.providerResults[0]
    result.requestCatalog()
    await vi.waitFor(() => expect(result.next).toBe(1))
    online.mockReturnValue(false)
    startCatalogSearch('moon', 'spotify')
    result.more()
    expect(result.tracks.map((track) => track.rawId)).toEqual([FIRST.id])
    online.mockReturnValue(true)
    startCatalogSearch('moon', 'spotify')
    expect(search).toHaveBeenCalledOnce()
    expect(result.next).toBe(1)
    result.more()
    await vi.waitFor(() => expect(result.tracks.map((track) => track.rawId)).toEqual([FIRST.id, SECOND.id]))
    expect(search).toHaveBeenLastCalledWith('moon', 1)
  } finally {
    delete spotify.info.manualSearch
  }
})

test('a superseded rate limit protects the new query but not a new account', async () => {
  const first = deferred<{ retryAfterMs: number }>()
  search.mockReturnValueOnce(first.promise)
  startCatalogSearch('moon', 'spotify')
  await settle()
  startCatalogSearch('moon song', 'spotify')
  first.resolve({ retryAfterMs: SEARCH_SETTLED_MS * 4 })
  await settle()
  const result = catalogSearch.providerResults[0]
  expect(result.cooling).toBe(true)
  expect(result.error).toBeTruthy()
  expect(result.loading).toBe(false)
  expect(search).toHaveBeenCalledOnce()
  spotify.account = 'another-fixture'
  startCatalogSearch('moon song', 'spotify')
  await settle()
  expect(result.cooling).toBe(false)
  expect(search).toHaveBeenCalledTimes(2)
})
