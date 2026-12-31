import { isSetup } from './kinds.ts'
import type { Kind } from './kinds.ts'
import { sizeOf } from './ledger.ts'
import type { Part } from './parts.ts'

/** A part, or the piece of one, that lies in a cell; `start` counts tokens from the window's first. */
export type Slice = { part: Part; start: number; tokens: number }

export type Cell = {
  /** What fills most of the cell. */
  kind: Kind
  slices: Slice[]
}

/** Neighboring cells that show the same thing, and so light up, explain themselves and open as one. */
export type Group = { first: number; count: number; cell: Cell }

export type Bar = {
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
 * Lays the window out over `width` cells, first token at the left.
 *
 * Each block of setup text gets at least one cell where it lies; the
 * conversation between them, the free space and the reserve share the rest in
 * proportion. The cells always add up to `width`.
 */
export function layOut(parts: readonly Part[], window: number, threshold: number | undefined, width: number): Bar {
  const spans: Span[] = []
  let used = 0
  for (const one of parts) {
    const slice: Slice = { part: one, start: used, tokens: sizeOf(one) }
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
  for (const span of wanting.slice(0, Math.max(0, wanting.length - Math.floor(width / 2)))) span.least = 0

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
