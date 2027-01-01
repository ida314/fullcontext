import { oneLine } from '../src/json.ts'
import type { Kind } from '../src/kinds.ts'
import { itemsAt, locate, nameOr, part, toolParts } from '../src/parts.ts'
import type { Item, Owner, Part, RowFacts } from '../src/parts.ts'
import { partTokens } from '../src/tokens.ts'
import type { Stretch, Toolbox } from './record.ts'

/** A server's name as opencode has it in the names of its tools. */
const spaceOf = (server: string): string => server.replace(/[^\w-]/g, '_')

/** The tool definitions of a request, stored under `hash`; `isApart` where nothing tells what they lie next to. */
export function toolboxParts({ tools, servers }: Toolbox, hash: string, isApart: boolean): Part[] {
  const spaces = servers.map(server => ({ server, space: `${spaceOf(server)}_` })).sort((a, b) => b.space.length - a.space.length)
  const ownerOf = (name: string): Owner => {
    const owner = spaces.find(({ space }) => name.startsWith(space))
    return owner === undefined ? { name } : { server: owner.server, name: name.slice(owner.space.length) }
  }
  const parts = toolParts(tools, ownerOf, 'Tools')
  if (isApart) for (const one of parts) one.isApart = true
  locate(parts, { at: `tools/${hash}`, size: 0, list: 'tools', index: 0 })
  return parts
}

/** The system prompt of a request, stored under `hash`. */
export const promptParts = (stretches: readonly Stretch[], hash: string, servers: readonly string[]): Part[] =>
  stretches.flatMap(({ key, text }, index) => {
    const parts = key === undefined ? [promptPart(text, index === 0)] : guideParts(key, text, servers)
    locate(parts, { at: `system/${hash}`, size: 0, list: 'system', index })
    return parts
  })

/** Text of the prompt itself, section by section. */
function promptPart(text: string, isFirst: boolean): Part {
  const noteOf = (name: string) => (isFirst ? 'base prompt' : name === 'Your Model' ? 'names the model' : 'may come from a plugin')
  const heads = [...text.matchAll(/^# (.+)$/gm)].map(([head, name]) => ({ name: oneLine(name!, 48), head, note: noteOf(name!) }))
  const opening = { name: isFirst ? 'Identity' : oneLine(text, 48), note: noteOf('') }
  const items: Item[] = heads.length === 0
    ? [{ ...opening, est: partTokens(text), source: { from: 0, to: text.length } }]
    : itemsAt(text, 0, heads).map(({ isOpening, ...item }) => (isOpening ? { ...item, ...opening } : item))
  return part('system', 'System prompt', partTokens(text), { items })
}

/** What the rest of opencode's keys stand for; a plugin can bring its own. */
const LABELS: Record<string, string> = {
  'core/date': 'Date', 'core/environment': 'Environment', 'core/agent': 'Instructions of the agent in use', 'core/machines/v2': 'Paired machines',
  'core/reference-guidance': 'Reference folders', 'core/secrets': 'Names of secrets', 'core/instructions': 'Instruction files', 'core/cwd-instructions': 'Instruction files',
  'core/skill-guidance': 'Skill listing', 'core/mcp-guidance': 'Server instructions', 'core/codemode': 'Code mode', 'core/codemode-agents': 'Code mode',
}
export const labelOf = (key: string): string =>
  LABELS[key] ?? oneLine(key.split('/').filter(name => !/^v\d+$/.test(name)).at(-1)!.replace(/[-_]/g, ' ').replace(/^./, first => first.toUpperCase()), 40)

/** Where an instruction file holds. */
const scopeOf = (path: string): string =>
  /^https?:/.test(path) ? 'from the web' : /\/\.(config\/opencode|opencode|claude|agents)\/[^/]+$/.test(path) ? 'user, all projects' : 'project'

/** What opencode tells the model about its surroundings: in the system prompt, or in a note of its own once that has changed. */
export function guideParts(key: string, text: string, servers: readonly string[], since: RowFacts = {}): Part[] {
  const est = partTokens(text)
  const facts = { at: since.at, turn: since.turn }
  const listed = (kind: Kind, label: string, items: Item[]) => [part(kind, kind === 'memory' ? nameOr(items, label) : label, est, { ...facts, items })]
  switch (key) {
    case 'core/instructions':
    case 'core/cwd-instructions':
      return listed('memory', 'Instruction files', filesIn(text))
    case 'core/skill-guidance':
      return listed('skills', 'Skill listing', itemsAt(text, 0, [...text.matchAll(/^ *<skill>\n *<id>.*?<\/id>\n *<name>(.*?)<\/name>/gm)].map(([head, name]) => ({ name: name!, head }))))
    case 'core/mcp-guidance':
      return listed('mcp', 'Server instructions', itemsAt(text, 0, [...text.matchAll(/^ *<server name="(.*?)">/gm)].map(([head, name]) => ({ name: name!, head, note: 'instructions' }))))
    case 'core/codemode':
      return catalogParts(text, servers).map(one => ({ ...one, ...facts }))
    case 'core/codemode-agents':
      return listed('tools', 'Code mode', [{ name: 'Guide to agent() and llm()', note: 'code mode', est, source: { from: 0, to: text.length } }])
  }
  return [part('context', labelOf(key), est, { ...facts, preview: oneLine(text) })]
}

/** The instruction files in a text that opencode put together, each in full or with what has changed in it. */
export const filesIn = (text: string): Item[] =>
  itemsAt(text, 0, [...text.matchAll(/^(?:I|The i)nstructions from:? (.+?)(?:| (?:changed|no longer apply)\..*)$/gm)].map(([head, path]) => ({ name: path!, head, note: scopeOf(path!) })))

/** Code mode lists the tools that scripts can call, one server's after the other: each server's stretch is that server's. */
function catalogParts(text: string, servers: readonly string[]): Part[] {
  const parts: Part[] = []
  const add = (from: number, to: number, space?: string) => {
    const words = text.slice(from, to)
    if (words.trim() === '') return
    const server = servers.find(one => spaceOf(one) === space)
    const note = server ?? 'code mode'
    const items = itemsAt(words, from, [...words.matchAll(/^  - tools(?:\.[\w$]+|\["[^"\n]+"\])*?(?:\.([\w$]+)|\["([^"\n]+)"\])\(/gm)].map(([head, plain, quoted]) => ({ name: (plain ?? quoted)!, head, note })))
    const known = items.length > 0 ? items : [{ name: space ?? 'How to use code mode', note, est: partTokens(words), source: { from, to } }]
    parts.push(part(server === undefined ? 'tools' : 'mcp', server ?? 'Code mode', partTokens(words), { items: known, source: { from, to } }))
  }
  let at = 0, space: string | undefined
  for (const found of text.matchAll(/^- (\S+) \(\d+ tools?(?:, \d+ shown)?\)/gm)) {
    add(at, found.index, space)
    at = found.index
    space = found[1]
  }
  add(at, text.length, space)
  return parts
}
