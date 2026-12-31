import { canonical, sha256 } from '../src/json.ts'

type Block = Record<string, unknown>
export type Message = { role: string; content: Block[] }
export type Usage = { plain?: number; read?: number; write?: number; output: number }

export const text = (words: string): Block => ({ type: 'text', text: words })
export const reminder = (words: string): Block => text(`<system-reminder>\n${words}\n</system-reminder>`)

/** Writes a session the way Claude Code does: rows of what was said, and each request as the hashes of its messages. */
export class Transcript {
  rows: Record<string, unknown>[] = []
  private hashes: string[] = []
  private time = Date.parse('2026-12-31T12:00:00Z')
  private turn = 0
  private prompts = 0

  private stamp(): string {
    this.time += 1000
    return new Date(this.time).toISOString()
  }

  /** Your words, which open a turn; by way of a mod where `mod` names one. */
  prompt(words: string, mod?: string): Block {
    if (mod === undefined) this.prompts++
    this.rows.push({
      type: 'user', timestamp: this.stamp(), origin: mod === undefined ? { kind: 'human' } : { kind: 'plugin', name: mod, asUser: true },
      turnPosition: { promptIndex: this.prompts, turnIndex: ++this.turn }, message: { role: 'user', content: words },
    })
    return text(words)
  }

  /** What Claude Code adds by itself, in a row like those of your words. */
  aside(words: string): Block {
    this.rows.push({ type: 'user', timestamp: this.stamp(), rowSource: 'harness', message: { role: 'user', content: [text(words)] } })
    return text(words)
  }

  note(type: string, words: string, data: Block = {}): Block {
    this.rows.push({ type: 'attachment', timestamp: this.stamp(), attachment: { type, ...data }, rendered: [{ content: `<system-reminder>\n${words}\n</system-reminder>` }] })
    return reminder(words)
  }

  result(id: string, words: string, more: Block = {}): Block {
    const block = { tool_use_id: id, type: 'tool_result', content: words, ...more }
    this.rows.push({ type: 'user', timestamp: this.stamp(), message: { role: 'user', content: [block] } })
    return block
  }

  /** `isTold`: whether the message can be rebuilt from the rows; one that cannot is recorded whole, as Claude Code does. */
  async request(id: string, messages: { message: Message; isTold?: boolean; isLost?: boolean }[], more: Block = {}): Promise<void> {
    const hashes: string[] = []
    for (const { message, isTold, isLost } of messages) {
      const hash = await sha256(canonical(message))
      if (!isTold && !isLost && !this.hashes.includes(hash)) this.rows.push({ type: 'api-request-blob', hash, message })
      hashes.push(hash)
    }
    let keep = 0
    while (keep < this.hashes.length && this.hashes[keep] === hashes[keep]) keep++
    this.hashes = hashes
    this.rows.push({
      type: 'api-request', id, timestamp: this.stamp(), querySource: 'repl_main_thread', shapeHash: 'shape', keep, tail: hashes.slice(keep),
      params: { model: 'claude-opus-5-6' }, cacheControl: [{ path: ['system', 0], value: { type: 'ephemeral', ttl: '1h' } }], ...more,
    })
  }

  shape(tools: { name: string; description: string }[], system: string, hash = 'shape'): void {
    this.rows.push({
      type: 'api-request-shape', shapeHash: hash,
      shape: { tools: tools.map(tool => ({ ...tool, input_schema: { type: 'object', properties: {} } })), system: [text(system)] },
    })
  }

  reply(request: string, content: Block[], { plain = 0, read = 0, write = 0, output }: Usage): Message {
    this.rows.push({
      type: 'assistant', timestamp: this.stamp(), requestRef: request,
      message: {
        id: `msg-${request}`, role: 'assistant', content,
        usage: { input_tokens: plain, cache_read_input_tokens: read, cache_creation_input_tokens: write, cache_creation: { ephemeral_1h_input_tokens: write }, output_tokens: output },
      },
    })
    return { role: 'assistant', content }
  }

  compact(before: number, after: number, summary: string): Block {
    this.rows.push({ type: 'system', subtype: 'compact_boundary', timestamp: this.stamp(), compactMetadata: { trigger: 'auto', preTokens: before, postTokens: after, preservedMessages: { uuids: ['a', 'b'] } } })
    this.rows.push({ type: 'user', isCompactSummary: true, timestamp: this.stamp(), message: { role: 'user', content: summary } })
    this.hashes = []
    return text(summary)
  }

  toString(): string {
    return this.rows.map(row => `${JSON.stringify(row)}\n`).join('')
  }
}

export const TOOLS = [
  { name: 'Bash', description: 'Runs a command. '.repeat(60) },
  { name: 'Read', description: 'Reads a file. '.repeat(30) },
  { name: 'mcp__weather__forecast', description: 'The forecast for a place. '.repeat(20) },
]
export const SYSTEM = `You are Claude Code.\n\n# Harness\n${'Rules of the harness. '.repeat(60)}\n\n# Environment\n${'Facts of the machine. '.repeat(20)}`

/** Two turns: a prompt answered with a tool call, its result answered, then a second prompt. */
export async function session(): Promise<Transcript> {
  const log = new Transcript()
  log.shape(TOOLS, SYSTEM)
  const memory = log.note('instructions', `Codebase and user instructions are shown below.\n\nContents of /home/me/.claude/CLAUDE.md (user's private global instructions for all projects):\n\n${'Keep it short. '.repeat(80)}\n\nContents of /home/me/work/CLAUDE.md (project instructions, checked into the codebase):\n\n${'Use tabs. '.repeat(40)}`, {
    files: [{ path: '/home/me/.claude/CLAUDE.md', type: 'User' }, { path: '/home/me/work/CLAUDE.md', type: 'Project' }],
  })
  const date = log.note('date', "Today's date is 2026-12-31.")
  const first = { message: { role: 'user', content: [memory, log.prompt('list the files'), date] } }
  await log.request('r1', [first])
  const call = log.reply('r1', [text('Listing them.'), { type: 'tool_use', id: 'use-1', name: 'Bash', input: { command: 'ls', description: 'List files' } }], { write: 3_000, plain: 10, output: 60 })
  const answer = { role: 'user', content: [log.result('use-1', 'a.txt\n'.repeat(400))] }
  await log.request('r2', [first, { message: call, isTold: true }, { message: answer, isTold: true }])
  const done = log.reply('r2', [text('There are 400 files.')], { read: 3_000, write: 1_270, output: 12 })
  await log.request('r3', [first, { message: call }, { message: answer }, { message: done, isTold: true }, { message: { role: 'user', content: [log.prompt('thanks')] }, isTold: true }])
  log.reply('r3', [text('You are welcome.')], { read: 4_270, write: 20, output: 8 })
  return log
}
