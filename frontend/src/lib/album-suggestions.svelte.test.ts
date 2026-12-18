import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, cleanup } from 'vitest-browser-svelte'
import { createCatalogBridge, createFakeCatalogService, type CatalogBridge, type TrackSuggestion } from './catalog'
import AlbumSuggestions from './album-suggestions.svelte'

const T1 = 1000,
  T2 = 2000,
  SIZE = 4096,
  MB_SURE = 0.9
const policy = { analysisAllowed: true, network: 'none' } as const
const record = { album: 'Record', albumArtist: 'Band', artist: 'Band' }

async function setup(suggest: (title: string) => TrackSuggestion[], refreshing = () => false) {
  const service = createFakeCatalogService()
  await service.registerSource({
    id: 'folder-a',
    kind: 'local-folder',
    label: 'Music',
    evidenceClass: 'deterministic',
    licence: 'user',
    policy,
  })
  await service.registerSource({
    id: 'navidrome',
    kind: 'navidrome',
    label: 'Navidrome',
    evidenceClass: 'deterministic',
    licence: 'user',
    policy: { analysisAllowed: true, network: 'lan' },
  })
  const {
    albumIds: [albumId],
    assetIds,
  } = await service.ingestScan({
    sourceId: 'folder-a',
    providerSourceId: 'navidrome',
    observedAt: T1,
    rootAvailable: true,
    complete: true,
    files: [
      {
        path: 'record/one.flac',
        contentHash: 'hash-one',
        size: SIZE,
        track: 1,
        providerTrackId: 'song-one',
        providerAlbumId: 'nd-record',
        tags: { ...record, title: 'First' },
      },
      {
        path: 'record/two.flac',
        contentHash: 'hash-two',
        size: SIZE,
        track: 2,
        providerTrackId: 'song-two',
        providerAlbumId: 'nd-record',
        tags: { ...record, title: 'Second' },
      },
      {
        path: 'record/three.flac',
        contentHash: 'hash-three',
        size: SIZE,
        track: 3,
        providerTrackId: 'song-three',
        providerAlbumId: 'nd-record',
        tags: { ...record, title: 'Third' },
      },
    ],
  })
  let clock = T2
  const bridge: CatalogBridge = createCatalogBridge(service, {
    now: () => ++clock,
    suggestions: async ({ fields }) => ({ candidates: suggest(fields.title ?? ''), refreshing: refreshing() }),
  })
  const listeners = new Set<() => void>(),
    answers = new Set<(assetId: string) => void>()
  window.musicCatalog = {
    ...bridge,
    onChange: (callback) => {
      listeners.add(callback)
      return () => {
        listeners.delete(callback)
      }
    },
    onSuggestionsChange: (callback) => {
      answers.add(callback)
      return () => {
        answers.delete(callback)
      }
    },
  }
  render(AlbumSuggestions, { albumId, title: 'Record' })
  const titles = async () => (await bridge.catalogAlbum({ albumId })).album!.tracks.map((track) => track.title)
  return {
    bridge,
    albumId,
    assetIds,
    titles,
    changed: () => {
      for (const listener of [...listeners]) listener()
    },
    answered: () => {
      for (const listener of [...answers]) listener(assetIds[0])
    },
  }
}
const mb = (value: string): TrackSuggestion => ({
  field: 'title',
  value,
  sourceId: 'musicbrainz',
  label: 'MusicBrainz',
  confidence: MB_SURE,
})
const button = (label: string | RegExp) =>
  [...document.querySelectorAll('button')].find((item) =>
    typeof label === 'string' ? item.textContent?.trim() === label : label.test(item.textContent ?? ''),
  )!
const note = () => document.querySelector('#album-suggestions-note')?.textContent
afterEach(() => {
  cleanup()
  delete window.musicCatalog
})

describe('accepting every suggested field of an album', () => {
  it('reviews first, then writes one change set that one Undo takes back, leaving tracks without a suggestion alone', async () => {
    const { bridge, titles, assetIds } = await setup((title) =>
      title === 'Third' ? [] : [mb(`${title} (Remastered)`)],
    )
    await vi.waitFor(() => expect(button(/^Accept all suggested/).disabled).toBe(false))
    expect(button(/^Accept all suggested/).textContent?.trim()).toBe('Accept all suggested (2)')
    // The summary is a review: nothing is written until it is confirmed.
    button(/^Accept all suggested/).click()
    await vi.waitFor(() => expect(button('Accept 2 changes')).toBeTruthy())
    expect(document.querySelector('.total')?.textContent).toContain('2 fields on 2 tracks')
    expect(
      [...document.querySelectorAll('.summary li')].map((item) => item.querySelector('strong')?.textContent),
    ).toEqual(['First', 'Second'])
    expect(await titles()).toEqual(['First', 'Second', 'Third'])
    button('Accept 2 changes').click()
    await vi.waitFor(() => expect(note()).toContain('2 changes to 2 tracks saved as one change'))
    expect(await titles()).toEqual(['First (Remastered)', 'Second (Remastered)', 'Third'])
    expect([(await bridge.activity()).total, button(/^Accept all suggested/).disabled]).toEqual([1, true])
    // One Undo from Activity takes back all of it.
    const [{ id }] = (await bridge.activity()).entries
    expect(await bridge.undo({ id })).toEqual({ status: 'undone' })
    expect(await titles()).toEqual(['First', 'Second', 'Third'])
    expect(assetIds).toHaveLength(3)
  })

  it('is disabled with a reason when nothing is suggested, and cancelling writes nothing', async () => {
    const none = await setup(() => [])
    await vi.waitFor(() => expect(note()).toContain('No suggestions for this album'))
    expect(button(/^Accept all suggested/).disabled).toBe(true)
    cleanup()
    delete window.musicCatalog
    const some = await setup((title) => [mb(`${title}!`)])
    await vi.waitFor(() => expect(button(/^Accept all suggested/).disabled).toBe(false))
    button(/^Accept all suggested/).click()
    await vi.waitFor(() => expect(button('Cancel')).toBeTruthy())
    button('Cancel').click()
    await vi.waitFor(() => expect(document.querySelector('.summary')).toBeNull())
    expect([await some.titles(), (await some.bridge.activity()).total, (await none.bridge.activity()).total]).toEqual([
      ['First', 'Second', 'Third'],
      0,
      0,
    ])
  })

  it('keeps the review open through a background update, and does not write a value the user set by hand since', async () => {
    const { bridge, assetIds, titles, changed } = await setup((title) => [mb(`${title}!`)])
    await vi.waitFor(() => expect(button(/^Accept all suggested/).disabled).toBe(false))
    button(/^Accept all suggested/).click()
    await vi.waitFor(() => expect(button('Accept 3 changes')).toBeTruthy())
    // The user types their own title for one track elsewhere while the summary is open.
    await bridge.applyTrackReview({ assetId: assetIds[0], values: { title: 'Mine' } })
    button('Accept 3 changes').click()
    await vi.waitFor(() => expect(note()).toContain('2 changes to 2 tracks saved as one change'))
    expect(note()).toContain('1 change was left as it is: changed since you reviewed it.')
    expect(await titles()).toEqual(['Mine', 'Second!', 'Third!'])
    changed()
    await new Promise((resolve) => setTimeout(resolve, 0))
    // A background update replaced the list in place and left the message.
    expect(note()).toContain('saved as one change')
  })

  it('shows suggestions that arrive while it is open, but not under a summary the user is reading', async () => {
    let found = false,
      marks = '!'
    const { answered } = await setup(
      (title) => (found ? [mb(`${title}${marks}`)] : []),
      () => !found,
    )
    await vi.waitFor(() => expect(note()).toContain('No suggestions yet'))
    found = true
    answered()
    await vi.waitFor(() => expect(button(/^Accept all suggested/).disabled).toBe(false), { timeout: 3000 })
    button(/^Accept all suggested/).click()
    await vi.waitFor(() => expect(button('Accept 3 changes')).toBeTruthy())
    const shown = () => document.querySelector('.summary')?.textContent
    const reviewed = shown()
    marks = '?'
    answered()
    await new Promise((resolve) => setTimeout(resolve, 800))
    expect(shown()).toBe(reviewed)
    button('Cancel').click()
    // An answer already on its way when the summary opens waits too.
    const bridge = window.musicCatalog!,
      read = bridge.albumSuggestions
    let reply = () => {}
    const held = new Promise<void>((resolve) => {
        reply = resolve
      }),
      asked = vi.fn()
    bridge.albumSuggestions = async (request) => {
      const found = await read(request)
      asked()
      await held
      return found
    }
    await vi.waitFor(() => expect(asked).toHaveBeenCalled(), { timeout: 3000 })
    button(/^Accept all suggested/).click()
    await vi.waitFor(() => expect(shown()).toBe(reviewed))
    reply()
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(shown()).toBe(reviewed)
    bridge.albumSuggestions = read
    button('Cancel').click()
    await new Promise((resolve) => setTimeout(resolve, 800))
    button(/^Accept all suggested/).click()
    await vi.waitFor(() => expect(shown()).toContain('First?'))
  })
})
