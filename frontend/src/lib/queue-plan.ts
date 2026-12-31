import type { Track } from './music'
import { shuffle } from './shuffle'

// Position is relative to the frozen collection, never a provider track ID.
export const MAX_PLANNED_TRACKS = 1_000_000
export type QueueRange = {
  resolvedCount?(): number | undefined
  count: number
  unknownCount?: boolean
  title?: string
  identity?(position: number): string | undefined
  read(position: number, current: () => boolean): Promise<Track | undefined>
}

export const songIdentity = (song: Track) =>
  song.catalogRef ? song.catalogRef.kind + ':' + song.catalogRef.id : song.source + ':' + song.rawId

export class RetryableQueueError extends Error {}

export class QueuePlan {
  // Reuse consumed positions for deferred slots so one offline provider cannot
  // block playable tracks from another range or allocate another playlist.
  private deferred = 0
  private readonly delayed = new Set<QueueRange>()
  private failure?: Error
  private readonly ends: Uint32Array
  private size: number
  private shuffled = false
  private positions: Uint32Array
  private offset = 0
  private taken: Uint8Array
  private readonly prepared = new Map<number, Track>()
  private readonly entries = new Map<string, number>()
  private readonly reservations = new Map<string, { ids: Set<string>; held?: { slot: number; track: Track } }>()
  private readonly seen = new Set<string>()
  private readonly failed = new Set<QueueRange>()
  warning = ''
  private unique = false
  private generation = 0

  private readonly ranges: QueueRange[]
  private extra = 0
  private edited?: number[]
  private normalStart = 0
  constructor(
    ranges: QueueRange[],
    readonly setDraining: (active: boolean) => void = () => {},
  ) {
    this.ranges = ranges
    let count = 0
    this.ends = Uint32Array.from(ranges, (range) => (count += range.count))
    this.size = count
    this.taken = new Uint8Array(count)
    this.positions = Uint32Array.from({ length: count }, (_, index) => index)
  }

  get remaining() {
    return this.positions.length - this.offset + this.deferred
  }

  private locate(slot: number) {
    let lo = 0
    let hi = this.ends.length - 1
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (slot < this.ends[mid]) hi = mid
      else lo = mid + 1
    }
    return { range: this.ranges[lo], position: slot - (this.ends[lo - 1] ?? 0) }
  }

  // Return only unplayed rows to the pool. Previously removed entries stay removed.
  reset(shuffled: boolean, unique: boolean, played: Track[], upcoming: Track[]) {
    this.generation++
    this.deferred = 0
    this.delayed.clear()
    this.failure = undefined
    this.shuffled = shuffled
    this.unique = shuffled && unique
    this.seen.clear()
    this.reservations.clear()
    if (this.unique) for (const song of played) this.seen.add(songIdentity(song))
    for (const song of upcoming) {
      const slot = this.entries.get(song.queueEntryId ?? '') ?? this.size + this.extra++
      if (slot < this.size) this.taken[slot] = 0
      this.prepared.set(slot, song)
    }
    const total = this.size + [...this.prepared.keys()].filter((slot) => slot >= this.size).length
    const order = new Uint32Array(total)
    const keys = new Set(this.seen)
    let count = 0
    const include = (slot: number) => {
      if (this.taken[slot]) return
      if (this.unique) {
        const ready = this.prepared.get(slot)
        if (slot >= this.size) {
          // Every explicit addition is a removable occurrence. The player
          // defers repeats in its permutation while preserving the rows.
          if (ready) this.reserve([ready])
        } else {
          const { range, position } = this.locate(slot)
          const key = ready ? songIdentity(ready) : range.identity?.(position)
          if (key && keys.has(key)) return
          if (key) keys.add(key)
        }
      }
      order[count++] = slot
    }
    // Resume in collection order after the current occurrence, wrapping to unplayed earlier slots.
    const current = this.entries.get(played.at(-1)?.queueEntryId ?? '') ?? -1
    const edited = this.edited
    const start = shuffled ? 0 : edited ? edited.indexOf(current) + 1 : current >= this.size ? 0 : current + 1
    if (!shuffled) this.normalStart = start
    const length = edited?.length ?? this.size
    for (let i = 0; i < length; i++) {
      const index = (start + i) % length
      const slot = edited?.[index] ?? index
      if (slot < this.size || this.prepared.has(slot)) include(slot)
    }
    const included = edited ? new Set(edited) : undefined
    const extras = [...this.prepared.keys()]
      .filter((slot) => slot >= this.size && !included?.has(slot))
      .sort((a, b) => a - b)
    for (const slot of extras) include(slot)
    this.offset = 0
    this.positions = shuffled ? shuffle(count).map((index) => order[index]) : order.subarray(0, count)
  }

  // An uncounted collection starts as one slot. Only expand it on demand.
  // Slot numbers are internal. Existing occurrence IDs and played history stay intact.
  private expand(range: QueueRange, slot: number) {
    const count = range.resolvedCount?.()
    if (count === undefined) return
    const added = count - range.count
    if (this.size + added > MAX_PLANNED_TRACKS)
      throw new Error('Too many songs to queue at once. Narrow your selection.')
    range.unknownCount = false
    if (added <= 0) return
    let next = this.shuffled ? this.offset + 1 : this.positions.indexOf(slot, this.offset) + 1
    if (!next) {
      // The former last slot may already have played or been removed.
      const first = slot - range.count + 1
      next = this.positions.findLastIndex((value, index) => index >= this.offset && value >= first && value <= slot) + 1
    }
    range.count = count
    this.size += added
    for (let i = this.ranges.indexOf(range); i < this.ends.length; i++) this.ends[i] += added
    const shift = (value: number) => (value > slot ? value + added : value)
    if (this.edited) {
      if (this.edited.indexOf(slot) + 1 < this.normalStart) this.normalStart += added
      const order: number[] = []
      for (const value of this.edited) {
        order.push(shift(value))
        if (value === slot) for (let i = 1; i <= added; i++) order.push(slot + i)
      }
      this.edited = order
    } else if (this.normalStart > slot + 1) this.normalStart += added
    for (const { held } of this.reservations.values()) if (held) held.slot = shift(held.slot)
    const taken = new Uint8Array(this.size)
    taken.set(this.taken.subarray(0, slot + 1))
    taken.set(this.taken.subarray(slot + 1), slot + 1 + added)
    this.taken = taken
    for (const [id, value] of this.entries) this.entries.set(id, shift(value))
    const ready = [...this.prepared]
    this.prepared.clear()
    for (const [value, song] of ready) this.prepared.set(shift(value), song)
    const order = new Uint32Array(this.positions.length + added)
    order.set(this.positions.subarray(0, next).map(shift))
    order.set(this.positions.subarray(next).map(shift), next + added)
    for (let i = 1; i <= added; i++) order[next - 1 + i] = slot + i
    if (this.shuffled) {
      const remaining = order.slice(this.offset)
      order.set(
        shuffle(remaining.length).map((i) => remaining[i]),
        this.offset,
      )
    }
    this.positions = order
    return this.shuffled
  }

  move(queue: Track[], from: number, to: number) {
    // Rows may include explicit additions between the prepared and unread
    // songs. Store the edited order independently of provider read offsets.
    const rows = queue.map((row) => {
      const id = row.queueEntryId!
      const slot = this.entries.get(id) ?? this.size + this.extra++
      this.entries.set(id, slot)
      return slot
    })
    const [moved] = rows.splice(from, 1)
    rows.splice(to, 0, moved)
    const shown = new Set(rows)
    // Keep the entire circular traversal, including buffered and deferred rows.
    const length = this.edited?.length ?? this.size
    for (let i = 0; i < length; i++) {
      const index = (this.normalStart + i) % length
      const slot = this.edited?.[index] ?? index
      if (!shown.has(slot)) rows.push(slot)
    }
    this.normalStart = 0
    this.edited = rows
  }

  reserve(tracks: Track[]) {
    if (!this.unique) return
    for (const track of tracks) {
      const key = songIdentity(track)
      if (!track.queueEntryId || this.seen.has(key)) continue
      const reservation = this.reservations.get(key) ?? { ids: new Set<string>() }
      reservation.ids.add(track.queueEntryId)
      this.reservations.set(key, reservation)
    }
  }

  release(track: Track, newId: () => string) {
    const key = songIdentity(track)
    const reservation = this.reservations.get(key)
    if (!reservation?.ids.delete(track.queueEntryId ?? '') || reservation.ids.size) return
    this.reservations.delete(key)
    const held = reservation.held
    if (held) return this.claim(held.slot, held.track, newId)
  }

  private claim(slot: number, track: Track, newId: () => string) {
    if (this.unique && slot < this.size) this.seen.add(songIdentity(track))
    const entry = { ...track, queueEntryId: this.prepared.get(slot)?.queueEntryId ?? newId() }
    if (slot < this.size) this.taken[slot] = 1
    this.entries.set(entry.queueEntryId, slot)
    this.prepared.delete(slot)
    return entry
  }

  async take(current: () => boolean, newId: () => string, selected = false) {
    const generation = this.generation
    const valid = () => generation === this.generation && current()
    while (valid() && this.remaining) {
      if (this.offset === this.positions.length) {
        this.positions = this.positions.subarray(0, this.deferred)
        this.offset = 0
        this.deferred = 0
        this.delayed.clear()
        const error = this.failure
        this.failure = undefined
        throw error
      }
      const slot = this.positions[this.offset]
      const { range, position } = this.locate(slot)
      let track = this.prepared.get(slot)
      if (!track && !this.failed.has(range) && !this.delayed.has(range)) {
        try {
          track = await range.read(position, valid)
          if (valid() && range.resolvedCount && this.expand(range, slot - position + range.count - 1)) continue
        } catch (error) {
          if (!valid()) return
          if (selected && range === this.ranges[0]) throw error
          const message = error instanceof Error ? error.message : String(error)
          if (
            error instanceof RetryableQueueError ||
            error instanceof TypeError ||
            /network|failed to fetch|offline|time.?out|timed out|rate.limit|temporar|connection|retry after|ECONN|\b(5\d\d|429)\b/i.test(
              message,
            )
          ) {
            this.delayed.add(range)
            this.failure = error instanceof Error ? error : new Error(message)
          } else {
            this.failed.add(range)
            this.warning = `Skipped ${range.title ?? 'collection'}. ${message}`
          }
        }
      }
      if (!valid()) return
      this.offset++
      if (!track && this.delayed.has(range)) this.positions[this.deferred++] = slot
      if (!track?.available) continue
      const key = songIdentity(track)
      if (this.unique && slot < this.size && this.seen.has(key)) continue
      const reservation = this.reservations.get(key)
      if (reservation && slot < this.size) {
        reservation.held ??= { slot, track }
        continue
      }
      return this.claim(slot, track, newId)
    }
  }
}
