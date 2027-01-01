import { apartOf, sizeOf } from './account.ts'
import { isSetup } from './kinds.ts'
import type { Kind } from './kinds.ts'
import type { Part } from './parts.ts'

/**
 * A part, or the piece of one, that lies in a cell. `start` counts tokens from
 * the first whose place is known; those set apart lie before it, below zero.
 */
export type Slice = { part: Part; start: number; tokens: number }

export type Cell = {
  /** What fills most of the cell. */
  kind: Kind
  slices: Slice[]
}

/** Neighboring cells that show the same thing, and so light up, explain themselves and open as one; `first` counts columns. */
export type Group = { first: number; count: number; cell: Cell }

export type Bar = {
  /** One for each column, but for the empty one after what is set apart. */
  cells: Cell[]
  groups: Group[]
  /** Tokens one cell stands for, where no minimum stretches it. */
  scale: number
  used: number
  window: number
}

type Span = { kind: Kind; slices: Slice[]; tokens: number; least: number }

const SHOWN_FROM = 100

/**
 * Lays the window out over `width` columns, first token at the left. What is
 * set apart comes before it, with an empty column in between.
 */
export function layOut(parts: readonly Part[], window: number, threshold: number | undefined, width: number): Bar {
  const apart = parts.filter(one => one.isApart)
  const size = apartOf(parts)
  if (size === 0 || width < 3) return fill(parts, 0, window, threshold, width)
  const blocks = apart.filter((one, index) => one.kind !== apart[index - 1]?.kind).length
  const count = Math.min(width - 2, Math.max(blocks, Math.round((size * (width - 1)) / Math.max(window, size))))
  const left = fill(apart, -size, size, undefined, count, count)
  const right = fill(parts.filter(one => !one.isApart), 0, window - size, threshold && threshold - size, width - 1 - count)
  return {
    cells: [...left.cells, ...right.cells],
    groups: [...left.groups, ...right.groups.map(group => ({ ...group, first: group.first + count + 1 }))],
    scale: right.scale,
    used: size + right.used,
    window,
  }
}

/**
 * Lays `parts`, whose first token is number `from`, out over `width` cells.
 *
 * Each block of setup text gets at least one cell where it lies, as long as
 * that takes no more than `most`; the conversation between them, the free space
 * and the reserve share the rest in proportion. The cells always add up to
 * `width`.
 */
function fill(parts: readonly Part[], from: number, window: number, threshold: number | undefined, width: number, most = Math.floor(width / 2)): Bar {
  const spans: Span[] = []
  let used = 0
  for (const one of parts) {
    const slice: Slice = { part: one, start: from + used, tokens: sizeOf(one) }
    used += slice.tokens
    const kind = isSetup(one.kind) ? one.kind : 'user'
    const last = spans.at(-1)
    if (last?.kind === kind) {
      last.slices.push(slice)
      last.tokens += slice.tokens
    } else spans.push({ kind, slices: [slice], tokens: slice.tokens, least: isSetup(one.kind) ? 1 : 0 })
  }
  // The newest part of the conversation always shows, as does any sizable stretch between setup blocks.
  for (const span of spans) if (span.kind === 'user' && (span === spans.at(-1) || span.tokens >= SHOWN_FROM)) span.least = 1
  spans.push(...blanks(used, window, threshold))
  if (spans.length === 0 || width < 1) return { cells: [], groups: [], scale: 0, used, window }

  // Too narrow for a cell each: stretches of conversation give theirs up first, then the smallest blocks.
  const wanting = spans.filter(span => span.least > 0)
    .sort((a, b) => Number(isSetup(a.kind)) - Number(isSetup(b.kind)) || a.tokens - b.tokens)
  for (const span of wanting.slice(0, Math.max(0, wanting.length - most))) span.least = 0

  const share = perToken(spans, width)
  const cells: Cell[] = []
  let edge = 0
  let waiting: Slice[] = []
  for (const span of spans) {
    const from = Math.round(edge)
    edge += Math.max(span.least, span.tokens * share)
    const count = Math.min(width, Math.round(edge)) - from
    if (count <= 0) {
      const before = cells.at(-1)
      if (before) before.slices.push(...span.slices)
      else waiting.push(...span.slices)
      continue
    }
    cells.push(...cut(span, count))
    if (waiting.length > 0) {
      cells[from]!.slices.unshift(...waiting)
      waiting = []
    }
  }
  return { cells, groups: group(cells), scale: share > 0 ? 1 / share : 0, used, window }
}

/** Cells per token once every span has its minimum. */
function perToken(spans: readonly Span[], width: number): number {
  let room = width
  let flowing = [...spans]
  for (;;) {
    const tokens = flowing.reduce((total, span) => total + span.tokens, 0)
    const share = tokens > 0 ? room / tokens : 0
    const small = flowing.filter(span => span.tokens * share < span.least)
    if (small.length === 0) return share
    for (const span of small) room -= span.least
    flowing = flowing.filter(span => !small.includes(span))
  }
}

function cut(span: Span, count: number): Cell[] {
  const per = span.tokens / count
  const first = span.slices[0]!.start
  const cells: Cell[] = []
  let next = 0
  for (let i = 0; i < count; i++) {
    const from = first + i * per
    const to = i === count - 1 ? Infinity : first + (i + 1) * per
    const slices: Slice[] = []
    while (next < span.slices.length) {
      const whole = span.slices[next]!
      const start = Math.max(from, whole.start)
      const end = Math.min(to, whole.start + whole.tokens)
      if (end > start) slices.push({ part: whole.part, start, tokens: end - start })
      if (whole.start + whole.tokens > to) break
      next++
    }
    if (slices.length === 0) slices.push({ ...span.slices[Math.min(next, span.slices.length - 1)]!, tokens: 0 })
    cells.push({ kind: heaviest(slices), slices })
  }
  return cells
}

export function heaviest(slices: readonly Slice[]): Kind {
  const totals = new Map<Kind, number>()
  for (const { part, tokens } of slices) totals.set(part.kind, (totals.get(part.kind) ?? 0) + tokens)
  let best = slices[0]!.part.kind
  for (const [kind, tokens] of totals) if (tokens > (totals.get(best) ?? 0)) best = kind
  return best
}

/** What the window has left after `used` tokens: room to fill, then what auto-compact keeps clear. */
export function blanks(used: number, window: number, threshold: number | undefined): Span[] {
  const limit = threshold === undefined ? window : Math.min(threshold, window)
  const free = Math.max(0, limit - used)
  const reserve = Math.max(0, window - Math.max(limit, used))
  const blank = (kind: 'free' | 'reserve', start: number, tokens: number): Span => ({
    kind, tokens, least: kind === 'reserve' ? 1 : 0,
    slices: [{ start, tokens, part: { kind, label: '', est: tokens, size: tokens, isExact: false, spend: {} } }],
  })
  return [blank('free', used, free), blank('reserve', used + free, reserve)].filter(span => span.tokens > 0)
}

function group(cells: readonly Cell[]): Group[] {
  const found: Group[] = []
  cells.forEach((cell, index) => {
    const last = found.at(-1)
    if (last && isOne(last.cell, cell)) {
      last.count++
      last.cell = { kind: cell.kind, slices: merge(last.cell.slices, cell.slices) }
    } else found.push({ first: index, count: 1, cell })
  })
  return found
}

/** One block of setup text, or one long message, across several cells. */
function isOne(a: Cell, b: Cell): boolean {
  if (a.kind !== b.kind) return false
  if (a.kind === 'free' || a.kind === 'reserve') return true
  if (isSetup(a.kind)) return a.slices.at(-1)!.start + a.slices.at(-1)!.tokens >= b.slices[0]!.start - 1
  return a.slices.length === 1 && b.slices.length === 1 && a.slices[0]!.part === b.slices[0]!.part
}

function merge(a: readonly Slice[], b: readonly Slice[]): Slice[] {
  const all = a.map(slice => ({ ...slice }))
  for (const slice of b) {
    const last = all.at(-1)
    if (last && last.part === slice.part && Math.abs(last.start + last.tokens - slice.start) < 1) last.tokens += slice.tokens
    else all.push({ ...slice })
  }
  return all
}
