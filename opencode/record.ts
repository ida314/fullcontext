import { canonical, sha256 } from '../src/json.ts'
import type { Block } from '../src/parts.ts'
import { imageTokens, partTokens, readTokens, wroteTokens } from '../src/tokens.ts'

type Json = Record<string, any>

/**
 * One thing in a message: what it is and about how large, never its words. A call and its output have the same `call`.
 * A `summary` is what the provider's own way to compact left, in a form of its own or as messages it kept.
 */
export type Piece = { type: 'text' | 'thinking' | 'call' | 'output' | 'media' | 'summary'; est: number; call?: string; name?: string }

/**
 * A message as it was sent. opencode has its words under `id`, a tool's output under that of the reply that called it.
 * Words it does not store, such as a note from another plugin or a change to its instructions, are kept under `text`.
 */
export type Sent = { role: string; id?: string; text?: string; pieces: Piece[] }

/** What is kept of a request. What many requests share, the plugin stores once, under its hash. */
export type Kept = {
  at: number
  /** `provider/model` */
  model: string
  /** Hash of a `Toolbox`. */
  tools: string
  /** Hash of the system prompt's `Stretch`es. */
  system: string
  /** The request itself puts its tools ahead of everything else. */
  isToolsFirst?: true
  /** So many messages are those of the record before; then come these. */
  keep: number
  tail: Sent[]
  /** What opencode had planned to send, by the number of messages and their hash. Parts of it can have stayed behind. */
  plan: { count: number; hash: string }
  /** Why the order is not known. */
  why?: string
}

export type Toolbox = { tools: Block[]; servers: string[] }

/** A stretch of the system prompt, by the name opencode has for it. */
export type Stretch = { key?: string; text: string }

/** A request as opencode's hooks are given it, before it is written the way its provider reads it. */
export type Planned = { model: { providerID: string; id: string }; system: Json[]; messages: Json[]; tools: Record<string, { description: string; input: unknown }> }

/** Tells whether two messages are the same as far as the window goes. */
export const keyOf = ({ role, id, text, pieces }: Sent): string =>
  [role, id, text, ...pieces.map(({ type, call, est }) => `${type}${call ?? ''}:${est}`)].join('|')

const CHANGED = 'what left is not what opencode had put together'
const UNSEEN = 'opencode did not show what it sent'
const ONLY_NEW = 'opencode sent only what is new since a request that was not seen'
const JOINED = 'tools joined partway through, which Full Context cannot place yet'

/** The last record of a session and all that it held, for the next one to go on from. */
export type Before = { kept: Kept; sent: readonly Sent[] }

/**
 * Puts one request on record: what it held, in the order that it left in.
 *
 * What opencode planned says which stored message is which, and `body`, what
 * then left, in what order they went: opencode moves some notes, other plugins
 * can change anything, and each provider has a layout of its own. Where the two
 * do not add up the order is not known, and the record says why.
 */
export async function keep(planned: Planned, at: number, body: unknown, servers: string[], before?: Before): Promise<Before & { shared: Map<string, unknown> }> {
  const shared = new Map<string, unknown>()
  const hashOf = async (value: unknown): Promise<string> => (await sha256(canonical(value))).slice(0, 24)
  const share = async (value: unknown): Promise<string> => {
    const hash = await hashOf(value)
    shared.set(hash, value)
    return hash
  }
  const said = saidOf(planned.messages)
  for (const { sent, words } of said) if (words !== undefined) sent.text = await share(words)
  /** The plan, or its first `count` messages. */
  const planOf = async (count: number): Promise<Kept['plan']> => ({ count, hash: await hashOf(said.slice(0, count).map(one => keyOf(one.sent))) })

  const seen = look(body)
  let sent: readonly Sent[] | undefined
  let why: string | undefined = typeof seen === 'string' ? seen : CHANGED
  if (typeof seen === 'object' && !seen.isMore) {
    sent = inOrder(seen.words, planned.system.map(part => String(part.text ?? '')).filter(text => text.trim() !== ''), said)
  } else if (typeof seen === 'object') {
    // The provider still has the request before, as that was sent, and its own reply to it.
    if (before === undefined || before.kept.why !== undefined) why = before?.kept.why ?? ONLY_NEW
    else if ((await planOf(before.kept.plan.count)).hash !== before.kept.plan.hash) why = ONLY_NEW
    else {
      const rest = said.slice(before.kept.plan.count)
      const own = rest[0]?.sent.role === 'assistant' ? rest.splice(0, 1) : []
      const more = inOrder(seen.words, [], rest)
      sent = more && [...before.sent, ...own.map(one => one.sent), ...more]
    }
  }
  const all = sent ?? said.map(one => one.sent)
  const same = before === undefined ? 0 : lead(all.map(keyOf), before.sent.map(keyOf))
  const known = typeof seen === 'object' && !seen.isMore ? seen : undefined
  const tools = known?.tools ?? Object.entries(planned.tools).map(([name, { description, input }]) => ({ name, description, input_schema: input }))
  const isToolsFirst = known ? known.isToolsFirst : before?.kept.isToolsFirst
  const kept: Kept = {
    at, model: `${planned.model.providerID}/${planned.model.id}`,
    tools: known === undefined && before ? before.kept.tools : await share({ tools, servers } satisfies Toolbox),
    system: await share(stretchesOf(planned.system)),
    ...(isToolsFirst && { isToolsFirst }),
    keep: same, tail: all.slice(same), plan: await planOf(said.length),
    ...(sent === undefined && { why }),
  }
  return { kept, sent: all, shared }
}

/** How many of the first ones are the same in both. */
function lead(a: readonly string[], b: readonly string[]): number {
  let same = 0
  while (same < a.length && same < b.length && a[same] === b[same]) same++
  return same
}

/** The system prompt in the stretches opencode made it of. */
export function stretchesOf(system: readonly Json[]): Stretch[] {
  return system.flatMap(({ text = '', metadata }): Stretch[] => {
    const found: Stretch[] = []
    const rest = (words: string) => words.trim() !== '' && found.push({ text: words })
    let from = 0
    for (const { key, text: own } of metadata?.experimental?.instructions ?? []) {
      const start = own === '' ? -1 : text.indexOf(own, from)
      if (start < 0) continue
      rest(text.slice(from, start))
      found.push({ key, text: own })
      from = start + own.length
    }
    rest(text.slice(from))
    return found
  })
}

/** By what a piece is found in a request: its words, or the sealed form of them that a provider has. */
type Trace = { texts: string[]; sealed?: string; isHosted?: boolean }
/** `words`: those of a message that opencode does not store. */
type Said = { sent: Sent; traces: Trace[]; words?: string }

/**
 * How many messages at the start are what the provider's own way to compact
 * left of the conversation. Such messages can come without a name, although
 * opencode has their words.
 */
function leftBy(messages: readonly Json[]): number {
  const last = messages.findLastIndex(({ content }) => Array.isArray(content) && content.some((part: Json) => part.type === 'compaction'))
  const next = messages.findIndex(({ id }, index) => index > last && id !== undefined)
  return last < 0 ? 0 : next < 0 ? messages.length : next
}

function saidOf(messages: readonly Json[]): Said[] {
  let reply: string | undefined
  const left = leftBy(messages)
  return messages.flatMap(({ role, id, content }, index): Said[] => {
    if (role === 'assistant') reply = id
    const parts: Json[] = typeof content === 'string' ? [{ type: 'text', text: content }] : content ?? []
    const found = parts.flatMap((part, index): [Piece, Trace][] => {
      // The name that opencode writes ahead of a picture goes with it.
      if (isLabel(part) && parts[index + 1]?.type === 'media') return []
      const [piece, trace] = pieceOf(part, role) ?? []
      if (piece === undefined) return []
      const label = part.type === 'media' && isLabel(parts[index - 1]) ? String(parts[index - 1]!.text) : ''
      return [[{ ...piece, est: Math.max(1, Math.round(piece.est + partTokens(label))) }, trace!]]
    })
    if (found.length === 0) return []
    const isLeft = id === undefined && role !== 'system' && index < left
    const words = id === undefined && role !== 'tool' && !isLeft ? parts.map(part => part.text).filter(text => typeof text === 'string').join('\n') : ''
    const from = role === 'tool' ? reply : id
    return [{
      sent: { role, ...(from !== undefined && { id: from }), pieces: found.map(([piece]) => (isLeft && piece.type === 'text' ? { type: 'summary', est: piece.est } : piece)) },
      traces: found.map(([, trace]) => trace), ...(words !== '' && { words }),
    }]
  })
}

const isLabel = (part: Json | undefined): boolean => part?.type === 'text' && /^Attached file[ :]/.test(part.text)

function pieceOf(part: Json, role: string): [Piece, Trace] | undefined {
  const { type, text = '', id: call, name, providerExecuted: isHosted } = part
  switch (type) {
    case 'text': {
      const file = /^\s*Attached (?:file|directory): (.+)/.exec(text)?.[1]
      return [{ type, est: role === 'assistant' ? wroteTokens(text) : readTokens(text), ...(role === 'user' && file !== undefined && { name: file }) }, { texts: [text] }]
    }
    case 'reasoning': {
      const sealed = longest([part.encrypted, part.native, part.providerMetadata])
      return [{ type: 'thinking', est: Math.max(wroteTokens(text), sealed.length * 0.2) }, { texts: [text], sealed }]
    }
    case 'compaction': {
      const sealed = String(part.encrypted ?? '')
      return [{ type: 'summary', est: sealed.length * 0.2 + readTokens(text ?? '') }, { texts: [text ?? ''], sealed }]
    }
    case 'media':
      return [{ type, est: imageTokens(pictureOf(part.media)), name: part.filename }, { texts: [], sealed: pictureOf(part.media) }]
    case 'tool-call':
      return [{ type: 'call', call, name, est: wroteTokens(JSON.stringify(part.input ?? {})) + partTokens(name) }, { texts: [], isHosted }]
    case 'tool-result': {
      const { type: form, value } = part.result
      const items: Json[] = form === 'content' ? value : [{ type: 'text', text: form === 'text' ? String(value) : JSON.stringify(value) }]
      const texts = items.flatMap(item => (item.type === 'text' ? [String(item.text)] : []))
      const pictures = items.reduce((total, item) => total + (item.type === 'text' ? 0 : imageTokens(afterComma(item.uri))), 0)
      return [{ type: 'output', call, name, est: texts.reduce((total, one) => total + partTokens(one), 5) + pictures }, { texts, isHosted }]
    }
  }
  return undefined
}

const afterComma = (uri: unknown): string => String(uri ?? '').slice(String(uri ?? '').indexOf(',') + 1)
const pictureOf = (media: Json | undefined): string | undefined => media?.source?.type === 'base64' ? media.source.data : media?.inline?.()?.base64

/** The longest text anywhere in a value: of what a provider wants back with a thought, the thought itself. */
export function longest(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === null || typeof value !== 'object') return ''
  return Object.values(value).map(longest).reduce((best, one) => (one.length > best.length ? one : best), '')
}

/**
 * A string in a request as it left, and the place in its list that it is at.
 * What a call is given is its `input`, which can be worded otherwise than
 * opencode has it, and `sealed` is what only the provider can read.
 */
type Word = { type: 'text' | 'thought' | 'input' | 'sealed' | 'id' | 'name'; text: string; place: number }

const IDS = /^(id|call_id|tool_call_id|tool_use_id|toolUseId)$/
const SEALED = /^(signature|encrypted\w*|data|\w*url|file_data|bytes|reasoning_opaque|thoughtSignature|thought_signature)$/i
const THOUGHTS = /^(reasoning|thinking|summary)/
const INPUTS = /^(arguments|input|args)$/
/** What says how a text is meant, and is not read as one. Definitions of tools are gathered on their own. */
const SIGNS = /^(type|role|status|phase|cache_control|mime\w*|media_?type|format|detail|tools?|output_config)$/i

function wordsIn(value: unknown, place: number, key = '', within: Word['type'] = 'text', found: Word[] = []): Word[] {
  if (SIGNS.test(key)) return found
  if (typeof value === 'string') {
    const type = IDS.test(key) ? 'id' : key === 'name' ? key : SEALED.test(key) || value.startsWith('data:') ? 'sealed' : within
    if (value !== '') found.push({ type, text: value, place })
  } else if (Array.isArray(value)) for (const one of value) wordsIn(one, place, key, within, found)
  else if (value !== null && typeof value === 'object') {
    const isThought = (value as Json).thought === true
    for (const [name, one] of Object.entries(value))
      wordsIn(one, place, name, within !== 'text' ? within : isThought || THOUGHTS.test(name) ? 'thought' : INPUTS.test(name) ? 'input' : within, found)
  }
  return found
}

/** Tool definitions in the one form that Full Context reads them in, whichever a provider has. */
function definitionsIn(tools: unknown, prefix = ''): Block[] {
  return (Array.isArray(tools) ? tools : []).flatMap((tool: Json): Block[] => {
    if (tool.functionDeclarations) return definitionsIn(tool.functionDeclarations, prefix)
    if (tool.type === 'namespace') return definitionsIn(tool.tools, `${prefix}${tool.name}_`)
    if (tool.cachePoint) return []
    const { name, type, description = '', input_schema, parameters, parametersJsonSchema, inputSchema, strict, cache_control, ...more } = tool.function ?? tool.toolSpec ?? tool
    const schema = input_schema ?? parameters ?? parametersJsonSchema ?? inputSchema?.json ?? inputSchema
    return [{ name: `${prefix}${name ?? type ?? Object.keys(more)[0] ?? 'tool'}`, description, ...(schema !== undefined && { input_schema: schema }), ...more }]
  })
}

/** `isMore`: it goes on from an earlier request, which the provider still has. */
type Seen = { tools: Block[]; isToolsFirst: boolean; words: Word[]; isMore: boolean }

const hasTools = (one: any): boolean => one?.tools !== undefined || (Array.isArray(one?.content) && one.content.some((block: any) => block?.type === 'tool_addition'))

/** Reads a request as it left, or says why it cannot. */
function look(body: any): Seen | string {
  const list = body?.messages ?? body?.input ?? body?.contents
  if (!Array.isArray(list)) return UNSEEN
  const [first] = list
  const isMore = typeof body.previous_response_id === 'string'
  const isLeading = first?.type === 'additional_tools' && !isMore
  if (list.slice(isLeading ? 1 : 0).some(hasTools)) return JOINED
  return {
    tools: [...definitionsIn(isLeading ? first.tools : []), ...definitionsIn(body.tools ?? body.toolConfig?.tools)],
    isToolsFirst: isLeading,
    words: [...wordsIn(body.system ?? body.instructions ?? body.systemInstruction ?? body.system_instruction, -1), ...list.flatMap((one, place) => (one === first && isLeading ? [] : wordsIn(one, place)))],
    isMore,
  }
}

/** From `start` to `end`, each a word and an offset in it. */
type Spot = { word: number; offset: number }
type Span = { start: Spot; end: Spot }
const isPast = (a: Spot, b: Spot): boolean => a.word > b.word || (a.word === b.word && a.offset > b.offset)

/** Letters that a text in between may have more than opencode's own: a line around a note, or in the place of a picture. */
const SLACK = 400

/**
 * The messages in the order that `words` have them, without what was left out
 * of the request; undefined where one is missing, or where the request says
 * something at length that no message does.
 */
function inOrder(words: readonly Word[], system: readonly string[], said: readonly Said[]): Sent[] | undefined {
  const told = new Map<Word, number>()
  const find = (from: Spot, type: Word['type'], offsetIn: (text: string, from: number) => number, length: number, last = Infinity): Span | undefined => {
    for (let word = from.word; word < words.length && words[word]!.place <= last; word++) {
      const one = words[word]!
      const offset = one.type === type ? offsetIn(one.text, word === from.word ? from.offset : 0) : -1
      if (offset < 0) continue
      told.set(one, (told.get(one) ?? 0) + length)
      return { start: { word, offset }, end: { word, offset: offset + length } }
    }
    return undefined
  }
  const text = (from: Spot, own: string, type: Word['type'] = 'text', last?: number) => find(from, type, (all, offset) => all.indexOf(own, offset), own.length, last)
  const whole = (from: Spot, type: Word['type'], isIt: (text: string) => boolean, last?: number) =>
    find(from, type, (all, offset) => (offset === 0 && isIt(all) ? 0 : -1), 1, last)

  let from: Spot = { word: 0, offset: 0 }
  for (const one of system) {
    const at = text(from, one)
    if (at === undefined) return undefined
    from = at.end
  }

  const placed: { sent: Sent; start: Spot }[] = []
  /** Where the last note ends: the next one is behind it, even if it says the same. */
  let noted = from
  for (const { sent, traces } of said) {
    if (sent.role === 'system') {
      // opencode may move such a note behind the message that follows it, and has it as text of the person's for most models:
      // then its signs are escaped, as they would not be where a message quotes it.
      const own = traces.flatMap(({ texts }) => texts).join('\n')
      const since = isPast(noted, from) ? noted : from
      const at = text(since, escaped(own)) ?? text(since, own)
      if (at === undefined) return undefined
      placed.push({ sent, start: at.start })
      noted = at.end
      continue
    }

    /** Where a piece is, or why it is nowhere: it was `left` out, as some are, or is missing. */
    const spanOf = (piece: Piece, { texts, sealed = '', isHosted }: Trace, last?: number): Span[] | 'left' | undefined => {
      const said = texts.filter(text => text.trim() !== '')
      const sealedAt = () => (sealed === '' ? undefined : whole(from, 'sealed', all => all.endsWith(sealed), last))
      switch (piece.type) {
        case 'call': {
          const at = whole(from, 'id', id => isSameId(id, piece.call)) ?? whole(from, 'name', name => name === piece.name)
          return at ? [at] : isHosted ? 'left' : undefined
        }
        case 'output': {
          const at = whole(from, 'id', id => isSameId(id, piece.call))
          const since = at?.start ?? from
          const spans = said.map(words => text(since, words) ?? text(since, JSON.stringify(words).slice(1, -1)))
          if (spans.includes(undefined)) return isHosted ? 'left' : undefined
          return [...(at ? [at] : []), ...(spans as Span[])]
        }
        case 'thinking': {
          // Thoughts go ahead of what they led to, or not at all, as after a change of model.
          const near = Math.min(last ?? Infinity, (words[from.word]?.place ?? 0) + 2)
          const at = said.map(words => text(from, words, 'thought', last) ?? text(from, words, 'text', near)).find(Boolean) ?? sealedAt()
          return at ? [at] : 'left'
        }
        case 'media': {
          const at = sealedAt()
          return at ? [at] : 'left'
        }
      }
      const spans = said.map(words => text(from, words))
      if (spans.length === 0) spans.push(sealedAt())
      return spans.includes(undefined) ? (said.length === 0 && sealed === '' ? 'left' : undefined) : (spans as Span[])
    }

    let start: Spot | undefined, end = from
    const take = (spans: readonly Span[]) => {
      for (const span of spans) {
        if (start === undefined || isPast(start, span.start)) start = span.start
        if (isPast(span.end, end)) end = span.end
      }
    }
    const spans = sent.pieces.map((piece, index) => (piece.type === 'thinking' ? 'left' : spanOf(piece, traces[index]!)))
    if (spans.includes(undefined)) return undefined
    for (const span of spans) if (span !== 'left') take(span!)
    const last = start === undefined ? undefined : words[end.word]!.place
    const pieces = sent.pieces.flatMap((piece, index): Piece[] => {
      const span = piece.type === 'thinking' ? spanOf(piece, traces[index]!, last) : spans[index]
      if (span !== 'left') take(span!)
      // A picture that was left out has a short note in its place.
      return span !== 'left' ? [piece] : piece.type === 'media' ? [{ ...piece, est: 30 }] : []
    })
    if (pieces.length === 0) continue
    placed.push({ sent: { ...sent, pieces }, start: start ?? from })
    from = end
  }
  if (words.some(word => word.type === 'text' && word.text.length - (told.get(word) ?? 0) > SLACK)) return undefined
  return placed.map((entry, index) => ({ ...entry, index }))
    .sort((a, b) => a.start.word - b.start.word || a.start.offset - b.start.offset || a.index - b.index).map(({ sent }) => sent)
}

/** Some providers take only certain letters in the name of a call, or only so many. */
function isSameId(sent: string, own = ''): boolean {
  const plain = (id: string) => id.replace(/[^a-zA-Z0-9]/g, '')
  const [a, b] = [plain(sent), plain(own)]
  return a === b || (a.length >= 9 && b.startsWith(a.replace(/0+$/, '')))
}

const escaped = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
