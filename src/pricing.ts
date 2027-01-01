/** US dollars per million tokens. */
export type Rates = { input: number; write5m: number; write1h: number; read: number; output: number }
export type ModelPrice = {
  /** `opus 5.6`: the family and version a model id is matched on. Another source's prices go by the whole id. */
  key: string
  name: string
  rates: Rates
  /** Rates for prompts over `over` tokens, where the page lists a second row. */
  long?: { over: number; rates: Rates }
  /** Fast mode's input and output; its cache rates keep the standard ratios. */
  fast?: { input: number; output: number }
}
export type PriceTable = {
  /** The day the page was read, `2026-12-31`. */
  day: string
  models: ModelPrice[]
  /** Whose prices these are, where they are not the API's own list. */
  source?: string
}

export const PRICING_URL = 'https://platform.claude.com/docs/en/about-claude/pricing.md'

/** `Claude Opus 5.6`, `claude-opus-5-6-20270101[1m]`, `us.anthropic.claude-3-5-haiku…` → `opus 5.6`. */
export function modelKey(name: string): string | undefined {
  const text = name.toLowerCase().replace(/\[[^\]]*\]/g, ' ').replace(/\([^)]*\)/g, ' ')
  const start = text.indexOf('claude')
  if (start < 0) return undefined
  const words = text.slice(start + 6).split(/[^a-z0-9.]+/).filter(Boolean)
  const family = words.find(word => /^[a-z]{3,}$/.test(word))
  const version: string[] = []
  for (const word of words) {
    if (/^\d{1,2}(\.\d{1,2})?$/.test(word)) version.push(word)
    else if (version.length > 0) break
  }
  if (family === undefined || version.length === 0) return undefined
  return `${family} ${version.join('.')}`
}

const cells = (line: string): string[] =>
  line.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim())

/** `$0.20 / MTok<sup>2</sup>` → 0.2 */
function dollars(cell: string | undefined): number | undefined {
  const found = /\$\s*([\d,]+(?:\.\d+)?)/.exec(cell ?? '')
  const value = found ? Number(found[1]!.replace(/,/g, '')) : NaN
  return Number.isFinite(value) && value > 0 && value < 10_000 ? value : undefined
}

type Table = { head: string[]; rows: string[][] }

function tables(markdown: string): Table[] {
  const found: Table[] = []
  const lines = markdown.split('\n')
  for (let i = 0; i + 1 < lines.length; i++) {
    if (!lines[i]!.trim().startsWith('|') || !/^\s*\|?[\s:|-]*-{3,}[\s:|-]*$/.test(lines[i + 1]!)) continue
    const rows: string[][] = []
    let j = i + 2
    while (j < lines.length && lines[j]!.trim().startsWith('|')) rows.push(cells(lines[j++]!))
    found.push({ head: cells(lines[i]!).map(cell => cell.toLowerCase()), rows })
    i = j - 1
  }
  return found
}

const isSane = (r: Rates): boolean =>
  r.read < r.input && r.input <= r.write5m && r.write5m <= r.write1h && r.input < r.output

/**
 * Reads the rates from the Markdown of Anthropic's pricing page, or answers
 * undefined when the page no longer looks as expected: a wrong price is worse
 * than an old one.
 */
export function parsePricing(markdown: string, day: string): PriceTable | undefined {
  const all = tables(markdown)
  const main = all.find(table =>
    ['model', 'base input', '5m cache write', '1h cache write', 'cache hit', 'output']
      .every(word => table.head.some(cell => cell.includes(word))))
  if (main === undefined) return undefined
  const column = (table: Table, word: string) => table.head.findIndex(cell => cell.includes(word))
  const at = {
    name: column(main, 'model'), input: column(main, 'base input'), write5m: column(main, '5m cache write'),
    write1h: column(main, '1h cache write'), read: column(main, 'cache hit'), output: column(main, 'output'),
  }
  const models = new Map<string, ModelPrice>()
  let skipped = 0
  for (const row of main.rows) {
    const label = row[at.name] ?? ''
    const key = modelKey(label)
    const input = dollars(row[at.input]), write5m = dollars(row[at.write5m]), write1h = dollars(row[at.write1h])
    const read = dollars(row[at.read]), output = dollars(row[at.output])
    if (key === undefined || input === undefined || write5m === undefined || write1h === undefined || read === undefined || output === undefined) {
      skipped++
      continue
    }
    const rates: Rates = { input, write5m, write1h, read, output }
    if (!isSane(rates)) { skipped++; continue }
    const tier = /prompts?\s+(up to|over|above)\s+([\d,]+)/i.exec(label)
    const known = models.get(key)
    if (tier && tier[1]!.toLowerCase() !== 'up to') {
      if (known) known.long = { over: Number(tier[2]!.replace(/,/g, '')), rates }
    } else if (known === undefined) {
      const name = label.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\(.*$/, '').replace(/<[^>]*>/g, '').trim()
      models.set(key, { key, name, rates })
    }
  }
  if (models.size < 3 || skipped > models.size) return undefined

  const fast = all.find(table => table !== main && table.head.length === 3
    && ['model', 'input', 'output'].every((word, i) => table.head[i]!.includes(word))
    && table.rows.some(row => row.some(cell => /\$[^|]*mtok/i.test(cell)))
    && isUnderHeading(markdown, table, /fast mode/i))
  for (const row of fast?.rows ?? []) {
    const input = dollars(row[1]), output = dollars(row[2])
    if (input === undefined || output === undefined) continue
    for (const label of (row[0] ?? '').split(/,|\band\b|<br\s*\/?>/i)) {
      const model = models.get(modelKey(/claude/i.test(label) ? label : `claude ${label}`) ?? '')
      if (model && input >= model.rates.input) model.fast = { input, output }
    }
  }
  return { day, models: [...models.values()] }
}

function isUnderHeading(markdown: string, table: Table, heading: RegExp): boolean {
  const first = table.rows[0]?.[0]
  if (first === undefined) return false
  let current = ''
  for (const line of markdown.split('\n')) {
    if (/^#{1,6}\s/.test(line)) current = line
    else if (line.trim().startsWith('|') && heading.test(current) && cells(line)[0] === first
      && cells(line).length === 3) return true
  }
  return false
}

/** How a request was billed: what its rates depend on. */
export type Billing = { model: string; isFast: boolean; isUsOnly: boolean; promptTokens: number }

/** The rates one request was billed at, or undefined for a model with no listed price. */
export function ratesFor(table: PriceTable | undefined, billing: Billing): Rates | undefined {
  const key = modelKey(billing.model)
  const model = table?.models.find(one => one.key === billing.model) ?? table?.models.find(one => one.key === key)
  if (model === undefined) return undefined
  let rates = model.long && billing.promptTokens > model.long.over ? model.long.rates : model.rates
  if (billing.isFast) {
    if (model.fast === undefined) return undefined
    const ratio = model.fast.input / rates.input
    rates = {
      input: model.fast.input, output: model.fast.output,
      write5m: rates.write5m * ratio, write1h: rates.write1h * ratio, read: rates.read * ratio,
    }
  }
  if (!billing.isUsOnly) return rates
  const up = (value: number) => value * 1.1
  return { input: up(rates.input), write5m: up(rates.write5m), write1h: up(rates.write1h), read: up(rates.read), output: up(rates.output) }
}
