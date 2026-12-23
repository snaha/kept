import { cleanup, render } from 'vitest-browser-svelte'
import { page, userEvent } from 'vitest/browser'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { resetActivity } from './activity.svelte'
import { tidy } from './tidy.svelte'
import ManageLibrary from './manage-library.svelte'
import { COLUMNS, defaultColumns, defaultLayout, placeColumn, readLayout } from './song-columns'
import { addRange, rangesSize, togglePosition } from './song-ranges'
import type { SongEdit, SongRow } from '../../../shared/song-rows'
import { FIELD_NAMES, summarise } from '../../../shared/song-rows.js'

// Manage library: what the keyboard and the mouse select, when an edit is made, and that nothing is applied or lost by moving on.

type Bridge = NonNullable<Window['musicCatalog']>
const SONGS = 250,
  ALBUM_SIZE = 10
const row = (at: number): SongRow => ({
  assetId: `asset-${at}`,
  albumId: `album-${Math.floor(at / ALBUM_SIZE)}`,
  filename: `${at}.flac`,
  path: 'Music/Held Notes',
  available: true,
  hasCover: false,
  values: {
    title: `Song ${at}`,
    album: 'Held Notes',
    albumArtist: 'Ines Corvo',
    artist: 'Ines Corvo',
    compilation: false,
  },
  states: {},
  missing: ['cover', 'genre'],
  edits: ['unedited'],
})
let rows: SongRow[],
  changed: (() => void) | undefined,
  edits: SongEdit[],
  undone: unknown[],
  answer: Awaited<ReturnType<Bridge['editSongs']>>
const done = {
  status: 'done' as const,
  batch: 'b',
  done: 1,
  total: 1,
  songs: 2,
  albums: 1,
  changed: 2,
  version: 1,
  applied: true,
}
const counts = () =>
  ({
    songs: SONGS,
    incomplete: 3,
    missing: Object.fromEntries(FIELD_NAMES.map((name) => [name, 7])),
    missingGroups: { cover: 7, basic: 8, optional: 9 },
    edits: { suggested: 1, confirmed: 2, unedited: 4 },
  }) as Awaited<ReturnType<Bridge['openSongs']>>['counts']
const openSongs = vi.fn<Bridge['openSongs']>()

beforeEach(async () => {
  await page.viewport(1280, 800)
  rows = Array.from({ length: SONGS }, (_, at) => row(at))
  edits = []
  undone = []
  answer = done
  openSongs.mockReset()
  openSongs.mockImplementation(async ({ keep }) => ({
    listId: `songs:${openSongs.mock.calls.length}`,
    total: SONGS,
    ranges: keep?.ranges ?? [],
    counts: counts(),
  }))
  window.musicCatalog = {
    openSongs,
    songCounts: async () => ({ total: SONGS, counts: counts() }),
    songWindow: async ({ offset, limit }: { offset: number; limit: number }) => ({
      offset,
      rows: rows.slice(offset, offset + limit),
    }),
    songSelection: async ({ ranges }: { ranges: [number, number][] }) => {
      const picked = rows.filter((_, at) => ranges.some(([from, to]) => from <= at && at <= to))
      const fields = FIELD_NAMES.filter((name) => picked.some((song) => song.states[name] === 'suggested'))
      return {
        ...summarise(picked, new Map()),
        suggestions: fields.length ? { fields, token: 'shown' } : undefined,
        away: 0,
        song: picked.length === 1 ? picked[0] : undefined,
      }
    },
    editSongs: async (edit: SongEdit) => {
      edits.push(edit)
      return answer
    },
    undoSongEdit: async (request: unknown) => {
      undone.push(request)
      return undone.length === 1
        ? { undone: 1, skipped: 0, remaining: true, before: 5, version: 2, applied: false }
        : { undone: 1, skipped: 1, remaining: false, version: 3, applied: true }
    },
    onChange: (callback: () => void) => {
      changed = callback
      return () => {
        changed = undefined
      }
    },
  } as unknown as Bridge
})
afterEach(() => {
  cleanup()
  resetActivity()
  delete window.musicCatalog
  localStorage.clear()
})
const open = async () => {
  const onclose = vi.fn()
  render(ManageLibrary, { onclose })
  await expect.element(page.getByText(/^Song 0( *[(]suggested[)])?$/)).toBeVisible()
  return onclose
}
const song = (at: number) => document.querySelector<HTMLElement>(`#song-row-${at}`)!
const press = (at: number, init: MouseEventInit = {}) =>
  song(at).dispatchEvent(new MouseEvent('click', { bubbles: true, ...init }))
const field = (name: string) => page.getByRole('complementary').getByLabelText(name, { exact: true })
const heading = (text: string) => expect.element(page.getByRole('heading', { name: text })).toBeVisible()

test('ranges stay sorted and apart', () => {
  expect(
    addRange(
      [
        [0, 1],
        [5, 6],
      ],
      4,
      2,
    ),
  ).toEqual([[0, 6]])
  expect(togglePosition([[0, 4]], 2)).toEqual([
    [0, 1],
    [3, 4],
  ])
  expect(togglePosition([[0, 0]], 0)).toEqual([])
  expect(
    rangesSize([
      [0, 1],
      [3, 5],
    ]),
  ).toBe(5)
})

test('click, shift, modifier and arrow keys select songs, and only the rows in view exist', async () => {
  await open()
  expect(document.querySelectorAll('[id^=song-row-]').length).toBeLessThan(SONGS / 2)
  press(1)
  await heading('Editing 1 song')
  press(3, { shiftKey: true })
  await heading('Editing 3 songs')
  press(2, { metaKey: true })
  await heading('Editing 2 songs')
  page.getByRole('grid').element().focus()
  await userEvent.keyboard('{ArrowDown}')
  await heading('Editing 1 song')
  expect(song(3).getAttribute('aria-selected')).toBe('true')
  await userEvent.keyboard('{ControlOrMeta>}a{/ControlOrMeta}')
  await heading(`Editing ${SONGS} songs`)
})

test('a field of one song is saved on leaving it, also when that is by selecting another song', async () => {
  await open()
  press(0)
  await heading('Editing 1 song')
  await field('Genre').fill('Dub')
  song(4).dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
  ;(document.activeElement as HTMLElement).blur()
  press(4)
  await vi.waitFor(() => expect(edits).toHaveLength(1))
  expect(edits[0]).toMatchObject({ action: 'edit', values: { genre: 'Dub' }, ranges: [[0, 0]] })
  await expect.element(field('Song title')).toHaveValue('Song 4')
  // Nothing was typed: leaving saves nothing.
  await field('Composer').click()
  await field('Genre').click()
  expect(edits).toHaveLength(1)
})

test('a draft for several songs waits for an answer before the selection moves on', async () => {
  await open()
  press(0)
  press(1, { shiftKey: true })
  await heading('Editing 2 songs')
  await field('Genre').fill('Dub')
  await field('Composer').click()
  expect(edits).toHaveLength(0)
  press(5)
  await expect.element(page.getByRole('heading', { name: 'Apply your changes first?' })).toBeVisible()
  await page.getByRole('button', { name: 'Keep editing' }).click()
  await heading('Editing 2 songs')
  await expect.element(field('Genre')).toHaveValue('Dub')
  press(5)
  await page
    .getByRole('dialog', { name: 'Apply your changes first?' })
    .getByRole('button', { name: 'Apply to 2 songs' })
    .click()
  await vi.waitFor(() => expect(edits).toHaveLength(1))
  expect(edits[0].ranges).toEqual([[0, 1]])
  await heading('Editing 1 song')
  await expect.element(field('Song title')).toHaveValue('Song 5')
})

test('a change to part of an album asks, and the answer is sent for the songs it was asked about', async () => {
  answer = {
    status: 'choose',
    token: 't',
    songs: 1,
    albumCount: 1,
    albumSongs: 10,
    kinds: ['own', 'album'],
    existing: [],
    albums: [{ albumId: 'album-0', title: 'Held Notes', selected: 1, total: 10 }],
  }
  await open()
  press(0)
  await heading('Editing 1 song')
  await field('Album title').fill('Alone')
  await userEvent.keyboard('{Enter}')
  await expect
    .element(page.getByText('This song is part of “Held Notes”, which has 10 songs. What should change?'))
    .toBeVisible()
  // No answer is chosen in advance: Enter does nothing yet.
  await userEvent.keyboard('{Enter}')
  expect(edits).toHaveLength(1)
  answer = done
  await page.getByRole('button', { name: 'Change the whole album' }).click()
  await vi.waitFor(() => expect(edits).toHaveLength(2))
  expect(edits[1]).toMatchObject({ values: { album: 'Alone' }, scope: { kind: 'album' }, token: 't', ranges: [[0, 0]] })
})

test('undo goes on until the whole batch is back and says what it left alone', async () => {
  await open()
  press(0)
  await field('Genre').fill('Dub')
  await userEvent.keyboard('{Enter}')
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect.element(page.getByText('Undone, except what was changed since')).toBeVisible()
  expect(undone).toEqual([
    { batch: edits[0].batch, before: undefined },
    { batch: edits[0].batch, before: 5 },
  ])
})

test('a change elsewhere updates the rows in place, and an unknown list is opened again', async () => {
  await open()
  const grid = page.getByRole('grid').element()
  grid.scrollTop = 900
  await vi.waitFor(() => expect(song(30)?.textContent).toContain('Song 30'))
  rows[30] = { ...rows[30], values: { ...rows[30].values, title: 'Renamed' } }
  changed!()
  await vi.waitFor(() => expect(song(30).textContent).toContain('Renamed'))
  expect([grid.scrollTop, openSongs.mock.calls.length]).toEqual([900, 1])
  const select = window.musicCatalog!.songSelection
  window.musicCatalog!.songSelection = async () => {
    window.musicCatalog!.songSelection = select
    throw new Error('songs-list-expired')
  }
  press(30)
  await vi.waitFor(() => expect(openSongs).toHaveBeenCalledTimes(2))
})

test('a slower answer to an earlier search does not replace a later one', async () => {
  await open()
  let release = () => {}
  openSongs.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = () => resolve({ listId: 'old', total: 1, ranges: [], counts: counts() })
      }),
  )
  const search = page.getByRole('searchbox', { name: 'Search songs' })
  await search.fill('a')
  await vi.waitFor(() => expect(openSongs).toHaveBeenCalledTimes(2))
  await search.fill('ab')
  await vi.waitFor(() => expect(openSongs).toHaveBeenCalledTimes(3))
  release()
  await expect.element(page.getByText(`${SONGS} songs`, { exact: true })).toBeVisible()
})

test('Escape closes a menu, then the selection, then the view, also after a filter button went away', async () => {
  const onclose = await open()
  press(0)
  await heading('Editing 1 song')
  await page.getByRole('button', { name: 'Filters' }).first().click()
  await page.getByRole('checkbox', { name: 'Cover' }).click()
  await vi.waitFor(() => expect(openSongs.mock.calls.at(-1)![0].query.missing).toEqual(['cover']))
  await page.getByRole('button', { name: 'Clear filters' }).click()
  await userEvent.keyboard('{Escape}')
  expect(onclose).not.toHaveBeenCalled()
  await expect.element(page.getByRole('button', { name: 'Filters' }).first()).toHaveAttribute('aria-expanded', 'false')
  page.getByRole('grid').element().focus()
  await userEvent.keyboard('{Escape}')
  await expect.element(page.getByRole('complementary', { name: 'Edit metadata' })).not.toBeInTheDocument()
  expect(onclose).not.toHaveBeenCalled()
  await userEvent.keyboard('{Escape}')
  expect(onclose).toHaveBeenCalledOnce()
})

test('fields of the songs before are never applied to a selection that is still being read', async () => {
  await open()
  press(0)
  await heading('Editing 1 song')
  const read = window.musicCatalog!.songSelection
  let answer = () => {}
  window.musicCatalog!.songSelection = async (request) => {
    await new Promise<void>((resolve) => {
      answer = resolve
    })
    return read(request)
  }
  press(3, { shiftKey: true })
  await vi.waitFor(() => expect(document.querySelector<HTMLElement>('.panel')!.inert).toBe(true))
  const title = document.querySelector<HTMLInputElement>('.panel input[type=text], .panel input:not([type])')!
  title.value = 'Wrong'
  title.dispatchEvent(new Event('input', { bubbles: true }))
  title.dispatchEvent(new FocusEvent('blur'))
  title.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  expect(edits).toHaveLength(0)
  answer()
  await heading('Editing 4 songs')
  expect(edits).toHaveLength(0)
})

test('a draft survives a question that was turned down, and nothing can be typed while a new list is read', async () => {
  await open()
  press(0)
  press(1, { shiftKey: true })
  await heading('Editing 2 songs')
  await field('Genre').fill('Dub')
  answer = {
    status: 'choose',
    token: 't',
    kinds: ['songs', 'album'],
    existing: [],
    songs: 2,
    albums: [],
    albumCount: 1,
    albumSongs: 10,
  }
  await page.getByRole('button', { name: 'Data' }).click()
  await page.getByRole('button', { name: 'Confirm all' }).click()
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect.element(field('Genre')).toHaveValue('Dub')

  await page.getByRole('button', { name: 'Apply' }).click()
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect.element(field('Genre')).toHaveValue('Dub')
  await userEvent.clear(field('Genre'))
  answer = done
  let found = () => {}
  const list = openSongs.getMockImplementation()!
  openSongs.mockImplementation(async (request) => {
    await new Promise<void>((resolve) => {
      found = resolve
    })
    return list(request)
  })
  await page.getByRole('searchbox').fill('song')
  const discard = page.getByRole('button', { name: 'Discard' })
  if (discard.query()) await discard.click()
  await vi.waitFor(() => expect(document.querySelector<HTMLElement>('.panel')!.inert).toBe(true))
  found()
  await vi.waitFor(() => expect(document.querySelector<HTMLElement>('.panel')!.inert).toBe(false))
})

test('reading the list again asks what becomes of a draft first', async () => {
  await open()
  press(0)
  press(1, { shiftKey: true })
  await heading('Editing 2 songs')
  await field('Genre').fill('Dub')
  window.musicCatalog!.songCounts = async () => ({ total: SONGS - 2, counts: counts() })
  changed?.()
  await page.getByRole('button', { name: 'Library menu' }).click()
  await page.getByRole('button', { name: 'Refresh list' }).click()
  await page.getByRole('button', { name: 'Keep editing' }).click()
  await expect.element(field('Genre')).toHaveValue('Dub')
  expect(openSongs).toHaveBeenCalledOnce()
})

const header = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('[role=columnheader]')].find(
    (cell) => cell.querySelector('.label')?.textContent === label,
  )!
const headers = () => [...document.querySelectorAll('[role=columnheader] .label')].map((label) => label.textContent)
function showAllColumns() {
  const order = [
    'cover',
    'filename',
    'path',
    ...COLUMNS.map((column) => column.id).filter((id) => !['cover', 'filename', 'path'].includes(id)),
  ]
  localStorage.setItem('song-columns', JSON.stringify({ order, shown: order }))
}
const widthOf = (label: string) => Math.round(header(label).getBoundingClientRect().width)
const storedLayout = () => JSON.parse(localStorage.getItem('song-columns') ?? '{}') as ReturnType<typeof readLayout>
const pointer = (target: EventTarget, type: string, clientX: number) =>
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      buttons: type === 'pointerup' ? 0 : 1,
      clientX,
      clientY: 20,
    }),
  )
const middle = (element: Element) => {
  const { left, width } = element.getBoundingClientRect()
  return left + width / 2
}
const frames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))

test('a narrow list gives song identity priority over file information', () => {
  const SIDEBAR_LIST_WIDTH = 704
  expect(defaultColumns(SIDEBAR_LIST_WIDTH)).toEqual(['cover', 'title', 'artist', 'album'])
})

test('a stored layout keeps only what is known, with the cover first and every column once', () => {
  const all = COLUMNS.map((column) => column.id)
  for (const broken of [undefined, [], 'x', { order: 5, widths: 'x', shown: [] }])
    expect(readLayout(broken)).toEqual(defaultLayout())
  const read = readLayout({
    order: ['year', 'gone', 'cover', 'year'],
    widths: { year: 5, genre: 1e9, title: 'x', gone: 90, cover: 300 },
    shown: ['year', 'gone'],
  })
  expect(read.order.slice(0, 3)).toEqual(['cover', 'year', 'title'])
  expect([...read.order].sort()).toEqual([...all].sort())
  expect([read.widths, read.shown]).toEqual([{ year: 56, genre: 900 }, ['year']])
  expect(placeColumn(['cover', 'title', 'year'], 'year', 'cover', 'before')).toEqual(['cover', 'year', 'title'])
  expect(placeColumn(['cover', 'title', 'year'], 'cover', 'year', 'after')).toEqual(['cover', 'title', 'year'])
})

test('dragging the edge of a column changes only its width, keeps the order of the songs and is remembered', async () => {
  await open()
  const before = Object.fromEntries(headers().map((label) => [label, widthOf(label!)])),
    asked = openSongs.mock.calls.length
  const edge = header('Album title').querySelector('.edge')!,
    from = edge.getBoundingClientRect().left
  pointer(edge, 'pointerdown', from)
  pointer(window, 'pointermove', from + 60)
  await frames()
  expect(widthOf('Album title')).toBe(before['Album title'] + 60)
  expect(localStorage.getItem('song-columns')).toBeNull()
  pointer(window, 'pointerup', from + 60)
  await frames()
  expect(Object.fromEntries(headers().map((label) => [label, widthOf(label!)]))).toEqual({
    ...before,
    'Album title': before['Album title'] + 60,
  })
  expect([openSongs.mock.calls.length, storedLayout().widths.album]).toEqual([asked, before['Album title'] + 60])
  cleanup()
  await open()
  expect(widthOf('Album title')).toBe(before['Album title'] + 60)
})

test('Escape and a lost pointer end a drag without changing anything, and the editor stays open', async () => {
  showAllColumns()
  const onclose = await open()
  const names = headers(),
    width = widthOf('Genre'),
    edge = header('Genre').querySelector('.edge')!,
    from = edge.getBoundingClientRect().left
  pointer(edge, 'pointerdown', from)
  pointer(window, 'pointermove', from + 90)
  await frames()
  expect(widthOf('Genre')).toBe(width + 90)
  await userEvent.keyboard('{Escape}')
  await frames()
  expect([widthOf('Genre'), onclose.mock.calls.length]).toEqual([width, 0])
  const start = middle(header('Album title'))
  pointer(header('Album title').querySelector('button')!, 'pointerdown', start)
  pointer(window, 'pointermove', start + 400)
  await frames()
  expect(document.querySelector('.mark')).not.toBeNull()
  const grid = page.getByRole('grid').element(),
    listWidth = grid.scrollWidth
  pointer(window, 'pointermove', start + 5000)
  await frames()
  expect(grid.scrollWidth).toBe(listWidth)
  pointer(window, 'pointercancel', start + 5000)
  await frames()
  expect([headers(), document.querySelector('.mark')]).toEqual([names, null])
})

test('a header dragged past others lands there without sorting, a click still sorts', async () => {
  showAllColumns()
  await open()
  const asked = openSongs.mock.calls.length,
    title = header('Song title').querySelector('button')!,
    start = middle(title)
  const target = header('Filename').getBoundingClientRect().left + 10
  pointer(title, 'pointerdown', start)
  pointer(window, 'pointermove', target)
  pointer(window, 'pointerup', target)
  title.click()
  await frames()
  expect(headers().slice(0, 3)).toEqual(['Song title', 'Filename', 'Path'])
  expect(document.querySelector('#song-row-0 > :nth-child(2)')!.textContent).toBe('Song 0')
  expect([openSongs.mock.calls.length, storedLayout().order.slice(0, 3)]).toEqual([
    asked,
    ['cover', 'title', 'filename'],
  ])
  await new Promise((resolve) => setTimeout(resolve))
  header('Song title').querySelector('button')!.click()
  await vi.waitFor(() => expect(openSongs.mock.calls.length).toBe(asked + 1))
})

test('closing while a column is dragged leaves nothing behind', async () => {
  showAllColumns()
  await open()
  const start = middle(header('Path'))
  pointer(header('Path').querySelector('button')!, 'pointerdown', start)
  pointer(window, 'pointermove', start + 300)
  await frames()
  cleanup()
  pointer(window, 'pointerup', start + 300)
  await frames()
  expect(storedLayout().widths).toBeUndefined()
})

test('a double click fits a column to its text', async () => {
  showAllColumns()
  rows = rows.map((item) => ({ ...item, values: { ...item.values, genre: 'Dub' } }))
  rows[2].values.genre = 'A very long genre that needs far more room than its column has'
  await open()
  header('Genre')
    .querySelector('.edge')!
    .dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
  await frames()
  const cell = [...document.querySelectorAll<HTMLElement>('#song-row-2 > *')].find((item) =>
    item.textContent?.startsWith('A very long'),
  )!
  expect(cell.scrollWidth).toBeLessThanOrEqual(cell.clientWidth)
  expect(widthOf('Genre')).toBeLessThan(600)
})

test('the keyboard moves, resizes and resets columns from the menu, and keeps its place', async () => {
  showAllColumns()
  await open()
  const width = widthOf('Path')
  await page.getByRole('button', { name: 'Columns', exact: true }).click()
  await vi.waitFor(() =>
    expect(document.activeElement).toBe(page.getByRole('checkbox', { name: 'Cover', exact: true }).element()),
  )
  const box = page.getByRole('checkbox', { name: 'Path', exact: true })
  ;(box.element() as HTMLElement).focus()
  await userEvent.keyboard('{Alt>}{ArrowUp}{ArrowUp}{ArrowRight}{/Alt}')
  await frames()
  expect(headers().slice(0, 2)).toEqual(['Path', 'Filename'])
  expect(widthOf('Path')).toBe(width + 16)
  expect(document.activeElement).toBe(box.element())
  await box.click()
  expect(headers()).not.toContain('Path')
  await box.click()
  expect(headers()[0]).toBe('Path')
  await page.getByRole('button', { name: 'Reset columns' }).click()
  await frames()
  expect(headers().slice(0, 3)).toEqual(['Song title', 'Artist', 'Album title'])
  expect(storedLayout()).toEqual(defaultLayout())
})

test.each(['Accept', 'Reject'])('%s acts only on checked suggestions when review opens', async (label) => {
  rows[0].states = { title: 'suggested', artist: 'suggested' }
  tidy.query = { edits: ['suggested'] }
  await open()
  await page.getByRole('button', { name: 'Review one by one' }).click()
  const review = page.getByRole('region', { name: 'Suggested changes' })
  await review.getByRole('checkbox', { name: /Artist/ }).click()
  await review.getByRole('button', { name: label }).click()
  await vi.waitFor(() =>
    expect(edits[0]).toMatchObject({
      ranges: [[0, 0]],
      action: label === 'Accept' ? 'confirm' : 'revert',
      review: { token: 'shown', fields: ['title'] },
    }),
  )
})

test('accepting from Tidy up keeps the refreshed query transferable to the desktop worker', async () => {
  for (const song of rows) song.states = { title: 'suggested' }
  tidy.query = { edits: ['suggested'] }
  const transfer = vi.fn((request: Parameters<Bridge['songCounts']>[0]) => structuredClone(request))
  window.musicCatalog!.songCounts = async (request) => {
    transfer(request)
    return { total: SONGS, counts: counts() }
  }
  await open()
  await page.getByRole('button', { name: 'Accept all', exact: true }).click()
  await vi.waitFor(() => expect(edits).toHaveLength(1))
  expect(edits[0]).toMatchObject({ ranges: [[0, SONGS - 1]], action: 'confirm', review: { fields: ['title'] } })
  changed?.()
  await vi.waitFor(() => expect(transfer).toHaveBeenCalled())
  expect(transfer.mock.results[0].value).toMatchObject({ query: { edits: ['suggested'] } })
  expect(document.querySelector('.manage .problem')).toBeNull()
})

test('History clears only the matching edit notice after a successful undo', async () => {
  const reverted = new Set<string>()
  window.musicCatalog!.activity = async () => ({
    total: 2,
    entries: ['other', edits[0].batch].map((batch) => ({
      batch,
      id: batch + '-receipt',
      at: Date.now(),
      actor: 'you' as const,
      summary: batch === 'other' ? 'Earlier change' : 'Current change',
      undone: reverted.has(batch),
      undoable: !reverted.has(batch),
      operations: [],
    })),
  })
  window.musicCatalog!.undo = async ({ id }) => {
    reverted.add(id.replace('-receipt', ''))
    return { status: 'undone' }
  }
  await open()
  press(0)
  await field('Genre').fill('Dub')
  await userEvent.keyboard('{Enter}')
  const notice = page.getByRole('button', { name: 'Undo', exact: true })
  await expect.element(notice).toBeVisible()
  async function undoFromHistory(summary: string) {
    await page.getByRole('button', { name: 'Library menu' }).click()
    await page.getByRole('button', { name: 'History' }).click()
    await page.getByRole('button', { name: 'Undo: ' + summary }).click()
    await page.getByRole('button', { name: 'Back to songs' }).click()
  }
  await undoFromHistory('Earlier change')
  await expect.element(notice).toBeVisible()
  await undoFromHistory('Current change')
  await expect.element(notice).not.toBeInTheDocument()
})
