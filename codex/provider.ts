import { footer } from './footer.ts'
import type { Element, State } from './footer.ts'
import { Thread } from './thread.ts'
import type { Disk } from './thread.ts'

const URI = 'ui://fullcontext/footer'
/** The one tool: Codex hides it from the model, and offers what it points to as a footer. */
const TOOL = {
  name: 'footer',
  title: 'Full Context',
  description: 'Shows what fills the context window, in the order the model sees it.',
  inputSchema: { type: 'object', properties: {} },
  _meta: { 'openai/ui': { entrypoints: [{ type: 'statusline', resourceUri: URI }] }, ui: { visibility: ['app'] } },
}
/** Codex takes a footer that needs 5 seconds for broken. */
const PATIENCE = 3000
/** Threads that are kept in mind: the main one, and those of subagents that were looked at. */
const KEPT = 6

type Shown = { thread: Thread; isLit: boolean }

/** Answers what Codex asks an MCP server that provides its footer, which it does again about once a second. */
export class Provider {
  private readonly home: string
  private readonly disk: Disk
  private readonly sleep: (ms: number) => Promise<void>
  private readonly shown = new Map<string, Shown>()

  /** `home` is Codex's own folder, where the sessions are. */
  constructor(home: string, disk: Disk, sleep: (ms: number) => Promise<void>) {
    this.home = home
    this.disk = disk
    this.sleep = sleep
  }

  /** The answer to a request, or nothing where its method is not known. */
  async answer(method: string, params: Record<string, any> = {}): Promise<object | undefined> {
    switch (method) {
      case 'initialize':
        return { protocolVersion: params.protocolVersion ?? '2025-06-18', capabilities: { tools: {}, resources: {} }, serverInfo: { name: 'fullcontext', title: TOOL.title, version: '1' } }
      case 'ping':
        return {}
      case 'tools/list':
        return { tools: [TOOL] }
      case 'tools/call':
        return { content: [{ type: 'text', text: 'Full Context is a footer: choose it in /statusline.' }] }
      case 'resources/list':
        return { resources: [{ name: TOOL.name, title: TOOL.title, uri: URI, mimeType: 'application/json' }] }
      case 'resources/templates/list':
        return { resourceTemplates: [] }
      case 'resources/read': {
        const tree = await this.draw(params._meta?.['com.openai/codex-statusline-state'] ?? {})
        return { contents: [{ uri: URI, mimeType: 'application/json', text: JSON.stringify(tree) }] }
      }
    }
    return undefined
  }

  private async draw(state: State): Promise<Element> {
    const { id, agent, usage } = state.thread ?? {}
    if (id === undefined) return footer(state, undefined)
    const one = this.look(id)
    const why = await Promise.race([
      one.thread.update().then(() => undefined, () => 'the session file could not be read'),
      this.sleep(PATIENCE).then(() => 'the session is still being read'),
    ])
    if (why !== undefined) return footer(state, undefined, { why })
    // A thread has a file from its first message on.
    if (!one.thread.isFound) return footer(state, undefined, usage?.context?.used_tokens ? { why: 'the session file was not found' } : {})
    const { session } = one.thread
    const isWriting = (agent?.state === 'working' || agent?.state === 'thinking') && !session.isCalling
    one.isLit = isWriting && !one.isLit
    return footer(state, session, one)
  }

  private look(id: string): Shown {
    const one = this.shown.get(id) ?? { thread: new Thread(this.home, id, this.disk), isLit: false }
    this.shown.delete(id)
    this.shown.set(id, one)
    for (const old of [...this.shown.keys()].slice(0, -KEPT)) this.shown.delete(old)
    return one
  }
}
