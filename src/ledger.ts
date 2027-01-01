import { Account, billingKey } from './account.ts'
import type { Answer, Counts, Message, Request } from './account.ts'
import type { Place } from './follow.ts'
import { canonical, sha256 } from './json.ts'
import {
  blendedParts, blocksOf, cutOf, describeUse, injectedParts, locate, part, replyPart, resultPart, systemParts, toolParts, toolTokens,
  serverOf, unwrap, userTextPart,
} from './parts.ts'
import type { Block, Note, Part, RowFacts, Source, ToolUse } from './parts.ts'

export { sizeOf } from './account.ts'

export type Row = Record<string, any>

/** The API's own report of a request's tokens. */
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
}

type Candidate = { role: string; content: unknown; build: () => Message }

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
export class Ledger extends Account {
  /** Rows that could not be read. */
  unreadable = 0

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
  private run: { blocks: Block[]; facts: RowFacts }[] = []
  /** Heard answers already given to their request. */
  private given = new Set<Heard>()
  private recorded = new Set<string>()
  /** Requests known only by their answers, and whether a record was built on one of them. */
  private missing = new Set<string>()
  private hasGap = false
  /** Answers taken from their source: the transcript mostly has them too, but not always. The list may grow. */
  private readonly heard: readonly Heard[]

  constructor(heard: readonly Heard[] = []) {
    super()
    this.heard = heard
  }

  get fault(): string | undefined {
    if (!this.hasGap && this.missing.size === 0) return undefined
    if (this.current === undefined) return 'this session has no request records'
    return this.hasGap ? 'part of the request records is missing' : 'the last request was not recorded'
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
  override listen(): boolean {
    const request = this.current
    if (request?.at === undefined || request.total !== undefined) return false
    const heard = this.heard.find(one => one.from <= request.at! && request.at! <= one.to && !this.given.has(one))
    if (heard === undefined) return false
    this.given.add(heard)
    this.answered(request, heard.usage)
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
      reply = { request: row.requestRef, blocks: [], facts: { at: Date.parse(row.timestamp) || undefined, turn: this.turn }, built: 0 }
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
    else if (this.current && row.requestRef === this.current.id && this.current.total === undefined) this.answered(this.current, message.usage)
  }

  private async takeRequest(row: Row): Promise<void> {
    if (!THREADS.has(row.querySource)) return
    const previous = this.close()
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
    const marks = (row.cacheControl ?? []) as { path?: unknown[]; value?: { ttl?: string } }[]
    const current = this.open({
      id: row.id, model: String(row.params?.model ?? this.model ?? ''), at: Date.parse(row.timestamp) || undefined, isStart: keep === 0, list,
      shape: shape?.message ?? { role: 'shape', parts: [part('unknown', 'Tools and system prompt', 20_000)], isSet: false },
      marks: shape === undefined ? [] : marks.flatMap(mark => (mark.path?.[0] === 'system' ? [shape.systemAt + Number(mark.path[1]) + 1] : [])),
      ttl: marks.length === 0 ? undefined : marks.some(mark => mark.value?.ttl === '1h') ? '1h' : '5m',
    })
    this.run = []
    const answer = this.answers.get(row.id)
    if (answer?.usage) this.answered(current, answer.usage)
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
    }
    return reply.message
  }

  private replyParts(block: Block, facts: RowFacts): Part[] {
    const made = [replyPart(block, facts)]
    const source = this.sources.get(block)
    if (source) locate(made, source)
    return made
  }

  protected answerTo(request: Request): Answer | undefined {
    const reply = this.answers.get(request.id)
    if (reply === undefined || reply.blocks.length === 0) return undefined
    return { message: this.replyMessage(reply), output: Number(reply.usage?.output_tokens) || 0, thought: reply.usage?.output_tokens_details?.thinking_tokens }
  }

  private answered(request: Request, usage: Usage): void {
    const counts = countsOf(usage)
    const { read, write1h, write5m, plain } = counts
    this.settle(request, counts, billingKey(request.model, read + write1h + write5m + plain, { isFast: usage.speed === 'fast', isUsOnly: usage.inference_geo === 'us' }))
  }
}

function countsOf(usage: Usage): Counts {
  const written = Number(usage.cache_creation_input_tokens) || 0
  const write1h = Math.min(written, Number(usage.cache_creation?.ephemeral_1h_input_tokens ?? usage.ephemeral_1h_input_tokens) || 0)
  return { read: Number(usage.cache_read_input_tokens) || 0, write1h, write5m: written - write1h, plain: Number(usage.input_tokens) || 0 }
}

const copyOf = (message: Message, turn: number): Message => ({
  role: message.role,
  parts: message.parts.map(one => ({ ...one, turn, at: undefined, size: 0, isExact: false, spend: {} })),
  isSet: false,
})

/** Longer messages are found by their key alone. */
const LONGEST_SAID = 200_000

/** Claude Code may add a line break to a message as it sends it. */
const textKey = (text: string): string => {
  const words = text.trim()
  return `${words.length}:${words.slice(0, 80)}:${words.slice(-40)}`
}

const replyKey = (block: Block): string => String(block.id ?? (typeof block.text === 'string' ? textKey(block.text) : String(block.signature ?? block.data ?? '').slice(-80)))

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
