import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, cleanup } from 'vitest-browser-svelte'
import { createCatalogBridge, createFakeCatalogService, type CatalogBridge, type TrackSuggestion } from './catalog'
import TrackReview from './track-review.svelte'

const T1 = 1000,
  T2 = 2000,
  SIZE = 4096,
  MB_SURE = 0.9
const policy = { analysisAllowed: true, network: 'none' } as const
const tags = { album: 'Record', albumArtist: 'Band', artist: 'Band', title: 'First' }

async function setup(suggest: () => Promise<TrackSuggestion[]>, target?: HTMLElement) {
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
    assetIds: [assetId],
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
        tags,
      },
    ],
  })
  let clock = T2
  const bridge: CatalogBridge = createCatalogBridge(service, { now: () => ++clock, suggestions: suggest })
  const listeners = new Set<() => void>()
  window.musicCatalog = {
    ...bridge,
    onChange: (callback) => {
      listeners.add(callback)
      return () => {
        listeners.delete(callback)
      }
    },
  }
  const close = vi.fn()
  const props = { assetId, title: 'First', onclose: close }
  render(TrackReview, target ? { props, target } : props)
  const shown = async () => (await service.getAsset({ assetId })).asset?.fields
  return {
    bridge,
    shown,
    close,
    changed: () => {
      for (const listener of [...listeners]) listener()
    },
  }
}
const field = (name: string) => document.querySelector<HTMLElement>(`fieldset[data-field=${name}]`)!
const options = (name: string) =>
  [...field(name).querySelectorAll<HTMLElement>('.option')].map((option) => [
    option.dataset.kind,
    option.querySelector('.value')?.textContent,
    option.querySelector('.who')?.textContent,
    option.querySelector('input')?.checked,
  ])
const button = (label: string) => [...document.querySelectorAll('button')].find((item) => item.textContent === label)!
const note = () => document.querySelector('.note')?.textContent
afterEach(() => {
  cleanup()
  delete window.musicCatalog
})

describe('reviewing a track against its sources', () => {
  it('shows where the sources disagree, applies a pick and a typed value as one change, and undoes a field', async () => {
    const { bridge, shown } = await setup(async () => [
      { field: 'title', value: 'First (Live)', sourceId: 'musicbrainz', label: 'MusicBrainz', confidence: MB_SURE },
    ])
    await vi.waitFor(() => expect(options('title')).toHaveLength(2))
    expect([field('title').dataset.agreement, field('artist').dataset.agreement]).toEqual(['disagree', 'single'])
    expect(options('title')).toEqual([
      ['service', 'First (Live)', 'MusicBrainz · 90% sure · Suggested', false],
      ['tags', 'First', 'File tags · 60% sure · Shown now', true],
    ])
    expect(button('Apply').disabled).toBe(true)
    // Picking the suggestion and typing an artist are drafts until Apply.
    field('title').querySelector<HTMLInputElement>('.option input')!.click()
    const own = field('artist').querySelector<HTMLInputElement>('input[type=text]')!
    own.value = 'Band Two'
    own.dispatchEvent(new Event('input', { bubbles: true }))
    await vi.waitFor(() => expect(button('Apply 2 changes')).toBeTruthy())
    expect((await shown())?.title.value).toBe('First')
    button('Apply 2 changes').click()
    await vi.waitFor(() =>
      expect(note()).toBe(
        'Title and Artist saved as one change. Undo brings back what was there. The file is untouched.',
      ),
    )
    expect([(await shown())?.title.value, (await shown())?.artist.value, (await bridge.activity()).total]).toEqual([
      'First (Live)',
      'Band Two',
      1,
    ])
    await vi.waitFor(() =>
      expect(options('title')[0]).toEqual(['user', 'First (Live)', 'MusicBrainz, You · 100% sure · Shown now', true]),
    )
    // Undo takes back one field of that change and leaves the other.
    field('title').querySelector<HTMLButtonElement>('button')!.click()
    await vi.waitFor(() => expect(note()).toBe('The earlier title is back.'))
    expect([(await shown())?.title.value, (await shown())?.artist.value]).toEqual(['First', 'Band Two'])
  })

  it('keeps a typed value through a background update, and says when a service could not be asked', async () => {
    const { changed, close } = await setup(async () => {
      throw new Error('offline')
    })
    await vi.waitFor(() =>
      expect(note()).toBe('Some services could not be asked. These are the sources Kept already has.'),
    )
    const own = field('title').querySelector<HTMLInputElement>('input[type=text]')!
    own.value = 'Mine'
    own.dispatchEvent(new Event('input', { bubbles: true }))
    changed()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect([own.value, options('title').map((option) => option[3]), button('Apply').disabled]).toEqual([
      'Mine',
      [false],
      false,
    ])
    button('Done').click()
    expect(close).toHaveBeenCalledOnce()
  })

  it('keeps a chosen suggestion in sight, as typed text, when its source no longer gives it', async () => {
    let found: TrackSuggestion[] = [
      { field: 'title', value: 'First (Live)', sourceId: 'musicbrainz', label: 'MusicBrainz', confidence: MB_SURE },
    ]
    const { changed } = await setup(async () => found)
    await vi.waitFor(() => expect(options('title')).toHaveLength(2))
    field('title').querySelector<HTMLInputElement>('.option input')!.click()
    await vi.waitFor(() => expect(button('Apply').disabled).toBe(false))
    found = []
    changed()
    await vi.waitFor(() => expect(options('title')).toHaveLength(1))
    expect([
      field('title').querySelector<HTMLInputElement>('input[type=text]')!.value,
      button('Apply').disabled,
    ]).toEqual(['First (Live)', false])
  })

  it('brings the end of the panel above the edge of a short view once the rows have arrived', async () => {
    // The view ends where the player bar starts: the panel is scrolled in its own view, and its end must clear that edge.
    const view = document.createElement('div')
    view.style.cssText = 'position:fixed;inset:0 0 60px;overflow-y:auto;'
    const filler = document.createElement('div'),
      host = document.createElement('div')
    filler.style.height = '300px'
    view.append(filler, host)
    document.body.append(view)
    await setup(
      async () => [
        { field: 'title', value: 'First (Live)', sourceId: 'musicbrainz', label: 'MusicBrainz', confidence: MB_SURE },
      ],
      host,
    )
    await vi.waitFor(() => expect(options('title')).toHaveLength(2))
    const panel = document.querySelector('.review')!
    await vi.waitFor(() =>
      expect(panel.getBoundingClientRect().bottom).toBeLessThanOrEqual(view.getBoundingClientRect().bottom),
    )
    view.remove()
  })

  it('keeps the answer of a save out of the review of the next track, and keeps what was typed while it was saved', async () => {
    const service = createFakeCatalogService()
    await service.registerSource({
      id: 'folder-a',
      kind: 'local-folder',
      label: 'Music',
      evidenceClass: 'deterministic',
      licence: 'user',
      policy,
    })
    const {
      assetIds: [one, two],
    } = await service.ingestScan({
      sourceId: 'folder-a',
      observedAt: T1,
      rootAvailable: true,
      complete: true,
      files: [
        { path: 'record/one.flac', contentHash: 'hash-one', size: SIZE, track: 1, tags },
        { path: 'record/two.flac', contentHash: 'hash-two', size: SIZE, track: 2, tags: { ...tags, title: 'Second' } },
      ],
    })
    let clock = T2,
      release = () => {}
    const bridge = createCatalogBridge(service, { now: () => ++clock })
    // Each save waits until the test lets it answer.
    const hold = () =>
      new Promise<void>((resolve) => {
        release = resolve
      })
    window.musicCatalog = {
      ...bridge,
      applyTrackReview: async (request) => {
        await hold()
        return bridge.applyTrackReview(request)
      },
      onChange: () => () => {},
    }
    const text = (name: string) => field(name).querySelector<HTMLInputElement>('input[type=text]')!
    const type = (name: string, value: string) => {
      text(name).value = value
      text(name).dispatchEvent(new Event('input', { bubbles: true }))
    }
    const title = async (assetId: string) => (await service.getAsset({ assetId })).asset?.fields.title.value
    const view = render(TrackReview, { assetId: one, title: 'First', onclose: () => {} })
    await vi.waitFor(() => expect(options('title')).toHaveLength(1))

    // A second field typed while the first is saved is still a draft afterwards.
    type('title', 'First (Live)')
    await vi.waitFor(() => expect(button('Apply').disabled).toBe(false))
    button('Apply').click()
    type('artist', 'Band Two')
    release()
    await vi.waitFor(() =>
      expect(note()).toBe('Title saved as one change. Undo brings back what was there. The file is untouched.'),
    )
    expect([await title(one), text('artist').value, button('Apply').disabled]).toEqual([
      'First (Live)',
      'Band Two',
      false,
    ])

    // The user opens the next track before a save of the first has answered, and types there.
    type('title', 'First (Mono)')
    await vi.waitFor(() => expect(button('Apply 2 changes').disabled).toBe(false))
    button('Apply 2 changes').click()
    await view.rerender({ assetId: two, title: 'Second', onclose: () => {} })
    await vi.waitFor(() => expect(options('title').map((option) => option[1])).toEqual(['Second']))
    type('title', 'Second (Live)')
    release()
    await vi.waitFor(async () => expect(await title(one)).toBe('First (Mono)'))
    await new Promise((resolve) => setTimeout(resolve))
    expect([
      note(),
      text('title').value,
      options('title').map((option) => option[1]),
      button('Apply').disabled,
    ]).toEqual(['', 'Second (Live)', ['Second'], false])

    // Back on the first track: a save started before the switch is not this review's either.
    type('title', 'Second (Mono)')
    button('Apply').click()
    await view.rerender({ assetId: one, title: 'First', onclose: () => {} })
    await view.rerender({ assetId: two, title: 'Second', onclose: () => {} })
    await vi.waitFor(() => expect(options('title').map((option) => option[1])).toEqual(['Second']))
    type('title', 'Typed again')
    release()
    await vi.waitFor(async () => expect(await title(two)).toBe('Second (Mono)'))
    await new Promise((resolve) => setTimeout(resolve))
    expect([note(), text('title').value, button('Apply').disabled]).toEqual(['', 'Typed again', false])

    // A draft typed while an Undo runs stays. Closing the panel while a save runs leaves nothing behind.
    let undone = () => {}
    window.musicCatalog = {
      ...window.musicCatalog!,
      undoField: async (request) => {
        await new Promise<void>((resolve) => {
          undone = resolve
        })
        return bridge.undoField(request)
      },
    }
    await view.rerender({ assetId: one, title: 'First', onclose: () => {} })
    await vi.waitFor(() => expect(field('title').querySelector<HTMLButtonElement>('button')!.disabled).toBe(false))
    field('title').querySelector<HTMLButtonElement>('button')!.click()
    type('title', 'Typed during undo')
    undone()
    await vi.waitFor(async () => expect(await title(one)).toBe('First (Live)'))
    await vi.waitFor(() => expect(note()).toBe('The earlier title is back.'))
    expect(text('title').value).toBe('Typed during undo')
    button('Apply').click()
    await view.unmount()
    release()
    await vi.waitFor(async () => expect(await title(one)).toBe('Typed during undo'))
  })

  it('does not send a failed save again once its review is over, so it cannot replace a newer one', async () => {
    const service = createFakeCatalogService()
    await service.registerSource({
      id: 'folder-a',
      kind: 'local-folder',
      label: 'Music',
      evidenceClass: 'deterministic',
      licence: 'user',
      policy,
    })
    const {
      assetIds: [one, two],
    } = await service.ingestScan({
      sourceId: 'folder-a',
      observedAt: T1,
      rootAvailable: true,
      complete: true,
      files: [
        { path: 'record/one.flac', contentHash: 'hash-one', size: SIZE, track: 1, tags },
        { path: 'record/two.flac', contentHash: 'hash-two', size: SIZE, track: 2, tags: { ...tags, title: 'Second' } },
      ],
    })
    let clock = T2,
      fail = () => {}
    const bridge = createCatalogBridge(service, { now: () => ++clock })
    const sent: string[] = []
    // The first save fails when the test says so; the others go through.
    window.musicCatalog = {
      ...bridge,
      onChange: () => () => {},
      applyTrackReview: async (request) => {
        sent.push(request.values.title ?? '')
        if (sent.length === 1)
          await new Promise<void>((_, reject) => {
            fail = () => reject(new Error('lost'))
          })
        return bridge.applyTrackReview(request)
      },
    }
    const text = () => field('title').querySelector<HTMLInputElement>('input[type=text]')!
    const type = (value: string) => {
      text().value = value
      text().dispatchEvent(new Event('input', { bubbles: true }))
    }
    const view = render(TrackReview, { assetId: one, title: 'First', onclose: () => {} })
    await vi.waitFor(() => expect(options('title')).toHaveLength(1))
    type('Older')
    await vi.waitFor(() => expect(button('Apply').disabled).toBe(false))
    button('Apply').click()
    await view.rerender({ assetId: two, title: 'Second', onclose: () => {} })
    await view.rerender({ assetId: one, title: 'First', onclose: () => {} })
    await vi.waitFor(() => expect(options('title').map((option) => option[1])).toEqual(['First']))
    type('Newer')
    await vi.waitFor(() => expect(button('Apply').disabled).toBe(false))
    button('Apply').click()
    await vi.waitFor(async () =>
      expect((await service.getAsset({ assetId: one })).asset?.fields.title.value).toBe('Newer'),
    )
    fail()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect([sent, (await service.getAsset({ assetId: one })).asset?.fields.title.value]).toEqual([
      ['Older', 'Newer'],
      'Newer',
    ])
  })
})
