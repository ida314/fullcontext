import type { PriceTable } from '../src/pricing.ts'

type Cost = { input: number; output: number; cache: { read: number; write: number } }
/** What opencode knows of a model, as far as it matters here. */
export type ModelFacts = {
  id: string
  providerID: string
  name: string
  /** Dollars per million tokens; an entry with a tier is for prompts of more than its size. */
  cost?: (Cost & { tier?: { size: number } })[]
  limit: { context: number; input?: number }
}

/** Below this no price differs from the one that a model starts with. */
const sizesOf = ({ cost = [] }: ModelFacts): number[] => cost.map(one => one.tier?.size ?? 0)

export const modelName = ({ providerID, id }: Pick<ModelFacts, 'providerID' | 'id'>): string => `${providerID}/${id}`

/** The rates that opencode bills a prompt of so many tokens at, by the name they have in the table. */
export function rateName(model: string, total: number, sizes: readonly number[] = []): string {
  return `${model}#${Math.max(0, ...sizes.filter(size => size < total))}|||0`
}

/** The prices opencode has for `models`, and the prompt sizes at which each model's change. */
export function pricesOf(models: readonly ModelFacts[]): { table: PriceTable; sizes: Map<string, number[]> } {
  const table: PriceTable = { day: '', source: 'opencode’s prices', models: [] }
  for (const model of models) {
    for (const { tier, input, output, cache } of model.cost ?? []) {
      // Where writing to the cache has no price of its own, it costs what any input does.
      const write = cache.write || input
      table.models.push({ key: `${modelName(model)}#${tier?.size ?? 0}`, name: model.name, rates: { input, output, read: cache.read, write5m: write, write1h: write } })
    }
  }
  return { table, sizes: new Map(models.map(model => [modelName(model), sizesOf(model)])) }
}

/** What a model takes in at most, and what it holds when opencode compacts, by the settings for that; none where it never does. */
export function limitsOf({ limit }: ModelFacts, settings: { auto?: boolean; buffer?: number | string } = {}): { window: number; threshold?: number } {
  const window = limit.input && limit.context ? Math.min(limit.input, limit.context) : limit.input || limit.context
  if (settings.auto === false || window === 0) return { window }
  const { buffer } = settings
  const share = typeof buffer === 'string' ? (window * Number.parseFloat(buffer)) / 100 : buffer
  const kept = share !== undefined && share >= 0 && share < window ? share : Math.max(Math.floor(window * 0.15), window >= 32_000 ? 16_000 : 0)
  return { window, threshold: Math.floor(window - kept) }
}
