import { cleanup, render } from 'vitest-browser-svelte'
import { page } from 'vitest/browser'
import { afterEach, expect, test, vi } from 'vitest'
import TidyCard from './tidy-card.svelte'
import { tidy, type TidyBridge, type TidyStatus } from './tidy.svelte'

// The tidy-up card says what the run says, in every state, and its links open the songs they count.
const batch = 'tidy:1'
const running: TidyStatus = { state: 'running', total: 40, checked: 10, edited: 3, undoable: true, batch }
let push: (status: TidyStatus) => void = () => {}

function setup(first: TidyStatus, missing = { cover: 4, basic: 12, optional: 0 }) {
  let status = first
  const to = (next: Partial<TidyStatus>) => vi.fn(async () => (status = { ...status, ...next }))
  const bridge = {
    status: async () => status,
    start: to({ state: 'running' }),
    stop: to({ state: 'stopped' }),
    resume: to({ state: 'running' }),
    close: to({ state: 'idle' }),
    closeGrouping: to({ grouping: undefined }),
    onChange: (callback: (value: TidyStatus) => void) => {
      push = (value) => {
        status = value
        callback(value)
      }
      return () => {}
    },
  } satisfies TidyBridge
  const undoSongEdit = vi.fn(async () => ({ undone: 1, skipped: 0, remaining: false, version: 2, applied: true }))
  window.musicTidy = bridge
  window.musicCatalog = {
    songCounts: async () => ({ total: 40, counts: { missingGroups: missing } }),
    undoSongEdit,
  } as unknown as NonNullable<Window['musicCatalog']>
  const onreview = vi.fn(),
    onsettings = vi.fn()
  render(TidyCard, { onreview, onsettings })
  return { bridge, onreview, onsettings, undoSongEdit }
}
afterEach(() => {
  cleanup()
  delete window.musicTidy
  delete window.musicCatalog
  Object.assign(tidy, { status: { state: 'idle', total: 0, checked: 0, edited: 0 }, counts: undefined, error: '' })
})
const button = (name: string | RegExp) => page.getByRole('button', { name })

test('a run shows how far it is, links to what it found, and stops and resumes', async () => {
  const { bridge, onreview } = setup(running)
  await expect.element(page.getByText('Checked 10 of 40 songs with missing information.')).toBeVisible()
  await expect.element(page.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '25')
  await button(/3 songs filled in/).click()
  expect(onreview).toHaveBeenCalledWith({ edits: ['suggested'] })
  await button(/4 songs without a cover/).click()
  expect(onreview).toHaveBeenLastCalledWith({ missing: ['cover'] })
  await button('Stop').click()
  await button('Resume').click()
  await expect.element(button('Stop')).toBeVisible()
  expect([bridge.stop.mock.calls.length, bridge.resume.mock.calls.length]).toEqual([1, 1])
})

test('a finished run can be undone whole and put away', async () => {
  const { undoSongEdit } = setup({ ...running, state: 'finished', checked: 40 })
  await button('Undo all').click()
  await vi.waitFor(() => expect(document.querySelector('.card')).toBeFalsy())
  expect(undoSongEdit).toHaveBeenCalledWith({ batch, before: undefined })
})

test('a failed run says so and can be tried again; a complete library has nothing left to show', async () => {
  const { bridge } = setup({ ...running, state: 'failed' })
  await button('Try again').click()
  expect(bridge.resume).toHaveBeenCalledOnce()
  cleanup()
  setup({ ...running, state: 'finished', checked: 40, edited: 0 }, { cover: 0, basic: 0, optional: 9 })
  await expect.element(page.getByText('Nothing is missing!')).toBeVisible()
  expect(document.querySelector('.card .link')).toBeFalsy()
})

test('a change that was pushed stands over an answer that was on its way', async () => {
  const { bridge } = setup(running)
  await expect.element(button('Stop')).toBeVisible()
  bridge.stop.mockImplementationOnce(async () => {
    push({ ...running, state: 'finished', checked: 40 })
    return { ...running, state: 'stopped' }
  })
  await button('Stop').click()
  await expect.element(page.getByRole('heading', { name: 'Finished tidying up library' })).toBeVisible()
})

test('albums made from folders are told once, with a way back', async () => {
  const { bridge, undoSongEdit } = setup({
    state: 'idle',
    total: 0,
    checked: 0,
    edited: 0,
    grouping: { songs: 14, albums: 2, batch: 'folders-1' },
  })
  await expect
    .element(
      page.getByText(
        '14 songs without an album are now in 2 albums named after their folders. Your files are untouched.',
      ),
    )
    .toBeVisible()
  await button('Undo').click()
  await vi.waitFor(() => expect(document.querySelector('.card')).toBeFalsy())
  expect([undoSongEdit.mock.calls.length, bridge.closeGrouping.mock.calls.length]).toEqual([1, 1])
})
