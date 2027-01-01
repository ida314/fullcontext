import { Account, sizeOf } from '../src/account.ts'
import type { Answer, Counts, Message, Request } from '../src/account.ts'
import { oneLine } from '../src/json.ts'
import type { Kind } from '../src/kinds.ts'
import { locate, part } from '../src/parts.ts'
import type { Block, Part } from '../src/parts.ts'
import type { Forecast } from '../src/snapshot.ts'
import { rateName } from './prices.ts'
import type { Kept, Piece, Sent, Stretch, Toolbox } from './record.ts'
import { promptParts, toolboxParts } from './shape.ts'
import { attachedAs, headingsIn, partsIn, stampOf } from './stored.ts'
import type { Stored } from './stored.ts'

/** A stored message boiled down to its parts, without its words. */
type Known = {
  id: string
  type: string
  at: number
  turn: number
  stamp: string
  /** Each block's parts; and what the call in a block gave back, if that was sent as a message of its own. */
  content: Part[][]
  results: Part[][]
  /** The names of the calls, by block. */
  calls: (string | undefined)[]
  /** A note's words: such notes are sent without the name they are stored under. */
  words?: string
  /** A reply, as one message; and what opencode counted for it. */
  reply?: Message
  usage?: { counts: Counts; output: number; thought?: number }
  usd?: number
  /** It came to nothing. */
  isFailed?: boolean
  /** Sent in a request, so that it no longer changes. */
  isSent?: boolean
  /**
   * A compaction: why it ran, what its summary covers, and whether the provider
   * made it, in a form of its own. With a summary, opencode sends the messages
   * from `again` on once more: only the stored form says so, not the terminal's.
   */
  compaction?: { trigger: string; headings: string[]; isNative: boolean; again?: string }
}

const NONE_YET = 'no request is on record yet, the next one will be'
const NOT_LAST = 'the last request is not on record, the next one will be'
const UNDONE = 'a compaction was undone, the next request will show what is left'

/**
 * Rebuilds, from the plugin's records and opencode's own messages, what each
 * request to the model held and in what order.
 *
 * A record names the messages that a request held, in the order they left; what
 * they say is in opencode's store. The reply to a request is the first one
 * stored after them.
 */
export class Reader extends Account {
  protected override readonly canForget = true
  /** The prompt sizes at which each model's prices change. */
  sizes: ReadonlyMap<string, readonly number[]> = new Map()
  /** The last requests that were answered, with what opencode counts each at. */
  billed: { request: Request; usd: number }[] = []

  private known = new Map<string, Known>()
  /** The names of all stored messages, oldest first. */
  private order: string[] = []
  /** Messages that were taken back: for good, or with those that will be once the next prompt is sent. */
  private removed = new Set<string>()
  /** Messages that were once among the newest: only those can be missed there. */
  private told = new Set<string>()
  private undone: ReadonlySet<string> = this.removed
  private shared: ReadonlyMap<string, unknown> = new Map()
  private servers: string[] = []
  private shapes = new Map<string, Message>()

  /** What the last request held, the last stored message in it, and why its order is not known, if so. */
  private sent: Sent[] = []
  private lastId: string | undefined
  private why: string | undefined
  private isGapped = false
  /** When the request after it left. */
  private until = Infinity
  /** Replies that already answer a request, and compactions that already show in one. */
  private given = new Set<string>()
  /** Earlier requests whose replies were taken back before this was read: opencode no longer has what it counted for them. */
  private unanswered = 0
  /** The last compaction still lacks what the window held right after it. */
  private isOpen = false
  private turns = 0
  private isRunning = false

  /**
   * Takes in what is new: the newest messages of the session in their order,
   * and the records since the last ones, with what those refer to in `shared`.
   * Known messages missing among the newest were taken back, and so will be all
   * from `undoneFrom` on.
   */
  update(messages: readonly Stored[], records: readonly Kept[], shared: ReadonlyMap<string, unknown>, undoneFrom?: string): void {
    this.shared = shared
    this.servers = [...new Set([...shared.values()].flatMap(value => (value as Partial<Toolbox>).servers ?? []))]
    for (const message of messages) this.learn(message)
    this.arrange(messages.map(message => message.id))
    const back = undoneFrom === undefined ? -1 : this.order.indexOf(undoneFrom)
    this.undone = back < 0 ? this.removed : new Set([...this.removed, ...this.order.slice(back)])

    for (const record of records) this.take(record)
    if (this.current) this.settleBy(this.current)
    // The next request will begin with the last compaction, if the last one did not.
    const done = this.compactions().at(-1)
    this.isStale = this.current !== undefined && done !== undefined && !this.given.has(done.id)
    if (this.isStale) this.compacted(done!)
  }

  /** Takes in a page of the session's messages, which follow those of the page before. */
  read(page: readonly Stored[]): void {
    for (const message of page) {
      if (!this.known.has(message.id)) this.order.push(message.id)
      this.learn(message)
    }
  }

  /** Puts the newest messages in the order that they have now. Those that are gone keep their place, behind what they followed. */
  private arrange(ids: readonly string[]): void {
    const here = new Set(ids)
    const from = this.order.findIndex(id => here.has(id))
    const gone = new Map<string | undefined, string[]>()
    let last: string | undefined
    for (const id of from < 0 ? [] : this.order.slice(from)) {
      if (here.has(id)) last = id
      else {
        gone.set(last, [...(gone.get(last) ?? []), id])
        if (this.told.has(id)) this.removed.add(id)
      }
    }
    for (const id of ids) {
      this.told.add(id)
      this.removed.delete(id)
    }
    this.order = [...(from < 0 ? this.order : this.order.slice(0, from)), ...ids.flatMap(id => [id, ...(gone.get(id) ?? [])])]
  }

  /** Whether `message`, the first of the newest ones, follows on what is known. */
  follows({ id }: Stored): boolean {
    return this.order.length === 0 || this.known.has(id)
  }

  /** The names in `records` that no message is known under. */
  missing(records: readonly Kept[]): string[] {
    return [...new Set(records.flatMap(({ tail }) => tail.flatMap(({ id }) => (id === undefined || this.known.has(id) ? [] : [id]))))]
  }

  get fault(): string | undefined {
    const last = this.stored('assistant').findLast(one => one.usage && !this.undone.has(one.id))
    if (this.current === undefined) return last && NONE_YET
    if (this.why !== undefined) return this.why
    if (this.isGapped) return 'part of the records is missing'
    if (last && last.at > this.current.at! && last !== this.replyTo(this.current)) return NOT_LAST
    return this.sent.some(({ id }) => id !== undefined && this.undone.has(id) && this.known.get(id)?.type === 'compaction') ? UNDONE : undefined
  }

  /** The plugin keeps records from its install on, and for a limited time. */
  override get unrecorded(): number {
    const last = this.current && this.replyTo(this.current)
    return this.unanswered + this.stored('assistant').filter(one => one.usage && one !== last && !this.given.has(one.id)).length
  }

  /** The window's use as opencode counted it last. */
  get tokens(): number | undefined {
    const usage = this.stored('assistant').findLast(one => one.usage)?.usage
    return usage && usage.counts.plain + usage.counts.read + usage.counts.write5m + usage.output
  }

  /** The compaction that the next request will begin with, if the last one did not. */
  get ahead(): string | undefined {
    return this.isStale ? this.compactions().at(-1)?.id : undefined
  }

  /** What the next request will hold after a compaction, as far as that is known. */
  forecast(): Forecast[] {
    const summary = this.known.get(this.ahead ?? '')
    if (summary === undefined) return []
    const from = this.order.indexOf(summary.compaction!.again ?? '')
    const again = from < 0 ? [] : this.order.slice(from, this.order.indexOf(summary.id)).filter(id => !this.undone.has(id)).map(id => this.known.get(id)!)
    const setup = new Map<string, Forecast>()
    for (const one of this.current!.shape.parts) {
      const key = `${one.kind} ${one.isApart}`
      setup.set(key, { kind: one.kind, tokens: (setup.get(key)?.tokens ?? 0) + sizeOf(one), ...(one.isApart && { isApart: true }) })
    }
    return [...setup.values(), { kind: 'user', tokens: again.reduce((total, one) => total + asText(one), summary.content.flat().reduce((total, one) => total + one.est, 0)) }]
  }

  override parts(): Part[] {
    return super.parts().filter(one => !this.isUndone(one))
  }

  override replyCount(): number {
    const reply = this.current && this.answerTo(this.current)
    return reply?.message.parts.filter(one => !this.isUndone(one)).length ?? 0
  }

  private isUndone({ source }: Part): boolean {
    return typeof source?.at === 'string' && this.undone.has(source.at)
  }

  override billingFor(model: string, total: number): string {
    return rateName(model, total, this.sizes.get(model))
  }

  private stored(type: string): Known[] {
    return this.order.map(id => this.known.get(id)!).filter(one => one.type === type)
  }
  private compactions(): Known[] {
    return this.stored('compaction').filter(one => !one.isFailed && !this.undone.has(one.id))
  }

  /** Boils a message down, unless nothing about it has changed. */
  private learn(message: Stored): void {
    const { id, type, time } = message
    const before = this.known.get(id)
    if (before?.isSent) return
    const stamp = stampOf(message)
    if (before?.stamp === stamp) return

    // A turn runs from what opens it to the reply that asks for nothing more.
    if (type === 'assistant' && before === undefined && !this.isRunning) {
      this.turns++
      this.isRunning = true
    }
    const turn = before?.turn ?? (this.isRunning ? this.turns : this.turns + 1)
    if (type === 'idle' || (type === 'assistant' && time.completed !== undefined && message.finish !== 'tool-calls')) this.isRunning = false

    const one: Known = { id, type, stamp, turn, at: time.created, calls: [], ...partsIn(message, turn, this.servers) }
    if (type === 'system') one.words = message.text
    if (type === 'compaction') {
      one.isFailed = message.status !== 'completed'
      one.compaction = { trigger: message.reason ?? 'unknown', headings: headingsIn(message.summary), isNative: message.native?.messages !== undefined, again: message.metadata?.keepID ?? before?.compaction?.again }
    }
    if (type === 'assistant') {
      const { input = 0, output = 0, reasoning = 0, cache = {} } = message.tokens ?? {}
      const counts = { plain: input, read: cache.read ?? 0, write5m: cache.write ?? 0, write1h: 0 }
      one.calls = (message.content as Block[]).map(item => (item.type === 'tool' ? item.id : undefined))
      one.isFailed = message.error !== undefined
      // Some providers count thoughts as part of the reply, and do not say how many: then this is 0.
      if (counts.plain + counts.read + counts.write5m > 0) Object.assign(one, { usd: message.cost, usage: { counts, output: output + reasoning, thought: reasoning || undefined } })
    }
    this.known.set(id, one)
  }

  private take(record: Kept): void {
    const { at, keep, tail, model } = record
    const last = this.current
    this.until = at
    if (last) this.settleBy(last)
    this.why = record.why
    // The same once more, because it came to nothing: the reply is to both.
    if (last && last.total === undefined && last.model === model && tail.length === 0 && keep === last.list.length) {
      this.until = Infinity
      return
    }
    const sent = [...this.sent.slice(0, keep), ...tail]
    this.isGapped = keep > this.sent.length || (this.isGapped && keep > 0)
    const names = new Set(sent.map(one => one.id))
    const done = this.compactions().findLast(one => names.has(one.id) || (one.compaction!.isNative && one.at < at))
    if (done && !this.given.has(done.id)) {
      this.compacted(done)
      this.isOpen = true
      for (const one of this.compactions()) if (one.at <= done.at) this.given.add(one.id)
    }

    const lastId = sent.findLast(({ id }) => id !== undefined && this.known.has(id))?.id
    this.turn = Math.max(this.turn, (lastId === undefined ? undefined : this.known.get(lastId)!.turn) ?? 1)
    const reply = last && this.replyTo(last)
    const previous = this.close()
    const list = [...(previous?.list.slice(0, keep) ?? []), ...tail.map(one => this.build(one, sent, at))]
    // Of earlier requests, messages can be missing that were taken back since.
    this.unmatched = list.flatMap(message => message.parts).filter(({ kind }) => kind === 'unknown').length
    if (previous && previous.total === undefined) this.workOut(previous, list)
    if (reply) this.given.add(reply.id)
    else if (previous && previous.total === undefined) this.unanswered++
    this.sent = sent
    this.lastId = lastId
    this.until = Infinity
    this.open({ id: String(at), model, at, shape: this.shapeOf(record), list, marks: [], isStart: keep === 0, ttl: undefined })
  }

  /** Settles a request by what opencode counted for it, once it has. */
  private settleBy(request: Request): void {
    const reply = this.replyTo(request)
    if (reply?.usage === undefined || request.total !== undefined) return
    this.settle(request, reply.usage.counts)
    if (this.isOpen) this.compaction!.after = request.total
    this.isOpen = false
    if (reply.usd !== undefined) this.billed = [...this.billed, { request, usd: reply.usd }].slice(-12)
  }

  /** The stored reply to the current request: one that came to something, or else the last that did not. */
  private replyTo(request: Request): Known | undefined {
    const from = this.lastId === undefined ? -1 : this.order.indexOf(this.lastId)
    const found = this.order.slice(from + 1).map(id => this.known.get(id)!).filter(one => one.type === 'assistant' && one.at < this.until && !this.given.has(one.id))
    return request !== this.current ? undefined : found.find(one => one.usage || !one.isFailed) ?? found.at(-1)
  }

  protected answerTo(request: Request): Answer | undefined {
    const reply = this.replyTo(request)
    const parts = reply?.content.flat() ?? []
    if (reply === undefined || parts.length === 0) return undefined
    reply.reply ??= { role: 'assistant', parts, isSet: false }
    return { message: reply.reply, output: reply.usage?.output ?? 0, thought: reply.usage?.thought }
  }

  /** Notes what a compaction does to the window as it is now. */
  private compacted({ at, compaction }: Known): void {
    const { trigger, headings, again } = compaction!
    this.compaction = { at, trigger, headings, earlier: 0, hasNewest: again !== undefined, before: this.current && this.parts().reduce((total, one) => total + sizeOf(one), 0) }
    this.turnEnds = []
  }

  private shapeOf({ tools, system, isToolsFirst, model }: Kept): Message {
    // Claude reads its tools ahead of the system prompt, whoever passes them on to it.
    const isFirst = isToolsFirst === true || /claude/i.test(model)
    const key = [tools, system, isFirst].join(' ')
    let shape = this.shapes.get(key)
    if (shape === undefined) {
      const toolbox = this.shared.get(tools) as Toolbox | undefined
      const stretches = this.shared.get(system) as Stretch[] | undefined
      const parts = toolbox && stretches
        ? [...toolboxParts(toolbox, tools, !isFirst), ...promptParts(stretches, system, toolbox.servers)]
        : [part('unknown', 'Tools and system prompt', 20_000)]
      this.shapes.set(key, (shape = { role: 'shape', parts, isSet: false }))
    }
    return shape
  }

  /** One of the messages in `all`, which left at `at`, of the parts that its stored form has. */
  private build(one: Sent, all: readonly Sent[], at: number): Message {
    const { role, id, text, pieces } = one
    const words = String((text && this.shared.get(text)) ?? '')
    const stored = id === undefined ? this.noteOf(one, words, all, at) : this.known.get(id)
    if (stored) stored.isSent = true
    // A note is sent whole.
    const parts = stored === undefined ? [this.nameless(one, words)] : role === 'system' ? stored.content.flat() : partsFor(stored, pieces, role)
    return { role, parts, isSet: parts.length > 0 && parts.every(({ size }) => size > 0) }
  }

  /** The one part of a message that opencode has under no name, or under none that is known here. */
  private nameless({ role, text, pieces }: Sent, words: string): Part {
    const est = pieces.reduce((total, piece) => total + piece.est, 0)
    if (text === undefined) return pieces.some(({ type }) => type === 'summary') ? leftPart(role, est, this.turn) : part('unknown', 'Unidentified message', est)
    const one = part('context', role === 'user' ? 'Added by a plugin' : 'Note from the agent', est, { turn: this.turn, preview: oneLine(words) })
    locate([one], { at: `text/${text}`, size: 0, list: 'content', index: 0 })
    return one
  }

  /** The stored form of a note of opencode's own. Of several that say the same, those sent are the last there were at `at`. */
  private noteOf(one: Sent, words: string, all: readonly Sent[], at: number): Known | undefined {
    if (one.role !== 'system') return undefined
    const same = all.filter(({ role, text }) => role === one.role && text === one.text)
    const twins = this.stored('system').filter(note => note.words === words && note.at <= at && !this.undone.has(note.id))
    return twins[twins.length - same.length + same.indexOf(one)]
  }
}

/** What is left of a long output in a message that goes out again as text: about 1,250 letters. */
const BEGINNING = 350
/** The size of a message that goes out again as text, beside a summary: without thoughts and files, and of an output only its beginning. */
const asText = ({ type, content, results }: Known): number =>
  type === 'system' || type === 'compaction' ? 0 : [...content, ...results].flat().reduce((total, { kind, label, est }) =>
    total + (kind === 'thinking' || label === 'Attached file' ? 0 : kind === 'output' || label === 'Command output' ? Math.min(est, BEGINNING) : est), 0)

/** What the provider's own way to compact left: a summary that only the provider can read, and messages that it kept. */
const leftPart = (role: string, est: number, turn: number): Part =>
  part('summary', role === 'assistant' ? 'Compaction summary' : 'Kept by the compaction', est, { turn })

/** The parts of a stored message that were sent as `pieces`, each in the size that it was sent in. */
function partsFor(stored: Known, pieces: readonly Piece[], role: string): Part[] {
  const left = new Set(stored.content.flat())
  const next = (kinds: readonly Kind[], isIt: (one: Part) => boolean): Part | undefined => {
    const all = [...left].filter(one => kinds.includes(one.kind))
    const found = all.find(isIt) ?? all[0]
    if (found) left.delete(found)
    return found
  }
  return pieces.map((piece): Part => {
    const { type, est, call, name } = piece
    const at = call === undefined ? -1 : stored.calls.indexOf(call)
    const isThatLarge = (one: Part) => Math.abs(one.est - est) < 1
    let found: Part | undefined
    if (type === 'call' || type === 'output') found = [...(stored.content[at] ?? []), ...(stored.results[at] ?? [])].find(one => one.kind === type)
    else if (type === 'thinking') found = next(['thinking'], isThatLarge)
    else if (stored.type === 'compaction') found = next(['summary'], isThatLarge) ?? leftPart(role, est, stored.turn)
    else if (role === 'assistant') found = next(['reply'], isThatLarge)
    else found = next(stored.type === 'user' ? ['user', 'skills'] : [...left].map(one => one.kind), one => (name === undefined ? isThatLarge(one) : one.preview === attachedAs(name)))
    if (found === undefined) return role === 'user' && type === 'text' ? part('context', 'Added by a plugin', est, { turn: stored.turn }) : part('unknown', 'Unidentified message', est, { turn: stored.turn })
    // A picture can be sent as a note in its place, once the model cannot see it.
    if (found.size > 0 && (est > found.est * 2 || est < found.est / 2)) Object.assign(found, { size: 0, isExact: false })
    if (found.size === 0) found.est = est
    return found
  })
}
