import { oneLine } from './json.ts'
import type { Kind } from './kinds.ts'
import { imageTokens, partTokens, readTokens, wroteTokens } from './tokens.ts'

/** Tokens by how they were billed: uncached, 5-minute write, 1-hour write, cache read, output. */
export type Billed = [plain: number, write5m: number, write1h: number, read: number, output: number]
/** Billed tokens under each set of rates they were billed at (`billingKey`). */
export type Spend = Record<string, Billed>

/**
 * Where a text is recorded: in a row of the transcript, by its bytes, or in a message, by its id; a block in it; and a
 * stretch of that block's text, if not all of it. What tools gave back can be a list of its own.
 */
export type Source = { at: number | string; size: number; list: 'tools' | 'system' | 'content' | 'results'; index: number; from?: number; to?: number }

export type Item = {
  name: string
  est: number
  note?: string
  /** What is said ahead of the first named item. */
  isOpening?: true
  /** Whole once `locate` has added the row. */
  source?: Partial<Source>
}

/** One stretch of the context window, in the order it was sent. */
export type Part = {
  kind: Kind
  label: string
  /** The local estimate. */
  est: number
  /** Tokens once fitted to the API's own total; 0 before. */
  size: number
  /** The size is the API's figure, not a share of one. */
  isExact: boolean
  /** Sent, but nothing tells where among the rest it lies. Such parts come first in a list. */
  isApart?: true
  spend: Spend
  items?: Item[]
  tool?: string
  preview?: string
  path?: string
  status?: 'ok' | 'error'
  /** How a tool's output was shortened before it was sent. */
  cut?: string
  turn?: number
  at?: number
  /** Whole once `locate` has added the row; absent for parts told item by item. */
  source?: Partial<Source>
}

export type Block = Record<string, any>

/** What a transcript row says about the text it holds. */
export type RowFacts = {
  at?: number
  turn?: number
  /** The person wrote it, in the prompt or through a mod's own field. */
  isMine?: boolean
  isMeta?: boolean
  isSummary?: boolean
  isReport?: boolean
  skill?: string
}

export type ToolUse = { name: string; preview?: string; path?: string }

/** Text the transcript recorded on its own, by which a block made of several is taken apart. */
export type Note = {
  /** The kind of attachment, or `row` for what a message row held. */
  type: string
  text: string
  data: Block
  facts: RowFacts
}

export const blocksOf = (content: unknown): Block[] =>
  typeof content === 'string' ? (content === '' ? [] : [{ type: 'text', text: content }]) : Array.isArray(content) ? content : []

export function part(kind: Kind, label: string, est: number, more: Partial<Part> = {}): Part {
  return { kind, label, est: Math.max(1, est), size: 0, isExact: false, spend: {}, ...more }
}

/** Tells parts made from one block where that block is recorded. */
export function locate(parts: readonly Part[], block: Source): void {
  for (const one of parts) {
    one.source = { ...block, ...one.source }
    for (const item of one.items ?? []) if (item.source) item.source = { ...block, ...item.source }
  }
}

const OPEN = '<system-reminder>'
const CLOSE = '</system-reminder>'
export function unwrap(text: string): string {
  const inner = text.trim()
  return inner.startsWith(OPEN) && inner.endsWith(CLOSE) ? inner.slice(OPEN.length, -CLOSE.length).trim() : inner
}

const NOTE_NAMES: Record<string, string> = {
  environment: 'Environment', model: 'Model note', date: 'Date', auto_mode: 'Auto mode rules',
  plan_mode: 'Plan mode rules', session_context: 'Your account details', remote_session_change: 'Commit attribution',
  edited_text_file: 'File changed on disk', opened_file_in_ide: 'File open in your editor',
  compact_file_reference: 'File kept by compaction', task_status: 'Background task status',
  silent_turn_reminder: 'Reminder', critical_system_reminder: 'Reminder', hook_additional_context: 'Text from a hook',
  plugin_note: 'Note from a mod', todo_reminder: 'Task list reminder', queued_command: 'Queued message',
}
const noteName = (type: string): string =>
  NOTE_NAMES[type] ?? oneLine(type.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase()), 40)

/** Cuts `text`, which starts at `base` in its block, at each heading found in order: one item per name, and one for what comes first. */
export function itemsAt(text: string, base: number, heads: { name: string; head: string; note?: string }[]): Item[] {
  const marks: { name: string; start: number; note?: string }[] = []
  let from = 0
  for (const { name, head, note } of heads) {
    const start = text.indexOf(head, from)
    if (start < 0) continue
    marks.push({ name, start, note })
    from = start + head.length
  }
  const items = marks.map((mark, i): Item => {
    const end = marks[i + 1]?.start ?? text.length
    return {
      name: mark.name, est: partTokens(text.slice(mark.start, end)), source: { from: base + mark.start, to: base + end },
      ...(mark.note === undefined ? {} : { note: mark.note }),
    }
  })
  const opening = marks[0] && text.slice(0, marks[0].start)
  if (opening?.trim()) items.unshift({ name: 'Opening words', isOpening: true, est: partTokens(opening), source: { from: base, to: base + opening.length } })
  return items
}

/** A part with one named item goes by its name. */
export const nameOr = (items: readonly Item[], label: string): string => {
  const named = items.filter(item => !item.isOpening)
  return named.length === 1 ? named[0]!.name : label
}

const SCOPES: Record<string, string> = {
  User: 'user, all projects', Project: 'project', Local: 'local', Managed: 'managed', AutoMem: 'auto-memory',
}

function notePart(note: Note, base: number, { at, turn }: RowFacts): Part {
  const { type, data, text } = note
  const since = { at: at ?? note.facts.at, turn: note.facts.turn ?? turn }
  const est = partTokens(text)
  const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter(one => typeof one === 'string') : [])
  switch (type) {
    case 'instructions': {
      const files = (Array.isArray(data.files) ? data.files : []) as { path?: string; type?: string }[]
      const items = itemsAt(text, base, files.flatMap(file =>
        file.path === undefined ? [] : [{ name: file.path, head: `Contents of ${file.path}`, note: SCOPES[file.type ?? ''] ?? file.type }]))
      return part('memory', nameOr(items, 'Instruction files'), est, { ...since, items })
    }
    case 'skill_listing':
      return part('skills', 'Skill listing', est, { items: itemsAt(text, base, list(data.names).map(name => ({ name, head: `- ${name}` }))), ...since })
    case 'invoked_skills':
      return part('skills', 'Skills loaded earlier', est, since)
    case 'agent_listing_delta':
      return part('agents', 'Subagent types', est, { items: itemsAt(text, base, list(data.addedTypes).map(name => ({ name, head: `- ${name}:` }))), ...since })
    case 'mcp_instructions_delta':
      return part('mcp', 'Server instructions', est, {
        items: itemsAt(text, base, list(data.addedNames).map(name => ({ name, head: `## ${name}`, note: 'instructions' }))), ...since,
      })
    case 'deferred_tools_delta': {
      const names = list(data.addedNames)
      return part('tools', `Names of ${names.length} deferred tools`, est, since)
    }
    case 'row':
      return userTextPart(text, note.facts)
    case 'queued_command': {
      const { kind, asUser } = (data.origin ?? {}) as { kind?: string; asUser?: boolean }
      if (kind === 'peer') return userTextPart(text, { ...since, isReport: true })
      const isMine = kind === undefined ? !/SYSTEM NOTIFICATION|<task-notification>/.test(text.slice(0, 400)) : kind === 'human' || asUser === true
      if (isMine) return part('user', 'Message sent mid-turn', est, { ...since, preview: oneLine(typeof data.prompt === 'string' ? data.prompt : text) })
    }
  }
  return part('context', noteName(type), est, { ...since, preview: oneLine(text) })
}

/** Blocks known by their opening words, for when a request is recorded before the rows of what it carries. */
const OPENINGS: { opens: RegExp; kind: Kind; label: string; head?: RegExp }[] = [
  { opens: /^(This conversation was compacted|Part of the conversation is left out)/, kind: 'summary', label: 'Compaction note' },
  { opens: /^# (MCP Server|Artifact tool) [Ii]nstructions/, kind: 'mcp', label: 'Server instructions', head: /^## (.+)$/gm },
  { opens: /^(Auto-memory is|Codebase and user instructions are) shown below/, kind: 'memory', label: 'Instruction files', head: /^Contents of (\/.+?) \((.+)\):$/gm },
  { opens: /^The following skills are available/, kind: 'skills', label: 'Skill listing', head: /^- ((?:[\w.-]+:)*[\w.-]+): /gm },
  { opens: /^Available agent types/, kind: 'agents', label: 'Subagent types', head: /^- ([\w.:-]+): /gm },
]

/** A memory file's scope, from the words Claude Code puts after its path. */
const scopeOf = (about: string): string =>
  about.includes('auto-memory') ? SCOPES.AutoMem! : about.includes('global') ? SCOPES.User! : about.includes('not checked in') ? SCOPES.Local! : SCOPES.Project!

/** What a person typed can be a word or two, so it counts only as whole lines, and a short one only at either end. */
const isLines = (text: string, start: number, end: number): boolean =>
  (start === 0 || text[start - 1] === '\n') && (end === text.length || text[end] === '\n')
  && (end - start >= 24 || start === 0 || text.slice(end).trim() === '')

/** Takes a block apart by the texts the transcript recorded; `rest` says what to make of a stretch none covers. */
function takeApart(text: string, notes: readonly Note[], facts: RowFacts, rest: (words: string, from: number) => Part): Part[] {
  const spans: { start: number; end: number; note: Note }[] = []
  for (const note of notes) {
    const start = text.indexOf(note.text)
    if (start >= 0 && (note.type !== 'row' || isLines(text, start, start + note.text.length))) spans.push({ start, end: start + note.text.length, note })
  }
  spans.sort((a, b) => a.start - b.start || b.end - a.end)
  const parts: Part[] = []
  const gap = (from: number, to: number) => {
    const words = text.slice(from, to)
    if (words.replace(OPEN, '').replace(CLOSE, '').trim() === '') return
    parts.push({ source: { from, to }, ...rest(words, from) })
  }
  let end = 0
  for (const { start, end: stop, note } of spans) {
    if (start < end) continue
    gap(end, start)
    parts.push({ ...notePart(note, start, facts), source: { from: start, to: stop } })
    end = stop
  }
  gap(end, text.length)
  return parts
}

/** The pieces of a text Claude Code put in the conversation itself. */
export const injectedParts = (text: string, notes: readonly Note[], { at, turn }: RowFacts): Part[] =>
  takeApart(text, notes, { at, turn }, (words, from) => {
    const inner = words.replace(OPEN, '').replace(CLOSE, '').trim()
    const known = OPENINGS.find(({ opens }) => opens.test(inner))
    if (known === undefined) return part('context', 'Note from the agent', partTokens(inner), { preview: oneLine(inner), at, turn })
    const items = known.head && itemsAt(inner, from + words.indexOf(inner), [...inner.matchAll(known.head)].map(([head, name, about]) => ({ name: name!, head, note: about && scopeOf(about) })))
    return part(known.kind, known.kind === 'memory' ? nameOr(items ?? [], known.label) : known.label, partTokens(inner), { items, at, turn })
  })

/** The pieces of a message no row holds as it was sent: Claude Code joined several, or wrote it itself. */
export const blendedParts = (text: string, notes: readonly Note[], facts: RowFacts): Part[] =>
  takeApart(text, notes, { turn: facts.turn }, words => userTextPart(words.trim(), { ...facts, isMine: false }))

/** The headings a compaction summary is organized under. */
export const headingsOf = (text: string): string[] =>
  [...text.matchAll(/^(?:#{1,4}\s+)?(?:\d+\.\s+)?([A-Z][^\n:]{3,60}):?\s*$/gm)].map(found => oneLine(found[1]!, 48)).slice(0, 12)

export function userTextPart(text: string, facts: RowFacts): Part {
  const est = readTokens(text)
  const more = { at: facts.at, turn: facts.turn }
  if (facts.isSummary || text.startsWith('This session is being continued from a previous conversation'))
    return part('summary', 'Compaction summary', est, { ...more, items: headingsOf(text).map(name => ({ name, est: 1 })) })
  const base = /^Base directory for this skill: (\S+)/.exec(text)
  if (facts.skill !== undefined || base !== null) {
    const name = facts.skill ?? base![1]!.split('/').pop() ?? 'skill'
    return part('skills', `Loaded: ${name}`, est, { ...more, path: base?.[1] })
  }
  if (facts.isReport || text.startsWith('Another Claude session sent a message'))
    return part('output', 'Agent', est, { ...more, tool: 'Agent', status: 'ok', preview: `Subagent report: ${oneLine(text.replace(/^[^\n]*\n(<agent-message[^>]*>)?\s*/, ''), 120)}` })
  const command = /<command-name>([^<]*)<\/command-name>/.exec(text)
  if (command !== null) {
    const args = /<command-args>([^<]*)<\/command-args>/.exec(text)?.[1] ?? ''
    return part('user', 'Command', est, { ...more, preview: oneLine(`${command[1]} ${args}`) })
  }
  if (/^\/[\w:-]+$/.test(text)) return part('user', 'Command', est, { ...more, preview: text })
  if (/^<(local-command|bash-)/.test(text)) return part('context', 'Command output', est, { ...more, preview: oneLine(text.replace(/<[^>]*>/g, ' ')) })
  if (text.startsWith('[Request interrupted')) return part('context', 'Interruption note', est, more)
  if (text.startsWith('[Image:')) return part('context', 'Image note', est, more)
  if (facts.isMeta || facts.isMine !== true) return part('context', 'Note from the agent', est, { ...more, preview: oneLine(unwrap(text)) })
  return part('user', 'Message', est, { ...more, preview: oneLine(text.replace(/<\/?pasted_content\b[^>]*>/g, ' ')) })
}

function resultTokens(content: unknown): number {
  let est = 0
  for (const block of blocksOf(content)) {
    if (block.type === 'text') est += partTokens(String(block.text ?? ''))
    else if (block.type === 'image') est += imageTokens(block.source?.data)
    // The API puts the named tool's whole definition here.
    else if (block.type === 'tool_reference') est += 650
    else est += partTokens(JSON.stringify(block))
  }
  return est + 5
}

const size = (bytes: number): string => (bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} KB`)

/** Whether a tool's output reached the model whole, from the transcript's own record of the result. */
export function cutOf(content: unknown, extra: unknown): string | undefined {
  const facts = (extra !== null && typeof extra === 'object' ? extra : {}) as Block
  if (typeof facts.persistedOutputPath === 'string')
    return typeof facts.persistedOutputSize === 'number' ? `cut from ${size(facts.persistedOutputSize)}` : 'cut to a preview'
  const file = facts.file as Block | undefined
  if (file && typeof file.numLines === 'number' && typeof file.totalLines === 'number' && file.numLines < file.totalLines) {
    const first = typeof file.startLine === 'number' ? file.startLine : 1
    return `lines ${first}–${first + file.numLines - 1} of ${file.totalLines}`
  }
  const text = blocksOf(content).find(block => block.type === 'text')?.text
  if (typeof text !== 'string') return undefined
  if (text.startsWith('<persisted-output>')) return 'cut to a preview'
  return /\[\d+ (lines|characters) truncated\]/.test(text) ? 'shortened in the middle' : undefined
}

export function resultPart(block: Block, use: ToolUse | undefined, facts: RowFacts, cut: string | undefined): Part {
  const tool = use?.name ?? 'Unknown tool'
  return part('output', tool, resultTokens(block.content), {
    tool, preview: use?.preview, path: use?.path, status: block.is_error === true ? 'error' : 'ok', cut, turn: facts.turn, at: facts.at,
  })
}

export function describeUse(block: Block): ToolUse {
  const input = (block.input ?? {}) as Record<string, unknown>
  const text = (key: string) => (typeof input[key] === 'string' && input[key] !== '' ? (input[key] as string) : undefined)
  const path = text('file_path') ?? text('notebook_path')
  const preview = path ?? text('description') ?? text('command') ?? text('pattern') ?? text('query') ?? text('url') ?? text('skill')
    ?? Object.values(input).find((value): value is string => typeof value === 'string' && value !== '')
  return { name: String(block.name ?? 'tool'), path, ...(preview === undefined ? {} : { preview: oneLine(preview, 120) }) }
}

export function replyPart(block: Block, facts: RowFacts): Part {
  const more = { at: facts.at, turn: facts.turn }
  switch (block.type) {
    case 'text':
      return part('reply', 'Reply', wroteTokens(String(block.text ?? '')), { ...more, preview: oneLine(String(block.text ?? '')) })
    case 'thinking':
    case 'redacted_thinking': {
      const hidden = String(block.signature ?? block.data ?? '').length
      return part('thinking', 'Thinking', Math.max(wroteTokens(String(block.thinking ?? '')), hidden * 0.2), more)
    }
    case 'tool_use':
    case 'server_tool_use': {
      const use = describeUse(block)
      return part('call', use.name, wroteTokens(JSON.stringify(block.input ?? {})) + partTokens(use.name), { ...more, tool: use.name, preview: use.preview, path: use.path })
    }
  }
  return part('output', String(block.type), partTokens(JSON.stringify(block)), { ...more, tool: String(block.type), status: 'ok' })
}

/** The server an MCP tool belongs to, from its wire name. */
export const serverOf = (tool: string): string | undefined => /^mcp__(.+?)__/.exec(tool)?.[1]

/** Tokens of one tool's definition. The fit reproduces recorded prompt prefixes to about 0.2%. */
export function toolTokens(tool: Block): number {
  const { defer_loading, eager_input_streaming, cache_control, ...sent } = tool
  return partTokens(JSON.stringify(sent)) * 0.945 + 28
}

/** The server a tool belongs to and its own name there. Those of no server are built in, where that is known. */
export type Owner = { server?: string; name: string; note?: string }

const ownerOf = (name: string): Owner => {
  const server = serverOf(name)
  return server === undefined ? { name, note: 'built-in' } : { server, name: name.slice(server.length + 7) }
}

/** Tool definitions in the order sent, one part per run of tools of no server, or of one server's. */
export function toolParts(tools: readonly Block[], ownerBy: (name: string) => Owner = ownerOf, others = 'Built-in tools'): Part[] {
  const parts: Part[] = []
  let last: string | undefined
  for (const [index, tool] of tools.entries()) {
    // Sent, but outside the prompt until the model searches for it.
    if (tool.defer_loading === true) continue
    const { server, name, note = server } = ownerBy(String(tool.name ?? tool.type ?? 'tool'))
    const owner = server ?? ''
    const est = toolTokens(tool)
    const item: Item = { name, est, ...(note !== undefined && { note }), source: { index } }
    const run = parts.at(-1)
    if (run && last === owner) {
      run.items!.push(item)
      run.est += est
    } else parts.push(part(server === undefined ? 'tools' : 'mcp', server ?? others, est, { items: [item] }))
    last = owner
  }
  return parts
}

/** One part per block of the system prompt, itemized by its headings. */
export function systemParts(blocks: readonly Block[]): Part[] {
  return blocks.map((block, index) => {
    const text = String(block.text ?? '')
    const items: Item[] = []
    let name = index === 0 ? 'Identity' : 'Core instructions'
    let from = 0
    const push = (to: number) => {
      const body = text.slice(from, to)
      if (body.trim() !== '') items.push({ name, est: partTokens(body), source: { index, from, to } })
    }
    for (const heading of text.matchAll(/^# (.+)$/gm)) {
      push(heading.index)
      name = oneLine(heading[1]!, 48)
      from = heading.index
    }
    push(text.length)
    return part('system', 'System prompt', partTokens(text), { items, source: { index } })
  })
}
