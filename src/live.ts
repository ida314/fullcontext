import type { EngineInterface } from 'claude-code'

import type { Group } from './bar.ts'
import { Follower } from './follow.ts'
import type { Kind } from './kinds.ts'
import { Ledger } from './ledger.ts'
import type { Heard } from './ledger.ts'
import { costOf, driftOf } from './money.ts'
import { PANE, opened } from './opened.ts'
import type { Recount } from './pane.ts'
import { PRICING_URL, parsePricing } from './pricing.ts'
import type { PriceTable } from './pricing.ts'
import { chosenCell, chosenOf, segmentOf } from './segment.ts'
import { SHIPPED } from './shipped-prices.ts'
import { snapshotOf } from './snapshot.ts'
import type { Facts, Snapshot } from './snapshot.ts'
import { readTexts } from './texts.ts'

const HOUR = 3_600_000
/** How long a response may go without its request record before the order is called unknown. */
const PATIENCE = 8_000
/** How long nothing must have changed before the costs of both sides count as complete: a reply's row lands after its price. */
const STILL = 3_000

/** What the drawings read. All of it is rebuilt from the transcript whenever the mod loads. */
export const live: { snapshot?: Snapshot; recount?: Recount; isCounting: boolean } = { isCounting: false }

const heard: Heard[] = []
let ledger = new Ledger(heard)
let follower: Follower | undefined
let facts: Facts = { window: 0, totalsBy: '/context', skillSources: {}, forecast: [] }
let prices: PriceTable = SHIPPED
let breakdownOf = ''
let shown = ''
let movedAt = 0
let faultSince: number | undefined
let ratios: number[] = []
let checked: { ours: number; theirs: number; workedOut: number } | undefined

let isBusy = false
let isAsked = false

/** Part of a mod's environment, though not of TypeScript's es2023 library. */
const { fromBase64 } = Uint8Array as unknown as { fromBase64: (text: string) => Uint8Array }

/** `/context`'s categories, as this mod names them. */
const KIND_OF: Record<string, Kind> = {
  system_tools: 'tools', mcp_tools: 'mcp', system_prompt: 'system', memory_files: 'memory',
  mcp_instructions: 'mcp', custom_agents: 'agents', skills: 'skills', messages: 'user',
}

/** Notes what the API reported for a request, straight from its answer. */
export function hear(answer: Heard): void {
  heard.push(answer)
  if (heard.length > 50) heard.shift()
}

/** Reads what is new now, and once more when the transcript's last rows have landed. */
export function refreshSoon($: EngineInterface): void {
  void refresh($)
  $.clock.after(500, () => refresh($))
}

export async function refresh($: EngineInterface): Promise<void> {
  if (isBusy) {
    isAsked = true
    return
  }
  isBusy = true
  try {
    do {
      isAsked = false
      await look($)
    } while (isAsked)
  } catch (error) {
    // Better no map than an old one: say what went wrong in its place, and try again at the next look.
    const why = `the transcript could not be read (${error instanceof Error ? error.message.slice(0, 80) : 'unknown error'})`
    if (live.snapshot?.why !== why) {
      live.snapshot = { ...snapshotOf(new Ledger(), facts, prices, undefined, 0), state: 'unavailable', why, parts: [] }
      shown = ''
      $.ui.invalidate('ui.render')
    }
  } finally {
    isBusy = false
  }
}

/** Reads what the transcript gained, and redraws if anything shown has changed. */
async function look($: EngineInterface): Promise<void> {
  const { transcriptPath } = await $.session.info()
  if (follower === undefined || follower.path !== transcriptPath || (await follower.isReplaced())) {
    follower = new Follower(transcriptPath, {
      size: path => $.fs.stat(path).then(stat => stat.size, () => 0),
      read: (path, offset, length) => readBytes($, path, offset, length),
    })
    ledger = new Ledger(heard)
    live.recount = undefined
    breakdownOf = ''
    checked = undefined
    ratios = []
    opened.texts = new Map()
  }
  for await (const { rows, places } of follower.rows()) await ledger.feed(rows, places)
  ledger.listen()
  await readFacts($)

  const now = await $.clock.now()
  if (ledger.fault === undefined) faultSince = undefined
  else if (faultSince === undefined) faultSince = now
  // A request's record can land after its answer: hold the last drawing meanwhile.
  if (faultSince !== undefined && now - faultSince < PATIENCE) return

  const stamp = JSON.stringify([
    follower.path, follower.offset, facts.model, facts.tokens, facts.window, facts.threshold, facts.usd, facts.cache?.expiresAt,
    facts.cache?.isWarm === true && (facts.cache.expiresAt ?? Infinity) > now, prices.day, driftOf(ratios), ledger.fault, ledger.current?.total,
  ])
  if (stamp === shown) return now - movedAt < STILL ? undefined : compareCosts()
  shown = stamp
  movedAt = now
  live.snapshot = snapshotOf(ledger, facts, prices, driftOf(ratios), now)
  $.ui.invalidate('ui.render')
  await readSegment($)
}

async function readBytes($: EngineInterface, path: string, offset: number, length: number): Promise<Uint8Array> {
  return fromBase64((await $.fs.read(path, { as: 'bytes', offset, length })).base64)
}

const SEAT = { id: PANE, title: 'Full context', columns: 80, rows: 24 }

/** Opens the pane on the whole window, for `/fullcontext` and for the button under a segment. Where it has no room, says why. */
export async function openFull($: EngineInterface): Promise<string | undefined> {
  closeSegment($)
  await refresh($)
  const pane = await $.ui.open({ ...SEAT, focus: true, closeOnEscape: true })
  if (!pane.isPlaced) return `The context pane has no room here: ${pane.reason}`
  await scrollTo($, 'start')
}

/** Opens the pane on the segment of one group of the bar's cells. */
export async function openSegment($: EngineInterface, group: Group): Promise<void> {
  if (live.snapshot === undefined) return
  Object.assign(opened, { chosen: chosenOf(group, live.snapshot), texts: new Map(), expanded: new Map() })
  $.ui.invalidate('ui.render')
  const reading = readSegment($)
  const pane = await $.ui.open({ ...SEAT })
  await reading
  if (pane.isPlaced) await scrollTo($, 'start')
  else {
    closeSegment($)
    $.ui.toast(`The context pane has no room here: ${pane.reason}`)
  }
}

/** Scrolls the pane. Where that fails, what was asked for is in the pane all the same. */
export async function scrollTo($: EngineInterface, to: 'start' | { key: string }, block?: 'start'): Promise<void> {
  try {
    await $.ui.scroll({ in: PANE, to, block })
  } catch {
    return
  }
}

export function closeSegment($: EngineInterface): void {
  Object.assign(opened, { chosen: undefined, texts: new Map(), expanded: new Map() })
  $.ui.invalidate('ui.render')
}

/** Reads what the open segment holds from the transcript, but for the texts already there. */
async function readSegment($: EngineInterface): Promise<void> {
  const { chosen, texts } = opened
  if (chosen === undefined || live.snapshot === undefined || follower === undefined) return
  const { path } = follower
  const cell = chosenCell(chosen, live.snapshot)
  const missing = cell ? segmentOf(cell, live.snapshot, 80).pieces.filter(piece => piece.source && !texts.has(piece.id)) : []
  if (missing.length === 0) return
  try {
    const read = await readTexts(missing.map(piece => piece.source!), (offset, length) => readBytes($, path, offset, length))
    for (const [id, text] of read) texts.set(id, text)
  } catch (error) {
    for (const { id } of missing) texts.set(id, `(The transcript could not be read: ${error instanceof Error ? error.message.slice(0, 120) : 'unknown error'})`)
  }
  $.ui.invalidate('ui.render')
}

async function readFacts($: EngineInterface): Promise<void> {
  const usage = await $.session.usage()
  const model = await $.session.model()
  facts = {
    ...facts, model, tokens: usage.context.tokens, usd: usage.cost?.usd,
    cache: usage.promptCache && {
      isWarm: usage.promptCache.isWarm, ttl: usage.promptCache.ttl,
      expiresAt: usage.promptCache.expiresAt, recacheTokens: usage.promptCache.recacheTokens,
    },
  }
  // The window, its limits and the listings hold within a turn.
  const key = [model, usage.context.window, ledger.current === undefined, ledger.isStale, ledger.turn, ledger.compaction?.at, heard.length === 0].join('|')
  if (key === breakdownOf) return
  const { breakdown } = (await $.session.usage({ breakdown: 'summary' })).context
  const { version } = await $.session.version()
  const rows = breakdown?.categories ?? []
  const buffer = rows.find(row => row.kind === 'buffer')?.tokens
  const limits = breakdown && await limitsOf($, model, breakdown.autocompactSource, {
    window: breakdown.rawMaxTokens, threshold: breakdown.autoCompactThreshold ?? (buffer ? breakdown.rawMaxTokens - buffer : undefined),
  })
  facts = {
    ...facts, agent: `Claude Code ${version}`, window: limits?.window ?? usage.context.window, threshold: limits?.threshold,
    deferredTokens: rows.filter(row => row.kind === 'deferred').reduce((total, row) => total + row.tokens, 0),
    forecast: rows.flatMap(row => {
      const kind = row.kind === 'used' ? KIND_OF[row.id ?? ''] : undefined
      return kind === undefined || row.tokens === 0 ? [] : [{ kind, tokens: row.tokens }]
    }),
    skillSources: Object.fromEntries((breakdown?.skills?.skillFrontmatter ?? []).map(skill => [skill.name, skill.pluginName ?? String(skill.source)])),
  }
  breakdownOf = key
}

type Limits = { window: number; threshold?: number }

/**
 * Before a session's first request Claude Code gives the model's own window, also where it then uses a smaller one.
 * Goes by what it used last with the model until the first answer.
 */
async function limitsOf($: EngineInterface, model: string, source: string, said: Limits): Promise<Limits> {
  if (source !== 'model-default' && source !== 'experiment') return said
  const known = ((await $.store.get('limits')) ?? {}) as Record<string, Limits>
  const last = known[model]
  if (source === 'model-default' && heard.length === 0) return last !== undefined && last.window < said.window ? last : said
  if (last?.window !== said.window || last.threshold !== said.threshold) await $.store.set('limits', { ...known, [model]: said })
  return said
}

/** Between requests, when both sides have come to rest: what the last ones cost here, beside the change in Claude Code's own figure. */
function compareCosts(): void {
  const { workedOut, current } = ledger
  const [ours, theirs] = [costOf([ledger.all], prices), facts.usd]
  if (current?.total === undefined || ours === undefined || theirs === undefined) return
  if (checked?.workedOut === workedOut && ours > checked.ours) ratios = [...ratios, (theirs - checked.theirs) / (ours - checked.ours)].slice(-12)
  checked = { ours, theirs, workedOut }
}

/** Brings the prices up to date once a day; a page that cannot be read leaves the last good ones, and their date. */
export async function readPrices($: EngineInterface): Promise<void> {
  try {
    const kept = (await $.store.get('prices')) as { at: number; table: PriceTable } | undefined
    if (kept?.table?.models?.length && kept.table.day >= prices.day) prices = kept.table
    const now = await $.clock.now()
    if (kept !== undefined && now - kept.at < 24 * HOUR) return
    const page = await $.http.fetch(PRICING_URL)
    const table = page.ok ? parsePricing(page.text, new Date(now).toISOString().slice(0, 10)) : undefined
    if (table === undefined) return
    prices = table
    await $.store.set('prices', { at: now, table })
  } catch {
    return
  }
  await refresh($)
}

/** Has the API count each category, as `/context` does: it sends token-count requests, so only when asked. */
export async function countExactly($: EngineInterface): Promise<void> {
  if (live.isCounting) return
  live.isCounting = true
  $.ui.invalidate('ui.render')
  try {
    const { breakdown } = (await $.session.usage({ breakdown: 'full' })).context
    const here = live.snapshot?.totals ?? {}
    live.recount = {
      at: await $.clock.now(),
      rows: (breakdown?.categories ?? []).filter(row => row.kind === 'used').map(row => {
        const kind = KIND_OF[row.id ?? '']
        const isSame = kind === 'system' || kind === 'memory' || kind === 'agents' || kind === 'skills'
        return { name: row.name, exact: row.tokens, here: isSame ? here[kind] : undefined }
      }),
    }
  } finally {
    live.isCounting = false
    $.ui.invalidate('ui.render')
  }
}
