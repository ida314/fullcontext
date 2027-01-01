import { describe, expect, test } from 'claude-code/testing'

import { layOut } from '../src/bar.ts'
import { cardsFor } from '../src/cards.ts'
import { Ledger, sizeOf } from '../src/ledger.ts'
import { costOf, requestCost } from '../src/money.ts'
import { SHIPPED } from '../src/shipped-prices.ts'
import { snapshotOf } from '../src/snapshot.ts'
import { SYSTEM, TOOLS, Transcript, session, text } from './transcript.ts'
import type { Message } from './transcript.ts'

const total = (sizes: number[]) => sizes.reduce((sum, one) => sum + one, 0)
/** Free of the last digits floating point leaves. */
const neat = (value: number) => Number(value.toFixed(9))
const FACTS = { window: 400_000, threshold: 367_000, skillSources: {}, forecast: [] }

describe('the ledger', () => {
  test('puts everything in the order sent', async () => {
    const ledger = new Ledger()
    await ledger.feed((await session()).rows)
    expect(ledger.unmatched).toBe(0)
    expect(ledger.unreadable).toBe(0)
    expect(ledger.parts().map(part => part.kind)).toEqual([
      'tools', 'mcp', 'system', 'memory', 'user', 'context', 'reply', 'call', 'output', 'reply', 'user', 'reply',
    ])
    expect(ledger.parts().find(part => part.kind === 'memory')?.items?.filter(item => !item.isOpening).map(item => [item.name, item.note])).toEqual([
      ['/home/me/.claude/CLAUDE.md', 'user, all projects'], ['/home/me/work/CLAUDE.md', 'project'],
    ])
  })

  test('adds up to what the API counted, and knows what it can know exactly', async () => {
    const ledger = new Ledger()
    await ledger.feed((await session()).rows)
    const parts = ledger.parts()
    expect(neat(total(parts.slice(0, -1).map(sizeOf)))).toBe(4_290)
    // What r2 added over r1 and its reply is the tool's output, to the token.
    const output = parts.find(part => part.kind === 'output')
    expect([output?.size, output?.isExact, output?.turn]).toEqual([4_270 - 3_010 - 60, true, 1])
  })

  test('shares each request’s cost among its parts, and the session’s', async () => {
    const ledger = new Ledger()
    await ledger.feed((await session()).rows)
    const snap = snapshotOf(ledger, FACTS, SHIPPED, undefined, 0)
    const last = total([...snap.priced.values()].map(one => one.last!))
    expect(neat(last)).toBe(neat((4_270 * 0.2 + 20 * 8 + 8 * 20) / 1e6))
    expect(neat(last)).toBe(neat(requestCost(ledger.current, SHIPPED)!))
    const all = ((3_000 + 1_270 + 20) * 8 + 10 * 4 + (3_000 + 4_270) * 0.2 + (60 + 12 + 8) * 20) / 1e6
    expect(neat(costOf([ledger.all], SHIPPED)!)).toBe(neat(all))
    expect(neat(total([...snap.priced.values()].map(one => one.session!)))).toBe(neat(all))
  })

  test('shows a request with no reply yet, at what is known of it', async () => {
    const { rows } = await session()
    const ledger = new Ledger()
    await ledger.feed(rows.slice(0, -1))
    const snap = snapshotOf(ledger, FACTS, SHIPPED, undefined, 0)
    expect([snap.state, snap.cost.last, snap.parts.at(-1)?.kind, snap.parts.at(-1)?.isExact]).toEqual(['ready', undefined, 'user', false])
    expect(neat(snap.cost.session!)).toBe(neat(((3_000 + 1_270) * 8 + 10 * 4 + 3_000 * 0.2 + (60 + 12) * 20) / 1e6))
    const cards = cardsFor(snap, layOut(snap.parts, FACTS.window, FACTS.threshold, 76), 13, 100)
    const costs = cards.flatMap(card => card.lines.map(line => line.text)).filter(line => /not counted yet|No price/.test(line))
    expect(costs[0]).toMatch(/^Last request not counted yet · \$[\d.]+ to re-cache · above: this session so far/)
    expect(costs.some(line => line.startsWith('No price'))).toBe(false)
  })

  test('shows a message it cannot identify as such, in its place', async () => {
    const log = await session()
    const known = log.rows.length
    await log.request('r4', [{ message: { role: 'user', content: [text('never written down')] }, isLost: true }], { shapeHash: 'shape' })
    log.reply('r4', [text('Ok.')], { plain: 2_000, output: 3 })
    const ledger = new Ledger()
    await ledger.feed(log.rows.slice(0, known))
    await ledger.feed(log.rows.slice(known))
    expect(ledger.unmatched).toBe(1)
    expect(ledger.parts().map(part => part.kind)).toEqual(['tools', 'mcp', 'system', 'unknown', 'reply'])
  })

  test('follows a compaction', async () => {
    const log = await session()
    const summary = log.compact(367_170, 40_277, 'This session is being continued from a previous conversation.\n\n## Goals\nShip it.\n\n## Next steps\nTest it.')
    await log.request('r4', [{ message: { role: 'user', content: [summary] } }])
    log.reply('r4', [text('Going on.')], { write: 1_500, output: 4 })
    const ledger = new Ledger()
    // Compacted but nothing sent since: the old map is no longer the window's.
    const sent = log.rows.findIndex(row => row.type === 'api-request-blob' && log.rows.indexOf(row) > log.rows.findIndex(one => one.isCompactSummary === true))
    await ledger.feed(log.rows.slice(0, sent))
    const between = snapshotOf(ledger, { ...FACTS, forecast: [{ kind: 'user', tokens: 900 }, { kind: 'tools', tokens: 12_000 }] }, SHIPPED, undefined, 0)
    expect([between.state, ...between.parts.map(part => part.kind)]).toEqual(['forecast', 'tools', 'summary'])
    await ledger.feed(log.rows.slice(sent))
    expect(ledger.parts().map(part => part.kind)).toEqual(['tools', 'mcp', 'system', 'summary', 'reply'])
    expect([ledger.compaction?.before, ledger.compaction?.after, ledger.compaction?.kept, ledger.compaction?.trigger]).toEqual([367_170, 40_277, 2, 'auto'])
    const snap = snapshotOf(ledger, FACTS, SHIPPED, undefined, 0)
    // What the first requests paid for the conversation that was cut stays in the session's cost.
    expect(snap.cost.gone).toBeGreaterThan(0)
  })

  test('says so when the records cannot tell the order', async () => {
    const log = await session()
    const why = async (rows: typeof log.rows) => {
      const ledger = new Ledger()
      await ledger.feed(rows)
      return snapshotOf(ledger, FACTS, SHIPPED, undefined, 0).why
    }
    expect(await why(log.rows)).toBeUndefined()
    expect(await why(log.rows.filter(row => row.type !== 'api-request'))).toBe('this session has no request records')
    expect(await why(log.rows.filter(row => row.id !== 'r3'))).toBe('the last request was not recorded')
    expect(await why(log.rows.filter(row => row.id !== 'r1'))).toBe('part of the request records is missing')
  })

  test('knows your words from Claude Code’s, and the turn of each', async () => {
    const log = new Transcript()
    log.shape(TOOLS, SYSTEM)
    const said: Message[] = []
    const ask = async (id: string, content: Message['content']) => {
      said.push({ role: 'user', content })
      await log.request(id, said.map(message => ({ message, isTold: true })))
      said.push(log.reply(id, [text(`Answer ${id}.`)], { plain: 3_000 + 100 * said.length, output: 5 }))
    }
    await ask('r1', [log.prompt('go on')])
    await ask('r2', [log.prompt('On the plan: shorter, please', 'plan-review'), log.aside('Tool loaded.')])
    await ask('r3', [log.prompt('go on')])
    await ask('r4', [log.prompt('<pasted_content id="a1">\ntwo lines\nof a log\n</pasted_content id="a1">')])
    const ledger = new Ledger()
    await ledger.feed(log.rows)
    expect([ledger.unmatched, ledger.unreadable]).toEqual([0, 0])
    const mine = ledger.parts().filter(part => part.kind === 'user')
    // The same words twice are two messages, and a comment made through a mod is still yours.
    expect(mine.map(part => [part.turn, part.preview])).toEqual([[1, 'go on'], [2, 'On the plan: shorter, please'], [3, 'go on'], [4, 'two lines of a log']])
    expect(new Set(mine).size).toBe(4)
    expect(ledger.parts().filter(part => part.preview === 'Tool loaded.').map(part => part.kind)).toEqual(['context'])
  })

  test('says where each part starts, one after the other', async () => {
    const ledger = new Ledger()
    await ledger.feed((await session()).rows)
    const snap = snapshotOf(ledger, FACTS, SHIPPED, undefined, 0)
    let next = 1
    for (const part of snap.parts) {
      expect(neat(snap.starts.get(part)!)).toBe(neat(next))
      next += sizeOf(part)
    }
  })

  test('keeps what the tools and the system prompt have cost when tools are added', async () => {
    const log = await session()
    const spent = async (rows: typeof log.rows) => {
      const ledger = new Ledger()
      await ledger.feed(rows)
      const snap = snapshotOf(ledger, FACTS, SHIPPED, undefined, 0)
      return snap.parts.filter(part => part.kind === 'tools' || part.kind === 'system').map(part => snap.priced.get(part)?.session ?? 0)
    }
    const before = await spent(log.rows)
    log.shape([...TOOLS, { name: 'mcp__weather__alerts', description: 'Warnings. '.repeat(20) }], SYSTEM, 'more')
    await log.request('r4', [{ message: { role: 'user', content: [log.prompt('and now?')] }, isTold: true }], { shapeHash: 'more' })
    log.reply('r4', [text('Now too.')], { read: 2_000, write: 200, output: 3 })
    const after = await spent(log.rows)
    expect(after.length).toBe(before.length)
    after.forEach((cost, index) => expect(cost).toBeGreaterThan(before[index]!))
  })

  test('does without an answer the transcript lacks: as heard, or else worked out', async () => {
    const log = new Transcript()
    log.shape(TOOLS, SYSTEM)
    const first = { role: 'user', content: [log.prompt('question '.repeat(900))] }
    await log.request('r1', [{ message: first, isTold: true }])
    const one = log.reply('r1', [text('First answer. '.repeat(100))], { write: 3_000, output: 300 })
    const second = { role: 'user', content: [log.prompt('another '.repeat(300))] }
    await log.request('r2', [{ message: first }, { message: one, isTold: true }, { message: second, isTold: true }])
    const sent = Date.parse(log.rows.at(-1)!.timestamp as string)
    const two = log.reply('r2', [text('Second answer. '.repeat(100))], { read: 3_000, write: 600, output: 300 })
    const answer = log.rows.pop()!
    // The reply is not in a row of its own, only in the next request.
    await log.request('r3', [{ message: first }, { message: one }, { message: second }, { message: two }, { message: { role: 'user', content: [log.prompt('thanks')] }, isTold: true }])
    log.reply('r3', [text('Welcome.')], { read: 3_600, write: 320, output: 4 })

    const usage = (answer.message as { usage: object }).usage
    const full = new Ledger()
    await full.feed([...log.rows.slice(0, -4), answer, ...log.rows.slice(-4)])
    const [heard, alone] = [new Ledger([{ from: sent - 10, to: sent + 900, usage }]), new Ledger()]
    for (const ledger of [heard, alone]) await ledger.feed(log.rows)
    expect([full.workedOut, heard.workedOut, alone.workedOut]).toEqual([0, 0, 1])
    const costs = [full, heard, alone].map(ledger => costOf([ledger.all], SHIPPED)!)
    expect(neat(costs[1]!)).toBe(neat(costs[0]!))
    // (On real sessions it is mostly within 3%; the counts here are made up.)
    expect(Math.abs(costs[2]! / costs[0]! - 1)).toBeLessThan(0.25)
    // The next total the API reports sets every size right again.
    for (const ledger of [full, heard, alone]) expect(neat(total(ledger.parts().slice(0, -1).map(sizeOf)))).toBe(3_920)
  })

  test('takes a record that lands after its answer', async () => {
    const { rows } = await session()
    const at = rows.findIndex(row => row.type === 'api-request' && row.id === 'r3')
    const late = [...rows.slice(0, at), rows[at + 1]!, rows[at]!]
    const [now, then] = [new Ledger(), new Ledger()]
    await now.feed(late)
    await then.feed(rows)
    expect([now.fault, now.current?.total]).toEqual([undefined, 4_290])
    expect(now.parts().map(sizeOf)).toEqual(then.parts().map(sizeOf))
  })
})
