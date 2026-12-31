import type { PriceTable } from './pricing.ts'

/** The rates on Anthropic's pricing page the day this was written: used until the first daily read. */
export const SHIPPED: PriceTable = {
  day: '2026-12-31',
  models: [
    {key: 'fable 5.2', name: 'Claude Fable 5.2', rates: {input: 8, write5m: 10, write1h: 16, read: 0.2, output: 40}, fast: {input: 16, output: 80}},
    {key: 'mythos 5.2', name: 'Claude Mythos 5.2', rates: {input: 8, write5m: 10, write1h: 16, read: 0.2, output: 40}, fast: {input: 16, output: 80}},
    {key: 'fable 5.1', name: 'Claude Fable 5.1', rates: {input: 10, write5m: 12.5, write1h: 20, read: 0.25, output: 50}},
    {key: 'mythos 5.1', name: 'Claude Mythos 5.1', rates: {input: 10, write5m: 12.5, write1h: 20, read: 0.25, output: 50}},
    {key: 'fable 5', name: 'Claude Fable 5', rates: {input: 10, write5m: 12.5, write1h: 20, read: 1, output: 50}},
    {key: 'mythos 5', name: 'Claude Mythos 5', rates: {input: 10, write5m: 12.5, write1h: 20, read: 1, output: 50}},
    {key: 'opus 5.6', name: 'Claude Opus 5.6', rates: {input: 4, write5m: 5, write1h: 8, read: 0.2, output: 20}, fast: {input: 8, output: 40}},
    {key: 'opus 5.5', name: 'Claude Opus 5.5', rates: {input: 4, write5m: 5, write1h: 8, read: 0.2, output: 20}, fast: {input: 8, output: 40}},
    {key: 'opus 5', name: 'Claude Opus 5', rates: {input: 5, write5m: 6.25, write1h: 10, read: 0.5, output: 25}, fast: {input: 10, output: 50}},
    {key: 'opus 4.8', name: 'Claude Opus 4.8', rates: {input: 5, write5m: 6.25, write1h: 10, read: 0.5, output: 25}},
    {key: 'opus 4.7', name: 'Claude Opus 4.7', rates: {input: 5, write5m: 6.25, write1h: 10, read: 0.5, output: 25}},
    {key: 'opus 4.6', name: 'Claude Opus 4.6', rates: {input: 5, write5m: 6.25, write1h: 10, read: 0.5, output: 25}},
    {key: 'opus 4.5', name: 'Claude Opus 4.5', rates: {input: 5, write5m: 6.25, write1h: 10, read: 0.5, output: 25}},
    {key: 'opus 4.1', name: 'Claude Opus 4.1', rates: {input: 15, write5m: 18.75, write1h: 30, read: 1.5, output: 75}},
    {key: 'opus 4', name: 'Claude Opus 4', rates: {input: 15, write5m: 18.75, write1h: 30, read: 1.5, output: 75}},
    {key: 'sonnet 5.6', name: 'Claude Sonnet 5.6', rates: {input: 2, write5m: 2.5, write1h: 4, read: 0.1, output: 10}},
    {key: 'sonnet 5.5', name: 'Claude Sonnet 5.5', rates: {input: 2, write5m: 2.5, write1h: 4, read: 0.1, output: 10}},
    {key: 'sonnet 5', name: 'Claude Sonnet 5', rates: {input: 2, write5m: 2.5, write1h: 4, read: 0.2, output: 10}},
    {key: 'sonnet 4.6', name: 'Claude Sonnet 4.6', rates: {input: 3, write5m: 3.75, write1h: 6, read: 0.3, output: 15}},
    {key: 'sonnet 4.5', name: 'Claude Sonnet 4.5', rates: {input: 3, write5m: 3.75, write1h: 6, read: 0.3, output: 15}},
    {key: 'sonnet 4', name: 'Claude Sonnet 4', rates: {input: 3, write5m: 3.75, write1h: 6, read: 0.3, output: 15}},
    {key: 'haiku 5.5', name: 'Claude Haiku 5.5', rates: {input: 0.1, write5m: 0.125, write1h: 0.2, read: 0.01, output: 0.5}, long: {over: 100000, rates: {input: 0.5, write5m: 0.625, write1h: 1, read: 0.05, output: 2.5}}},
    {key: 'haiku 4.5', name: 'Claude Haiku 4.5', rates: {input: 1, write5m: 1.25, write1h: 2, read: 0.1, output: 5}},
  ],
}
