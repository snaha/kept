// A selection as positions in a list: sorted, separate [from, to] pairs, both included. Pure.
import type { SongRanges } from '../../../shared/song-rows'

export const hasPosition = (ranges: SongRanges, position: number) =>
  ranges.some(([from, to]) => from <= position && position <= to)
export const rangesSize = (ranges: SongRanges) => ranges.reduce((sum, [from, to]) => sum + to - from + 1, 0)

export function addRange(ranges: SongRanges, from: number, to: number): SongRanges {
  const added: [number, number] = [Math.min(from, to), Math.max(from, to)],
    apart: SongRanges = []
  for (const [start, end] of ranges) {
    if (end < added[0] - 1 || start > added[1] + 1) apart.push([start, end])
    else {
      added[0] = Math.min(added[0], start)
      added[1] = Math.max(added[1], end)
    }
  }
  return [...apart, added].sort((a, b) => a[0] - b[0])
}

export function togglePosition(ranges: SongRanges, position: number): SongRanges {
  if (!hasPosition(ranges, position)) return addRange(ranges, position, position)
  return ranges.flatMap(([from, to]): SongRanges => {
    if (position < from || position > to) return [[from, to]]
    return [
      ...(from < position ? ([[from, position - 1]] as SongRanges) : []),
      ...(position < to ? ([[position + 1, to]] as SongRanges) : []),
    ]
  })
}
