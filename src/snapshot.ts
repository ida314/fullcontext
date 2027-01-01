import { apartOf, kindTotals, sizeOf } from './account.ts'
import type { Account, Compaction, Request } from './account.ts'
import type { Kind } from './kinds.ts'
import { costOf, lastCosts, ratesOf, requestCost } from './money.ts'
import { part } from './parts.ts'
import type { Part } from './parts.ts'
import type { PriceTable } from './pricing.ts'

export type Cache = { isWarm: boolean; expiresAt?: number; ttl: '5m' | '1h'; recacheTokens?: number }

/** So much of a kind is to come; `isApart` where its place will not be known. */
export type Forecast = { kind: Kind; tokens: number; isApart?: boolean }

/** What the agent itself says about the session. */
export type Facts = {
  window: number
  threshold?: number
  /** What the agent says is in use. */
  tokens?: number
  model?: string
  /** The agent's name and version, such as `Claude Code 2.1.358`. */
  agent?: string
  /** Its own command for the totals by type. */
  totalsBy?: string
  cache?: Cache
  usd?: number
  skillSources: Record<string, string>
  /** Its own estimate, for before anything is sent. */
  forecast: Forecast[]
  deferredTokens?: number
}

export type Priced = { part: Part; last?: number; session?: number; recache?: number }

export type Snapshot = {
  state: 'ready' | 'forecast' | 'unavailable'
  why?: string
  facts: Facts
  parts: Part[]
  /** Where each part begins in the window, counted from 1 at the first whose place is known; those set apart begin before it. */
  starts: Map<Part, number>
  priced: Map<Part, Priced>
  used: number
  /** Parts before this index were in the last request; the rest answer it. */
  replyFrom: number
  totals: Partial<Record<Kind, number>>
  /** Totals when the last turn ended. */
  before?: Partial<Record<Kind, number>>
  request?: Request
  requests: number
  turn: number
  compaction?: Compaction
  /** Average tokens a turn has added lately. */
  perTurn?: number
  prices?: PriceTable
  /** How far the agent's own cost differs from these prices, as a ratio, once it is more than 2%. */
  drift?: number
  cost: { last?: number; session?: number; gone?: number }
  unmatched: number
  /** Answers that are nowhere recorded, whose cost had to be worked out. */
  workedOut: number
  /** Requests that are not on record, or whose answers are not: their cost is missing. */
  unrecorded: number
  now: number
}

/** The order a first request goes out in. */
const STARTUP: Kind[] = ['tools', 'mcp', 'system', 'context', 'memory', 'agents', 'skills', 'user']

export function snapshotOf(ledger: Account, facts: Facts, prices: PriceTable | undefined, drift: number | undefined, now: number): Snapshot {
  const base = { facts, requests: ledger.requests, turn: ledger.turn, prices, drift, unmatched: ledger.unmatched, workedOut: ledger.workedOut, unrecorded: ledger.unrecorded, now, compaction: ledger.compaction }
  const nothing = { starts: new Map(), priced: new Map(), used: 0, replyFrom: 0, totals: {}, cost: {} }
  const request = ledger.current
  if (ledger.fault !== undefined) return { ...base, ...nothing, parts: [], state: 'unavailable', why: ledger.fault }
  if (request === undefined || ledger.isStale) {
    const parts = STARTUP.flatMap(kind => facts.forecast.filter(one => one.kind === kind))
      .map(({ kind, tokens, isApart }) => part(kind === 'user' && ledger.isStale ? 'summary' : kind, 'Not sent yet', tokens, isApart ? { isApart } : {}))
    return { ...base, ...nothing, state: 'forecast', parts, replyFrom: parts.length, used: parts.reduce((total, one) => total + sizeOf(one), 0), totals: kindTotals(parts) }
  }
  const parts = ledger.parts()
  const lost = parts.filter(one => one.kind === 'unknown').length
  if (lost > 0 && lost > parts.length / 10) return { ...base, ...nothing, parts: [], state: 'unavailable', why: `${lost} of ${parts.length} messages could not be matched to the last request` }

  const replyFrom = parts.length - ledger.replyCount()
  const last = lastCosts(parts, request, replyFrom, prices)
  const starts = new Map<Part, number>()
  const apart = apartOf(parts)
  let used = 0
  for (const one of parts) {
    starts.set(one, used - apart + 1)
    used += sizeOf(one)
  }
  // How a request is billed is known once it is answered; until then, its model's usual rates.
  const rates = ratesOf(prices, request.billing ?? ledger.billingFor(request.model, used))
  const isLong = (facts.cache?.ttl ?? (request.write5m > request.write1h ? '5m' : '1h')) === '1h'
  const priced = new Map<Part, Priced>()
  parts.forEach((one, index) => priced.set(one, {
    part: one,
    last: last?.[index],
    session: costOf([one.spend], prices),
    recache: rates && (sizeOf(one) * (isLong ? rates.write1h : rates.write5m)) / 1e6,
  }))
  const session = costOf([ledger.all], prices)
  const held = costOf(parts.map(one => one.spend), prices)
  const ends = [...ledger.turnEnds]
  const steps = ends.slice(1).map((end, index) => end - ends[index]!).filter(step => step > 0).slice(-5)
  return {
    ...base,
    state: 'ready',
    parts,
    starts,
    priced,
    used,
    replyFrom,
    totals: kindTotals(parts),
    before: ledger.before,
    request,
    perTurn: steps.length > 0 ? steps.reduce((total, step) => total + step, 0) / steps.length : undefined,
    cost: { last: requestCost(request, prices), session, gone: session === undefined || held === undefined ? undefined : Math.max(0, session - held) },
  }
}
