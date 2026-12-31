import type { Place } from './follow.ts'
import { canonical, sha256 } from './json.ts'
import type { Kind } from './kinds.ts'
import {
  blendedParts, blocksOf, cutOf, describeUse, injectedParts, locate, part, replyPart, resultPart, systemParts, toolParts, toolTokens,
  serverOf, unwrap, userTextPart,
} from './parts.ts'
import type { Billed, Block, Note, Part, RowFacts, Source, Spend, ToolUse } from './parts.ts'

export type Row = Record<string, any>

export type Message = {
  role: string
  parts: Part[]
  /** Its sizes are fitted to a total the API reported. */
  isSet: boolean
  /** They are fitted, but to a total worked out here: the next one the API reports sets them again. */
  isLoose?: boolean
}

type Usage = Record<string, any>

/** What the API reported for the request sent between two moments, as the mod heard it itself. */
export type Heard = { from: number; to: number; usage: Usage }

type Reply = {
  request?: string
  blocks: Block[]
  facts: RowFacts
  usage?: Usage
  message?: Message
  /** Blocks `message` was built from. */
  built: number
  /** Output tokens already added to the session's spend. */
  charged: number
}

export type Request = {
  id: string
  model: string
  turn: number
  at?: number
  shape: Message
  list: Message[]
  /** Parts before the end of each cached stretch of the system prompt. */
  marks: number[]
  isStart: boolean
  /** What was in the cache already, by the rules of caching: so many parts of its shape, then so many messages. */
  cached: { parts: number; messages: number }
  /** How long what it writes stays cached; absent where it caches nothing. */
  ttl?: '5m' | '1h'
  billing?: string
  /** Prompt tokens as the API counted them; absent until it answers. */
  total?: number
  read: number
  write1h: number
  write5m: number
  output: number
}

export type Compaction = {
  at?: number
  trigger: string
  before?: number
  after?: number
  /** Recent messages kept as they were, and earlier ones restated word for word. */
  kept: number
  earlier: number
  seconds?: number
  headings: string[]
}

type Candidate = { role: string; content: unknown; build: () => Message }

const sum = (parts: readonly Part[], of: (one: Part) => number): number => parts.reduce((total, one) => total + of(one), 0)
export const sizeOf = (one: Part): number => one.size || one.est

function bill(spend: Spend, key: string, index: 0 | 1 | 2 | 3 | 4, tokens: number): void {
  if (tokens === 0) return
  const billed: Billed = (spend[key] ??= [0, 0, 0, 0, 0])
  billed[index] += tokens
}

/** Shares `total` among `parts` by their estimates. */
function fit(parts: readonly Part[], total: number, isExact: boolean): void {
  const est = sum(parts, one => one.est)
  for (const one of parts) {
    one.size = (total * one.est) / est
    one.isExact = isExact && parts.length === 1
  }
}

const THREADS = new Set([undefined, 'repl_main_thread', 'sdk'])

/**
 * Rebuilds, from a session's transcript, what each request to the model held
 * and in what order.
 *
 * Claude Code records every request as the hashes of its messages. The messages
 * themselves are in the other rows, so each is rebuilt, hashed the same way and
 * matched: an order read off this ledger is the order sent, or it is reported
 * as unknown.
 */
export class Ledger {
  current: Request | undefined
  compaction: Compaction | undefined
  /** Compacted, with nothing sent since: the last request no longer tells what the window holds. */
  isStale = false
  requests = 0
  turn = 0
  /** Every token billed to this conversation, still in the window or not. */
  all: Spend = {}
  /** Messages no row matched, and rows that could not be read. */
  unmatched = 0
  unreadable = 0
  /** Times every size had to be fitted again, as after a change of model. */
  refits = 0
  /** Answers neither heard nor in the transcript: what they cost is worked out from the requests around them. */
  workedOut = 0
  /** Tokens by kind when the last turn ended, and the window's use after each turn. */
  before: Partial<Record<Kind, number>> | undefined
  turnEnds: number[] = []

  /** Messages by hash; the same words sent again are another message, with its own turn, size and cost. */
  private pool = new Map<string, Message[]>()
  private blobs = new Map<string, { message: Block; place?: Place }>()
  private shapes = new Map<string, { message: Message; systemAt: number }>()
  private notes: Note[] = []
  /** What message rows held: for a block that joins several, and for whose words they were. */
  private said: Note[] = []
  private texts = new Map<string, RowFacts>()
  private wrote = new Map<string, RowFacts>()
  private sources = new WeakMap<Block, Source>()
  private uses = new Map<string, ToolUse>()
  private results = new Map<string, { block: Block; facts: RowFacts; cut?: string }>()
  private replies = new Map<string, Reply>()
  private answers = new Map<string, Reply>()
  private byMessage = new Map<Message, Reply>()
  private run: { blocks: Block[]; facts: RowFacts }[] = []
  /** Heard answers already given to their request. */
  private given = new Set<Heard>()
  private recorded = new Set<string>()
  /** Requests known only by their answers, and whether a record was built on one of them. */
  private missing = new Set<string>()
  private hasGap = false
  private model: string | undefined
  /** Answers taken from their source: the transcript mostly has them too, but not always. The list may grow. */
  private readonly heard: readonly Heard[]

  constructor(heard: readonly Heard[] = []) {
    this.heard = heard
  }

  /** Why the records cannot tell the window's order, when they cannot. */
  get fault(): 'unrecorded' | 'incomplete' | undefined {
    return this.hasGap ? 'incomplete' : this.missing.size > 0 ? 'unrecorded' : undefined
  }

  /** `places` says where each row lies in the transcript, so that its text can be found again. */
  async feed(rows: readonly Row[], places: readonly Place[] = []): Promise<void> {
    for (const [index, row] of rows.entries()) {
      try {
        await this.take(row, places[index])
      } catch {
        this.unreadable++
      }
    }
  }

  /** Settles the last request by what was heard of its answer, where the transcript lacks it. */
  listen(): boolean {
    const request = this.current
    if (request?.at === undefined || request.total !== undefined) return false
    const heard = this.heard.find(one => one.from <= request.at! && request.at! <= one.to && !this.given.has(one))
    if (heard === undefined) return false
    this.given.add(heard)
    this.settle(request, heard.usage)
    request.output = Number(heard.usage.output_tokens) || 0
    return true
  }

  private async take(row: Row, place: Place | undefined): Promise<void> {
    if (row.isSidechain === true) return
    switch (row.type) {
      case 'assistant': return this.takeReply(row, place)
      case 'user': return this.takeUser(row, place)
      case 'attachment': return this.takeNote(row)
      case 'system': return this.takeSystem(row)
      case 'api-request-shape': return this.takeShape(row, place)
      case 'api-request-blob': this.blobs.set(row.hash, { message: row.message, place }); return
      case 'api-request': return this.takeRequest(row)
    }
  }

  private takeShape(row: Row, place: Place | undefined): void {
    const tools = toolParts(row.shape.tools ?? [])
    const system = systemParts(blocksOf(row.shape.system))
    if (place) {
      locate(tools, { ...place, list: 'tools', index: 0 })
      locate(system, { ...place, list: 'system', index: 0 })
    }
    this.shapes.set(row.shapeHash, { message: { role: 'shape', parts: [...tools, ...system], isSet: false }, systemAt: tools.length })
  }

  /** The blocks of a row, each remembered with where it lies. */
  private blocksIn(row: Row, place: Place | undefined): Block[] {
    const blocks = blocksOf(row.message?.content)
    if (place) blocks.forEach((block, index) => this.sources.set(block, { ...place, list: 'content', index }))
    return blocks
  }

  private takeNote(row: Row): void {
    const data = row.attachment as Block
    const facts: RowFacts = { at: Date.parse(row.timestamp) || undefined, turn: this.turn }
    for (const sent of Array.isArray(row.rendered) ? row.rendered : []) {
      for (const block of blocksOf(sent?.content)) {
        const text = block.type === 'text' ? unwrap(String(block.text ?? '')) : ''
        if (text.length > 8) this.notes.push({ type: String(data.type), text, data, facts })
      }
    }
    if (this.notes.length > 400) this.notes.splice(0, this.notes.length - 300)
  }

  private takeSystem(row: Row): void {
    if (row.subtype !== 'compact_boundary') return
    const facts = (row.compactMetadata ?? {}) as Row
    this.compaction = {
      at: Date.parse(row.timestamp) || undefined,
      trigger: String(facts.trigger ?? 'unknown'),
      before: facts.preTokens,
      after: facts.postTokens,
      kept: facts.preservedMessages?.uuids?.length ?? 0,
      earlier: 0,
      seconds: typeof facts.durationMs === 'number' ? facts.durationMs / 1000 : undefined,
      headings: [],
    }
    this.turnEnds = []
    this.isStale = true
  }

  private takeUser(row: Row, place: Place | undefined): void {
    const blocks = this.blocksIn(row, place)
    const results = blocks.filter(block => block.type === 'tool_result')
    const origin = row.origin?.kind as string | undefined
    // A comment on a plan reaches Claude through a mod, in the person's name.
    const isMine = results.length === 0 && (origin === undefined ? row.isMeta !== true && row.rowSource !== 'harness' : origin === 'human' || row.origin.asUser === true)
    // The row that opens a turn says which it is, whoever sent it; a summary only says when it was written.
    if (row.isCompactSummary !== true) {
      const { turnIndex, promptIndex } = (row.turnPosition ?? {}) as { turnIndex?: number; promptIndex?: number }
      if (turnIndex || promptIndex) this.turn = Number(turnIndex || promptIndex)
      else if (isMine && origin === 'human') this.turn++
    }
    const facts: RowFacts = {
      at: Date.parse(row.timestamp) || undefined,
      turn: this.turn,
      isMine,
      isMeta: row.isMeta === true,
      isSummary: row.isCompactSummary === true,
      isReport: origin === 'peer',
      skill: row.invokedSkill?.name,
    }
    if (facts.isSummary && this.compaction) {
      this.compaction.earlier = Array.isArray(row.earlierMessages) ? row.earlierMessages.length : 0
      this.compaction.headings = userTextPart(String(blocks.find(block => block.type === 'text')?.text ?? ''), facts).items?.map(item => item.name) ?? []
    }
    for (const block of results) this.results.set(block.tool_use_id, { block, facts, cut: cutOf(block.content, row.toolUseResult) })
    for (const block of blocks) {
      if (block.type !== 'text') continue
      const text = String(block.text ?? '').trim()
      this.texts.set(textKey(text), facts)
      if (text !== '' && text.length <= LONGEST_SAID) this.said.push({ type: 'row', text, data: {}, facts })
    }
    if (this.said.length > 400) this.said.splice(0, this.said.length - 300)
    this.run.push({ blocks, facts })
  }

  private takeReply(row: Row, place: Place | undefined): void {
    const message = row.message as Block
    const id = String(message.id ?? row.uuid)
    let reply = this.replies.get(id)
    if (reply === undefined) {
      reply = { request: row.requestRef, blocks: [], facts: { at: Date.parse(row.timestamp) || undefined, turn: this.turn }, built: 0, charged: 0 }
      this.replies.set(id, reply)
      if (row.requestRef !== undefined) this.answers.set(row.requestRef, reply)
    }
    const blocks = this.blocksIn(row, place)
    reply.blocks.push(...blocks)
    for (const block of blocks) this.wrote.set(replyKey(block), reply.facts)
    if (message.usage) reply.usage = message.usage
    for (const block of blocks) if (block.id !== undefined && block.name !== undefined) this.uses.set(block.id, describeUse(block))
    if (message.usage === undefined || message.model === '<synthetic>') return
    if (!this.recorded.has(row.requestRef)) this.missing.add(row.requestRef ?? id)
    else if (this.current && row.requestRef === this.current.id && this.current.total === undefined) this.settle(this.current, message.usage)
  }

  private async takeRequest(row: Row): Promise<void> {
    if (!THREADS.has(row.querySource)) return
    const previous = this.current
    if (previous) this.closeReply(previous)
    if (previous && this.turn !== previous.turn) {
      const parts = this.parts()
      this.before = kindTotals(parts)
      this.turnEnds = [...this.turnEnds, sum(parts, sizeOf)].slice(-8)
    }
    const shape = this.shapes.get(row.shapeHash)
    const keep = Number(row.keep) || 0
    const list = previous?.list.slice(0, keep) ?? []
    // Each record builds on the one before: with one missing, only a whole new list is sound again.
    this.recorded.add(row.id)
    this.missing.delete(row.id)
    if (keep === 0) this.missing.clear()
    this.hasGap = keep > 0 && (this.hasGap || keep > list.length || this.missing.size > 0)
    list.push(...await this.match(row.tail ?? [], new Set(list)))
    if (previous && this.answers.get(previous.id)?.usage === undefined) this.workOut(previous, list)
    const model = String(row.params?.model ?? this.model ?? '')
    if (previous && shape && shape.message !== previous.shape) carry(previous.shape.parts, shape.message.parts)
    this.requests++
    this.isStale = false
    const at = Date.parse(row.timestamp) || undefined
    const marks = (row.cacheControl ?? []) as { path?: unknown[]; value?: { ttl?: string } }[]
    const ttl = marks.length === 0 ? undefined : marks.some(mark => mark.value?.ttl === '1h') ? '1h' : '5m'
    const isInTime = previous?.model === model && (at ?? 0) - (previous.at ?? 0) < (ttl === '1h' ? 3_600_000 : 300_000)
    const next = {
      list, shape: shape?.message ?? { role: 'shape', parts: [part('unknown', 'Tools and system prompt', 20_000)], isSet: false },
      marks: shape === undefined ? [] : marks.flatMap(mark => (mark.path?.[0] === 'system' ? [shape.systemAt + Number(mark.path[1]) + 1] : [])),
    }
    this.current = {
      ...next, id: row.id, model, turn: this.turn, at, ttl,
      // The first stretch is the same for everybody, so somebody else has kept it warm.
      cached: isInTime ? leftBy(previous, next) : { parts: next.marks[0] ?? 0, messages: 0 },
      isStart: keep === 0, read: 0, write1h: 0, write5m: 0, output: 0,
    }
    this.run = []
    const answer = this.answers.get(row.id)
    if (answer?.usage) this.settle(this.current, answer.usage)
    // Rows of a reply can still arrive, but none of an older request's.
    for (const [id, reply] of this.replies) if (reply.request !== row.id) this.replies.delete(id)
  }

  /** The messages under `hashes`, in order, none of them `inUse`; one no row matches is kept as unidentified. */
  private async match(hashes: readonly string[], inUse: ReadonlySet<Message>): Promise<Message[]> {
    const needed = new Map<string, number>()
    for (const hash of hashes) needed.set(hash, (needed.get(hash) ?? 0) + 1)
    const free = (hash: string) => (this.pool.get(hash) ?? []).filter(message => !inUse.has(message))
    const lacking = (hash: string) => (needed.get(hash) ?? 0) - free(hash).length
    const missing = new Set([...needed.keys()].filter(hash => lacking(hash) > 0))
    const add = (hash: string, message: Message) => {
      const known = this.pool.get(hash)
      if (known) known.push(message)
      else this.pool.set(hash, [message])
      if (lacking(hash) <= 0) missing.delete(hash)
    }
    for (const hash of [...missing]) {
      const blob = this.blobs.get(hash)
      if (blob === undefined) continue
      add(hash, this.build(String(blob.message.role), blob.message.content, blob.place))
      this.blobs.delete(hash)
    }
    if (missing.size > 0) {
      for (const { role, content, build } of this.candidates()) {
        const hash = await sha256(canonical({ role, content }))
        if (missing.has(hash) || !this.pool.has(hash)) add(hash, build())
        if (missing.size === 0) break
      }
    }
    for (const hash of [...missing]) {
      const known = this.pool.get(hash)?.at(-1)
      if (known === undefined) this.unmatched++
      while (missing.has(hash)) add(hash, known ? copyOf(known, this.turn) : { role: 'unknown', parts: [part('unknown', 'Unidentified message', 400)], isSet: false })
    }
    // After a compaction only the latest of several are still there.
    const left = new Map([...needed].map(([hash, count]) => [hash, free(hash).slice(-count)]))
    return hashes.map(hash => left.get(hash)!.shift()!)
  }

  /** The forms in which the rows since the last request may have been sent, likeliest first. */
  private *candidates(): Generator<Candidate> {
    for (const reply of this.replies.values()) {
      if (reply.blocks.length === 0) continue
      yield { role: 'assistant', content: reply.blocks, build: () => this.replyMessage(reply) }
      const results = reply.blocks.flatMap(block => {
        const result = block.type === 'tool_use' ? this.results.get(block.id) : undefined
        return result === undefined ? [] : [result.block]
      })
      if (results.length > 0) yield this.fromUser(results)
      for (const block of reply.blocks) if (block.type === 'text') yield { role: 'assistant', content: [block], build: () => this.build('assistant', [block]) }
    }
    const run = this.run.flatMap(row => row.blocks)
    const results = run.filter(block => block.type === 'tool_result')
    const others = run.filter(block => block.type !== 'tool_result')
    if (run.length > 0) yield this.fromUser([...results, ...others])
    if (others.length > 0 && results.length > 0) yield this.fromUser(others)
    for (const { blocks } of this.run) {
      if (blocks.length === 0) continue
      yield this.fromUser(blocks)
      const texts = blocks.filter(block => block.type !== 'tool_result')
      if (texts.length > 0 && texts.length < blocks.length) yield this.fromUser(texts)
      if (texts.length > 1) for (const block of texts) yield this.fromUser([block])
    }
  }

  private fromUser(content: Block[]): Candidate {
    return { role: 'user', content, build: () => this.build('user', content) }
  }

  private build(role: string, content: unknown, place?: Place): Message {
    const parts = blocksOf(content).flatMap((block, index) => {
      const made = this.partsOf(role, block)
      const source = this.sources.get(block) ?? (place && { ...place, list: 'content' as const, index })
      if (source) locate(made, source)
      return made
    })
    return { role, parts: joinTools(parts), isSet: false }
  }

  private partsOf(role: string, block: Block): Part[] {
    if (role === 'assistant') {
      // A request's record can come before the rows of the reply and results in it.
      if (block.type === 'tool_use' && !this.uses.has(block.id)) this.uses.set(block.id, describeUse(block))
      return [replyPart(block, this.wrote.get(replyKey(block)) ?? { turn: this.turn })]
    }
    switch (block.type) {
      case 'tool_result': {
        const known = this.results.get(block.tool_use_id)
        return [resultPart(block, this.uses.get(block.tool_use_id), known?.facts ?? { turn: this.turn }, known?.cut ?? cutOf(block.content, undefined))]
      }
      case 'tool_addition': {
        const tool = (block.tool?.definition ?? block.tool ?? {}) as Block
        const name = String(tool.name ?? 'tool')
        const server = serverOf(name)
        const est = toolTokens(tool)
        return [part(server === undefined ? 'tools' : 'mcp', server ?? 'Loaded on demand', est, {
          items: [{ name: server === undefined ? name : name.slice(server.length + 7), est, note: server ?? 'built-in, loaded on demand', source: {} }],
        })]
      }
      case 'text': {
        const text = String(block.text ?? '')
        const facts = this.texts.get(textKey(text))
        if (role === 'system' || (text.startsWith('<system-reminder>') && facts?.isSummary !== true)) return injectedParts(text, this.notes, facts ?? { turn: this.turn })
        return facts ? [userTextPart(text, facts)] : blendedParts(text, [...this.notes, ...this.said], { turn: this.turn })
      }
      case 'image':
        return [part('user', 'Image', 1500, { turn: this.turn })]
    }
    return [part('user', String(block.type), Math.min(50_000, JSON.stringify(block).length / 12), { turn: this.turn })]
  }

  private replyMessage(reply: Reply): Message {
    if (reply.message === undefined || reply.built !== reply.blocks.length) {
      reply.message = { role: 'assistant', parts: reply.blocks.flatMap(block => this.replyParts(block, reply.facts)), isSet: false }
      reply.built = reply.blocks.length
      this.byMessage.set(reply.message, reply)
    }
    return reply.message
  }

  private replyParts(block: Block, facts: RowFacts): Part[] {
    const made = [replyPart(block, facts)]
    const source = this.sources.get(block)
    if (source) locate(made, source)
    return made
  }

  /** Sizes and bills a request's reply, whose exact output the API reported. */
  private closeReply(request: Request): Message | undefined {
    const reply = this.answers.get(request.id)
    if (reply === undefined || reply.blocks.length === 0) return undefined
    const message = this.replyMessage(reply)
    const output = Number(reply.usage?.output_tokens) || 0
    if (output > 0 && this.book(request, message, output, true, reply.usage?.output_tokens_details?.thinking_tokens, reply.charged)) reply.charged = output
    return message
  }

  /** Sizes a reply to the `output` it was billed as, and bills it, but for the tokens already `charged`. */
  private book(request: Request, message: Message, output: number, isExact: boolean, thought?: number, charged = 0): boolean {
    request.output = output
    if (request.billing === undefined) return false
    const thinking = message.parts.filter(one => one.kind === 'thinking')
    const rest = message.parts.filter(one => one.kind !== 'thinking')
    if (thought !== undefined && thought < output && rest.length > 0) {
      if (thinking.length > 0) fit(thinking, Math.max(1, thought), isExact)
      fit(rest, output - thought, isExact)
    } else fit(message.parts, output, isExact)
    message.isSet = true
    message.isLoose = !isExact
    for (const one of message.parts) bill((one.spend = {}), request.billing, 4, one.size)
    bill(this.all, request.billing, 4, output - charged)
    return true
  }

  /**
   * Books a request whose answer the transcript lacks, if the next one, holding
   * `next`, shows that it had one: by what was heard, or else by the rules of
   * caching.
   */
  private workOut(request: Request, next: readonly Message[]): void {
    const { length } = request.list
    const reply = next[length]
    if (reply?.role !== 'assistant' || next[length - 1] !== request.list.at(-1)) return
    const isHeard = request.total !== undefined || this.listen()
    if (!isHeard) {
      this.settle(request, this.likely(request), false)
      this.workedOut++
    }
    if (!reply.isSet) this.book(request, reply, isHeard && request.output > 0 ? request.output : sum(reply.parts, one => one.est), isHeard)
  }

  /** What a request will have been billed for: read where the cache had it, and else written to it. */
  private likely({ shape, list, cached, ttl }: Request): Usage {
    const sizeOfAll = (messages: readonly Message[]) => sum(messages.flatMap(message => message.parts), sizeOf)
    const total = sizeOfAll([shape, ...list])
    if (ttl === undefined) return { input_tokens: total }
    const read = sum(shape.parts.slice(0, cached.parts), sizeOf) + sizeOfAll(list.slice(0, cached.messages))
    const written = total - read
    return { cache_read_input_tokens: read, cache_creation_input_tokens: written, cache_creation: { ephemeral_1h_input_tokens: ttl === '1h' ? written : 0 } }
  }

  /** Fits a request's sizes to the totals the API counted, and bills each part by where it lay. */
  private settle(request: Request, usage: Usage, isExact = true): void {
    request.read = Number(usage.cache_read_input_tokens) || 0
    const written = Number(usage.cache_creation_input_tokens) || 0
    request.write1h = Math.min(written, Number(usage.cache_creation?.ephemeral_1h_input_tokens ?? usage.ephemeral_1h_input_tokens) || 0)
    request.write5m = written - request.write1h
    const plain = Number(usage.input_tokens) || 0
    const total = plain + request.read + written
    if (total === 0) return
    request.total = total
    request.billing = billingKey(request.model, usage, total)
    this.calibrate(request, total, isExact)
    this.model = request.model

    let at = 0
    const ends = [request.read, request.read + request.write1h, request.read + written, total]
    for (const one of [request.shape, ...request.list].flatMap(message => message.parts)) {
      const end = at + one.size
      const within = (from: number, to: number) => Math.max(0, Math.min(end, to) - Math.max(at, from))
      bill(one.spend, request.billing, 3, within(0, ends[0]!))
      bill(one.spend, request.billing, 2, within(ends[0]!, ends[1]!))
      bill(one.spend, request.billing, 1, within(ends[1]!, ends[2]!))
      bill(one.spend, request.billing, 0, within(ends[2]!, ends[3]!))
      at = end
    }
    bill(this.all, request.billing, 0, plain)
    bill(this.all, request.billing, 1, request.write5m)
    bill(this.all, request.billing, 2, request.write1h)
    bill(this.all, request.billing, 3, request.read)
  }

  private calibrate(request: Request, total: number, isExact: boolean): void {
    const messages = [request.shape, ...request.list]
    if (this.model !== undefined && this.model !== request.model) return this.refit(messages, total)
    let open: Part[] = []
    let known = 0
    for (const message of messages) {
      if (message.isSet && !(isExact && message.isLoose)) known += sum(message.parts, one => one.size)
      else if (message !== request.shape) open.push(...message.parts)
    }
    if (!request.shape.isSet) {
      // What was read from cache ends at one of the prompt's marks, which gives that stretch's exact size.
      const parts = request.shape.parts
      let best: { count: number; off: number } | undefined
      for (const count of request.marks) {
        const off = Math.abs(request.read / sum(parts.slice(0, count), one => one.est) - 1)
        if (off < 0.05 && (best === undefined || off < best.off)) best = { count, off }
      }
      if (best && request.read < total) {
        fit(parts.slice(0, best.count), request.read, true)
        known += request.read
        open = [...parts.slice(best.count), ...open]
      } else open = [...parts, ...open]
    }
    const rest = total - known
    if (open.length === 0) {
      const last = messages.at(-1)!.parts.at(-1)
      if (last === undefined || last.size + rest < 1 || Math.abs(rest) > Math.max(100, total * 0.01)) this.refit(messages, total)
      else last.size += rest
      return
    }
    const est = sum(open, one => one.est)
    if (rest <= 0 || ((rest < est * 0.3 || rest > est * 4) && Math.abs(rest - est) > 400)) return this.refit(messages, total)
    fit(open, rest, isExact)
    for (const message of messages) {
      if (!message.isSet || isExact) message.isLoose = !isExact
      message.isSet = true
    }
  }

  /** The sizes known so far no longer add up: keep their proportions and fit them all to the new total. */
  private refit(messages: readonly Message[], total: number): void {
    const parts = messages.flatMap(message => message.parts)
    const now = sum(parts, sizeOf)
    for (const one of parts) {
      one.size = (sizeOf(one) * total) / now
      one.isExact = false
    }
    for (const message of messages) message.isSet = true
    this.refits++
  }

  /** The window as it stands: the last request in the order sent, then the reply to it. */
  parts(): Part[] {
    if (this.current === undefined) return []
    const reply = this.closeReply(this.current)
    return [this.current.shape, ...this.current.list, ...(reply ? [reply] : [])].flatMap(message => message.parts)
  }

  /** How many of the current window's parts are the reply, not yet sent back. */
  replyCount(): number {
    const reply = this.current && this.answers.get(this.current.id)
    return reply?.message?.parts.length ?? 0
  }
}

const copyOf = (message: Message, turn: number): Message => ({
  role: message.role,
  parts: message.parts.map(one => ({ ...one, turn, at: undefined, size: 0, isExact: false, spend: {} })),
  isSet: false,
})

/** Tools and system prompt sent with a change are still the same blocks: what each has cost goes on with it. */
function carry(before: readonly Part[], after: readonly Part[]): void {
  const left = [...before]
  for (const one of after) {
    const index = left.findIndex(({ kind, label }) => kind === one.kind && label === one.label)
    if (index < 0) continue
    const [known] = left.splice(index, 1)
    one.spend = known!.spend
    known!.spend = {}
  }
}

/** How much of the `next` request the one before it left in the cache: all up to the first difference, by whole stretches. */
function leftBy(before: Request, next: Pick<Request, 'shape' | 'list' | 'marks'>): Request['cached'] {
  const { parts } = next.shape
  const same = lead(before.shape.parts, parts, (a, b) => a.label === b.label && a.est === b.est)
  if (same < Math.max(parts.length, before.shape.parts.length)) return { parts: Math.max(0, ...next.marks.filter(mark => mark <= same)), messages: 0 }
  return { parts: same, messages: lead(before.list, next.list, (a, b) => a === b) }
}

/** How many of the first ones are the same in both. */
function lead<T>(a: readonly T[], b: readonly T[], isSame: (a: T, b: T) => boolean): number {
  const end = b.findIndex((one, index) => index >= a.length || !isSame(a[index]!, one))
  return end < 0 ? b.length : end
}

export function kindTotals(parts: readonly Part[]): Partial<Record<Kind, number>> {
  const totals: Partial<Record<Kind, number>> = {}
  for (const one of parts) totals[one.kind] = (totals[one.kind] ?? 0) + sizeOf(one)
  return totals
}

/** Longer messages are found by their key alone. */
const LONGEST_SAID = 200_000

/** Claude Code may add a line break to a message as it sends it. */
const textKey = (text: string): string => {
  const words = text.trim()
  return `${words.length}:${words.slice(0, 80)}:${words.slice(-40)}`
}

const replyKey = (block: Block): string => String(block.id ?? (typeof block.text === 'string' ? textKey(block.text) : String(block.signature ?? block.data ?? '').slice(-80)))

/** What decides a request's rates; prompt size to the next 100,000, the steps long-prompt prices come in. */
export const billingKey = (model: string, usage: Usage, total: number): string =>
  [model, usage.speed === 'fast' ? 'fast' : '', usage.inference_geo === 'us' ? 'us' : '', Math.ceil(total / 100_000)].join('|')

/** Tools added one after another for one server read as one part. */
function joinTools(parts: Part[]): Part[] {
  const joined: Part[] = []
  for (const one of parts) {
    const last = joined.at(-1)
    if (last && last.items && one.items && (one.kind === 'tools' || one.kind === 'mcp') && last.kind === one.kind && last.label === one.label) {
      last.items.push(...one.items)
      last.est += one.est
    } else joined.push(one)
  }
  return joined
}
