import { sizeOf } from './account.ts'
import { NAMES, ONE } from './kinds.ts'
import type { Kind } from './kinds.ts'
import type { Item, Part } from './parts.ts'
import type { Snapshot } from './snapshot.ts'
import { clock, count, dollars, percent, plural, roughly, shortPath, tokensText } from './words.ts'

/** One row of a card or of the pane. A row with a `kind` opens with its colored square. */
export type Line = {
  text: string
  /** Whose words those are, for where nothing around the row says. */
  who?: 'You' | 'Model'
  kind?: Kind
  figure?: string
  isDim?: boolean
  isTitle?: boolean
  /** Where in the window it begins, counted from 1; rough when that is worked out inside one block. */
  start?: number
  isRough?: boolean
  turn?: number
  /** For where rows run out: the size to rank by, and a few words to be named by. */
  tokens?: number
  short?: string
}

/** A row as a card words it, which has no columns for the turn and the speaker. */
export const inFull = (line: Line): Line =>
  ({ ...line, text: `${line.turn ? `turn ${line.turn} · ` : ''}${line.who ? `${line.who}: ` : ''}${line.text}` })

type Starts = ReadonlyMap<Part, number>

/** A part's items in tokens, scaled to the size it was fitted to, and where each begins if the part begins at `start`. */
export function spread(one: Part, start: number): { item: Item; start: number; tokens: number }[] {
  const items: Item[] = one.items?.length ? one.items : [{ name: one.label, est: one.est }]
  const est = items.reduce((total, item) => total + item.est, 0)
  let at = start
  return items.map(item => {
    const tokens = (item.est * sizeOf(one)) / est
    at += tokens
    return { item, start: at - tokens, tokens }
  })
}

/** The first of its copies tells the start. */
export type Entry = { name: string; tokens: number; note?: string; copies: number; start: number }

/** The named items of `parts`, those of one name added up. */
export function entriesOf(parts: readonly Part[], starts: Starts): Entry[] {
  const found = new Map<string, Entry>()
  for (const { item, start, tokens } of parts.flatMap(one => spread(one, starts.get(one) ?? 1))) {
    if (item.isOpening) continue
    const id = `${item.name}\n${item.note ?? ''}`
    const known = found.get(id)
    if (known) {
      known.tokens += tokens
      known.copies++
    } else found.set(id, { name: item.name, tokens, note: item.note, copies: 1, start })
  }
  return [...found.values()].sort((a, b) => b.tokens - a.tokens)
}

type Sum = { name: string; tokens: number; count: number; first: Part }

export function sumBy(parts: readonly Part[], nameOf: (one: Part) => string): Sum[] {
  const found = new Map<string, Sum>()
  for (const one of parts) {
    const name = nameOf(one)
    const known = found.get(name) ?? { name, tokens: 0, count: 0, first: one }
    known.tokens += sizeOf(one)
    known.count++
    found.set(name, known)
  }
  return [...found.values()].sort((a, b) => b.tokens - a.tokens)
}

/** MCP servers with their definitions and instructions added up. */
export function servers(parts: readonly Part[], starts: Starts): (Entry & { tools: number; isRough: boolean })[] {
  const found = new Map<string, Entry & { tools: number; isRough: boolean }>()
  const same = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^plugin_/, '')
  for (const one of parts) {
    if (one.kind !== 'mcp') continue
    const isTools = one.label !== 'Server instructions'
    for (const entry of entriesOf([one], starts)) {
      const name = isTools ? one.label : entry.name
      const known = found.get(same(name)) ?? { name, tokens: 0, copies: 1, tools: 0, start: isTools ? starts.get(one) ?? 1 : entry.start, isRough: !isTools }
      known.tokens += entry.tokens
      if (isTools) known.tools++
      found.set(same(name), known)
    }
  }
  return [...found.values()].sort((a, b) => b.tokens - a.tokens)
}

/** Files whose text is in the window more than once. */
export const repeats = (parts: readonly Part[]): Sum[] =>
  sumBy(parts.filter(one => one.kind === 'output' && /^read$/i.test(one.tool ?? '') && one.path !== undefined), one => one.path!).filter(read => read.count > 1)

const SECTION_NOTES: Record<string, string> = {
  Identity: 'fixed', 'Core instructions': 'fixed', Harness: 'fixed', 'Session-specific guidance': 'fixed', 'Context management': 'fixed',
  Memory: 'on with auto memory', Environment: 'read from your machine', 'Output Style': 'editable: your output style',
}
export const sectionNote = (name: string): string =>
  SECTION_NOTES[name] ?? (name.startsWith('Output Style') ? 'editable: your output style' : 'may come from a flag or a mod')

/** A part's words, and whose they are. */
function saying(one: Part): { text: string; who?: Line['who'] } {
  const about = one.preview === undefined || one.preview === '' ? '' : ` · ${one.preview.slice(0, 90)}`
  switch (one.kind) {
    case 'output':
      return { text: `${one.tool ?? one.label}${one.status === 'error' ? ' (failed)' : ''}${one.cut === undefined ? '' : ` (${one.cut})`}${about}` }
    case 'call':
      return { text: `Call ${one.tool ?? one.label}${about}` }
    case 'user':
      return { who: 'You', text: one.preview?.slice(0, 90) || one.label }
    case 'reply':
      return { who: 'Model', text: one.preview?.slice(0, 90) ?? '' }
    case 'thinking':
      return { text: `Thinking${about}` }
    case 'context':
      return { text: `${one.label}${about}` }
  }
  return { text: `${NAMES[one.kind]}${one.label === NAMES[one.kind] ? '' : `: ${one.label}`}` }
}

/** One part, said in a line. */
export const describe = (one: Part): string => inFull(saying(one)).text

/** What one part is, without its words. */
export function titleOf(one: Part): string {
  const tool = one.tool ?? one.label
  return ONE[one.kind] ?? (one.kind === 'call' ? `Call ${tool}` : one.kind === 'output' ? `${tool} output` : one.kind === 'context' ? one.label : describe(one))
}

export const when = (one: Part, now: number): string =>
  [one.turn ? `turn ${one.turn}` : '', one.at ? clock(one.at, now) : ''].filter(Boolean).join(' · ')

const rows = (entries: readonly Entry[], text: (entry: Entry) => string): Line[] =>
  entries.map(entry => ({ figure: `~${count(entry.tokens)}`, text: text(entry), tokens: entry.tokens, short: entry.name.split('/').at(-1), start: entry.start, isRough: true }))

/** Listings and files sent again, in full, when something in them changed. */
const copies = (entry: Entry): string => (entry.copies > 1 ? ` · ${entry.copies} copies` : '')

/** What there is to know about `parts`, which are all of one kind, most useful first. */
export const about = (kind: Kind, snap: Snapshot, parts = snap.parts.filter(one => one.kind === kind)): Line[] =>
  [...notesOf(kind, snap, parts), ...listOf(kind, snap, parts)]

/** What holds for all of `parts`. */
export function notesOf(kind: Kind, snap: Snapshot, parts: readonly Part[]): Line[] {
  if (snap.state === 'forecast' && kind !== 'free' && kind !== 'reserve') return [...(kind === 'summary' ? compacted(snap) : []), { text: FORECAST, isDim: true }]
  switch (kind) {
    case 'system':
      return parts.some(one => one.items?.some(item => item.note)) ? [] : [{ text: `Built into ${snap.facts.agent ?? 'the agent'}. Fixed/editable labels are Full Context’s own.`, isDim: true }]
    case 'tools': {
      const { length } = entriesOf(parts.filter(one => one.items?.length), snap.starts)
      const waiting = snap.facts.deferredTokens ? `; deferred ones would add ~${count(snap.facts.deferredTokens)} if all were loaded` : ''
      return [...apartLines(parts), ...(length > 0 ? [{ text: `${plural(length, 'definition')} loaded${waiting}`, isDim: true }] : [])]
    }
    case 'mcp':
      return [...apartLines(parts), ...servers(parts, snap.starts).map(server => ({
        figure: `~${count(server.tokens)}`, start: server.start, isRough: server.isRough,
        text: `${server.name} · ${server.tools > 0 ? plural(server.tools, 'tool') : 'instructions only'}`,
      }))]
    case 'skills': {
      const { length } = entriesOf(parts.filter(one => !isLoaded(one)), snap.starts)
      return length > 0 ? [{ text: `${plural(length, 'skill')} listed by name and description`, isDim: true }] : []
    }
    case 'summary':
      return compacted(snap)
    case 'user':
    case 'reply': {
      const talk = snap.parts.filter(one => one.kind === 'user' || one.kind === 'reply')
      const mine = talk.filter(one => one.kind === 'user')
      const times = talk.flatMap(one => (one.at === undefined ? [] : [one.at])).sort((a, b) => a - b)
      const total = (list: readonly Part[]) => count(list.reduce((sum, one) => sum + sizeOf(one), 0))
      return [
        { text: `${plural(talk.length, 'message')} · yours ${total(mine)} tokens, the model’s ${total(talk.filter(one => one.kind === 'reply'))}${times.length > 0 ? ` · oldest ${clock(times[0]!, snap.now)}, newest ${clock(times.at(-1)!, snap.now)}` : ''}` },
      ]
    }
    case 'call':
    case 'output':
      return [{ text: `By tool: ${sumBy(parts, one => one.tool ?? one.label).map(tool => `${tool.name} ${count(tool.tokens)} (${tool.count})`).join(', ')}` }]
    case 'thinking':
      return [{ text: `${plural(parts.length, 'block')}${parts.some(one => one.preview) ? '' : '; only the size is recorded, not the text'}`, isDim: true }]
    case 'unknown':
      return [{ text: 'Sent, but nothing recorded matches it. Its place and size are known, its content is not.' }]
    case 'free':
      return freeLines(snap)
    case 'reserve':
      return [{ text: `Auto-compact runs at ${count(snap.facts.threshold ?? snap.facts.window)} tokens, so this stretch is never filled.` }]
  }
  return []
}

const apartLines = (parts: readonly Part[]): Line[] =>
  parts.some(one => one.isApart) ? [{ text: 'The request lists its tools apart from the messages, so their place among them is not known.', isDim: true }] : []

/** `parts` one by one, or by what they hold. */
function listOf(kind: Kind, snap: Snapshot, parts: readonly Part[]): Line[] {
  if (snap.state === 'forecast') return []
  const { starts } = snap
  const whole = (one: Part, text: string): Line => ({ figure: tokensText(sizeOf(one), one.isExact), text, start: starts.get(one) })
  switch (kind) {
    case 'system':
      return rows(entriesOf(parts, starts), entry => `${entry.name} · ${entry.note ?? sectionNote(entry.name)}`)
    case 'tools':
      return [
        ...rows(entriesOf(parts.filter(one => one.items?.length), starts), entry => `${entry.name}${entry.note === undefined || entry.note === 'built-in' ? '' : ` · ${entry.note}`}`),
        ...parts.filter(one => !one.items?.length).map(one => whole(one, `${one.label}: not in the window until a search loads them`)),
      ]
    case 'mcp':
      return rows(entriesOf(parts.filter(one => one.label !== 'Server instructions'), starts), entry => `${entry.name} · ${entry.note}`)
    case 'memory':
      return rows(entriesOf(parts, starts), entry => `${shortPath(entry.name)}${entry.note === undefined ? '' : ` · ${entry.note}`}${copies(entry)}`)
    case 'skills':
      return [
        ...parts.filter(isLoaded).map(one => ({ ...whole(one, `${one.label}${one.at === undefined ? '' : ` · ${clock(one.at, snap.now)}`}`), turn: one.turn })),
        ...rows(entriesOf(parts.filter(one => !isLoaded(one)), starts), entry => {
          const source = snap.facts.skillSources[entry.name]
          return `${entry.name}${source === undefined ? '' : ` · ${source}`}${copies(entry)}`
        }),
      ]
    case 'agents':
      return rows(entriesOf(parts, starts), entry => `${entry.name}${copies(entry)}`)
    case 'summary':
      return parts.map(one => ({ ...whole(one, one.label), turn: one.turn }))
    case 'user':
    case 'reply':
    case 'thinking':
    case 'call':
      return largest(parts, starts)
    case 'output':
      return [
        ...repeats(parts).map(read => ({ figure: `~${count(read.tokens)}`, text: `Read ${read.count} times: ${shortPath(read.name)}`, start: starts.get(read.first) })),
        ...largest(parts, starts),
      ]
    case 'context':
      return sumBy(parts, one => one.label).map(note => ({
        figure: `~${count(note.tokens)}`, text: `${note.name}${note.count > 1 ? ` (${note.count})` : ''}`,
        start: starts.get(note.first), turn: note.count === 1 ? note.first.turn : undefined,
      }))
  }
  return []
}

/** A skill's own text, not its line in the listing. */
const isLoaded = (one: Part): boolean => one.label.startsWith('Loaded') || one.label.startsWith('Skills loaded')

/** A part as a row of its own. */
export const lineOf = (one: Part, figure = tokensText(sizeOf(one), one.isExact)): Line =>
  ({ figure, ...saying(one), tokens: sizeOf(one), short: nickname(one) })

function nickname(one: Part): string {
  const name = one.path?.split('/').at(-1) ?? (one.tool === undefined ? undefined : one.preview) ?? describe(one)
  return name.length > 30 ? `${name.slice(0, 29).trimEnd()}…` : name
}

export const FORECAST = 'Not sent yet: sizes are estimates, and the order is known after the next reply.'

/** What the last compaction did. */
function compacted({ compaction: done, now }: Snapshot): Line[] {
  if (done === undefined) return []
  const change = done.before !== undefined && done.after !== undefined ? `${count(done.before)} → ${count(done.after)} tokens, ${count(done.before - done.after)} removed` : 'Size before and after not recorded'
  return [
    { text: `${change} · ${done.trigger}${done.at === undefined ? '' : ` · ${clock(done.at, now)}`}` },
    ...(done.kept === undefined ? [] : [{ text: `Kept as they were: ${plural(done.kept, 'recent message')}${done.earlier > 0 ? `, ${plural(done.earlier, 'earlier message')} word for word` : ''}` }]),
    ...(done.headings.length > 0 ? [{ text: `Summary covers: ${done.headings.join(', ')}` }] : []),
    ...(done.hasNewest ? [{ text: 'With it go the newest messages from before, once more as text' }] : []),
  ]
}

const largest = (parts: readonly Part[], starts: Starts): Line[] =>
  [...parts].sort((a, b) => sizeOf(b) - sizeOf(a)).map(one => ({ ...lineOf(one), turn: one.turn, start: starts.get(one) }))

/** What stretches of parts have cost this session, or undefined where there is no price for them or no bill yet. */
export function costSoFar(snap: Snapshot, stretches: readonly { part: Part; tokens: number }[]): number | undefined {
  let total = 0
  for (const { part, tokens } of stretches) {
    const whole = snap.priced.get(part)?.session
    if (whole === undefined) return undefined
    total += (whole * tokens) / sizeOf(part)
  }
  // What a free model was sent has cost nothing; what was not sent yet has no cost.
  return total > 0 || stretches.some(({ part }) => Object.keys(part.spend).length > 0) ? total : undefined
}

/** The first line of a card, of a pane or of a section: what it is, its size and its price, which is the last to give way to `width`. */
export function headline(kind: Kind, name: string, size: string, tokens: number, window: number, cost: number | undefined, width: number): Line {
  const share = percent(tokens, window)
  const price = cost === undefined ? '' : ` · ${dollars(cost)} (est. API cost)`
  // A square and a space open the line, and two spaces part the name from the figures.
  const room = width - 4
  const [full, short, least] = [`${size} tokens · ${share} of window${price}`, `${size} tokens · ${share}${price}`, `${size} tokens${price}`]
  const figure = name.length + full.length <= room ? full : short.length + 8 <= room ? short : least
  const most = Math.max(8, room - figure.length)
  return { kind, isTitle: true, text: name.length > most ? `${name.slice(0, most - 1)}…` : name, figure }
}

export function freeLines(snap: Snapshot): Line[] {
  const { facts, used, perTurn } = snap
  const lines: Line[] = []
  const room = Math.max(0, (facts.threshold ?? facts.window) - used)
  lines.push({ text: `Room until ${facts.threshold === undefined ? 'the window is full (auto-compact is off)' : 'auto-compact'}: ${count(room)} tokens` })
  if (perTurn !== undefined && perTurn > 0) lines.push({ text: `About ${plural(Math.max(0, Math.floor(room / perTurn)), 'turn')} left at the recent ${count(perTurn)} tokens a turn` })
  lines.push(...cacheLines(snap))
  return lines
}

export function cacheLines(snap: Snapshot): Line[] {
  const { cache } = snap.facts
  if (cache === undefined) return []
  const all = [...snap.priced.values()]
  const cost = all.some(one => one.recache === undefined) ? undefined : all.reduce((total, one) => total + one.recache!, 0)
  const again = `${cache.recacheTokens === undefined ? '' : `${count(cache.recacheTokens)} tokens`}${cost === undefined ? '' : `${cache.recacheTokens === undefined ? '' : ', '}${roughly(cost)}`}`
  const isWarm = cache.isWarm && (cache.expiresAt === undefined || cache.expiresAt > snap.now)
  const state = isWarm ? `warm${cache.expiresAt === undefined ? '' : ` until ${clock(cache.expiresAt, snap.now)}`}` : 'cold: the next request writes it again'
  return [{ text: `Prompt cache (${cache.ttl}): ${state}` }, ...(again === '' ? [] : [{ text: `To re-cache ${isWarm ? 'if it goes cold' : 'now'}: ${again}` }])]
}
