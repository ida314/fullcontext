import { keep } from '../opencode/record.ts'
import type { Before, Kept, Planned } from '../opencode/record.ts'
import type { Stored } from '../opencode/stored.ts'

type Json = Record<string, any>
type Call = { name: string; input: Json; output?: string; error?: string }
type Reply = { thinking?: string; text?: string; calls?: Call[]; error?: string; isUncounted?: boolean; isLumped?: boolean }

const DATE = "Today's date: Thu Dec 31 2026"
const FILES = 'Instructions from: /home/me/.config/opencode/AGENTS.md\nWrite short sentences.\n\nInstructions from: /home/me/notes/AGENTS.md\nThese are notes on birds. Keep them sorted by name.'
const SKILLS = 'Skills provide specialized instructions.\n<available_skills>\n  <skill>\n    <id>sketch</id>\n    <name>sketch</name>\n    <description>Draws a bird</description>\n  </skill>\n  <skill>\n    <id>sort</id>\n    <name>sort</name>\n    <description>Sorts a list by any of its columns</description>\n  </skill>\n</available_skills>'
export const CATALOG = '# Code Mode\n\nThe tools listed below only work as JavaScript inside the `execute` tool.\n\n## Code Mode tools (call only inside `execute`)\n\n- bird_books (2 tools) // Books on birds\n  - tools.bird_books.find(input: { name: string }): Promise<string> // Finds a bird\n  - tools.bird_books["list-all"](input: {}): Promise<string> // Lists every bird\n- files (1 tool)\n  - tools.files.count(input: {}): Promise<number> // Counts files'
const SERVERS = '<mcp_instructions>\n  <server name="bird books">\n    Ask for a bird by its full name.\n  </server>\n</mcp_instructions>'
const PROMPT = `You are an AI agent running in OpenCode.\n\n# Harness\n${'- Run independent tool calls in parallel.\n'.repeat(12)}\n# Communication\n${'- Keep responses clear and concise.\n'.repeat(9)}`

export const SYSTEM: Json[] = [
  { type: 'text', text: PROMPT },
  { type: 'text', text: '# Your Model\n- Name: Model One\n- Provider ID: made-up' },
  {
    type: 'text', text: [DATE, FILES, SKILLS, CATALOG, SERVERS].join('\n\n'), metadata: { experimental: { instructions: [
      { key: 'core/date', text: DATE }, { key: 'core/instructions', text: FILES }, { key: 'core/skill-guidance', text: SKILLS }, { key: 'core/codemode', text: CATALOG }, { key: 'core/mcp-guidance', text: SERVERS },
    ] } },
  },
]
const TOOLS: Planned['tools'] = {
  read: { description: 'Reads a file. '.repeat(20), input: { type: 'object', properties: { path: { type: 'string' } } } },
  shell: { description: 'Runs a command. '.repeat(30), input: { type: 'object', properties: { command: { type: 'string' } } } },
  bird_books_find: { description: 'Finds a bird. '.repeat(5), input: { type: 'object', properties: { name: { type: 'string' } } } },
}

/** A message as the terminal is told of it: without what opencode adds to some when it stores them. */
export const asTold = (message: Stored): Stored => {
  const { metadata, ...told } = message
  const sources: string[] | undefined = metadata?.instructionSources
  return message.type === 'compaction' ? told as Stored : sources === undefined ? message : { ...told as Stored, description: `Instructions updated: ${sources.join(', ')}` }
}

/** Exact tokens, by a provider's own way of counting, which is not the estimate's. */
export const counted = (value: unknown): number => Math.ceil((typeof value === 'string' ? value : JSON.stringify(value) ?? '').length / 3.4) + 3

/**
 * A session as opencode has it: stored messages, and a record of each request
 * that the plugin saw. The provider counts what it is sent; `forgets` says
 * which thoughts it leaves out of that. As `isNaming` has it, a request names
 * opencode's own notes, and what a compaction left: so it is from 2.7.0 on.
 */
export class Session {
  messages: Stored[] = []
  records: Kept[] = []
  shared = new Map<string, unknown>()
  system = SYSTEM
  /** What the last request was counted as, message by message. */
  sizes: { name: string; tokens: number }[] = []
  time = Date.parse('2026-12-31T12:00:00Z')
  model: { providerID: string; id: string }
  private readonly forgets: 'nothing' | 'earlier' | 'all'
  private readonly isNaming: boolean
  /** The model in use cannot see: a picture stays behind, with a short note in its place. */
  isBlind = false
  private before: Before | undefined
  private count = 0

  constructor({ model = 'made-up/model-1', forgets = 'nothing', isNaming = false }: { model?: string; forgets?: Session['forgets']; isNaming?: boolean } = {}) {
    const [providerID = '', ...id] = model.split('/')
    this.model = { providerID, id: id.join('/') }
    this.forgets = forgets
    this.isNaming = isNaming
  }

  store(type: string, more: Json): Stored {
    this.time += 1000
    const message = { id: `msg_${String(++this.count).padStart(4, '0')}`, type, time: { created: this.time }, ...more }
    this.messages.push(message)
    return message
  }
  prompt = (text: string, more: Json = {}): Stored => this.store('user', { text, ...more })
  idle = (): Stored => this.store('idle', { outcome: 'succeeded' })

  /** The newest messages from before a compaction, as opencode sends them again with its summary. */
  private again({ id, metadata }: Stored): string {
    const from = this.messages.findIndex(message => message.id === metadata?.keepID)
    const cut = (words: string) => (words.length > 1_250 ? `${words.slice(0, 1_250)}\n[truncated]` : words)
    const lines = from < 0 ? [] : this.messages.slice(from, this.messages.findIndex(message => message.id === id)).flatMap((message): string[] => {
      if (message.type === 'user') return [[`[User]: ${message.text}`, ...(message.files ?? []).map((file: Json) => `[Attached ${file.mime}: ${file.name}]`)].join('\n')]
      if (message.type === 'shell') return [`[Shell]: ${message.command}\n${cut(message.output.output)}`]
      return message.type !== 'assistant' ? [] : [(message.content as Json[]).flatMap(item => (item.type === 'text' ? [`[Assistant]: ${item.text}`] : item.type !== 'tool' ? []
        : [`[Assistant tool call]: ${item.name}(${JSON.stringify(item.state.input)})`, `[Tool result]: ${cut(item.state.content?.[0].text ?? item.state.error.message)}`])).join('\n')]
    })
    return lines.length === 0 ? '' : `\n\n<recent-context>\n${lines.join('\n\n')}\n</recent-context>`
  }

  /** What opencode makes of its stored messages, from the last compaction on. */
  private planned(): Json[] {
    const from = this.messages.findLastIndex(message => message.type === 'compaction' && message.status === 'completed')
    return this.messages.slice(Math.max(0, from)).flatMap((message): Json[] => {
      const text = (words: string) => [{ type: 'text', text: words }]
      const name = this.isNaming && { id: message.id }
      const window: Json[] = message.native?.messages ?? []
      switch (message.type) {
        case 'user': return [{ id: message.id, role: 'user', content: [...(message.skills ?? []).flatMap((skill: Json) => text(skill.text)), ...text(message.text), ...(message.files ?? []).flatMap((file: Json) => (file.mime.startsWith('image/')
          ? [...text(`Attached file: ${file.name}`), { type: 'media', filename: file.name, media: { source: { type: 'base64', data: file.data } } }]
          : text(`\n\nAttached file: ${file.name}\n\n${atob(file.data)}`)))] }]
        case 'synthetic': return [{ id: message.id, role: 'user', content: text(message.text) }]
        case 'system': return [{ ...name, role: 'system', content: text(message.text) }]
        case 'compaction': return message.native
          ? [...window.slice(0, -1), { ...window.at(-1), ...name }]
          : [{ id: message.id, role: 'user', content: text(`<conversation-checkpoint>\n<summary>\n${message.summary}\n</summary>${this.again(message)}\n</conversation-checkpoint>`) }]
        case 'assistant': {
          if (message.error) return []
          const content = message.content as Json[]
          return [
            { id: message.id, role: 'assistant', content: content.map(item => (item.type === 'tool' ? { type: 'tool-call', id: item.id, name: item.name, input: item.state.input } : { type: item.type, text: item.text })) },
            ...content.filter(item => item.type === 'tool').map(item => ({ role: 'tool', content: [{ type: 'tool-result', id: item.id, name: item.name, result: item.state.status === 'error' ? { type: 'error', value: { error: item.state.error, content: [] } } : { type: 'text', value: item.state.content[0].text } }] })),
          ]
        }
      }
      return []
    })
  }

  /** Sends all of it, and puts it on record unless the plugin `isAway`. */
  async request({ isAway = false, isUnseen = false } = {}): Promise<void> {
    this.time += 1000
    const messages = this.planned()
    const plan: Planned = { model: this.model, system: this.system, messages, tools: TOOLS }
    const body = {
      messages: [{ role: 'system', content: this.system.map(part => part.text).join('\n') }, ...messages.map(({ role, content }) => {
        const words = (type: string) => content.filter((part: Json) => part.type === type).map((part: Json) => part.text).join('')
        if (role === 'tool') return { role, tool_call_id: content[0].id, content: content[0].result.type === 'text' ? content[0].result.value : JSON.stringify(content[0].result.value) }
        if (role === 'system') return { role: 'user', content: `<system-update>\n${words('text')}\n</system-update>` }
        const calls = content.filter((part: Json) => part.type === 'tool-call').map((part: Json) => ({ id: part.id, type: 'function', function: { name: part.name, arguments: JSON.stringify(part.input) } }))
        const sealed = content.find((part: Json) => part.type === 'compaction')?.encrypted
        const picture = this.isBlind ? undefined : content.find((part: Json) => part.type === 'media')?.media.source.data
        return { role, content: words('text'), ...(picture && { image_url: `data:image/png;base64,${picture}` }), ...(calls.length > 0 && { tool_calls: calls }), ...(words('reasoning') !== '' && { reasoning_content: words('reasoning') }), ...(sealed && { encrypted_content: sealed }) }
      })],
      tools: Object.entries(TOOLS).map(([name, { description, input }]) => ({ type: 'function', function: { name, description, parameters: input } })),
    }
    const turn = messages.findLastIndex(message => message.role === 'user')
    this.sizes = [
      { name: 'tools', tokens: counted(body.tools) }, ...this.system.map(part => ({ name: 'system', tokens: counted(part.text) })),
      ...messages.flatMap(({ role, content }, index) => content.flatMap((part: Json) => {
        const isForgotten = part.type === 'reasoning' && (this.forgets === 'all' || (this.forgets === 'earlier' && index < turn))
        return isForgotten ? [] : [{ name: part.type === 'text' ? role : part.type, tokens: part.type === 'media' ? (this.isBlind ? 20 : 1_200) : counted(part.text ?? part.input ?? part.encrypted ?? part.result.value) }]
      })),
    ]
    if (isAway) return
    const { shared, ...record } = await keep(plan, this.time, isUnseen ? undefined : body, ['bird books'], this.before)
    this.before = record
    this.records.push(record.kept)
    for (const [hash, value] of shared) this.shared.set(hash, value)
  }

  /** The reply to the last request, as opencode stores it once it is complete. */
  reply({ thinking, text, calls = [], error, isUncounted, isLumped }: Reply): Stored {
    const input = this.sizes.reduce((total, one) => total + one.tokens, 0)
    const reasoning = thinking === undefined ? 0 : counted(thinking)
    const output = (text === undefined ? 0 : counted(text)) + calls.reduce((total, call) => total + counted(call.input), 0)
    const read = Math.min(input, 512)
    return this.store('assistant', {
      agent: 'build', model: this.model, finish: error ? 'error' : calls.length > 0 ? 'tool-calls' : 'stop', cost: 0,
      time: { created: this.time + 1000, completed: this.time + 2000 },
      ...(error !== undefined && { error: { type: 'api', message: error } }),
      ...(!isUncounted && error === undefined && { tokens: { input: input - read, ...(isLumped ? { output: output + reasoning, reasoning: 0 } : { output, reasoning }), cache: { read, write: 0 } } }),
      content: error ? [] : [
        ...(thinking === undefined ? [] : [{ type: 'reasoning', text: thinking }]), ...(text === undefined ? [] : [{ type: 'text', text }]),
        ...calls.map(({ name, input, output = '', error }, index) => ({
          type: 'tool', id: `call_${this.count}_${index}`, name, time: { created: this.time, completed: this.time + 1500 },
          state: error === undefined ? { status: 'completed', input, content: [{ type: 'text', text: output }] } : { status: 'error', input, error: { type: 'tool', message: error } },
        })),
      ],
    })
  }

  async step(reply: Reply, how: Parameters<Session['request']>[0] = {}): Promise<Stored> {
    await this.request(how)
    return this.reply(reply)
  }

  /** What opencode shows as in use: the last counted request, and the reply to it. */
  get used(): number {
    const { input, output, reasoning, cache } = this.messages.findLast(message => message.tokens)!.tokens
    return input + cache.read + output + reasoning
  }
}
