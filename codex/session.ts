import { Account, sizeOf } from '../src/account.ts'
import type { Answer, Message, Request } from '../src/account.ts'
import { part } from '../src/parts.ts'
import type { Block, Part } from '../src/parts.ts'
import { isWritten, partsOf, promptPart } from './items.ts'

/** One line of a session file. */
export type Line = { type: string; payload: Block; timestamp?: string; metadata?: Block }

/** What came back for a request: in one message, or in several where outputs got in between. */
type Reply = { whole: Message; pieces: Message[]; output: number; thought?: number }

const messageOf = (role: string, parts: Part[]): Message => ({ role, parts, isSet: false })
/** One item of the conversation; what Codex itself says to the model is `context`, in whosever name. */
const build = (item: Block, parts: Part[]): Message =>
  messageOf(item.type === 'additional_tools' ? 'tools' : isWritten(item) ? 'assistant' : item.type !== 'message' ? 'output' : parts.some(one => one.kind === 'user') ? 'user' : 'context', parts)
/** Messages that say the same to the model. */
const stampOf = ({ role, parts }: Message): string => JSON.stringify([role, ...parts.map(one => [one.kind, one.est])])

/** Tools whose definitions are not on record take at least this much. */
const LEAST_TOOLS = 500

/**
 * Rebuilds what each request of a Codex session held from its session file.
 *
 * The file records the conversation item by item, as it goes to the model, and
 * what each reply was counted at. A request left whenever the model wrote
 * something: it held all that was recorded before.
 */
export class Session extends Account {
  /** The window's size, as Codex last gave it. */
  window: number | undefined
  /** What the next request will hold. */
  private history: Message[] = []
  private reply: Reply | undefined
  /** The model has begun to write, and what that took is not on record yet. */
  private isOpen = false
  /** Calls that have given nothing back yet. */
  private calls = new Set<string>()
  private using = ''
  /** The system prompt, where it is no part of the conversation. */
  private prompt = ''
  /** What goes ahead of the conversation: nothing where that begins with the tools. */
  private ahead: Message | undefined
  private readonly nothing = { ...messageOf('shape', []), isSet: true }
  /** All tokens of the session when they were last counted. */
  private counted = 0
  /** Whether the model counts the thoughts of earlier turns, where Codex says so. Else the totals have to tell. */
  private isMindful: boolean | undefined
  protected override canForget = true
  private why: string | undefined

  get fault(): string | undefined {
    return this.why
  }

  /** The order cannot be told from here on, unless a compaction starts it anew. */
  lose(why: string): void {
    this.why = why
  }

  /** Whether a tool is at work, so that the model is not. */
  get isCalling(): boolean {
    return this.calls.size > 0
  }

  /** Whether nothing was counted yet, so that the size of unrecorded tools is not known. */
  get isBlank(): boolean {
    return this.shape().parts.some(one => one.isApart && one.size === 0)
  }

  /** Whether the sizes add up to what was counted last, with nothing added since. */
  get isExact(): boolean {
    return !this.isStale && this.current?.total !== undefined && this.history.every(message => message.isSet)
  }

  /** What the window holds, in order, and with what the next request will add. */
  contents(): Part[] {
    return [this.shape(), ...this.history].flatMap(message => message.parts)
  }

  take({ type, payload, timestamp, metadata }: Line): void {
    switch (type) {
      case 'session_meta':
        // An old fork holds its parent's rows, this one among them, behind its own.
        this.prompt ||= payload.base_instructions?.text ?? ''
        return
      case 'turn_context':
        this.using = payload.model ?? this.using
        return
      case 'response_item':
        return this.add(payload, metadata, timestamp === undefined ? undefined : Date.parse(timestamp))
      case 'inter_agent_communication':
        return this.add({ type: 'agent_message', content: payload.content }, metadata)
      case 'token_usage_record':
        return this.count(payload.usage)
      case 'compacted':
        return this.compact(payload.replacement_history, payload.replacement_history_metadata)
      case 'event_msg':
        return this.hear(payload)
    }
  }

  private hear({ type, info, model_context_window, num_turns }: Block): void {
    switch (type) {
      case 'task_started':
        this.turn++
        this.window = model_context_window ?? this.window
        return this.end()
      case 'task_complete':
      case 'turn_aborted':
        return this.end()
      case 'thread_rolled_back':
        return this.rollBack(num_turns)
      case 'token_count': {
        // This comes once a reply is over, whole or broken off. Older versions have no other record of what it took.
        const { total_token_usage: all, last_token_usage: last, last_usage_includes_reasoning: isMindful } = info ?? {}
        if (this.isOpen && all && all.total_tokens !== this.counted) this.count(last)
        this.isOpen = false
        this.counted = all?.total_tokens ?? this.counted
        this.window = info?.model_context_window ?? this.window
        // After a compaction, nothing was counted: then this is Codex's own estimate.
        if (last?.input_tokens > 0 && typeof isMindful === 'boolean') {
          this.isMindful = isMindful
          this.canForget = false
        }
      }
    }
  }

  private end(): void {
    this.isOpen = false
    this.calls.clear()
  }

  private add(item: Block, notes?: Block, at?: number): void {
    const parts = partsOf(item, notes)
    if (parts.length === 0) return
    if (item.call_id !== undefined) {
      if (isWritten(item)) this.calls.add(item.call_id)
      else this.calls.delete(item.call_id)
    }
    if (!isWritten(item)) return void this.history.push(build(item, parts))

    if (!this.isOpen) this.begin(at)
    const { whole, pieces } = this.reply!
    whole.parts.push(...parts)
    const last = pieces.at(-1)
    if (last && last === this.history.at(-1)) last.parts.push(...parts)
    else {
      const piece = build(item, [...parts])
      pieces.push(piece)
      this.history.push(piece)
    }
  }

  /** The model writes: so a request has left, with all there was. */
  private begin(at: number | undefined): void {
    this.close()
    if (this.isMindful === false) this.forgetBefore(this.history.findLastIndex(message => message.role === 'user'))
    this.open({ id: String(this.requests), model: this.using, at, shape: this.shape(), list: [...this.history], marks: [], isStart: this.requests === 0, ttl: undefined })
    this.reply = { whole: messageOf('assistant', []), pieces: [], output: 0 }
    this.isOpen = true
  }

  /** Takes out the thoughts of the first messages, up to number `end`. */
  private forgetBefore(end: number): void {
    for (const message of this.history.slice(0, Math.max(0, end))) message.parts = message.parts.filter(one => one.kind !== 'thinking')
  }

  /** Sizes the request that was just answered, and the reply. What a compaction took is counted too, but answers none of these. */
  private count({ input_tokens: input = 0, cached_input_tokens: read = 0, cache_write_input_tokens: written = 0, output_tokens: output = 0, reasoning_output_tokens: thought }: Block): void {
    if (!this.isOpen || input === 0) return
    this.isOpen = false
    const { shape, list } = this.current!
    const unknown = shape.parts.find(one => one.isApart && one.size === 0)
    if (unknown) {
      const rest = [shape, ...list].flatMap(message => message.parts).reduce((total, one) => (one === unknown ? total : total + sizeOf(one)), 0)
      unknown.est = Math.max(LEAST_TOOLS, input - rest)
    }
    Object.assign(this.reply!, { output, thought })
    this.settle(this.current!, { plain: input - read - written, read, write5m: written, write1h: 0 })
    this.close()
    for (const piece of this.reply!.pieces) piece.isSet = true
  }

  protected answerTo(request: Request): Answer | undefined {
    if (request !== this.current || this.reply === undefined) return undefined
    const { whole, output, thought } = this.reply
    return { message: whole, output, thought }
  }

  /** A compaction puts a new conversation in place of the old one, and keeps some of its messages. */
  private compact(list: unknown, notes: unknown): void {
    this.end()
    this.isStale = true
    this.why = Array.isArray(list) ? undefined : 'an old version of Codex compacted this session and did not record what was left'
    if (!Array.isArray(list)) return
    const known = this.history.filter(message => message.isSet)
    const stamps = known.map(stampOf)
    this.history = list.flatMap((item: Block, index) => {
      const parts = partsOf(item, (Array.isArray(notes) && notes[index]) || undefined)
      if (parts.length === 0) return []
      const message = build(item, parts)
      const same = stamps.indexOf(stampOf(message))
      if (same < 0) return [message]
      stamps[same] = ''
      return [known[same]!]
    })
  }

  /** Takes back the last turns, each with what Codex added ahead of it, but for the setup ahead of the first. */
  private rollBack(turns: number): void {
    const starts = this.history.flatMap(({ role }, index) => (role === 'user' ? [index] : []))
    let end = starts.at(-turns) ?? starts[0]
    if (end === undefined) return
    while (end > starts[0]! && this.history[end - 1]!.role === 'context') end--
    this.history = this.history.slice(0, end)
    this.end()
  }

  private shape(): Message {
    if (this.history[0] === undefined || this.history.some(message => message.role === 'tools')) return this.nothing
    return (this.ahead ??= messageOf('shape', [part('tools', 'Tools', 0, { isApart: true }), ...(this.prompt === '' ? [] : [promptPart(this.prompt)])]))
  }
}
