import { oneLine } from '../src/json.ts'
import { describeUse, locate, nameOr, part, replyPart, resultPart } from '../src/parts.ts'
import type { Block, Part, RowFacts } from '../src/parts.ts'
import { imageTokens, partTokens, readTokens, wroteTokens } from '../src/tokens.ts'
import { longest } from './record.ts'
import { filesIn, guideParts, labelOf } from './shape.ts'

/** A message as opencode stores it, and as its client hands it out. */
export type Stored = Block & { id: string; type: string; time: { created: number; streamed?: number; completed?: number } }

const textBlock = (words: unknown): Block => ({ type: 'text', text: String(words ?? '') })
const pictureBlock = (data: string, mime: string): Block => (mime.startsWith('image/') ? { type: 'image', source: { data } } : textBlock(`[Attached: ${mime}]`))

const isMedia = (mime: string): boolean => /^(image|audio|video)\/|^application\/pdf$/.test(mime)
const decode = (base64: string): string => new TextDecoder().decode(Uint8Array.from(atob(base64), sign => sign.charCodeAt(0)))

/**
 * What a stored message says, in blocks like those of Claude's API, which are
 * what Full Context reads. What a tool gave back lies at the place of its call,
 * in a list of its own.
 */
export function blocksIn(message: Stored): { content: Block[]; results: (Block | undefined)[] } {
  const only = (words: unknown) => ({ content: [textBlock(words)], results: [] })
  switch (message.type) {
    case 'user': {
      const files = (message.files ?? []).map((file: Block) => (isMedia(file.mime) ? pictureBlock(file.data, file.mime) : textBlock(decode(file.data))))
      return { content: [...(message.skills ?? []).map((skill: Block) => textBlock(skill.text)), textBlock(message.text), ...files], results: [] }
    }
    case 'shell':
      return only(`The following shell command was executed by the user:\n\nCommand:\n${message.command}\n\nOutput:\n${message.output?.output ?? ''}`)
    case 'location-switched':
      return only(`The working directory has been changed to ${message.location?.directory}.`)
    case 'compaction': {
      const recent = message.metadata?.recent
      return only(`${message.summary ?? ''}${typeof recent === 'string' && recent !== '' ? `\n\n<recent-context>\n${recent}\n</recent-context>` : ''}`)
    }
    case 'assistant': {
      const content: Block[] = message.content ?? []
      return { content: content.map(contentBlock), results: content.map(item => (item.type === 'tool' ? resultBlock(item) : undefined)) }
    }
  }
  return only(message.text)
}

function contentBlock(item: Block): Block {
  if (item.type === 'text') return textBlock(item.text)
  if (item.type === 'reasoning') return { type: 'thinking', thinking: item.text, signature: longest(item.native) }
  return { type: 'tool_use', id: item.id, name: item.name, input: typeof item.state?.input === 'object' ? item.state.input : { input: item.state?.input ?? '' } }
}

function resultBlock({ id, state }: Block): Block | undefined {
  if (state?.status !== 'completed' && state?.status !== 'error') return undefined
  const content = ((state.content ?? []) as Block[]).map(item => (item.type === 'text' ? textBlock(item.text) : pictureBlock(String(item.uri).split(',').at(-1)!, String(item.mime))))
  const isError = state.status === 'error'
  return { type: 'tool_result', tool_use_id: id, is_error: isError, content: isError ? [textBlock(state.error?.message ?? 'failed'), ...content] : content }
}

/** What a tool was called with, under the names Full Context looks for. */
function useOf({ name, input }: Block): ReturnType<typeof describeUse> {
  const path = /^(read|write|edit|multiedit)$/.test(name) ? input.path ?? input.filePath : undefined
  return describeUse({ name, input: { ...input, ...(path !== undefined && { file_path: path }) } })
}

/** Signs that a tool's output was shortened, in opencode's own words at its end. */
function cutIn({ content }: Block): string | undefined {
  const last = String(content.at(-1)?.text ?? '').slice(-600)
  if (/full output saved to/i.test(last)) return 'shortened, the rest is in a file'
  return /\[Output truncated|\[…? ?cut|\[truncated\]/i.test(last) ? 'shortened' : undefined
}

/** Whether nothing of a message can still change that matters here, told by a few of its figures. */
export function stampOf(message: Stored): string {
  const { type, time, status, content, tokens, finish, error, output, metadata } = message
  if (type !== 'assistant') return [type, status, output?.size, metadata?.keepID].join('|')
  const items = (content ?? []) as Block[]
  return [time.completed, finish, tokens?.output, error?.type, ...items.map(item => (item.type === 'tool' ? item.state?.status : item.text?.length))].join('|')
}

/** The headings that the summary of a compaction is organized under. */
export const headingsIn = (summary: unknown): string[] =>
  [...String(summary ?? '').matchAll(/^#{1,4} +(.+?):?\s*$/gm)].map(found => oneLine(found[1]!, 48)).slice(0, 12)

/** What has changed by a note of opencode's own. The terminal is told of it only in the description. */
const sourcesIn = ({ metadata, description }: Stored): string[] =>
  metadata?.instructionSources ?? /^Instructions updated: (.+)$/.exec(description ?? '')?.[1]?.split(', ') ?? []

/** Whether the model is still writing, as far as the session's newest message tells. */
export const isWriting = (message: Stored | undefined): boolean =>
  message !== undefined && message.type !== 'idle' && (message.type !== 'assistant' || (message.time.streamed === undefined && message.time.completed === undefined))

/** What a file goes by among the words of the person who attached it. */
export const attachedAs = (name: string): string => oneLine(`Attached: ${name}`)

/** The parts that the blocks of a message make, each at its block's place. What a provider's own tool gave back lies with the call to it, as it is sent. */
export function partsIn(message: Stored, turn: number, servers: readonly string[]): { content: Part[][]; results: Part[][] } {
  const facts: RowFacts = { at: message.time.created, turn }
  const { content, results } = blocksIn(message)
  // Its size tells a text that was still being written from the whole of it.
  const at = (list: 'content' | 'results') => (parts: Part[], index: number) => {
    locate(parts, { at: message.id, size: parts.reduce((total, one) => total + one.est, 0), list, index })
    return parts
  }
  if (message.type !== 'assistant') {
    return { content: content.map((block, index) => (block.text === '' ? [] : at('content')(wordParts(message, block, index, facts, servers), index))), results: [] }
  }
  const items = message.content as Block[]
  const outputs = results.map((block, index) => {
    if (block === undefined) return []
    const done = items[index]!.time?.completed ?? facts.at
    return at('results')([resultPart(block, useOf(content[index]!), { ...facts, at: done }, cutIn(block))], index)
  })
  const isHosted = (index: number) => items[index]!.executed === true
  return {
    content: content.map((block, index) => {
      if (block.type === 'text' && block.text === '') return []
      const one = replyPart(block, facts)
      if (block.type === 'thinking' && block.thinking) one.preview = oneLine(block.thinking)
      if (block.type === 'tool_use') ({ path: one.path, preview: one.preview } = useOf(block))
      return [...at('content')([one], index), ...(isHosted(index) ? outputs[index]! : [])]
    }),
    results: outputs.map((parts, index) => (isHosted(index) ? [] : parts)),
  }
}

/** Words that were said to the model: by the person, or by opencode in between. */
function wordParts(message: Stored, block: Block, index: number, facts: RowFacts, servers: readonly string[]): Part[] {
  const text = String(block.text ?? '')
  const est = readTokens(text)
  const more = { at: facts.at, turn: facts.turn }
  const note = (label: string) => [part('context', label, est, { ...more, preview: oneLine(text) })]
  switch (message.type) {
    case 'user': {
      const skills = (message.skills ?? []) as Block[]
      if (index < skills.length) return [part('skills', `Loaded: ${skills[index]!.name}`, est, more)]
      if (index === skills.length) return [part('user', 'Message', est, { ...more, preview: oneLine(text) })]
      const file = message.files[index - skills.length - 1] as Block
      const name = String(file.name ?? file.source?.uri ?? 'a file')
      return [part('user', 'Attached file', block.type === 'image' ? imageTokens(file.data) : est, { ...more, preview: attachedAs(name) })]
    }
    case 'skill':
      return [part('skills', `Loaded: ${message.name}`, est, more)]
    case 'shell':
      return [part('context', 'Command output', est, { ...more, preview: oneLine(String(message.command)) })]
    case 'compaction':
      return [part('summary', 'Compaction summary', est, { ...more, items: headingsIn(message.summary).map(name => ({ name, est: 1 })) })]
    case 'system': {
      const sources = sourcesIn(message)
      return sources.length === 1 ? guideParts(sources[0]!, text, servers, facts) : note([...new Set(sources.map(labelOf))].join(', ') || 'Note from the agent')
    }
    case 'synthetic': {
      if (message.metadata?.instruction !== undefined) {
        const items = filesIn(text)
        return [part('memory', nameOr(items, 'Instruction files'), est, { ...more, items })]
      }
      const source = message.metadata?.source as string | undefined
      if (source === undefined) return note(message.description ? oneLine(message.description, 60) : 'Note from the agent')
      const status = message.metadata!.state === 'error' ? 'error' : 'ok'
      return [part('output', source, est, { ...more, tool: source, status, preview: `In the background: ${oneLine(message.description ?? text.replace(/<[^>]*>/g, ' '), 120)}` })]
    }
    case 'location-switched':
      return note('Folder changed')
  }
  return note('Note from the agent')
}
