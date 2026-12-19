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
  const songCounts = vi.fn(async () => ({ total: 40, counts: { missingGroups: missing } }))
  window.musicCatalog = {
    songCounts,
    undoSongEdit,
  } as unknown as NonNullable<Window['musicCatalog']>
  const onreview = vi.fn(),
    onsettings = vi.fn()
  render(TidyCard, { onreview, onsettings })
  return { bridge, onreview, onsettings, undoSongEdit, songCounts }
}
afterEach(() => {
  cleanup()
  delete window.musicTidy
  delete window.musicCatalog
  Object.assign(tidy, { status: { state: 'idle', total: 0, checked: 0, edited: 0 }, counts: undefined, error: '' })
})
const expand = () => page.getByRole('heading').getByRole('button').click()
const button = (name: string | RegExp) => page.getByRole('button', { name })

test('a run shows how far it is, links to what it found, and stops and resumes', async () => {
  const { bridge, onreview } = setup(running)
  await expect.element(button(/Tidying up library/)).toHaveAttribute('aria-expanded', 'false')
  await expand()
  await expect.element(page.getByText('Checked 10 of 40 songs.')).toBeVisible()
  await expect.element(page.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '25')
  await expect.element(page.getByText('3 songs edited this run.')).toBeVisible()
  await button('Review all suggestions').click()
  expect(onreview).toHaveBeenCalledWith({ edits: ['suggested'] })
  await expect.element(button(/Tidying up library/)).toHaveAttribute('aria-expanded', 'false')
  await expand()
  await button(/4 songs still missing cover art/).click()
  expect(onreview).toHaveBeenLastCalledWith({ missing: ['cover'] })
  await expand()
  await button('Stop').click()
  await expect.element(button('Resume')).toHaveFocus()
  await expect.element(button('End run')).toBeVisible()
  await button('Resume').click()
  await expect.element(button('Stop')).toBeVisible()
  expect([bridge.stop.mock.calls.length, bridge.resume.mock.calls.length]).toEqual([1, 1])
})

test('a finished run can be undone whole and put away', async () => {
  const { undoSongEdit } = setup({ ...running, state: 'finished', checked: 40 })
  await expand()
  await button('Undo all').click()
  await vi.waitFor(() => expect(document.querySelector('.notification')).toBeFalsy())
  expect(undoSongEdit).toHaveBeenCalledWith({ batch, before: undefined })
})

test('a failed run says so and can be tried again; a complete library has nothing left to show', async () => {
  const { bridge } = setup({ ...running, state: 'failed', total: 0, checked: 0, edited: 0 })
  await expand()
  await expect.element(page.getByText(/before Kept could count/)).toBeVisible()
  await button('Try again').click()
  expect(bridge.resume).toHaveBeenCalledOnce()
  cleanup()
  setup({ ...running, state: 'finished', checked: 40, edited: 0 }, { cover: 0, basic: 0, optional: 9 })
  await expand()
  await expect.element(page.getByText('Nothing is missing!')).toBeVisible()
  expect(document.querySelector('.notification .link')).toBeFalsy()
})

test('a change that was pushed stands over an answer that was on its way', async () => {
  const { bridge } = setup(running)
  await expand()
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
  await expand()
  await expect
    .element(
      page.getByText(
        '14 songs without an album are now in 2 albums named after their folders. Your files are untouched.',
      ),
    )
    .toBeVisible()
  await button('Undo').click()
  await vi.waitFor(() => expect(document.querySelector('.notification')).toBeFalsy())
  expect([undoSongEdit.mock.calls.length, bridge.closeGrouping.mock.calls.length]).toEqual([1, 1])
})

test('a late count from a running task cannot overwrite its final result', async () => {
  const { songCounts } = setup(running, { cover: 0, basic: 0, optional: 0 })
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  songCounts.mockImplementationOnce(async () => {
    await pending
    return { total: 40, counts: { missingGroups: { cover: 4, basic: 12, optional: 0 } } }
  })
  await expand()
  await vi.waitFor(() => expect(songCounts).toHaveBeenCalledOnce())
  push({ ...running, state: 'finished', checked: 40 })
  await expect.element(page.getByText('Nothing is missing!')).toBeVisible()
  release()
  await songCounts.mock.results[0].value
  await expect.element(page.getByText('Nothing is missing!')).toBeVisible()
})

test('a failed header action reveals the error even with details folded', async () => {
  const { bridge } = setup(running)
  await expand()
  let reject!: () => void
  bridge.stop.mockImplementationOnce(
    () =>
      new Promise((_, fail) => {
        reject = () => fail(new Error('Could not stop cleanup.'))
      }),
  )
  await button('Stop').click()
  await expand()
  push({ ...running, checked: running.checked + 1 })
  reject()
  await expect.element(page.getByRole('alert')).toHaveTextContent('Could not stop cleanup.')
  await expect.element(button('Stop')).toBeVisible()
})

test('an obsolete Stop failure cannot be attached to a newer cleanup', async () => {
  const { bridge } = setup(running)
  await expand()
  bridge.stop.mockImplementationOnce(async () => {
    push({ ...running, batch: 'tidy:next' })
    throw new Error('Old run failed')
  })
  await button('Stop').click()
  await bridge.stop.mock.results[0].value.catch(() => {})
  expect(tidy.error).toBe('')
})

test('undo keeps a stopped run from resuming or closing while edits are being reverted', async () => {
  const { undoSongEdit } = setup({ ...running, state: 'stopped' })
  let finish!: () => void
  const pending = new Promise<void>((resolve) => {
    finish = resolve
  })
  undoSongEdit.mockImplementationOnce(async () => {
    await pending
    return { undone: 1, skipped: 0, remaining: false, version: 2, applied: true }
  })
  await expand()
  await button('Undo all').click()
  await expect.element(button('Resume')).toBeDisabled()
  await expect.element(button('End run')).toBeDisabled()
  finish()
  await vi.waitFor(() => expect(document.querySelector('.notification')).toBeFalsy())
})
