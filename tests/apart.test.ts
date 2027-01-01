import { describe, expect, test } from 'claude-code/testing'

import { Account, sizeOf } from '../src/account.ts'
import type { Answer, Message } from '../src/account.ts'
import { layOut } from '../src/bar.ts'
import type { Cell } from '../src/bar.ts'
import { cardsFor } from '../src/cards.ts'
import { isSetup } from '../src/kinds.ts'
import type { Kind } from '../src/kinds.ts'
import { byType, inOrder, summary } from '../src/pane.ts'
import { part } from '../src/parts.ts'
import type { Part } from '../src/parts.ts'
import { chosenCell, chosenOf, openGroups } from '../src/segment.ts'
import { snapshotOf } from '../src/snapshot.ts'

const block = (kind: Kind, tokens: number, isApart?: true) => part(kind, kind, tokens, isApart && { isApart })
const TOOLS = [block('tools', 9_000, true), block('mcp', 50, true)]
const REST = [block('system', 3_000), block('memory', 2_000), block('user', 400), block('reply', 600), block('output', 30_000)]
const WINDOW = 200_000
const FACTS = { window: WINDOW, threshold: 180_000, skillSources: {}, forecast: [] }

/** The least an agent's reader can be: one request, answered. */
class Told extends Account {
  readonly fault = undefined
  protected answerTo(): Answer | undefined {
    return undefined
  }
  tell(shape: Part[], list: Part[], plain: number): this {
    const message = (parts: Part[], role: string): Message => ({ role, parts, isSet: false })
    const request = this.open({ id: 'one', model: 'some/model', at: 0, shape: message(shape, 'shape'), list: [message(list, 'user')], marks: [], isStart: true, ttl: undefined })
    this.settle(request, { read: 0, write1h: 0, write5m: 0, plain })
    return this
  }
}
const snapshot = () => {
  const copy = (parts: Part[]) => parts.map(one => ({ ...one, spend: {} }))
  return snapshotOf(new Told().tell(copy([...TOOLS, ...REST.slice(0, 2)]), copy(REST.slice(2)), 45_000), FACTS, undefined, undefined, 0)
}

describe('tools whose position is not known', () => {
  test('stand at the left end, with an empty column between them and what follows in the order sent', () => {
    for (const width of [40, 76, 175]) {
      const bar = layOut([...TOOLS, ...REST], WINDOW, 180_000, width)
      const seen = bar.cells.map(cell => cell.kind).filter((kind, i, all) => kind !== all[i - 1])
      // Wide enough, the short reply has a cell too.
      expect(seen.filter(kind => kind !== 'reply')).toEqual(['tools', 'mcp', 'system', 'memory', 'output', 'free', 'reserve'])
      expect(bar.cells.length).toBe(width - 1)
      const ends = bar.groups.map(({ first, count }) => first + count)
      const gaps = bar.groups.slice(1).map(({ first }, index) => first - ends[index]!)
      expect(gaps).toEqual(bar.groups.slice(1).map(({ cell }) => (cell.kind === 'system' ? 1 : 0)))
      expect([bar.groups[0]!.first, ends.at(-1)]).toEqual([0, width])
      // The reserve begins where the window is compacted, whatever lies apart from the rest.
      expect(bar.groups.at(-1)!.cell.slices[0]!.start + 9_050).toBe(180_000)
    }
  })

  test('have no column of their own where there are only one or two', () => {
    for (const width of [1, 2]) {
      const bar = layOut([...TOOLS, ...REST], WINDOW, 180_000, width)
      expect([bar.cells.length, bar.groups.reduce((total, { count }) => total + count, 0)]).toEqual([width, width])
    }
  })

  test('are drawn to the same scale as the rest, and lose no token', () => {
    let seed = 5
    const random = () => (seed = (seed * 1_664_525 + 1_013_904_223) >>> 0) / 4_294_967_296
    const kinds: Kind[] = ['system', 'memory', 'context', 'summary', 'user', 'reply', 'thinking', 'call', 'output', 'mcp']
    for (let round = 0; round < 300; round++) {
      const parts = [
        ...Array.from({ length: 1 + Math.floor(random() * 4) }, (_, i) => block(i % 2 === 0 ? 'tools' : 'mcp', 1 + Math.floor(random() * 20_000), true)),
        ...Array.from({ length: Math.floor(random() ** 2 * 100) }, () => block(kinds[Math.floor(random() * kinds.length)]!, 1 + Math.floor(random() ** 5 * 8_000))),
      ]
      const width = [3, 20, 60, 120, 196][Math.floor(random() * 5)]!
      const bar = layOut(parts, 400_000, 367_000, width)
      const slices = bar.cells.flatMap(cell => cell.slices).filter(slice => slice.part.kind !== 'free' && slice.part.kind !== 'reserve')
      expect([...new Set(slices.map(slice => slice.part))]).toEqual(parts)
      expect(Math.abs(slices.reduce((total, slice) => total + slice.tokens, 0) - bar.used)).toBeLessThan(0.5)
      expect(bar.groups.at(-1)!.first + bar.groups.at(-1)!.count).toBe(width)
    }
    const { groups, scale } = layOut([block('tools', 40_000, true), block('system', 40_000)], 400_000, 367_000, 101)
    expect([groups[0]!.count, groups[1]!.count]).toEqual([10, 10])
    expect(Math.round(scale)).toBe(4_000)
  })

  test('say so on their card, and every other place is counted without them', () => {
    const snap = snapshot()
    const cards = cardsFor(snap, layOut(snap.parts, WINDOW, 180_000, 76), 13, 100)
    const placeOf = (kind: Kind) => cards.find(card => card.kind === kind)!.lines[1]!.text
    expect(placeOf('tools')).toMatch(/^Position not known/)
    expect(placeOf('system')).toMatch(/^Tokens 1–[\d,]+ \(tools not counted\)/)
    expect(cards.find(card => card.kind === 'tools')!.lines.some(line => /place among them is not known/.test(line.text))).toBe(true)
    const [first] = snap.parts.filter(one => !one.isApart)
    expect(snap.starts.get(first!)).toBe(1)
  })

  test('have no start in the lists, and the page says why', () => {
    const snap = snapshot()
    const rows = byType(snap, undefined, 90).find(section => section.kind === 'tools')!.lines.filter(line => line.figure !== undefined)
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.every(line => /^ +– {2}/.test(line.figure!))).toBe(true)
    expect(inOrder(snap, 0).lines.map(line => line.figure!.trim().split(/ +/)[0])).toEqual(['–', '–', ...snap.parts.slice(2).map(one => Math.round(snap.starts.get(one)!).toLocaleString('en-US'))])
    expect(summary(snap, undefined).some(line => /counted without the tools/.test(line.text))).toBe(true)
  })

  test('light up alone when they are chosen, as does every other block', () => {
    const snap = snapshot()
    const bar = layOut(snap.parts, WINDOW, 180_000, 76)
    bar.groups.forEach((group, index) => expect([...openGroups(chosenCell(chosenOf(group, snap), snap), bar)]).toEqual([index]))
  })

  test('leave every block where it is, when that is looked for by its kind', () => {
    const snap = snapshot()
    const placeOf = (cell: Cell) => [Math.round(cell.slices[0]!.start), Math.round(cell.slices.reduce((total, { tokens }) => total + tokens, 0))]
    for (const group of layOut(snap.parts, WINDOW, 180_000, 76).groups) {
      const { kind } = group.cell
      if (isSetup(kind) || kind === 'free' || kind === 'reserve') expect([kind, ...placeOf(chosenCell({ ...chosenOf(group, snap), holds: [] }, snap)!)]).toEqual([kind, ...placeOf(group.cell)])
    }
  })

  test('count in the total as much as anything', () => {
    const snap = snapshot()
    expect(Math.round(snap.used)).toBe(45_000)
    expect(Math.round(snap.parts.reduce((total, one) => total + sizeOf(one), 0))).toBe(45_000)
  })
})
