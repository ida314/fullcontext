import type { Kind } from './kinds.ts'
import type { Billed, Part, Spend } from './parts.ts'

export type Message = {
  role: string
  parts: Part[]
  /** Its sizes are fitted to a total the API reported. */
  isSet: boolean
  /** They are fitted, but to a total worked out here: the next one the API reports sets them again. */
  isLoose?: boolean
}

/** Prompt tokens by how the API billed them: read from the cache, written to it for an hour or five minutes, or neither. */
export type Counts = { read: number; write1h: number; write5m: number; plain: number }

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
  /** Output tokens already added to the session's spend. */
  charged: number
}

/** What came back for a request: the reply, its tokens as the API counted them, and how many of those were thinking, where it says. */
export type Answer = { message: Message; output: number; thought?: number }

export type Compaction = {
  at?: number
  trigger: string
  before?: number
  after?: number
  /** Recent messages kept as they were, where that is recorded, and earlier ones restated word for word. */
  kept?: number
  earlier: number
  /** The summary goes out with the newest messages before it, once more and as text. */
  hasNewest?: boolean
  seconds?: number
  headings: string[]
}

/** Tokens that a reply can gain or lose between being written and being sent back, by what goes around it. */
const NOISE = 20

const sum = (parts: readonly Part[], of: (one: Part) => number): number => parts.reduce((total, one) => total + of(one), 0)
export const sizeOf = (one: Part): number => one.size || one.est
/** Tokens of `parts` whose place in the window is not known. */
export const apartOf = (parts: readonly Part[]): number => sum(parts, one => (one.isApart ? sizeOf(one) : 0))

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

/**
 * The account of one session: what its last request held, in the order sent,
 * how large each piece of it is, and what each has been billed so far.
 *
 * A reader for each agent, such as `Ledger` for Claude Code, finds the requests
 * and the answers to them.
 */
export abstract class Account {
  current: Request | undefined
  compaction: Compaction | undefined
  /** Compacted, with nothing sent since: the last request no longer tells what the window holds. */
  isStale = false
  requests = 0
  turn = 0
  /** Every token billed to this conversation, still in the window or not. */
  all: Spend = {}
  /** Messages that could not be identified. */
  unmatched = 0
  /** Times every size had to be fitted again, as after a change of model. */
  refits = 0
  /** Answers that are nowhere recorded: what they cost is worked out from the requests around them. */
  workedOut = 0
  /** Tokens by kind when the last turn ended, and the window's use after each turn. */
  before: Partial<Record<Kind, number>> | undefined
  turnEnds: number[] = []
  /** The model of the last request that was answered, and how many of its tokens the first of its requests had to one of the estimate. */
  protected model: string | undefined
  private scale = 1
  /** Whether a provider may count thoughts no more, though they are sent back to it, so that only the totals can tell. */
  protected canForget = false
  /** How much speaks for that: for thoughts of the turn that still runs, and for those of turns before. */
  private forgotten = { now: 0, before: 0 }

  /** Why the records cannot tell the window's order, in words, when they cannot. */
  abstract get fault(): string | undefined

  /** Requests that are not on record, or whose answers are not, so that what they cost is missing in every sum. */
  get unrecorded(): number {
    return 0
  }

  /** The reply to a request, so far as it has come. */
  protected abstract answerTo(request: Request): Answer | undefined

  /** Settles the last request by what else is known of its answer, if anything is. */
  listen(): boolean {
    return false
  }

  /** The rates a request is billed at, as far as its model and size decide them. */
  billingFor(model: string, total: number): string {
    return billingKey(model, total)
  }

  /** Books the reply to the last request, now that another follows, and what the window held if that ends a turn. */
  protected close(): Request | undefined {
    const last = this.current
    if (last === undefined) return undefined
    this.closeReply(last)
    if (this.turn !== last.turn) {
      const parts = this.parts()
      this.before = kindTotals(parts)
      this.turnEnds = [...this.turnEnds, sum(parts, sizeOf)].slice(-8)
    }
    return last
  }

  /** Takes up the next request, which goes on from the one before it wherever the two hold the same. */
  protected open(next: Pick<Request, 'id' | 'model' | 'at' | 'shape' | 'list' | 'marks' | 'isStart' | 'ttl'>): Request {
    const last = this.current
    if (last && next.shape !== last.shape) carry(last.shape.parts, next.shape.parts)
    this.requests++
    this.isStale = false
    const isInTime = last?.model === next.model && (next.at ?? 0) - (last.at ?? 0) < (next.ttl === '1h' ? 3_600_000 : 300_000)
    this.current = {
      ...next, turn: this.turn,
      // The first stretch is the same for everybody, so somebody else has kept it warm.
      cached: isInTime ? leftBy(last, next) : { parts: next.marks[0] ?? 0, messages: 0 },
      read: 0, write1h: 0, write5m: 0, output: 0, charged: 0,
    }
    return this.current
  }

  /** Sizes and bills a request's reply, whose exact output the API reported. */
  private closeReply(request: Request): Message | undefined {
    const answer = this.answerTo(request)
    if (answer === undefined) return undefined
    const { message, output, thought } = answer
    if (output > 0 && this.book(request, message, output, true, thought)) request.charged = output
    return message
  }

  /** Sizes a reply to the `output` it was billed as, and bills it, but for the tokens already charged. */
  private book(request: Request, message: Message, output: number, isExact: boolean, thought?: number): boolean {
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
    bill(this.all, request.billing, 4, output - request.charged)
    return true
  }

  /**
   * Books a request whose answer is not in the records, if the next one,
   * holding `next`, shows that it had one: by what was heard, or else by the
   * rules of caching.
   */
  protected workOut(request: Request, next: readonly Message[]): void {
    const { length } = request.list
    const reply = next[length]
    if (reply?.role !== 'assistant' || next[length - 1] !== request.list.at(-1)) return
    const isHeard = request.total !== undefined || this.listen()
    if (!isHeard) {
      this.settle(request, this.likely(request), undefined, false)
      this.workedOut++
    }
    if (!reply.isSet) this.book(request, reply, isHeard && request.output > 0 ? request.output : sum(reply.parts, one => one.est), isHeard)
  }

  /** What a request will have been billed for: read where the cache had it, and else written to it. */
  private likely({ shape, list, cached, ttl }: Request): Counts {
    const sizeOfAll = (messages: readonly Message[]) => sum(messages.flatMap(message => message.parts), sizeOf)
    const total = sizeOfAll([shape, ...list])
    if (ttl === undefined) return { read: 0, write1h: 0, write5m: 0, plain: total }
    const read = sum(shape.parts.slice(0, cached.parts), sizeOf) + sizeOfAll(list.slice(0, cached.messages))
    const written = total - read
    return { read, write1h: ttl === '1h' ? written : 0, write5m: ttl === '1h' ? 0 : written, plain: 0 }
  }

  /** Fits a request's sizes to the totals the API counted, and bills each part by where it lay. */
  protected settle(request: Request, { read, write1h, write5m, plain }: Counts, billing?: string, isExact = true): void {
    Object.assign(request, { read, write1h, write5m })
    const written = write1h + write5m
    const total = plain + read + written
    if (total === 0) return
    request.total = total
    request.billing = billing ?? this.billingFor(request.model, total)
    this.calibrate(request, total, isExact)
    this.model = request.model

    let at = 0
    const ends = [read, read + write1h, read + written, total]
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
    bill(this.all, request.billing, 1, write5m)
    bill(this.all, request.billing, 2, write1h)
    bill(this.all, request.billing, 3, read)
  }

  private calibrate(request: Request, total: number, isExact: boolean): void {
    const messages = [request.shape, ...request.list]
    const isNew = this.model !== request.model
    if (this.canForget && isExact && !isNew) this.forget(request, total)
    if (isNew) this.scale = total / sum(messages.flatMap(message => message.parts), one => one.est)
    if (isNew) this.forgotten = { now: 0, before: 0 }
    if (isNew && this.model !== undefined) return this.refit(messages, total)
    let open: Part[] = []
    let known = 0
    for (const message of messages) {
      if (message.isSet && !(isExact && message.isLoose)) known += sum(message.parts, one => one.size)
      else if (message !== request.shape) open.push(...message.parts)
    }
    if (!request.shape.isSet || (isExact && request.shape.isLoose)) {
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

  /**
   * Some providers count thoughts no more once they led to something, though
   * they are sent back, and some do so from the next turn on. Which one this is
   * shows in the totals: what is new in a request comes closer to its estimate
   * with all thoughts counted, without the latest, or without all of the turns
   * before. An estimate can be off by a third, and a reply is not quite as long
   * when it is sent back as when it was written, so only thoughts much larger
   * than that can tell. Those that are not counted are taken out.
   */
  private forget({ shape, list }: Request, total: number): void {
    const turn = list.findLastIndex(message => message.role === 'user')
    const isNext = list[turn]?.isSet === false
    const isThought = (one: Part) => one.kind === 'thinking'
    const [reply] = list.slice(isNext ? 0 : turn + 1).filter(message => message.role === 'assistant').slice(-1)
    const thoughtsIn = (messages: readonly Message[]) => sum(messages.flatMap(message => message.parts).filter(isThought), sizeOf)
    const [latest, before] = [reply ? thoughtsIn([reply]) : 0, thoughtsIn(list.slice(0, turn))]
    const fresh = this.scale * sum(list.filter(message => !message.isSet).flatMap(message => message.parts), one => one.est)
    if (fresh > 0) {
      const rest = total - sum([shape, ...list].filter(message => message.isSet).flatMap(message => message.parts), one => one.size)
      const error = NOISE + 0.35 * fresh + 0.1 * (sum(reply?.parts ?? [], sizeOf) - latest)
      const off = (tokens: number) => Math.abs(tokens - fresh) / error
      const [withAll, withoutLatest, withoutBefore] = [off(rest), off(rest + latest), off(rest + before)]
      const learn = (since: 'now' | 'before', gain: number) => { this.forgotten[since] = Math.max(-1, Math.min(1, this.forgotten[since] + gain)) }
      const canTell = (thoughts: number) => thoughts >= 3 * error
      const isLatest = !isNext || (canTell(before - latest) && withoutLatest < Math.min(withAll, withoutBefore))
      // Where neither comes close, something else has changed.
      if (isLatest && canTell(latest) && Math.min(withAll, withoutLatest) < 1) learn('now', withAll - withoutLatest)
      else if (isNext && !isLatest && canTell(before) && Math.min(withAll, withoutBefore) < 1) learn('before', withAll - withoutBefore)
    }
    const isNever = this.forgotten.now > 0
    const to = isNever ? list.length : isNext && this.forgotten.before > 0 ? turn : 0
    // Thoughts that were taken for counted until now made what came with them look smaller than it is.
    if (isNever && thoughtsIn(list) > latest) for (const message of list) if (message.role !== 'assistant') message.isSet = false
    for (const message of list.slice(0, to)) message.parts = message.parts.filter(one => !isThought(one))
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
    return (this.current && this.answerTo(this.current)?.message.parts.length) ?? 0
  }
}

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

/** What decides a request's rates; prompt size to the next 100,000, the steps long-prompt prices come in. */
export const billingKey = (model: string, total: number, { isFast = false, isUsOnly = false } = {}): string =>
  [model, isFast ? 'fast' : '', isUsOnly ? 'us' : '', Math.ceil(total / 100_000)].join('|')
