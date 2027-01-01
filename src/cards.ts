import { apartOf, sizeOf } from './account.ts'
import type { Bar, Cell, Group, Slice } from './bar.ts'
import { about, costSoFar, headline, inFull, lineOf, titleOf, when } from './detail.ts'
import type { Line } from './detail.ts'
import { NAMES, isSetup } from './kinds.ts'
import type { Kind } from './kinds.ts'
import type { Part } from './parts.ts'
import type { Snapshot } from './snapshot.ts'
import { count, dollars, percent, pricedBy, signed, tokensText } from './words.ts'

export type Card = { first: number; count: number; kind: Kind; lines: Line[] }

/** The band draws its first 100,000 characters, hidden cards and other mods' rows included. */
const MOST_TEXT = 80_000

/** One card for each group of the bar's cells, at most `rows` lines of `width` characters. */
export function cardsFor(snap: Snapshot, bar: Bar, rows: number, width: number): Card[] {
  const known = new Map<Kind, Line[]>()
  const all = (kind: Kind): Line[] => {
    const lines = known.get(kind) ?? about(kind, snap).map(inFull)
    known.set(kind, lines)
    return lines
  }
  const deal = ({ first, count, cell }: Group, most: number): Card =>
    ({ first, count, kind: cell.kind, lines: linesOf(cell, snap, all, most, width).map(line => cut(line, width)) })
  // Blocks and free space are few; the many cells of a long conversation share the text they leave.
  const few = bar.groups.map(group => (isBlock(group.cell.kind) ? deal(group, rows) : undefined))
  for (let most = rows; ; most--) {
    const cards = bar.groups.map((group, index) => few[index] ?? deal(group, most))
    if (most <= 4 || lengthOf(cards) <= MOST_TEXT) return cards
  }
}

export const lengthOf = (cards: readonly Card[]): number =>
  cards.reduce((total, card) => total + card.lines.reduce((sum, line) => sum + line.text.length + (line.figure?.length ?? 0) + 3, 0), 0)

const cut = (line: Line, width: number): Line =>
  line.text.length > width && line.isTitle !== true ? { ...line, text: `${line.text.slice(0, width - 1)}…` } : line

/**
 * Too many rows for `room`: what you wrote and the largest stay, in the order
 * given, and a last row names what it can of the others and tells how to see them.
 */
function squeeze(lines: readonly Line[], room: number, width: number, rest: string): Line[] {
  if (lines.length <= room) return [...lines]
  if (room < 1) return []
  const rank = (line: Line) => (line.kind === 'user' ? Number.MAX_VALUE : line.tokens ?? Number.MAX_VALUE)
  const kept = new Set([...lines].sort((a, b) => rank(b) - rank(a)).slice(0, room - 1))
  const others = lines.filter(line => !kept.has(line))
  const names: string[] = []
  let left = width - 10 - rest.length
  for (const { short, figure, text } of others) {
    const name = short === undefined ? text : `${short} ${figure}`
    if (name.length > left && names.length > 0) break
    names.push(name.length > left ? `${name.slice(0, left - 1)}…` : name)
    left -= name.length + 3
    if (left < 0) break
  }
  if (names.length < others.length) names.push(`${others.length - names.length} more${rest}`)
  return [...lines.filter(line => kept.has(line)), { text: names.join(' · '), isDim: true }]
}

/** A stretch that is one thing, whatever small pieces lie in its cells. */
const isBlock = (kind: Kind): boolean => isSetup(kind) || kind === 'free' || kind === 'reserve'

/** The slices a cell is colored for: all of a conversation's, and a block's own. */
export const ownOf = ({ kind, slices }: Cell): Slice[] => (isBlock(kind) ? slices.filter(({ part }) => part.kind === kind) : slices)

/** What opens a group's card and its pane: how much there is of it, where it lies and what it costs. */
export function topOf(cell: Cell, snap: Snapshot, width: number): Line[] {
  const { kind } = cell
  const { window } = snap.facts
  const own = ownOf(cell)
  const size = own.reduce((total, slice) => total + slice.tokens, 0)
  const only = new Set(own.map(slice => slice.part)).size === 1 ? own[0]!.part : undefined
  const isEmpty = kind === 'free' || kind === 'reserve'
  const isExact = isEmpty || (only !== undefined && only.isExact && Math.abs(size - sizeOf(only)) < 1)
  const name = isBlock(kind) || snap.state !== 'ready' ? NAMES[kind] : only ? titleOf(only) : `Mostly ${lower(kind)}`
  const first = headline(kind, name, tokensText(size, isExact), size, window, costSoFar(snap, own), width)
  if (snap.state !== 'ready' || isEmpty) return [first]

  const start = own[0]!.start
  const total = snap.totals[kind] ?? 0
  const place = [start < 0 ? 'Position not known' : `Tokens ${count(start + 1)}–${count(start + size)}${apartOf(snap.parts) > 0 ? ' (tools not counted)' : ''}`]
  if (snap.before) place.push(`last turn ${signed(total - (snap.before[kind] ?? 0))}`)
  if (Math.abs(total - size) >= 1) place.push(`${lower(kind)} in all ${count(total)} (${percent(total, window)})`)
  return [first, { text: place.join(' · ') }, costLine(own, snap, width)]
}

const CLICK = ': click to see all'
const LIST = ' in /fullcontext'

function linesOf(cell: Cell, snap: Snapshot, all: (kind: Kind) => Line[], rows: number, width: number): Line[] {
  const { kind, slices } = cell
  const top = topOf(cell, snap, width)
  const room = rows - top.length
  const own = ownOf(cell)
  const parts = [...new Set(own.map(slice => slice.part))]
  if (isBlock(kind)) {
    const guests = slices.filter(slice => !own.includes(slice)).map(partLine)
    const also = guests.length === 0 ? [] : [{ text: 'Also here, too small for a cell:', isDim: true }, ...guests]
    return [...top, ...squeeze([...about(kind, snap, parts).map(inFull), ...also], room, width, CLICK)]
  }

  const [only] = parts.length === 1 ? parts : []
  const here: Line[] = only ? factsOf(only, snap.now) : slices.map(partLine)
  // What is here comes first; its type as a whole gets the rows that are left, and one at least on a tall card.
  const listed = squeeze(here, room >= 5 ? room - 1 : room, width, CLICK)
  return [...top, ...listed, ...squeeze(all(kind), room - listed.length, width, LIST)]
}

/** When a part came, how it ended, and its first words. */
export function factsOf(one: Part, now: number): Line[] {
  const facts = [when(one, now), ...(one.kind === 'output' ? [one.status === 'error' ? 'failed' : 'ok', one.cut ?? 'complete'] : [])]
  return [facts.filter(Boolean).join(' · '), one.preview ?? ''].filter(Boolean).map(text => ({ text }))
}

function partLine({ part, tokens }: Slice): Line {
  const whole = sizeOf(part)
  const line = tokens < whole - 1 ? lineOf(part, `${count(tokens)} of ${count(whole)}`) : lineOf(part)
  return { ...inFull(line), kind: part.kind, tokens }
}

const lower = (kind: Kind): string => (kind === 'mcp' ? NAMES.mcp : NAMES[kind].toLowerCase())

/** These tokens' share of what the parts they belong to cost in the last request, and would cost to cache again. */
function costLine(slices: readonly Slice[], snap: Snapshot, width: number): Line {
  const isAnswered = snap.request?.total !== undefined
  const sum = (key: 'last' | 'recache') => slices.reduce<number | undefined>((total, { part, tokens }) => {
    const value = snap.priced.get(part)?.[key]
    return total === undefined || value === undefined ? undefined : total + (value * tokens) / sizeOf(part)
  }, 0)
  const recache = sum('recache')
  const last = isAnswered ? sum('last') : 0
  if (recache === undefined || last === undefined) return { text: `No price for ${snap.request?.model ?? 'this model'}`, isDim: true }
  const off = snap.drift === undefined ? '' : ` · the agent’s own figures differ by ${Math.round(Math.abs(snap.drift - 1) * 100)}%`
  const above = costSoFar(snap, slices) === undefined ? '' : `above: ${snap.unrecorded > 0 ? 'the requests on record' : 'this session so far'}`
  const now = isAnswered ? `${dollars(last)} last request` : 'Last request not counted yet'
  const long = [now, `${dollars(recache)} to re-cache`, above].filter(Boolean).join(' · ')
  const dated = `${long} (${pricedBy(snap.prices)})${off}`
  return { text: dated.length <= width ? dated : `${long} (${snap.prices?.source ?? 'API list'}${off === '' ? '' : ', disputed'})` }
}
