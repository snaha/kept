// The header of Manage library under the mouse: a column is dragged to another place, or its edge to another width.
import { clampWidth, isFixed, type Column, type ColumnId, type ColumnWidths, type Side } from './song-columns'

type Options = {
  scroller: () => HTMLElement | undefined
  columns: () => Column[]
  widths: () => ColumnWidths
  // done: the width is final. Until then it only follows the pointer.
  onresize: (widths: ColumnWidths, done: boolean) => void
  onmove: (id: ColumnId, neighbour: ColumnId, side: Side) => void
}
type Place = { neighbour: ColumnId; side: Side; mark: number }
const MOVE_THRESHOLD = 5,
  EDGE = 48,
  EDGE_SPEED = 0.9,
  MAX_FRAME_MS = 50,
  MAIN_BUTTON = 0,
  CELL_PADDING = 24,
  SORT_ICON = 18

export function createColumnDrag({ scroller, columns, widths, onresize, onmove }: Options) {
  let resizing = $state.raw<ColumnId>()
  let moving = $state.raw<{ id: ColumnId; offset: number; mark?: number }>()
  // While an edge is dragged the list does not get narrower, so it cannot scroll away under the pointer.
  let floor = $state(0)
  let suppressClick = false
  let stop: ((cancelled: boolean) => void) | undefined

  const headers = () => [...(scroller()?.querySelectorAll<HTMLElement>('[role=columnheader]') ?? [])]
  const measure = (): ColumnWidths => {
    const cells = headers()
    return Object.fromEntries(
      columns().flatMap((column, at) =>
        isFixed(column.id) || !cells[at] ? [] : [[column.id, Math.round(cells[at].getBoundingClientRect().width)]],
      ),
    )
  }

  // One drag at a time. It ends with the button, with Escape, and when the pointer or the window is lost.
  function follow(event: PointerEvent, onpointer: (event: PointerEvent) => void, onend: (cancelled: boolean) => void) {
    stop?.(true)
    const { pointerId } = event,
      listeners = new AbortController(),
      options = { signal: listeners.signal, capture: true }
    const end = (cancelled: boolean) => {
      listeners.abort()
      stop = undefined
      onend(cancelled)
    }
    stop = end
    window.addEventListener(
      'pointermove',
      (next) => {
        if (next.pointerId !== pointerId) return
        if (next.buttons) onpointer(next)
        else end(true)
      },
      options,
    )
    window.addEventListener(
      'pointerup',
      (next) => {
        if (next.pointerId === pointerId) end(false)
      },
      options,
    )
    window.addEventListener(
      'pointercancel',
      (next) => {
        if (next.pointerId === pointerId) end(true)
      },
      options,
    )
    window.addEventListener('blur', () => end(true), { signal: listeners.signal })
    window.addEventListener(
      'keydown',
      (next) => {
        if (next.key !== 'Escape') return
        next.preventDefault()
        next.stopPropagation()
        end(true)
      },
      options,
    )
  }

  function startResize(event: PointerEvent, id: ColumnId) {
    if (event.button !== MAIN_BUTTON) return
    // Taken: the column itself does not move.
    event.preventDefault()
    const before = widths(),
      measured = measure(),
      startX = event.clientX,
      startWidth = measured[id]
    if (startWidth === undefined) return
    let next: ColumnWidths | undefined
    resizing = id
    floor = scroller()?.scrollWidth ?? 0
    follow(
      event,
      ({ clientX }) => {
        if (!next && clientX === startX) return
        next = { ...before, ...measured, [id]: clampWidth(startWidth + clientX - startX) }
        onresize(next, false)
      },
      (cancelled) => {
        resizing = undefined
        floor = 0
        if (next) onresize(cancelled ? before : next, true)
      },
    )
  }

  function startMove(event: PointerEvent, id: ColumnId) {
    const view = scroller()
    // A finger on the header scrolls the list.
    if (!view || event.defaultPrevented || event.button !== MAIN_BUTTON || event.pointerType === 'touch' || isFixed(id))
      return
    const shown = columns(),
      from = shown.findIndex((column) => column.id === id)
    const cells = headers().map((cell) => ({ left: cell.offsetLeft, width: cell.offsetWidth }))
    const pinned = shown[0] && isFixed(shown[0].id) ? cells[0].width : 0
    const inList = (x: number) => x - view.getBoundingClientRect().left + view.scrollLeft
    const startX = event.clientX,
      start = inList(startX)
    let x = startX,
      frame = 0,
      last = 0,
      place: Place | undefined
    // The header stays over the columns: past the last one it would make the list wider, and scroll it into nothing.
    const own = cells[from],
      end = cells[shown.length - 1]
    const least = pinned - own.left,
      most = end.left + end.width - own.left - own.width
    const placeAt = (at: number): Place | undefined => {
      const next = shown.findIndex(
        (column, index) => !isFixed(column.id) && at < cells[index].left + cells[index].width / 2,
      )
      if (next === from || next === from + 1 || (next < 0 && from === shown.length - 1)) return undefined
      return next < 0
        ? { neighbour: shown[shown.length - 1].id, side: 'after', mark: end.left + end.width - 2 }
        : { neighbour: shown[next].id, side: 'before', mark: cells[next].left - 1 }
    }
    const update = () => {
      place = placeAt(inList(x))
      moving = { id, offset: Math.max(least, Math.min(most, inList(x) - start)), mark: place?.mark }
    }
    // Near an edge the list scrolls on, faster the closer the pointer is.
    const scroll = (now: number) => {
      const { left, right } = view.getBoundingClientRect()
      const over =
        x < left + pinned + EDGE ? (x - left - pinned - EDGE) / EDGE : x > right - EDGE ? (x - right + EDGE) / EDGE : 0
      const speed = Math.max(-1, Math.min(1, over)) * EDGE_SPEED,
        before = view.scrollLeft
      if (speed) view.scrollLeft += speed * Math.min(MAX_FRAME_MS, last ? now - last : 0)
      last = now
      if (view.scrollLeft !== before) update()
      frame = requestAnimationFrame(scroll)
    }
    follow(
      event,
      ({ clientX }) => {
        x = clientX
        if (!moving && Math.abs(x - startX) < MOVE_THRESHOLD) return
        if (!moving) frame = requestAnimationFrame(scroll)
        update()
      },
      (cancelled) => {
        cancelAnimationFrame(frame)
        if (!moving) return
        moving = undefined
        // The click that ends a drag does not sort.
        suppressClick = true
        setTimeout(() => {
          suppressClick = false
        })
        if (!cancelled && place) onmove(id, place.neighbour, place.side)
      },
    )
  }

  // As wide as the longest text that is drawn now, the header included.
  function fit(id: ColumnId) {
    const list = scroller(),
      at = columns().findIndex((column) => column.id === id)
    if (!list || at < 0) return
    const range = document.createRange()
    const texts = [...list.querySelectorAll<HTMLElement>(`.row > :nth-child(${at + 1})`)].map((cell) => {
      const label = cell.querySelector('.label')
      if (!label && cell.querySelector('.wait')) return 0
      range.selectNodeContents(label ?? cell)
      return range.getBoundingClientRect().width + (label ? SORT_ICON : 0)
    })
    onresize({ ...widths(), ...measure(), [id]: clampWidth(Math.ceil(Math.max(...texts)) + CELL_PADDING) }, true)
  }

  return {
    get resizing() {
      return resizing
    },
    get moving() {
      return moving
    },
    get floor() {
      return floor
    },
    startResize,
    startMove,
    fit,
    resizeBy(id: ColumnId, by: number) {
      const measured = measure(),
        width = measured[id]
      if (width !== undefined) onresize({ ...widths(), ...measured, [id]: clampWidth(width + by) }, true)
    },
    // Whether a click on the header is one, and not the end of a drag.
    clicked: () => !suppressClick,
    dispose() {
      stop?.(true)
    },
  }
}
