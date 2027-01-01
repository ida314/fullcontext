/** What a stretch of the context window holds. `free` and `reserve` hold nothing. */
export type Kind =
  | 'tools' | 'mcp' | 'system' | 'memory' | 'skills' | 'agents' | 'context' | 'summary'
  | 'user' | 'reply' | 'thinking' | 'call' | 'output' | 'unknown' | 'free' | 'reserve'

export const NAMES: Record<Kind, string> = {
  tools: 'Tool definitions',
  mcp: 'MCP servers',
  system: 'System prompt',
  memory: 'Instruction files and memory',
  skills: 'Skills',
  agents: 'Subagent types',
  context: 'Environment and reminders',
  summary: 'Compaction summary',
  user: 'Your messages',
  reply: 'The model’s replies',
  thinking: 'Thinking',
  call: 'Tool calls',
  output: 'Tool outputs',
  unknown: 'Unidentified',
  free: 'Free space',
  reserve: 'Auto-compact reserve',
}

/** One of a kind. */
export const ONE: Partial<Record<Kind, string>> = { user: 'Your message', reply: 'The model’s reply' }

/** Kinds that always get a cell of their own, however small. */
export const isSetup = (kind: Kind): boolean =>
  kind === 'tools' || kind === 'mcp' || kind === 'system' || kind === 'memory'
  || kind === 'skills' || kind === 'agents' || kind === 'summary'
