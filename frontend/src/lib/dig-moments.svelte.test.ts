import { nativeSound } from './native-sound'
import { afterEach, it, expect, vi } from 'vitest'
import { render, cleanup } from 'vitest-browser-svelte'
import { mount, tick, unmount } from 'svelte'
import Timeline from './musical-timeline.svelte'
import {
  waitingForSound,
  soundEta,
  soundGrid,
  moment,
  rangeOf,
  type Hit,
  type SoundMatches,
  type MomentBridge,
} from './moments'
import Grid from './Grid.svelte'
import { dig } from './discovery.svelte'
import DigMoments from './dig-moments.svelte'
import { player } from './player.svelte'
import type { Track } from './music'

const END = 32.75
const hit: Hit = {
  id: 'a',
  album: 'Collection',
  albumId: 'album',
  title: 'Result',
  artist: 'Artist',
  duration: 90,
  at: 20,
}
const track: Track = {
  id: 'local:track:b',
  rawId: 'b',
  title: 'Source',
  available: true,
  source: 'local',
  cover: '',
  queueEntryId: 'occurrence',
}
const matches: SoundMatches = {
  ranges: {
    a: [
      [20, 30],
      [50, 70],
    ],
  },
  albumMatches: { album: 1 },
  songs: [{ ...hit, at: 0 }],
  sections: [{ ...hit, title: 'Result passage' }],
}
const bridge = (): MomentBridge => ({
  status: async () => true,
  search: vi.fn(async () => matches),
  analyze: vi.fn(async () => ({ vocals: true, drums: false })),
  timeline: async () => ({ duration: 90, points: [20, 40], traits: [[0, 1, 2]], wave: [1, 2], bpm: 0, apple: false }),
})
const button = (text: string) =>
  [...document.querySelectorAll('button')].find((node) => node.textContent?.trim() === text)!
afterEach(() => {
  cleanup()
  dig.open = false
  player.queue = []
  player.index = -1
  player.time = 0
})
it('captures only the elapsed portion at early pauses and ignores nonlocal playback', () => {
  expect(rangeOf(2)).toBe('0:00 – 0:02')
  expect(rangeOf(END)).toBe('0:17 – 0:32')
  expect(moment(track, 0)).toBeUndefined()
  expect(moment({ ...track, source: 'spotify' }, END)).toBeUndefined()
})
it('keeps the paused reference fixed through text refinement and leaves the queue in place', async () => {
  const api = bridge()
  player.queue = [track]
  player.index = 0
  player.time = END
  render(DigMoments, { bridge: api, seed: moment(track, END) })
  await tick()
  expect(api.search).toHaveBeenCalledWith('', 'b', END, undefined, undefined)
  player.time = 2
  const input = document.querySelector<HTMLInputElement>('input[type=search]')!
  input.value = 'soft brass'
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await tick()
  document.querySelector<HTMLButtonElement>('[aria-label="Search"]')!.click()
  await tick()
  expect(api.search).toHaveBeenLastCalledWith('soft brass', 'b', END, undefined, undefined)
  expect(api.analyze).not.toHaveBeenCalled()
  button('Analyze with MOSS').click()
  await tick()
  expect(api.analyze).toHaveBeenCalledWith('b', 2)
  expect(player.song?.queueEntryId).toBe('occurrence')
  expect(player.playing).toBe(false)
})
it('keeps the native occurrence, asset and cover distinct in sound results', async () => {
  const song = { ...hit, occurrence: 'item-ref', coverArt: 'cover-ref' }
  const api = { ...bridge(), native: true, search: async () => ({ ...matches, songs: [song] }) }
  vi.stubGlobal('desktop', { rustEngine: true })
  const panel = mount(DigMoments, { target: document.body, props: { bridge: api } })
  try {
    await tick()
    button('Quiet piano with strings').click()
    await vi.waitFor(() =>
      expect(panel.songs()[0]).toMatchObject({
        id: 'local:track:item-ref',
        catalogRef: { kind: 'asset', id: 'a' },
        coverId: 'cover-ref',
      }),
    )
  } finally {
    await unmount(panel)
    vi.unstubAllGlobals()
  }
})
it('does not replace a newer search with a late reply', async () => {
  const api = bridge()
  let resolve: (hits: SoundMatches) => void = () => {}
  const slow = new Promise<SoundMatches>((done) => (resolve = done))
  api.search = vi.fn().mockReturnValueOnce(slow).mockResolvedValueOnce(matches)
  render(DigMoments, { bridge: api, bySection: true })
  button('Warm acoustic guitar').click()
  button('Dreamy synthesizers').click()
  await tick()
  resolve({ ...matches, songs: [], sections: [{ ...hit, title: 'Old result' }] })
  await tick()
  await tick()
  expect(document.body.textContent).toContain('Result')
  expect(document.body.textContent).not.toContain('Old result')
})

it('opens By sound first and restores the search after switching to By mood & energy', async () => {
  const api = bridge()
  dig.open = true
  render(Grid, {
    tiles: [
      {
        id: 'local:album:album',
        rawId: 'album',
        source: 'local',
        kind: 'album',
        title: 'Collection',
        sub: 'Artist',
        cover: '',
        count: 1,
        available: true,
      },
    ],
    hidden: false,
    onpick: () => {},
    moments: api,
  })
  await tick()
  const sound = button('By sound')
  const mood = button('By mood & energy')
  expect(sound.closest('aside')).toBeTruthy()
  expect(sound.getAttribute('aria-expanded')).toBe('true')
  expect(mood.getAttribute('aria-expanded')).toBe('false')
  button('Quiet piano with strings').click()
  await tick()
  await vi.waitFor(() => expect(document.querySelector('.dig-count')?.textContent?.trim()).toBe('1 song'))
  expect(document.querySelector('[data-track-id="local:track:a"]')).toBeTruthy()
  expect(document.querySelector('.sound-dig')).toBeNull()
  const display = document.querySelector<HTMLButtonElement>('[aria-label="Display"]')!
  display.click()
  await tick()
  sound.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
  await tick()
  expect(display.getAttribute('aria-expanded')).toBe('false')
  display.click()
  await tick()
  document.querySelectorAll<HTMLButtonElement>('.sound-options button')[1].click()
  await tick()
  expect(display.getAttribute('aria-expanded')).toBe('false')
  expect(document.querySelector('.sound-dig')?.textContent).toContain('Result passage')
  expect(document.querySelector('.sound-dig')?.textContent).toContain('0:20')
  mood.click()
  await tick()
  expect(sound.getAttribute('aria-expanded')).toBe('false')
  expect(mood.getAttribute('aria-expanded')).toBe('true')
  expect(document.querySelector('.sound-dig')).toBeNull()
  sound.click()
  await tick()
  expect(document.querySelector<HTMLInputElement>('#sound-controls input')?.value).toBe('Quiet piano with strings')
  expect(document.querySelector('.sound-dig')).toBeTruthy()
  display.click()
  await tick()
  document.querySelector<HTMLButtonElement>('.sound-options button')!.click()
  await tick()
  expect(document.querySelector('.sound-dig')).toBeNull()
  expect(document.querySelector('[data-track-id="local:track:a"]')).toBeTruthy()
  expect(api.search).toHaveBeenCalledTimes(1)
})
it('can rank by sound preferences alone and clear them', async () => {
  const api = bridge()
  render(DigMoments, { bridge: api })
  button('Advanced').click()
  await tick()
  const input = document.querySelector<HTMLInputElement>('#sound-advanced input')!
  input.value = '-100'
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await tick()
  button('Apply').click()
  await tick()
  expect(api.search).toHaveBeenCalledWith('', undefined, undefined, [-1, 0, 0], undefined)
  button('Clear').click()
  await tick()
  expect(input.value).toBe('0')
  expect(document.querySelector('.sound-dig')).toBeNull()
})

it('opens the current timeline from Display and dismisses Display before leaving Dig', async () => {
  const api = bridge()
  player.queue = [track]
  player.index = 0
  player.time = END
  dig.open = true
  render(Grid, { tiles: [], hidden: false, onpick: () => {}, moments: api })
  await tick()
  const display = document.querySelector<HTMLButtonElement>('[aria-label="Display"]')!
  display.click()
  await tick()
  display.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  await tick()
  expect(display.getAttribute('aria-expanded')).toBe('false')
  expect(dig.open).toBe(true)
  display.click()
  await tick()
  document.querySelectorAll<HTMLButtonElement>('.sound-options button')[1].click()
  await tick()
  expect(document.querySelector('[aria-label="Musical timeline"]')).toBeTruthy()
  expect(api.search).not.toHaveBeenCalled()
  expect(player.song?.queueEntryId).toBe('occurrence')
  expect(player.time).toBe(END)
})

it('groups only a strict album majority of at least four, preserving the highest ranked song and aliases', () => {
  const album = {
    id: 'catalog',
    aliases: ['local:album:one'],
    kind: 'album' as const,
    source: 'local' as const,
    rawId: 'one',
    title: 'Collection',
    sub: 'Artist',
    cover: '',
    count: 7,
    available: true,
  }
  const group = (count: number, total: number) => {
    const songs = Array.from({ length: count }, (_, index) => ({
      ...track,
      id: String(index),
      albumInfo: { ...album, count: total },
    }))
    return soundGrid([songs[0], track, ...songs.slice(1)], { 'local:album:one': count }).map((item) => item.id)
  }
  expect(group(3, 5)).toEqual(['0', track.id, '1', '2'])
  expect(group(4, 8)).toEqual(['0', track.id, '1', '2', '3'])
  expect(group(4, 7)).toEqual(['catalog', '0', track.id])
})

it('shows matching airtime and jumps to each matching start independently of normal seeking', async () => {
  const onjump = vi.fn()
  const onseek = vi.fn()
  render(Timeline, { bridge: bridge(), id: 'a', at: END, onjump, onseek, ranges: matches.ranges.a })
  await vi.waitFor(() => expect(document.querySelector('.matches')?.textContent).toContain('33%'))
  expect(document.querySelector('.matches')?.textContent).toContain('0:30 of 1:30')
  document.querySelector<HTMLButtonElement>('[aria-label="Next match"]')!.click()
  expect(onjump).toHaveBeenLastCalledWith(50)
  document.querySelector<HTMLButtonElement>('.rail button')!.click()
  expect(onjump).toHaveBeenLastCalledWith(20)
  expect(onseek).not.toHaveBeenCalled()
})

it('shows coverage and album counts, reranking both views without another search', async () => {
  const api = bridge()
  const alternate = { ...hit, id: 'c', title: 'Alternate', at: 0 }
  api.search = vi.fn().mockResolvedValue({
    ...matches,
    albumMatches: { album: 4 },
    consistentSongs: [alternate],
    peakSongs: [{ ...hit, at: 0 }],
    ranges: { ...matches.ranges, c: [[0, 90]] },
    consistentSections: [alternate],
  })
  dig.open = true
  render(Grid, {
    tiles: [
      {
        id: 'local:album:album',
        rawId: 'album',
        source: 'local',
        kind: 'album',
        title: 'Collection',
        sub: 'Artist',
        cover: '',
        count: 7,
        available: true,
      },
    ],
    hidden: false,
    onpick: () => {},
    moments: api,
  })
  await tick()
  button('Quiet piano with strings').click()
  await tick()
  await tick()
  expect(document.querySelector('.match-badge')?.textContent).toBe('4/7')
  expect(document.querySelector('.match-preview strong')?.textContent).toBe('33%')
  expect(document.querySelectorAll('.mini-timeline i')).toHaveLength(2)
  const display = document.querySelector<HTMLButtonElement>('[aria-label="Display"]')!
  async function sort(label: string) {
    display.click()
    await tick()
    button(label).click()
    await tick()
    expect(display.getAttribute('aria-expanded')).toBe('false')
  }
  await sort('Most consistent')
  expect(document.querySelector('.match-preview strong')?.textContent).toBe('100%')
  expect(document.querySelector('[data-track-id="local:track:c"]')).toBeTruthy()
  await sort('Best passage')
  expect(document.querySelector('[data-track-id="local:track:a"]')).toBeTruthy()
  display.click()
  await tick()
  document.querySelectorAll<HTMLButtonElement>('.sound-options button')[1].click()
  await tick()
  await sort('Most consistent')
  expect(document.querySelector('.hit .name')?.textContent).toContain('Alternate')
  expect(api.search).toHaveBeenCalledTimes(1)
})

it('holds the scrub position through playback updates and commits it once', async () => {
  const end = 60
  const props = { bridge: bridge(), id: 'a', at: END, onjump: vi.fn(), onseek: vi.fn() }
  const view = render(Timeline, props)
  await vi.waitFor(() => expect(document.querySelector('input[aria-label="Seek through timeline"]')).toBeTruthy())
  const slider = document.querySelector<HTMLInputElement>('input[aria-label="Seek through timeline"]')!
  slider.dispatchEvent(new PointerEvent('pointerdown'))
  slider.valueAsNumber = end
  slider.dispatchEvent(new Event('input', { bubbles: true }))
  await view.rerender({ at: END + 1 })
  expect(slider.isConnected).toBe(true)
  expect(slider.getAttribute('aria-valuetext')).toBe('1:00')
  expect(slider.valueAsNumber).toBe(end)
  slider.dispatchEvent(new Event('change', { bubbles: true }))
  expect(props.onseek).toHaveBeenCalledExactlyOnceWith(end)
})

it('opens a passage at its start and uses its end for backward-looking analysis', async () => {
  const api = bridge()
  render(DigMoments, { bridge: api, bySection: true })
  button('Warm acoustic guitar').click()
  await tick()
  button('Timeline').click()
  await vi.waitFor(() => expect(document.querySelector('input[aria-label="Seek through timeline"]')).toBeTruthy())
  const slider = document.querySelector<HTMLInputElement>('input[aria-label="Seek through timeline"]')!
  expect(slider.valueAsNumber).toBe(hit.at)
  button('Analyze with MOSS').click()
  expect(api.analyze).toHaveBeenCalledWith(hit.id, matches.ranges.a[0][1])
})

it('keeps focus and the typed phrase when the paired Mac goes offline', async () => {
  const api = bridge()
  const link = $state({ paired: true, online: true, indexed: true })
  render(DigMoments, { bridge: { ...api, savedPrompts: ['Soft harmonies'], mac: () => link } })
  const field = document.querySelector<HTMLInputElement>('[aria-label="Describe a sound"]')!
  field.focus()
  field.value = 'bright plucked strings'
  field.dispatchEvent(new Event('input', { bubbles: true }))
  link.online = false
  await tick()
  expect(document.activeElement).toBe(field)
  expect(field.value).toBe('bright plucked strings')
  field.form!.requestSubmit()
  expect(api.search).not.toHaveBeenCalled()
  link.online = true
  await tick()
  field.form!.requestSubmit()
  await vi.waitFor(() => expect(api.search).toHaveBeenCalledOnce())
})

it('offers only indexed sounds without a connected encoder', async () => {
  const api = bridge()
  const prompt = 'Soft harmonies'
  render(DigMoments, { bridge: { ...api, savedPrompts: [prompt], analyze: undefined }, bySection: true })
  expect(document.querySelector('[aria-label="Describe a sound"]')).toBeFalsy()
  const trigger = document.querySelector<HTMLButtonElement>('[aria-label="Saved sounds"]')!
  trigger.focus()
  trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await vi.waitFor(() => expect(document.querySelector('[role=option]')).toBeTruthy())
  const option = document.querySelector<HTMLElement>('[role=option]')!
  option.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'mouse' }))
  await vi.waitFor(() => expect(api.search).toHaveBeenCalledWith(prompt, undefined, undefined, undefined, undefined))
  await vi.waitFor(() => expect(button('Timeline')).toBeTruthy())
  button('Timeline').click()
  await tick()
  expect(document.body.textContent).toContain('More like this section')
  expect(document.body.textContent).not.toContain('MOSS')
})

it('opens small libraries at completion and keeps partial results usable', () => {
  const small = { indexed: 1, total: 2 }
  expect(waitingForSound({ ...small, state: 'indexing' })).toBe(true)
  expect(waitingForSound({ ...small, indexed: 2, state: 'indexing' })).toBe(false)
  expect(waitingForSound({ ...small, state: 'partial' })).toBe(false)
  for (const state of ['paused', 'playback', 'retry'] as const) {
    expect(waitingForSound({ ...small, state })).toBe(false)
    expect(waitingForSound({ ...small, indexed: 0, state })).toBe(true)
  }
  expect(waitingForSound({ ...small, state: 'indexing', starter: false })).toBe(false)
  expect(waitingForSound({ ...small, state: 'waiting' })).toBe(false)
  expect(soundEta(0)).toBe('')
  expect(soundEta()).toBe('Estimating time…')
  expect(soundEta(1)).toBe('Under a minute left')
})

it('finishes publication without restarting the estimate', async () => {
  const progress = async () => ({
    state: 'indexing' as const,
    indexed: 0,
    total: 2,
    progress: { completed: 2, seconds: 0, duration: 0 },
  })
  render(DigMoments, { bridge: { ...bridge(), progress } })
  await tick()
  expect(document.body.innerText).toContain('Finishing…')
  expect(document.body.innerText).not.toContain('Estimating')
})

it('hides the active clock and ETA while playback owns the audio resources', async () => {
  const total = 20
  const details = { completed: 3, seconds: 30, duration: 120, etaSeconds: 180 }
  let state: 'indexing' | 'playback' = 'indexing'
  const progress = async () => ({ state, indexed: 2, total, progress: details })
  const api = bridge()
  render(DigMoments, { bridge: { ...api, progress } })
  await tick()
  button('Quiet piano with strings').click()
  await tick()
  expect(api.search).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain('About 3 min left')
  state = 'playback'
  const timeout = 4000
  await vi.waitFor(() => expect(document.body.innerText).toContain('Paused for playback'), { timeout })
  expect(document.body.textContent).toContain('3 of 20')
  expect(document.body.textContent).not.toContain('min left')
  expect(document.body.textContent).not.toContain('Song 0:30')
  expect(document.body.innerText).toContain('2 searchable')
  expect(api.search).toHaveBeenCalledTimes(1)
})

it('waits for ten searchable songs and only runs the latest requested phrase', async () => {
  const api = bridge()
  let indexed = 2
  const total = 951
  const details = { completed: 3, seconds: 30, duration: 120, etaSeconds: 3900 }
  const progress = async () => ({ state: 'indexing' as const, indexed, total, progress: details })
  const onsubmit = vi.fn()
  render(DigMoments, { bridge: { ...api, progress }, onsubmit })
  await tick()
  button('Quiet piano with strings').click()
  await tick()
  const input = document.querySelector<HTMLInputElement>('[aria-label="Describe a sound"]')!
  input.value = 'Soft harmonies'
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await tick()
  input.form!.requestSubmit()
  await tick()
  expect(api.search).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain('Search will start')
  expect(onsubmit).toHaveBeenCalledTimes(2)
  expect(document.body.textContent).toContain('3 of 951')
  expect(document.body.textContent).toContain('Song 0:30 / 2:00')
  expect(document.body.textContent).toContain('About 1 hr 5 min left')
  expect(document.querySelector('progress')?.value).toBe(3.25)
  const minimum = 10
  indexed = minimum
  const timeout = 4000
  await vi.waitFor(() => expect(api.search).toHaveBeenCalledTimes(1), { timeout })
  expect(vi.mocked(api.search).mock.calls[0][0]).toBe('Soft harmonies')
  expect(onsubmit).toHaveBeenCalledTimes(2)
})

it('can cancel a queued search after erasing the phrase', async () => {
  const api = bridge()
  const progress = async () => ({ state: 'indexing' as const, indexed: 0, total: 1 })
  render(DigMoments, { bridge: { ...api, progress } })
  await tick()
  button('Quiet piano with strings').click()
  await tick()
  const input = document.querySelector<HTMLInputElement>('[aria-label="Describe a sound"]')!
  input.value = ''
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await tick()
  expect(document.body.textContent).toContain('Search will start')
  button('Clear').click()
  await tick()
  expect(document.body.textContent).not.toContain('Search will start')
  expect(api.search).not.toHaveBeenCalled()
})

it('refreshes saved sounds without replacing a focused phrase after a live sync', async () => {
  const owner = new AbortController()
  const link = $state({ paired: true, online: false, indexed: true, prompts: ['First fixture'] })
  const request = vi
    .spyOn(window, 'fetch')
    .mockResolvedValueOnce(Response.json({ encoder: false, assisted: false, prompts: link.prompts.slice() }))
    .mockResolvedValueOnce(Response.json(matches))
  try {
    const api = await nativeSound('', '', owner.signal, () => link)
    render(DigMoments, { bridge: api })
    const field = document.querySelector<HTMLInputElement>('[aria-label="Describe a sound"]')!
    field.focus()
    field.value = 'Second fixture'
    field.dispatchEvent(new Event('input', { bubbles: true }))
    await tick()
    expect(field.form!.querySelector('button')!.disabled).toBe(true)
    link.prompts = ['Second fixture']
    await tick()
    expect(document.activeElement).toBe(field)
    expect(field.form!.querySelector('button')!.disabled).toBe(false)
    field.form!.requestSubmit()
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2))
    expect(JSON.parse(String(request.mock.calls[1][1]?.body))).toEqual({ kind: 'search', text: 'Second fixture' })
  } finally {
    owner.abort()
    request.mockRestore()
  }
})

it('keeps a local encoder available when a paired Mac sleeps', async () => {
  const owner = new AbortController()
  const request = vi
    .spyOn(window, 'fetch')
    .mockResolvedValueOnce(Response.json({ encoder: true, assisted: false, prompts: [] }))
    .mockResolvedValueOnce(Response.json(matches))
  try {
    const api = await nativeSound('', '', owner.signal, () => ({
      paired: true,
      online: false,
      indexed: true,
      prompts: [],
    }))
    render(DigMoments, { bridge: api })
    const field = document.querySelector<HTMLInputElement>('[aria-label="Describe a sound"]')!
    field.value = 'Local fixture'
    field.dispatchEvent(new Event('input', { bubbles: true }))
    await tick()
    expect(field.form!.querySelector('button')!.disabled).toBe(false)
    field.form!.requestSubmit()
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2))
    expect(JSON.parse(String(request.mock.calls[1][1]?.body))).toEqual({ kind: 'search', text: 'Local fixture' })
  } finally {
    owner.abort()
    request.mockRestore()
  }
})
