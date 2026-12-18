import { expect, it, vi } from 'vitest'
import { arcLetters, sleeveTitle, titleLines } from './sleeve-title'

it('uses a compact mark and a separate spine inscription for long titles', () => {
  const title = 'A very long album title with multiple editions and a complete collection of recordings'
  expect(sleeveTitle(title)).toEqual({
    text: 'VLAR',
    mark: ['V', 'L', 'A', 'R'],
    spine: 'V L A T M E C C R',
  })
  expect(sleeveTitle('Evening set').text).toBe('Evening set')
  expect(sleeveTitle('Hinterlandtransmissionsarchive').text).toBe('HINE')
})

it('keeps printed marks intact across scripts and combining characters', () => {
  expect(sleeveTitle('夜明けの海と静かな夏の思い出').text).toBe('夜明けの')
  expect(sleeveTitle('E\u0301tudes for two prepared instruments').mark).toEqual(['E\u0301', 'T', 'P', 'I'])
  expect(sleeveTitle('👩‍🚀 above the planet on a silent evening').mark).toEqual(['👩‍🚀', 'A', 'P', 'E'])
  expect(sleeveTitle('—'.repeat(100)).text).toBe('LP')
})

it('balances the printed lines and preserves the lettering on curved titles', () => {
  expect(titleLines('Cats Under Synthesizers')).toEqual(['Cats Under', 'Synthesizers'])
  expect(titleLines('Evening Set')).toEqual(['Evening', 'Set'])
  expect(titleLines('夜明けの海')).toEqual(['夜明けの海'])
  expect(arcLetters('E\u0301TOILE')).toEqual(['E\u0301', 'T', 'O', 'I', 'L', 'E'])
  expect(arcLetters('ليلة')).toBeUndefined()
})

it('keeps generating titles without Intl.Segmenter', () => {
  vi.stubGlobal('Intl', { Segmenter: undefined })
  try {
    expect(arcLetters('E\u0301TOILE')).toEqual(['E\u0301', 'T', 'O', 'I', 'L', 'E'])
    expect(sleeveTitle('👩‍🚀 above the planet on a silent evening').text).toBe('👩‍🚀APE')
  } finally {
    vi.unstubAllGlobals()
  }
})
