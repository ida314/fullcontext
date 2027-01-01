import { CHUNK, join, parseRow } from './follow.ts'
import type { Row } from './ledger.ts'
import { blocksOf } from './parts.ts'
import type { Block, Source } from './parts.ts'
import { imageSize } from './tokens.ts'

export type ReadBytes = (offset: number, length: number) => Promise<Uint8Array>

/** The name of one text of a transcript. */
export const idOf = ({ at, list, index, from, to }: Source): string => [at, list, index, from, to].join(':')

const UNREADABLE = '(The transcript no longer has this text.)'

/** What `sources` hold, by `idOf`, read from their rows of the transcript. */
export async function readTexts(sources: readonly Source[], read: ReadBytes): Promise<Map<string, string>> {
  const rows = new Map<number, Source[]>()
  for (const source of sources) rows.set(Number(source.at), [...(rows.get(Number(source.at)) ?? []), source])
  const texts = new Map<string, string>()
  await Promise.all([...rows].map(async ([at, wanted]) => {
    const { size } = wanted[0]!
    let bytes = new Uint8Array()
    for (let done = 0; done < size; done += CHUNK) bytes = join(bytes, await read(at + done, Math.min(CHUNK, size - done)))
    const row = parseRow(bytes)
    for (const source of wanted) {
      const block = row && blockIn(row, source)
      texts.set(idOf(source), block === undefined ? UNREADABLE : textIn(block, source))
    }
  }))
  return texts
}

const blockIn = (row: Row, { list, index }: Source): Block | undefined =>
  (list === 'tools' ? row.shape?.tools : blocksOf(list === 'system' ? row.shape?.system : row.message?.content))?.[index]

/** A block's text as it was sent, or laid out to be read where what was sent is data. */
export function textIn(block: Block, { list, from, to }: Pick<Source, 'list' | 'from' | 'to'>): string {
  if (list === 'tools') return definition(block)
  switch (block.type) {
    case 'text':
      return visible(String(block.text ?? '').slice(from, to))
    case 'tool_addition':
      return definition(block.tool?.definition ?? block.tool ?? {})
    case 'tool_use':
    case 'server_tool_use':
      return Object.entries(block.input ?? {}).map(([name, value]) => `${name}:${typeof value === 'string' && value.includes('\n') ? '\n' : ' '}${said(value)}`).join('\n')
    case 'tool_result':
      return blocksOf(block.content).map(result).join('\n')
    case 'thinking':
      return block.thinking ? visible(block.thinking) : '(Only the size of thinking is recorded, not its text.)'
    case 'image':
      return picture(block)
  }
  return said(block)
}

function result(block: Block): string {
  switch (block.type) {
    case 'text': return visible(String(block.text ?? ''))
    case 'image': return picture(block)
    case 'tool_reference': return `[The definition of ${block.tool_name}]`
  }
  return said(block)
}

const definition = ({ description = '', input_schema, name, cache_control, defer_loading, eager_input_streaming, ...more }: Block): string =>
  [visible(description), ...(input_schema ? [`Input schema:\n${said(input_schema)}`] : []), ...(Object.keys(more).length > 0 ? [said(more)] : [])].filter(Boolean).join('\n\n')

const said = (value: unknown): string => visible(typeof value === 'string' ? value : JSON.stringify(value, null, 2))

function picture(block: Block): string {
  const size = imageSize(String(block.source?.data ?? ''))
  return size === undefined ? '[Image]' : `[Image, ${size.width} × ${size.height}]`
}

/** Text a terminal can draw as it stands, without blank lines around it: spaces for tabs, and signs for what would move the cursor or color the pane. */
export const visible = (text: string): string => text
  .replace(/\r\n/g, '\n')
  .replace(/^(?:[ \t]*\n)+|\s+$/g, '')
  .replace(/\t/g, '    ')
  .replace(/[\0-\x09\x0b-\x1f]/g, sign => String.fromCharCode(0x2400 + sign.charCodeAt(0)))
  .replace(/\x7f/g, '␡')
  .replace(/[\x80-\x9f]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '\ufffd')
