import { cleanup, render } from 'vitest-browser-svelte'
import { page, userEvent } from 'vitest/browser'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import ManageLibrary from './manage-library.svelte'
import { addRange, rangesSize, togglePosition } from './song-ranges'
import type { SongEdit, SongRow } from '../../../shared/song-rows'
import { FIELD_NAMES, summarise } from '../../../shared/song-rows.js'

// Manage library: what the keyboard and the mouse select, when an edit is made, and that nothing is applied or lost by moving on.

type Bridge = NonNullable<Window['musicCatalog']>
const SONGS = 250, ALBUM_SIZE = 10
const row = (at: number): SongRow => ({
  assetId: `asset-${at}`, albumId: `album-${Math.floor(at / ALBUM_SIZE)}`, filename: `${at}.flac`, path: 'Music/Held Notes', available: true, hasCover: false,
  values: { title: `Song ${at}`, album: 'Held Notes', albumArtist: 'Ines Corvo', artist: 'Ines Corvo', compilation: false }, states: {}, missing: ['cover', 'genre'], edits: ['unedited'],
})
let rows: SongRow[], changed: (() => void) | undefined, edits: SongEdit[], undone: unknown[], answer: Awaited<ReturnType<Bridge['editSongs']>>
const done = { status: 'done' as const, batch: 'b', done: 1, total: 1, songs: 2, albums: 1, changed: 2, version: 1, applied: true }
const counts = () => ({
  songs: SONGS, incomplete: 3, missing: Object.fromEntries(FIELD_NAMES.map(name => [name, 7])), missingGroups: { cover: 7, basic: 8, optional: 9 }, edits: { suggested: 1, confirmed: 2, unedited: 4 },
}) as Awaited<ReturnType<Bridge['openSongs']>>['counts']
const openSongs = vi.fn<Bridge['openSongs']>()

beforeEach(async () => {
  await page.viewport(1280, 800)
  rows = Array.from({ length: SONGS }, (_, at) => row(at)); edits = []; undone = []; answer = done
  openSongs.mockReset()
  openSongs.mockImplementation(async ({ keep }) => ({ listId: `songs:${openSongs.mock.calls.length}`, total: SONGS, ranges: keep?.ranges ?? [], counts: counts() }))
  window.musicCatalog = {
    openSongs, songCounts: async () => ({ total: SONGS, counts: counts() }),
    songWindow: async ({ offset, limit }: { offset: number; limit: number }) => ({ offset, rows: rows.slice(offset, offset + limit) }),
    songSelection: async ({ ranges }: { ranges: [number, number][] }) => {
      const picked = rows.filter((_, at) => ranges.some(([from, to]) => from <= at && at <= to))
      return { ...summarise(picked, new Map()), away: 0, song: picked.length === 1 ? picked[0] : undefined }
    },
    editSongs: async (edit: SongEdit) => { edits.push(edit); return answer },
    undoSongEdit: async (request: unknown) => { undone.push(request); return undone.length === 1 ? { undone: 1, skipped: 0, remaining: true, before: 5, version: 2, applied: false } : { undone: 1, skipped: 1, remaining: false, version: 3, applied: true } },
    onChange: (callback: () => void) => { changed = callback; return () => { changed = undefined } },
  } as unknown as Bridge
})
afterEach(() => { cleanup(); delete window.musicCatalog; localStorage.clear() })
const open = async () => { const onclose = vi.fn(); render(ManageLibrary, { onclose }); await expect.element(page.getByText('0.flac', { exact: true })).toBeVisible(); return onclose }
const song = (at: number) => document.querySelector<HTMLElement>(`#song-row-${at}`)!
const press = (at: number, init: MouseEventInit = {}) => song(at).dispatchEvent(new MouseEvent('click', { bubbles: true, ...init }))
const field = (name: string) => page.getByRole('complementary').getByLabelText(name, { exact: true })
const heading = (text: string) => expect.element(page.getByRole('heading', { name: text })).toBeVisible()

test('ranges stay sorted and apart', () => {
  expect(addRange([[0, 1], [5, 6]], 4, 2)).toEqual([[0, 6]])
  expect(togglePosition([[0, 4]], 2)).toEqual([[0, 1], [3, 4]])
  expect(togglePosition([[0, 0]], 0)).toEqual([])
  expect(rangesSize([[0, 1], [3, 5]])).toBe(5)
})

test('click, shift, modifier and arrow keys select songs, and only the rows in view exist', async () => {
  await open()
  expect(document.querySelectorAll('[id^=song-row-]').length).toBeLessThan(SONGS / 2)
  press(1); await heading('Editing 1 song')
  press(3, { shiftKey: true }); await heading('Editing 3 songs')
  press(2, { metaKey: true }); await heading('Editing 2 songs')
  page.getByRole('grid').element().focus()
  await userEvent.keyboard('{ArrowDown}'); await heading('Editing 1 song')
  expect(song(3).getAttribute('aria-selected')).toBe('true')
  await userEvent.keyboard('{ControlOrMeta>}a{/ControlOrMeta}'); await heading(`Editing ${SONGS} songs`)
})

test('a field of one song is saved on leaving it, also when that is by selecting another song', async () => {
  await open()
  press(0); await heading('Editing 1 song')
  await field('Genre').fill('Dub')
  song(4).dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
  ;(document.activeElement as HTMLElement).blur(); press(4)
  await vi.waitFor(() => expect(edits).toHaveLength(1))
  expect(edits[0]).toMatchObject({ action: 'edit', values: { genre: 'Dub' }, ranges: [[0, 0]] })
  await expect.element(field('Song title')).toHaveValue('Song 4')
  // Nothing was typed: leaving saves nothing.
  await field('Composer').click(); await field('Genre').click()
  expect(edits).toHaveLength(1)
})

test('a draft for several songs waits for an answer before the selection moves on', async () => {
  await open()
  press(0); press(1, { shiftKey: true }); await heading('Editing 2 songs')
  await field('Genre').fill('Dub')
  await field('Composer').click()
  expect(edits).toHaveLength(0)
  press(5)
  await expect.element(page.getByRole('heading', { name: 'Apply your changes first?' })).toBeVisible()
  await page.getByRole('button', { name: 'Keep editing' }).click()
  await heading('Editing 2 songs'); await expect.element(field('Genre')).toHaveValue('Dub')
  press(5)
  await page.getByRole('dialog', { name: 'Apply your changes first?' }).getByRole('button', { name: 'Apply to 2 songs' }).click()
  await vi.waitFor(() => expect(edits).toHaveLength(1))
  expect(edits[0].ranges).toEqual([[0, 1]])
  await heading('Editing 1 song'); await expect.element(field('Song title')).toHaveValue('Song 5')
})

test('a change to part of an album asks, and the answer is sent for the songs it was asked about', async () => {
  answer = { status: 'choose', token: 't', songs: 1, albumCount: 1, albumSongs: 10, kinds: ['own', 'album'], existing: [], albums: [{ albumId: 'album-0', title: 'Held Notes', selected: 1, total: 10 }] }
  await open()
  press(0); await heading('Editing 1 song')
  await field('Album title').fill('Alone'); await userEvent.keyboard('{Enter}')
  await expect.element(page.getByText('This song is part of “Held Notes”, which has 10 songs. What should change?')).toBeVisible()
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
  press(0); await field('Genre').fill('Dub'); await userEvent.keyboard('{Enter}')
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect.element(page.getByText('Undone, except what was changed since')).toBeVisible()
  expect(undone).toEqual([{ batch: edits[0].batch, before: undefined }, { batch: edits[0].batch, before: 5 }])
})

test('a change elsewhere updates the rows in place, and an unknown list is opened again', async () => {
  await open()
  const grid = page.getByRole('grid').element()
  grid.scrollTop = 900
  await vi.waitFor(() => expect(song(30)?.textContent).toContain('30.flac'))
  rows[30] = { ...rows[30], values: { ...rows[30].values, title: 'Renamed' } }
  changed!()
  await vi.waitFor(() => expect(song(30).textContent).toContain('Renamed'))
  expect([grid.scrollTop, openSongs.mock.calls.length]).toEqual([900, 1])
  const select = window.musicCatalog!.songSelection
  window.musicCatalog!.songSelection = async () => { window.musicCatalog!.songSelection = select; throw new Error('songs-list-expired') }
  press(30)
  await vi.waitFor(() => expect(openSongs).toHaveBeenCalledTimes(2))
})

test('a slower answer to an earlier search does not replace a later one', async () => {
  await open()
  let release = () => {}
  openSongs.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve({ listId: 'old', total: 1, ranges: [], counts: counts() }) }))
  const search = page.getByRole('searchbox', { name: 'Search songs' })
  await search.fill('a'); await vi.waitFor(() => expect(openSongs).toHaveBeenCalledTimes(2))
  await search.fill('ab'); await vi.waitFor(() => expect(openSongs).toHaveBeenCalledTimes(3))
  release()
  await expect.element(page.getByText(`${SONGS} songs`, { exact: true })).toBeVisible()
})

test('Escape closes a menu, then the selection, then the view, also after a filter button went away', async () => {
  const onclose = await open()
  press(0); await heading('Editing 1 song')
  await page.getByRole('button', { name: 'Missing' }).first().click()
  await page.getByRole('checkbox', { name: 'Cover' }).click()
  await vi.waitFor(() => expect(openSongs.mock.calls.at(-1)![0].query.missing).toEqual(['cover']))
  await page.getByRole('button', { name: 'Clear filters' }).click()
  await userEvent.keyboard('{Escape}')
  expect(onclose).not.toHaveBeenCalled()
  await expect.element(page.getByRole('button', { name: 'Missing' }).first()).toHaveAttribute('aria-expanded', 'false')
  page.getByRole('grid').element().focus()
  await userEvent.keyboard('{Escape}')
  await expect.element(page.getByText('Select songs to edit metadata')).toBeVisible()
  expect(onclose).not.toHaveBeenCalled()
  await userEvent.keyboard('{Escape}')
  expect(onclose).toHaveBeenCalledOnce()
})

test('fields of the songs before are never applied to a selection that is still being read', async () => {
  await open()
  press(0); await heading('Editing 1 song')
  const read = window.musicCatalog!.songSelection
  let answer = () => {}
  window.musicCatalog!.songSelection = async request => { await new Promise<void>(resolve => { answer = resolve }); return read(request) }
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
  press(0); press(1, { shiftKey: true }); await heading('Editing 2 songs')
  await field('Genre').fill('Dub')
  answer = { status: 'choose', token: 't', kinds: ['songs', 'album'], existing: [], songs: 2, albums: [], albumCount: 1, albumSongs: 10 }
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
  openSongs.mockImplementation(async request => { await new Promise<void>(resolve => { found = resolve }); return list(request) })
  await page.getByRole('searchbox').fill('song')
  const discard = page.getByRole('button', { name: 'Discard' })
  if (discard.query()) await discard.click()
  await vi.waitFor(() => expect(document.querySelector<HTMLElement>('.panel')!.inert).toBe(true))
  found()
  await vi.waitFor(() => expect(document.querySelector<HTMLElement>('.panel')!.inert).toBe(false))
})

test('reading the list again asks what becomes of a draft first', async () => {
  await open()
  press(0); press(1, { shiftKey: true }); await heading('Editing 2 songs')
  await field('Genre').fill('Dub')
  window.musicCatalog!.songCounts = async () => ({ total: SONGS - 2, counts: counts() })
  changed?.()
  await page.getByRole('button', { name: 'Refresh list' }).click()
  await page.getByRole('button', { name: 'Keep editing' }).click()
  await expect.element(field('Genre')).toHaveValue('Dub')
  expect(openSongs).toHaveBeenCalledOnce()
})
