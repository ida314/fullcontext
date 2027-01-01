import type { Kind } from '../src/kinds.ts'
import { part } from '../src/parts.ts'
import type { Block, Part } from '../src/parts.ts'
import { imageSize, partTokens } from '../src/tokens.ts'

/**
 * The shared estimate was fitted to Claude's tokens. OpenAI counts fewer: this
 * share of them, and a few more around each call, output and message. Measured
 * on about a hundred recorded steps, where the median error was then 5%.
 */
const SHARE = 0.62
const AROUND = { call: 11, message: 5 }
const encoder = new TextEncoder()
const decoder = new TextDecoder()
const tokensIn = (text: string): number => SHARE * partTokens(text)

/** What the pieces of a message are about, by the first word of the label Codex gives each. The rest are notes on its surroundings. */
const KINDS: Record<string, Kind> = {
  user: 'user', model: 'system', model_switch: 'system', agents_md: 'memory', memories: 'memory', skills: 'skills', host_skills: 'skills',
  tools: 'tools', apps: 'mcp', multi_agent: 'agents', subagent_notification: 'output', compaction: 'summary',
}

/** Before it had labels, Codex's own texts can be told by how they open. */
const OPENINGS: [RegExp, Kind][] = [
  [/^(# AGENTS\.md instructions|<user_instructions>)/, 'memory'],
  [/^<(skills_instructions|skill)>/, 'skills'],
  [/^<apps_instructions>/, 'mcp'],
  [/^(<multi_agent_(mode|role)>|You are `\/root)/, 'agents'],
  [/^<model_switch>/, 'system'],
  [/^<subagent_notification>/, 'output'],
  [/^<(environment_context|user_shell_command|turn_aborted|hook_prompt|permissions instructions|collaboration_mode|plugins_instructions)>/, 'context'],
]

function kindOf(text: string, label: string | undefined, role: string): Kind {
  const word = label?.split('.')[0] ?? 'unknown'
  if (word !== 'unknown') return label!.startsWith('multi_agent.inter_agent') ? 'output' : KINDS[word] ?? 'context'
  return OPENINGS.find(([opens]) => opens.test(text))?.[1] ?? (role === 'user' ? 'user' : 'context')
}

const textsOf = (content: unknown): Block[] =>
  typeof content === 'string' ? [{ text: content }] : Array.isArray(content) ? content : []

/** A picture as Codex counts it: made smaller before it is sent, unless it was asked for as it is. */
function pictureTokens({ image_url, detail }: Block): number {
  const size = detail === 'original' ? imageSize(String(image_url).split(',')[1] ?? '') : undefined
  return size === undefined ? 1844 : Math.min(10_000, Math.ceil(size.width / 32) * Math.ceil(size.height / 32))
}

/** Something only OpenAI can read, by Codex's own estimate of what is in it. */
const hiddenTokens = (text: unknown): number => (String(text ?? '').length * 9) / 64

const pieceTokens = (piece: Block): number =>
  piece.image_url !== undefined ? pictureTokens(piece) : piece.encrypted_content !== undefined ? hiddenTokens(piece.encrypted_content) : tokensIn(String(piece.text ?? ''))

/** Codex records a tool's output whole. Of what exceeds this many tokens, at four bytes each, it sends only the beginning and the end. */
const LIMIT = 12_000
function outputTokens(output: unknown, limit = LIMIT): number {
  let left = limit * 4
  let tokens = AROUND.call
  for (const piece of textsOf(output)) {
    if (piece.text === undefined) {
      tokens += pieceTokens(piece)
      continue
    }
    const text = String(piece.text)
    const bytes = encoder.encode(text)
    const half = Math.floor(left / 2)
    tokens += tokensIn(bytes.length <= left ? text : half > 0 ? decoder.decode(bytes.subarray(0, half)) + decoder.decode(bytes.subarray(-half)) : '')
    left = Math.max(0, left - bytes.length)
  }
  return tokens
}

/** The system prompt, where it is sent ahead of what is on record. */
export const promptPart = (text: string): Part => part('system', 'System prompt', AROUND.message + tokensIn(text))

/** What the model wrote, and not Codex. */
export const isWritten = ({ type, role }: Block): boolean =>
  type === 'reasoning' || /_call$/.test(type) || (type === 'message' && role === 'assistant')

/** Recorded, but never sent. So are copies of messages that a tool has delivered: they only remember what was said. */
const UNSENT = /^(ghost_snapshot|configuration_update|compaction_trigger)$/

/** The parts of one item of the conversation, as Codex sends it; `notes` is what it recorded about the item. */
export function partsOf(item: Block, notes: Block = {}): Part[] {
  const { type, role, content } = item
  const one = (kind: Kind, tokens: number): Part[] => [part(kind, kind, tokens)]
  if (UNSENT.test(type) || role === 'system' || (role === 'assistant' && notes.delivered_assistant_message !== undefined)) return []
  if (type === 'additional_tools') return (item.tools as Block[]).flatMap(tool => one(/^mcp__/.test(tool.name ?? '') ? 'mcp' : 'tools', tokensIn(JSON.stringify(tool))))
  if (type === 'reasoning') return one('thinking', 0.12 * (String(item.encrypted_content ?? '').length - 980))
  if (type === 'message' && role === 'assistant') return one('reply', AROUND.message + textsOf(content).reduce((total, piece) => total + pieceTokens(piece), 0))
  if (type === 'message') {
    const labels: unknown[] = item.internal_chat_message_metadata_passthrough?.content_item_kinds ?? []
    return textsOf(content).flatMap((piece, index) => {
      const label = typeof labels[index] === 'string' ? labels[index] : undefined
      return one(kindOf(String(piece.text ?? ''), label, role), pieceTokens(piece) + (index === 0 ? AROUND.message : 0))
    })
  }
  if (type === 'agent_message') return one('output', AROUND.message + textsOf(content).reduce((total, piece) => total + pieceTokens(piece), 0))
  if (type === 'compaction' || type === 'context_compaction') return one('summary', String(item.encrypted_content ?? '').length / 12)
  if (/_call$/.test(type)) {
    const input = item.arguments ?? item.input ?? item.action ?? ''
    return one('call', AROUND.call + tokensIn(`${item.name ?? type} ${typeof input === 'string' ? input : JSON.stringify(input)}`))
  }
  if (/_output$/.test(type)) return one('output', outputTokens(item.output ?? JSON.stringify(item.tools ?? ''), notes.fallback_token_limit_override))
  return one('unknown', tokensIn(JSON.stringify(item)))
}
