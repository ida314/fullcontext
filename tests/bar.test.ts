import { describe, expect, test } from 'claude-code/testing'

import { layOut } from '../src/bar.ts'
import { isSetup } from '../src/kinds.ts'
import type { Kind } from '../src/kinds.ts'
import { part } from '../src/parts.ts'

const block = (kind: Kind, tokens: number) => part(kind, kind, tokens)
const START = [block('tools', 12_000), block('mcp', 40), block('system', 3_200), block('memory', 9_000), block('context', 300), block('skills', 90)]
const kindsOf = (parts: ReturnType<typeof block>[], width: number, window = 400_000) =>
  layOut(parts, window, window - 33_000, width).cells.map(cell => cell.kind)

describe('the bar', () => {
  test('has exactly as many cells as it is wide', () => {
    for (const width of [1, 5, 56, 76, 175, 196]) {
      expect(kindsOf(START, width).length).toBe(width)
      expect(kindsOf([], width).length).toBe(width)
    }
  })

  test('gives every setup block a cell, however small, in the order sent', () => {
    for (const width of [56, 76, 196]) {
      const seen = kindsOf([...START, block('user', 5), block('output', 50_000)], width).filter((kind, i, all) => kind !== all[i - 1])
      expect(seen.filter(kind => kind !== 'context')).toEqual(['tools', 'mcp', 'system', 'memory', 'skills', 'output', 'free', 'reserve'])
    }
  })

  test('leaves at least half of itself to the conversation and what is free, however many blocks there are', () => {
    const many = Array.from({ length: 40 }, (_, index) => block(index % 2 ? 'mcp' : 'tools', 50 + index))
    for (const width of [10, 30]) expect(kindsOf([...many, block('output', 90_000)], width).filter(isSetup).length).toBe(width / 2)
  })

  test('draws a type wherever it occurs, never gathered', () => {
    const talk = [block('output', 60_000), block('reply', 30_000), block('output', 60_000)]
    expect(kindsOf(talk, 76).filter((kind, i, all) => kind !== all[i - 1])).toEqual(['output', 'reply', 'output', 'free', 'reserve'])
  })

  test('colors a mixed cell by its largest type and keeps all of it, in order', () => {
    const talk = [block('call', 40), block('output', 900), block('thinking', 60), block('output', 100)]
    const [cell] = layOut(talk, 400_000, 367_000, 76).cells
    expect(cell?.kind).toBe('output')
    expect(cell?.slices.map(slice => slice.part)).toEqual(talk)
  })

  test('has no free space or reserve left in an over-full window', () => {
    const kinds = kindsOf([...START, block('output', 500_000)], 76)
    expect(kinds.length).toBe(76)
    expect(kinds.includes('free') || kinds.includes('reserve')).toBe(false)
  })

  test('loses no part and no token, whatever the window holds', () => {
    let seed = 11
    const random = () => (seed = (seed * 1_664_525 + 1_013_904_223) >>> 0) / 4_294_967_296
    const kinds: Kind[] = ['tools', 'mcp', 'system', 'memory', 'skills', 'agents', 'context', 'summary', 'user', 'reply', 'thinking', 'call', 'output']
    for (let round = 0; round < 400; round++) {
      const parts = Array.from({ length: 1 + Math.floor(random() ** 2 * 300) }, () =>
        block(kinds[Math.floor(random() * kinds.length)]!, Math.max(1, Math.floor(random() ** 5 * (random() < 0.05 ? 60_000 : 4_000)))))
      const width = [1, 20, 56, 76, 175, 196][Math.floor(random() * 6)]!
      const bar = layOut(parts, 400_000, 367_000, width)
      const slices = bar.cells.flatMap(cell => cell.slices).filter(slice => slice.part.kind !== 'free' && slice.part.kind !== 'reserve')
      expect(bar.cells.length).toBe(width)
      expect(bar.groups.reduce((total, group) => total + group.count, 0)).toBe(width)
      expect([...new Set(slices.map(slice => slice.part))]).toEqual(parts)
      expect(Math.abs(slices.reduce((total, slice) => total + slice.tokens, 0) - bar.used)).toBeLessThan(0.5)
    }
    expect(isSetup('memory') && !isSetup('output')).toBe(true)
  })
})
