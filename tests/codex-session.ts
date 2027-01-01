import type { Line } from '../codex/session.ts'

type Json = Record<string, any>
type Call = { name: string; input: string; output?: string }
type Reply = { thought?: number; text?: string; calls?: Call[] }
type Usage = { input_tokens: number; cached_input_tokens: number; cache_write_input_tokens: number; output_tokens: number; reasoning_output_tokens: number; total_tokens: number }

export const THREAD = '01a2ceaa-0000-7000-8000-000000000001'
export const PROMPT = `You are Codex, an agent that works in a folder on a computer.\n\n# Work\n${'- Read a file before you change it.\n'.repeat(40)}\n# Words\n${'- Keep answers short and clear.\n'.repeat(30)}`
const TOOLS: Json[] = [
  { type: 'namespace', name: 'functions', description: '', tools: [{ type: 'custom', name: 'exec', description: 'Runs a script. '.repeat(200) }, { type: 'function', name: 'wait', description: 'Waits for a script. '.repeat(20) }] },
  { type: 'namespace', name: 'mcp__birds', description: 'Books on birds', tools: [{ type: 'function', name: 'find', description: 'Finds a bird. '.repeat(20) }] },
]
/** What Codex says ahead of the first prompt, with the labels it has given each text since 0.17. */
const SETUP: [string, string][] = [
  ['host_skills.instructions', `<skills_instructions>\n## Skills\n${'- sketch: Draws a bird\n'.repeat(12)}</skills_instructions>`],
  ['permissions.instructions', `<permissions instructions>\n${'Files can be read, but not written. '.repeat(8)}\n</permissions instructions>`],
]
const AROUND: [string, string][] = [
  ['agents_md.instructions', `# AGENTS.md instructions for /home/me/birds\n\n${'Write the names of birds in full. '.repeat(12)}`],
  ['environments.environment_context', '<environment_context>\n  <cwd>/home/me/birds</cwd>\n  <shell>bash</shell>\n</environment_context>'],
]

/** Exact tokens, by the model's own way of counting, which is not the estimate's. */
export const counted = (text: string): number => Math.ceil(text.length / 4.3) + 4
/** An output as Codex sends it: at most 48,000 bytes of it, without the middle. */
export const cut = (text: string, most = 48_000): string => (text.length <= most ? text : text.slice(0, most / 2) + text.slice(-most / 2))

/**
 * A session as Codex records it, of a model that counts what it is sent.
 *
 * Newer models have their tools and instructions in the conversation itself.
 * For others, as `isOutside` has it, only the instructions are on record, and
 * they count the thoughts of the present turn only. `isOld` leaves out what
 * versions before 0.17 did not record.
 */
export class Codex {
  rows: Line[] = []
  /** What the next request holds, and what each item counts for. */
  list: { item: Json; tokens: number; turn: number }[] = []
  /** What Codex shows as in use: the last request and the reply to it. */
  used = 0
  turn = 0
  private readonly isOutside: boolean
  private readonly isOld: boolean
  private readonly outside: number
  private total = 0
  private count = 0
  private time = Date.parse('2026-12-31T12:00:00Z')

  constructor({ isOutside = false, isOld = false, base }: { isOutside?: boolean; isOld?: boolean; base?: Json } = {}) {
    this.isOutside = isOutside
    this.isOld = isOld
    this.outside = isOutside ? counted(JSON.stringify(TOOLS)) + counted(PROMPT) : 0
    this.row('session_meta', { id: THREAD, cli_version: isOld ? '0.146.0' : '0.180.0', base_instructions: { text: PROMPT }, ...(base && { history_base: base }) })
  }

  row(type: string, payload: Json, metadata?: Json): void {
    this.time += 1000
    this.rows.push({ timestamp: new Date(this.time).toISOString(), type, payload, ...(metadata && { metadata }) })
  }
  event = (type: string, more: Json = {}): void => this.row('event_msg', { type, ...more })
  item(item: Json, tokens: number, metadata: Json = {}): void {
    this.list.push({ item, tokens, turn: this.turn })
    this.row('response_item', item, { history_sequence: this.list.length, client_authored: false, ...metadata })
  }
  says(role: string, texts: [string, string][]): void {
    const content = texts.map(([, text]) => ({ type: 'input_text', text }))
    const labels = { internal_chat_message_metadata_passthrough: { content_item_kinds: texts.map(([label]) => label) } }
    this.item({ type: 'message', role, content, ...(!this.isOld && labels) }, texts.reduce((total, [, text]) => total + counted(text), 0))
  }

  /** Begins a turn, with the setup ahead of the first. */
  prompt(text: string): void {
    this.turn++
    this.event('task_started', { model_context_window: 258_400 })
    if (this.turn === 1) {
      if (!this.isOutside) {
        this.item({ type: 'additional_tools', role: 'developer', tools: TOOLS }, counted(JSON.stringify(TOOLS)))
        this.says('developer', [['model.base_instructions', PROMPT]])
      }
      this.says('developer', SETUP)
    }
    this.row('turn_context', { model: this.isOutside ? 'gpt-5.5' : 'gpt-6-sol', cwd: '/home/me/birds' })
    if (this.turn === 1) this.says('user', AROUND)
    this.says('user', [['user.text', text]])
  }
  end = (): void => this.event('task_complete')

  /** Tokens of a request that holds all there is. */
  private get input(): number {
    return this.outside + this.list.reduce((total, { item, tokens, turn }) => (item.type === 'reasoning' && this.isOutside && turn < this.turn ? total : total + tokens), 0)
  }

  /** A request and its reply; `isCut` if the connection breaks before the model is done. */
  step({ thought, text, calls = [] }: Reply, { isCut = false } = {}): void {
    const input = this.input
    const from = this.list.length
    this.count++
    if (thought !== undefined) this.item({ type: 'reasoning', summary: [], encrypted_content: 'g'.repeat(Math.round(980 + thought / 0.12)) }, thought)
    if (text !== undefined) this.item({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }, counted(text))
    calls.forEach(({ name, input }, index) => this.item({ type: 'custom_tool_call', name, input, call_id: `call_${this.count}_${index}` }, counted(name + input)))
    const output = this.list.slice(from).reduce((total, { tokens }) => total + tokens, 0)
    const usage = { input_tokens: input, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: output, reasoning_output_tokens: thought ?? 0, total_tokens: input + output }
    if (!isCut && !this.isOld) this.row('token_usage_record', { usage })
    calls.forEach(({ output }, index) => {
      if (output !== undefined) this.item({ type: 'custom_tool_call_output', call_id: `call_${this.count}_${index}`, output }, counted(cut(output)), { fallback_token_limit_override: 12_000 })
    })
    if (!isCut) this.used = input + output
    this.counts(usage, isCut ? 0 : input + output)
  }

  /** What Codex notes once a reply is over, whole or not. */
  private counts(last: Usage, added: number): void {
    this.total += added
    this.event('token_count', { info: { total_token_usage: { total_tokens: this.total }, last_token_usage: last, model_context_window: 258_400, ...(!this.isOld && { last_usage_includes_reasoning: !this.isOutside }) } })
  }

  /** Keeps the prompts, sets everything up again, and puts a summary in place of the rest. */
  compact(): void {
    const isPrompt = ({ item }: { item: Json }) => item.role === 'user' && !/^(#|<)/.test(item.content[0].text)
    const setup = this.list.filter(({ item }) => item.type === 'additional_tools' || item.role === 'developer')
    const around = this.list.find(({ item }) => item.role === 'user')!
    // The summary is written for a request of its own, which is no part of the conversation.
    if (!this.isOld) this.row('token_usage_record', { usage: { input_tokens: this.used + 400, cached_input_tokens: this.used, cache_write_input_tokens: 0, output_tokens: 300, reasoning_output_tokens: 0, total_tokens: this.used + 700 } })
    this.list = [...setup, ...this.list.filter(isPrompt).slice(0, -1), around, ...this.list.filter(isPrompt).slice(-1), { item: { type: 'compaction', encrypted_content: 'g'.repeat(3600) }, tokens: 300, turn: this.turn }]
    this.row('compacted', { message: '', replacement_history: this.list.map(({ item }) => item), replacement_history_metadata: this.list.map(() => ({ client_authored: false })) })
    this.counts({ input_tokens: 0, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0, total_tokens: 9_000 }, 2_000)
  }

  /** The file, or its first `count` rows. */
  file(count = this.rows.length): Uint8Array {
    return new TextEncoder().encode(this.rows.slice(0, count).map(row => `${JSON.stringify(row)}\n`).join(''))
  }
}
