import type { Kind } from './kinds.ts'
import { billingKey, kindTotals, sizeOf } from './ledger.ts'
import type { Compaction, Ledger, Request } from './ledger.ts'
import { costOf, lastCosts, ratesOf, requestCost } from './money.ts'
import { part } from './parts.ts'
import type { Part } from './parts.ts'
import type { PriceTable } from './pricing.ts'

export type Cache = { isWarm: boolean; expiresAt?: number; ttl: '5m' | '1h'; recacheTokens?: number }

/** What Claude Code itself says about the session. */
export type Facts = {
  window: number
  threshold?: number
  /** Prompt tokens of the last response. */
  tokens?: number
  model?: string
  version?: string
  cache?: Cache
  usd?: number
  skillSources: Record<string, string>
  /** `/context`'s own estimate, for before anything is sent. */
  forecast: { kind: Kind; tokens: number }[]
  deferredTokens?: number
}

export type Priced = { part: Part; last?: number; session?: number; recache?: number }

export type Snapshot = {
  state: 'ready' | 'forecast' | 'unavailable'
  why?: string
  facts: Facts
  parts: Part[]
  /** Where each part begins in the window, counted from 1. */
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
  /** How far Claude Code's own cost differs from these prices, as a ratio, once it is more than 2%. */
  drift?: number
  cost: { last?: number; session?: number; gone?: number }
  unmatched: number
  /** Answers neither heard nor in the transcript, whose cost had to be worked out. */
  workedOut: number
  now: number
}

/** The order a first request goes out in. */
const STARTUP: Kind[] = ['tools', 'mcp', 'system', 'memory', 'agents', 'skills', 'user']

export function snapshotOf(ledger: Ledger, facts: Facts, prices: PriceTable | undefined, drift: number | undefined, now: number): Snapshot {
  const base = { facts, requests: ledger.requests, turn: ledger.turn, prices, drift, unmatched: ledger.unmatched, workedOut: ledger.workedOut, now, compaction: ledger.compaction }
  const nothing = { starts: new Map(), priced: new Map(), used: 0, replyFrom: 0, totals: {}, cost: {} }
  const request = ledger.current
  if (ledger.fault !== undefined) {
    const why = request === undefined ? 'this session has no request records' : ledger.fault === 'unrecorded' ? 'the last request was not recorded' : 'part of the request records is missing'
    return { ...base, ...nothing, parts: [], state: 'unavailable', why }
  }
  if (request === undefined || ledger.isStale) {
    const parts = STARTUP.flatMap(kind => facts.forecast.filter(one => one.kind === kind))
      .map(({ kind, tokens }) => part(kind === 'user' && ledger.isStale ? 'summary' : kind, 'Not sent yet', tokens))
    return { ...base, ...nothing, state: 'forecast', parts, replyFrom: parts.length, used: parts.reduce((total, one) => total + sizeOf(one), 0), totals: kindTotals(parts) }
  }
  const parts = ledger.parts()
  const lost = parts.filter(one => one.kind === 'unknown').length
  if (lost > 0 && lost > parts.length / 10) return { ...base, ...nothing, parts: [], state: 'unavailable', why: `${lost} of ${parts.length} messages could not be matched to the last request` }

  const replyFrom = parts.length - ledger.replyCount()
  const last = lastCosts(parts, request, replyFrom, prices)
  const starts = new Map<Part, number>()
  let used = 0
  for (const one of parts) {
    starts.set(one, used + 1)
    used += sizeOf(one)
  }
  // How a request is billed is known once it is answered; until then, its model's usual rates.
  const rates = ratesOf(prices, request.billing ?? billingKey(request.model, {}, used))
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
