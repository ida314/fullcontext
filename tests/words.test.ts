import { describe, expect, test } from 'claude-code/testing'

import { layOut } from '../src/bar.ts'
import { cardsFor } from '../src/cards.ts'
import { headline } from '../src/detail.ts'
import { Ledger, sizeOf } from '../src/ledger.ts'
import { COLORS, paint } from '../src/palette.ts'
import { byType } from '../src/pane.ts'
import { SHIPPED } from '../src/shipped-prices.ts'
import { snapshotOf } from '../src/snapshot.ts'
import { session } from './transcript.ts'

const FACTS = { window: 400_000, threshold: 367_000, skillSources: {}, forecast: [] }
async function snapshot() {
  const ledger = new Ledger()
  await ledger.feed((await session()).rows)
  return snapshotOf(ledger, FACTS, SHIPPED, undefined, Date.parse('2026-12-31T12:05:00Z'))
}

describe('the first line', () => {
  const line = (width: number) => {
    const { text, figure } = headline('tools', 'Tool definitions', '~12,241', 12_241, 1_000_000, 0.0441, width)
    return `■ ${text}  ${figure}`
  }

  test('names the segment, its size, its share and its price', () => {
    expect(line(100)).toBe('■ Tool definitions  ~12,241 tokens · 1.2% of window · $0.044 (est. API cost)')
  })

  test('gives up words before the price, and never the price', () => {
    expect(line(70)).toBe('■ Tool definitions  ~12,241 tokens · 1.2% · $0.044 (est. API cost)')
    expect(line(60)).toBe('■ Tool defi…  ~12,241 tokens · 1.2% · $0.044 (est. API cost)')
    expect(line(56)).toBe('■ Tool definit…  ~12,241 tokens · $0.044 (est. API cost)')
    for (let width = 51; width < 100; width++) expect(line(width).length <= width && line(width).endsWith('$0.044 (est. API cost)')).toBe(true)
  })

  test('has no price where there is none', async () => {
    expect(headline('free', 'Free space', '692,000', 692_000, 1_000_000, undefined, 90).figure).toBe('692,000 tokens · 69.2% of window')
    const snap = await snapshot()
    const cards = cardsFor(snap, layOut(snap.parts, FACTS.window, FACTS.threshold, 76), 13, 100)
    for (const { kind, lines } of cards) expect(/\(est\. API cost\)$/.test(lines[0]!.figure!)).toBe(kind !== 'free' && kind !== 'reserve')
    expect(cards.some(card => card.lines.some(line => /order sent/.test(line.text)))).toBe(false)
  })
})

describe('the list by type', () => {
  test('starts every row with where the item begins', async () => {
    const snap = await snapshot()
    const sections = byType(snap, undefined, 90)
    const rowsOf = (kind: string) => sections.find(section => section.kind === kind)!.lines.filter(line => line.start !== undefined)
    for (const { kind } of sections) expect(rowsOf(kind).length).toBeGreaterThan(0)
    const mine = snap.parts.filter(part => part.kind === 'user')
    expect(rowsOf('user').map(line => [...line.figure!.trim().split(/ {2,}/), line.text])).toEqual(mine.map(part =>
      [Math.round(snap.starts.get(part)!).toLocaleString('en-US'), `${part.isExact ? '' : '~'}${Math.round(sizeOf(part))}`, `turn ${part.turn}`, part.preview]))
    // Inside one block a start is worked out, and marked so.
    expect(rowsOf('tools').every(line => /^ *~[\d,]+ {2} *~[\d,]+$/.test(line.figure!))).toBe(true)
    expect(rowsOf('tools').some(line => /turn/.test(line.figure!))).toBe(false)
  })

  test('has prices that add up to what the content of the window has cost', async () => {
    const snap = await snapshot()
    const price = (figure: string) => Number(/\$([\d.]+) \(est/.exec(figure)?.[1] ?? NaN)
    const total = byType(snap, undefined, 120).reduce((sum, { head }) => sum + price(head.figure!), 0)
    expect(Math.abs(total - (snap.cost.session! - snap.cost.gone!))).toBeLessThan(0.005)
  })
})

describe('the colors', () => {
  test('are those of what fills a square, whoever wrote it, and fill the cells under the pointer', async () => {
    const snap = await snapshot()
    const { groups } = layOut(snap.parts, 6_000, 5_500, 175)
    expect(groups.some(({ cell }) => cell.kind !== 'user' && cell.slices.some(({ part }) => part.kind === 'user'))).toBe(true)
    groups.forEach((group, index) => {
      const own = COLORS[group.cell.kind]
      const lit = { color: 'inverseText', backgroundColor: own }
      const { text, hover, ...ink } = paint(group, index, true, false)
      expect(text.length).toBe(group.count)
      expect(ink).toEqual({ color: own })
      expect(hover).toEqual({ ...lit, inverse: false, scope: `cells-${index}` })
      expect(paint(group, index, true, true)).toMatchObject(lit)
    })
  })
})
