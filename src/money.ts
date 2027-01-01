import { sizeOf } from './account.ts'
import type { Request } from './account.ts'
import type { Part, Spend } from './parts.ts'
import { ratesFor } from './pricing.ts'
import type { Billing, PriceTable, Rates } from './pricing.ts'

/** What `billingKey` wrote, read back. */
function billingOf(key: string): Billing {
  const [model = '', fast, us, hundreds] = key.split('|')
  return { model, isFast: fast === 'fast', isUsOnly: us === 'us', promptTokens: Number(hundreds) * 100_000 }
}

const known = new WeakMap<PriceTable, Map<string, Rates | undefined>>()

export function ratesOf(table: PriceTable | undefined, key: string | undefined): Rates | undefined {
  if (table === undefined || key === undefined) return undefined
  let rates = known.get(table)
  if (rates === undefined) known.set(table, (rates = new Map()))
  if (!rates.has(key)) rates.set(key, ratesFor(table, billingOf(key)))
  return rates.get(key)
}

/** Dollars for what was billed, or undefined when any of it has no listed price. */
export function costOf(spends: readonly Spend[], table: PriceTable | undefined): number | undefined {
  let dollars = 0
  for (const spend of spends) {
    for (const [key, [plain, write5m, write1h, read, output]] of Object.entries(spend)) {
      const rates = ratesOf(table, key)
      if (rates === undefined) return undefined
      dollars += plain * rates.input + write5m * rates.write5m + write1h * rates.write1h + read * rates.read + output * rates.output
    }
  }
  return dollars / 1e6
}

/** What each part cost in the last request, by where it lay: from cache, written to it, or neither. */
export function lastCosts(parts: readonly Part[], request: Request, replyFrom: number, table: PriceTable | undefined): number[] | undefined {
  const rates = ratesOf(table, request.billing)
  if (rates === undefined || request.total === undefined) return undefined
  const zones: [number, number][] = [
    [request.read, rates.read],
    [request.read + request.write1h, rates.write1h],
    [request.read + request.write1h + request.write5m, rates.write5m],
    [request.total, rates.input],
  ]
  let at = 0
  return parts.map((part, index) => {
    const size = sizeOf(part)
    if (index >= replyFrom) return (size * rates.output) / 1e6
    const end = at + size
    let from = 0
    let dollars = 0
    for (const [to, rate] of zones) {
      dollars += Math.max(0, Math.min(end, to) - Math.max(at, from)) * rate
      from = to
    }
    at = end
    return dollars / 1e6
  })
}

export const requestCost = (request: Request | undefined, table: PriceTable | undefined): number | undefined => {
  const rates = ratesOf(table, request?.billing)
  if (rates === undefined || request?.total === undefined) return undefined
  const plain = request.total - request.read - request.write1h - request.write5m
  return (plain * rates.input + request.write5m * rates.write5m + request.write1h * rates.write1h
    + request.read * rates.read + request.output * rates.output) / 1e6
}

/**
 * How far the agent's own figures are from these prices, by the ratio of the two
 * for each of the last steps. Other requests only ever add to its side, so one
 * step that agrees clears the prices, and where none does the lowest tells most.
 */
export const driftOf = (ratios: readonly number[]): number | undefined =>
  ratios.length < 4 || ratios.some(ratio => Math.abs(ratio - 1) <= 0.02) ? undefined : Math.min(...ratios)
