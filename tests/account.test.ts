import { describe, expect, test } from 'claude-code/testing'

import { Account, sizeOf } from '../src/account.ts'
import type { Answer, Message } from '../src/account.ts'
import type { Kind } from '../src/kinds.ts'
import { costOf } from '../src/money.ts'
import { part } from '../src/parts.ts'
import { parsePricing } from '../src/pricing.ts'
import { snapshotOf } from '../src/snapshot.ts'
import { PAGE } from './pricing-page.ts'

const message = (role: string, ...parts: [Kind, number][]): Message => ({ role, parts: parts.map(([kind, tokens]) => part(kind, kind, tokens)), isSet: false })
const SHAPE = message('shape', ['tools', 3_000], ['system', 1_000])

/** The least an agent's reader can be: requests, each counted right away. */
class Told extends Account {
  readonly fault = undefined
  protected answerTo(): Answer | undefined {
    return undefined
  }
  ask(list: Message[], plain: number, model = 'claude-haiku-5-5'): this {
    this.close()
    const shape = this.current?.shape ?? { ...SHAPE, parts: SHAPE.parts.map(one => ({ ...one, spend: {} })) }
    this.settle(this.open({ id: String(this.requests), model, at: 0, shape, list, marks: [], isStart: this.requests === 0, ttl: undefined }), { read: 0, write1h: 0, write5m: 0, plain })
    return this
  }
  get sizes(): number[] {
    return this.parts().map(one => Math.round(sizeOf(one)))
  }
}

describe('the account of a session, whatever the agent', () => {
  test('notes what the window held whenever a turn ends', () => {
    const told = new Told(), list = [message('user', ['user', 1_000])]
    told.turn = 1
    told.ask(list, 5_000)
    list.push(message('user', ['output', 2_000]))
    told.ask([...list], 7_000)
    expect([told.turnEnds, told.before]).toEqual([[], undefined])
    told.turn = 2
    told.ask([...list, message('user', ['user', 500])], 7_500)
    expect([told.turnEnds.map(Math.round), told.before]).toEqual([[7_000], { tools: 3_000, system: 1_000, user: 1_000, output: 2_000 }])
  })

  test('puts a small difference down to the last message, and a large one to all of them', () => {
    const list = [message('user', ['user', 1_000])]
    const told = new Told().ask(list, 5_000)
    expect(told.ask(list, 5_040).sizes).toEqual([3_000, 1_000, 1_040])
    expect([told.ask(list, 10_080).sizes, told.refits]).toEqual([[6_000, 2_000, 2_080], 1])
  })

  test('bills a long prompt at the price for long ones, and no other', () => {
    const table = parsePricing(PAGE, '2026-12-31')
    const costs = [100_000, 100_001, 300_000].map(tokens => (1e6 * costOf([new Told().ask([message('user', ['user', tokens])], tokens).all], table)!) / tokens)
    expect(costs.map(cost => Number(cost.toFixed(3)))).toEqual([0.1, 0.5, 0.5])
  })

  test('has no order to show where too many messages are not known', () => {
    const snapshot = (lost: number) => {
      const kinds = Array.from({ length: 18 }, (_, index): [Kind, number] => [index < lost ? 'unknown' : 'output', 100])
      return snapshotOf(new Told().ask([message('user', ...kinds)], 6_000), { window: 200_000, skillSources: {}, forecast: [] }, undefined, undefined, 0)
    }
    expect([snapshot(2).state, snapshot(3).state, snapshot(3).why]).toEqual(['ready', 'unavailable', '3 of 20 messages could not be matched to the last request'])
  })
})
