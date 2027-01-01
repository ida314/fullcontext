import { apartOf, sizeOf } from './account.ts'
import { FORECAST, about, costSoFar, describe, headline } from './detail.ts'
import type { Line } from './detail.ts'
import { NAMES } from './kinds.ts'
import type { Kind } from './kinds.ts'
import type { Snapshot } from './snapshot.ts'
import { count, dayName, dollars, percent, plural, startText, tokensText } from './words.ts'

/** What the API counted for `/context`'s categories, with this mod's figure where the two mean the same thing. */
export type Recount = { at: number; rows: { name: string; exact: number; here?: number }[] }

export type Section = { kind: Kind; head: Line; lines: Line[]; hidden: number }

const SHORT = 6
const LONG = 600
export const PAGE = 250

export function summary(snap: Snapshot, recount: Recount | undefined): Line[] {
  const { facts, used, cost, prices } = snap
  if (snap.state === 'unavailable') return [{ text: `Order unavailable: ${snap.why}.` }, ...(facts.totalsBy ? [{ text: `${facts.totalsBy} still shows the totals by type.`, isDim: true }] : [])]
  const lines: Line[] = [{ isTitle: true, text: `${count(used)} of ${count(facts.window)} tokens in use (${percent(used, facts.window)})` }]
  lines.push(...about('free', snap))
  if (snap.state === 'forecast') return [...lines, { text: FORECAST, isDim: true }]
  const last = snap.request?.total === undefined ? 'Last request not counted yet' : `${dollars(cost.last)} last request`
  lines.push({ text: `${last} · ${dollars(cost.session)} this conversation (${prices?.source ?? `~API list price, ${dayName(prices)}; no charge on a subscription`})` })
  if (cost.gone !== undefined && cost.gone >= 0.0005) lines.push({ text: `${dollars(cost.gone)} of it went on content no longer in the window` })
  if (snap.workedOut > 0) lines.push({ text: `~ ${plural(snap.workedOut, 'reply has', 'replies have')} no recorded token count: the cost is worked out from the requests before and after` })
  if (snap.unrecorded > 0) lines.push({ text: `The cost of ${plural(snap.unrecorded, 'earlier request')} is missing here: ${snap.unrecorded === 1 ? 'it or its answer is' : 'they or their answers are'} not on record` })
  // Its count can start again when a session is resumed: then it says nothing of the whole.
  if (facts.usd !== undefined && facts.usd >= (cost.session ?? 0)) lines.push({ text: `${dollars(facts.usd)} by the agent’s own count, which adds subagents and background requests` })
  if (snap.unmatched > 0) lines.push({ text: `${plural(snap.unmatched, 'message')} could not be identified` })
  lines.push({ text: '~ marks a share of an exact total: each request’s total is the API’s own count.', isDim: true })
  if (apartOf(snap.parts) > 0) lines.push({ text: 'Starts are counted without the tools, whose own place is not known.', isDim: true })
  if (recount) {
    lines.push({ isTitle: true, text: 'Counted by the API, by /context’s categories' })
    for (const row of recount.rows) lines.push({ figure: count(row.exact), text: `${row.name}${row.here === undefined ? '' : ` · the bar says ~${count(row.here)}`}` })
  }
  return lines
}

/** Digits of the largest place in the window, and one more for `~`. */
const digits = (snap: Snapshot): number => count(snap.facts.window).length + 1

/** What stands over the rows of `byType`. */
export const columnNames = (snap: Snapshot): string => `${'starts at'.padStart(digits(snap))}  ${'tokens'.padStart(7)}`

/** Rows in columns: where each begins, its size and its turn, then its words. */
function inColumns(lines: readonly Line[], width: number): Line[] {
  const turnOf = ({ turn }: Line) => (turn ? `turn ${turn}` : '')
  const widest = Math.max(...lines.map(line => turnOf(line).length))
  return lines.map(line => {
    if (line.start === undefined) return line
    return { ...line, figure: `${startText(line.start, line.isRough).padStart(width)}  ${(line.figure ?? '').padStart(7)}${widest > 0 ? `  ${turnOf(line).padEnd(widest)}` : ''}` }
  })
}

/** Every type in the window, largest first; the `open` one with its whole list. */
export function byType(snap: Snapshot, open: Kind | undefined, width: number): Section[] {
  const { totals, facts } = snap
  const kinds = (Object.keys(totals) as Kind[]).sort((a, b) => totals[b]! - totals[a]!)
  return kinds.map(kind => {
    const parts = snap.parts.filter(one => one.kind === kind)
    const size = tokensText(totals[kind]!, parts.length === 1 && parts[0]!.isExact)
    const cost = costSoFar(snap, parts.map(part => ({ part, tokens: sizeOf(part) })))
    const lines = snap.state === 'forecast' ? [] : about(kind, snap)
    const most = kind === open ? LONG : lines.length <= SHORT + 1 ? lines.length : SHORT
    return {
      kind,
      head: headline(kind, NAMES[kind], size, totals[kind]!, facts.window, cost, width),
      lines: inColumns(lines.slice(0, most), digits(snap)),
      hidden: Math.max(0, lines.length - most),
    }
  })
}

/** One page of the window's parts in the order sent: where each starts, its size, its cost so far. */
export function inOrder(snap: Snapshot, page: number): { lines: Line[]; pages: number } {
  const lines = snap.parts.slice(page * PAGE, (page + 1) * PAGE).map((one): Line => {
    const cost = snap.priced.get(one)?.session
    return {
      kind: one.kind,
      figure: `${startText(snap.starts.get(one)!).padStart(7)} ${tokensText(sizeOf(one), one.isExact).padStart(7)} ${(cost === undefined ? '' : dollars(cost)).padStart(7)}`,
      text: describe(one),
    }
  })
  return { lines, pages: Math.ceil(snap.parts.length / PAGE) }
}
