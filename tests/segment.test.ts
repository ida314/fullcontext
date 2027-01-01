import { describe, expect, test } from 'claude-code/testing'

import { layOut } from '../src/bar.ts'
import { Follower } from '../src/follow.ts'
import { isSetup } from '../src/kinds.ts'
import { Ledger } from '../src/ledger.ts'
import { chosenCell, chosenOf, fitted, foldsOf, gistOf, goneLines, openGroups, pageOf, segmentOf } from '../src/segment.ts'
import { SHIPPED } from '../src/shipped-prices.ts'
import { snapshotOf } from '../src/snapshot.ts'
import { readTexts, visible } from '../src/texts.ts'
import { SYSTEM, Transcript, session, text } from './transcript.ts'

const NOW = Date.parse('2026-12-31T12:05:00Z')

const price = (figure: string) => Number(/ · [~<]\$([\d.]+)/.exec(figure)?.[1] ?? NaN)

/** A window read from its file, so that every part knows where its text lies. */
async function windowOf(log: Transcript, size = 6_000, width = 175) {
  const bytes = new TextEncoder().encode(log.toString())
  const read = async (offset: number, length: number) => bytes.slice(offset, offset + length)
  const ledger = new Ledger()
  for await (const { rows, places } of new Follower('/session', { size: async () => bytes.length, read: (_, offset, length) => read(offset, length) }).rows()) await ledger.feed(rows, places)
  const snap = snapshotOf(ledger, { window: size, threshold: size - 500, skillSources: {}, forecast: [] }, SHIPPED, undefined, NOW)
  const bar = layOut(snap.parts, size, size - 500, width)
  /** What the pane says of a cell: its headings and their texts. */
  const open = async (cell: Parameters<typeof segmentOf>[0]) => {
    const segment = segmentOf(cell, snap, 90)
    const texts = await readTexts(segment.pieces.flatMap(({ source }) => (source ? [source] : [])), read)
    return { ...segment, texts: segment.pieces.map(({ id }) => texts.get(id)) }
  }
  return { snap, bar, open }
}

describe('a segment', () => {
  test('holds the whole system prompt, section by section', async () => {
    const { bar, open } = await windowOf(await session())
    const { title, pieces, texts } = await open(bar.groups.find(group => group.cell.kind === 'system')!.cell)
    expect(title.text).toBe('System prompt')
    expect(pieces.map(piece => piece.head.text)).toEqual(['Identity', 'Harness', 'Environment'])
    expect(pieces[1]!.head.figure).toMatch(/^~[\d,]+ tokens · ~\$[\d.]+ · fixed$/)
    expect(texts.join('\n\n')).toBe(SYSTEM.replace(/ +$/gm, ''))
  })

  test('has prices for its pieces that add up to its own', async () => {
    const { bar, open } = await windowOf(await session())
    for (const kind of ['system', 'output']) {
      const { title, pieces } = await open(bar.groups.find(group => group.cell.kind === kind)!.cell)
      const total = pieces.reduce((sum, { head }) => sum + price(head.figure!), 0)
      expect(Math.abs(total - price(title.figure!))).toBeLessThan(0.001 * (pieces.length + 1))
    }
  })

  test('prices what was too small for a square apart from the block it lies by', async () => {
    const { bar, open } = await windowOf(await session(), 6_000, 6)
    const shared = bar.groups.filter(({ cell }) => isSetup(cell.kind) && cell.slices.some(({ part }) => part.kind !== cell.kind))
    expect(shared.length).toBeGreaterThan(0)
    for (const { cell } of shared) {
      const { title, facts, pieces } = await open(cell)
      const guests = facts.find(line => line.text.startsWith('Also here, too small for a square: '))!
      const total = pieces.reduce((sum, { head }) => sum + price(head.figure!), 0)
      expect(price(guests.text)).toBeGreaterThan(0)
      expect(Math.abs(total - price(title.figure!) - price(guests.text))).toBeLessThan(0.001 * (pieces.length + 2))
    }
  })

  test('holds each definition and file with its source', async () => {
    const { bar, open } = await windowOf(await session())
    const tools = await open(bar.groups.find(group => group.cell.kind === 'tools')!.cell)
    expect(tools.pieces.map(piece => piece.head.text)).toEqual(['Bash', 'Read'])
    expect(tools.texts[0]).toStartWith('Runs a command. Runs a command.')
    expect(tools.texts[0]).toContain('Input schema:')
    const memory = await open(bar.groups.find(group => group.cell.kind === 'memory')!.cell)
    expect(memory.pieces.map(piece => piece.head.figure)).toContainEqual(expect.stringContaining('user, all projects'))
    expect(memory.texts.join('\n')).toContain('Use tabs. Use tabs.')
  })

  test('shows each thing said in it whole, wherever the cell was cut', async () => {
    const { bar, open } = await windowOf(await session())
    const said = new Map<string, string>()
    for (const { cell } of bar.groups) {
      if (['tools', 'mcp', 'system', 'memory', 'free', 'reserve'].includes(cell.kind)) continue
      const { pieces, texts } = await open(cell)
      pieces.forEach(({ head }, index) => said.set(head.text.split(' · ')[0]!, texts[index]!))
    }
    expect(said.get('Your message')).toBe('thanks')
    expect(said.get('Bash output')).toBe('a.txt\n'.repeat(400).trim())
    expect(said.get('Call Bash')).toBe('command: ls\ndescription: List files')
    expect(said.get('Claude’s reply')).toBe('You are welcome.')
  })

  test('is found again as the window grows, and is gone once a compaction took it', async () => {
    const log = await session()
    const before = await windowOf(log)
    const at = (kind: string) => before.bar.groups.find(group => group.cell.kind === kind)!
    const [tools, output] = [chosenOf(at('tools'), before.snap), chosenOf(at('output'), before.snap)]
    expect(openGroups(chosenCell(output, before.snap), before.bar)).toEqual(new Set([before.bar.groups.indexOf(at('output'))]))

    await log.request('r4', [{ message: { role: 'user', content: [log.prompt('more')] }, isTold: true }])
    log.reply('r4', [text('More.')], { plain: 1_700, output: 3 })
    // Only the last message was sent again: the tool's output is out of the window, the tools are not.
    const later = await windowOf(log)
    expect(chosenCell(tools, later.snap)?.kind).toBe('tools')
    expect(chosenCell(output, later.snap)).toBeUndefined()
    expect(goneLines(output, later.snap).map(line => line.text)).toEqual(['Bash output', 'No longer in the window.'])

    const summary = log.compact(4_000, 900, 'This session is being continued.')
    await log.request('r5', [{ message: { role: 'user', content: [summary] } }])
    log.reply('r5', [text('On.')], { plain: 1_800, output: 3 })
    expect(goneLines(output, (await windowOf(log)).snap)[1]!.text).toMatch(/^No longer in the window: the conversation was compacted at [\w ]*\d\d:\d\d\.$/)
  })
})

describe('a folded text', () => {
  const piece = (more = {}) => ({ id: 'one', head: { text: 'One' }, ...more })
  const [call, output, said] = [piece({ isCall: true, gist: 'List files' }), piece({ isCall: true }), piece()]
  const long = 'a line\n'.repeat(3_000)

  test('is every call and output of more than three rows, and nothing else that is short enough to read', () => {
    expect(foldsOf([call, output, said], ['1\n2\n3\n4', '1\n2\n3\n4', '1\n2\n3\n4'], 80)).toEqual([true, true, false])
    expect(foldsOf([call, output, said], ['1\n2\n3', 'x'.repeat(240), 'ok'], 80)).toEqual([false, false, false])
    expect(foldsOf([output], ['x'.repeat(241)], 80)).toEqual([true])
    // What a fold holds is not there to be read, so it does not fold the rest.
    expect(foldsOf([output, said], [long, '1\n2\n3\n4'], 80)).toEqual([true, false])
  })

  test('is every long one where there is too much to read, unless there is only one', () => {
    expect(foldsOf([said, said], [long, 'ok'], 80)).toEqual([true, false])
    expect(foldsOf([said], [long], 80)).toEqual([false])
  })

  test('says what the call was for, or how the text opens', () => {
    expect(gistOf(call, 'command: ls')).toBe('List files')
    expect(gistOf(output, '\n\nFAIL  tests/cart.test.ts\nmore')).toBe('4 lines: FAIL tests/cart.test.ts')
    expect(gistOf(output, '{"one":"line"}')).toBe('{"one":"line"}')
  })

  test('has a heading that fits its row', () => {
    const head = { isTitle: true, text: 'Bash output · Run the tests and show only the failures', figure: '900 of 1,640 tokens in this square · turn 3 · 14:02' }
    expect(fitted(head, 120)).toEqual(head)
    expect(fitted(head, 75)).toMatchObject({ text: 'Bash output · Run the tests and sh…', figure: '900 of 1,640 tokens · turn 3 · 14:02' })
    expect(fitted(head, 51)).toMatchObject({ text: 'Bash output · Run …', figure: '900 of 1,640 tokens · turn 3' })
    expect(fitted({ ...head, figure: '900 of 1,640 tokens · turn 3 · Dec 30 14:02 · failed' }, 60)).toMatchObject({ figure: '900 of 1,640 tokens · turn 3 · failed' })
  })

  test('is told of in the conversation by what it belongs to', async () => {
    const { bar, open } = await windowOf(await session())
    const pieces = (await Promise.all(bar.groups.map(group => open(group.cell)))).flatMap(segment => segment.pieces)
    const calls = pieces.filter(one => one.isCall).map(({ head, gist }) => [head.text, gist])
    expect(calls).toContainEqual(['Call Bash', 'List files'])
    expect(calls).toContainEqual(['Bash output · List files', undefined])
    expect(pieces.filter(one => !one.isCall).map(one => one.head.text)).toContain('Your message')
  })
})

describe('a long text', () => {
  test('is cut into pages that hold all of it', () => {
    const lines = Array.from({ length: 9_000 }, (_, index) => `line ${index} of a long output`).join('\n')
    for (const text of [lines, '😀'.repeat(50_001), 'x'.repeat(40_000), '']) {
      const { pages } = pageOf(text, 0)
      expect(pages).toBe(text.length <= 40_000 ? 1 : pages)
      const all = Array.from({ length: pages }, (_, page) => pageOf(text, page).text)
      expect(all.join('')).toBe(text)
      expect(all.every(page => page.length <= 40_000 && !/^[\udc00-\udfff]/.test(page))).toBe(true)
    }
    expect(pageOf(lines, 1).text).toStartWith('line ')
  })

  test('cannot move the cursor or color the pane', () => {
    expect(visible('\n\n  a\tb\u001b[31mred\u001b[0m\r\nnext\u0007\n\n')).toBe('  a    b␛[31mred␛[0m\nnext␇')
  })
})
