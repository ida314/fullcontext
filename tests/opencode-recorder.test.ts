import { describe, expect, test } from 'claude-code/testing'

import type { Planned } from '../opencode/record.ts'
import { Recorder } from '../opencode/recorder.ts'
import type { Store, Told } from '../opencode/recorder.ts'

const DAY = 86_400_000

/** opencode's storage: JSON by key, a page at a time in the order of the keys. */
class Memory implements Store {
  readonly values = new Map<string, string>()
  isFull = false
  isLocked = false
  get = async (key: string) => (this.values.has(key) ? JSON.parse(this.values.get(key)!) : undefined)
  set = async (key: string, value: unknown) => {
    if (this.isFull) throw new Error('no space left')
    this.values.set(key, JSON.stringify(value))
  }
  remove = async (key: string) => {
    if (this.isLocked) throw new Error('the database is locked')
    this.values.delete(key)
  }
  scan = async ({ prefix, after = '', limit = 100 }: { prefix: string; after?: string; limit?: number }) => {
    const keys = [...this.values.keys()].filter(key => key.startsWith(prefix) && key > after).sort()
    const entries = keys.slice(0, limit).map(key => ({ key, value: JSON.parse(this.values.get(key)!) }))
    return { entries, ...(keys.length > limit && { next: entries.at(-1)!.key }) }
  }
  under = (prefix: string) => [...this.values.keys()].filter(key => key.startsWith(prefix)).length
}

const plan = (count: number, system = 'Be brief.'): Planned => ({
  model: { providerID: 'made-up', id: 'model-1' }, system: [{ type: 'text', text: system }],
  messages: Array.from({ length: count }, (_, index) => ({ id: `msg_${index}`, role: index % 2 ? 'assistant' : 'user', content: [{ type: 'text', text: `Message ${index} says something` }] })),
  tools: { read: { description: 'Reads a file', input: { type: 'object' } } },
})
const bodyOf = ({ system, messages, tools }: Planned) => ({
  messages: [{ role: 'system', content: system[0]!.text }, ...messages.map(({ role, content }) => ({ role, content: content[0].text }))],
  tools: Object.entries(tools).map(([name, { description, input }]) => ({ type: 'function', function: { name, description, parameters: input } })),
})
const kit = ({ settled = async () => undefined, store = new Memory() }: { settled?: () => Promise<unknown>; store?: Memory } = {}) => {
  const told: [string, number][] = []
  const recorder = new Recorder(store, async () => ['birds'], (...one) => told.push(one), settled)
  const send = async (session: string, one: Planned, at: number) => {
    recorder.planned(session, one, at)
    await recorder.left(session, () => bodyOf(one))
  }
  const hear = (session: string, type: string, at: number) => recorder.heard({ type: `session.${type}`, created: at, data: { sessionID: session } })
  return { store, told, recorder, send, hear }
}
const shapeOf = ({ records }: Told) => records.map(({ at, keep, tail, why }) => [at, keep, tail.length, ...(why === undefined ? [] : [why])])

describe('the records of a session', () => {
  test('are saved as requests leave, each going on from the last', async () => {
    const { recorder, send, told, store } = kit()
    await send('ses_a', plan(1), 1000)
    await send('ses_b', plan(1), 1500)
    await send('ses_a', plan(3), 2000)
    const { records, shared, isMore } = await recorder.records({ session: 'ses_a' })
    expect(records.map(({ at, keep, tail, why }) => [at, keep, tail.map(one => one.id), why])).toEqual([[1000, 0, ['msg_0'], undefined], [2000, 1, ['msg_1', 'msg_2'], undefined]])
    expect(shared.map(([hash]) => hash).sort()).toEqual([records[0]!.tools, records[0]!.system].sort())
    expect([told, isMore, store.under('shared/')]).toEqual([[['ses_a', 1000], ['ses_b', 1500], ['ses_a', 2000]], false, 2])
  })

  test('are told from a moment on, without what is known already', async () => {
    const { recorder, send } = kit()
    await send('ses_a', plan(1), 1000)
    await send('ses_a', plan(3, 'Be brief, please.'), 2000)
    const [first] = (await recorder.records({ session: 'ses_a' })).records
    const { records, shared } = await recorder.records({ session: 'ses_a', after: 1000, known: [first!.tools, first!.system] })
    expect([records.map(one => one.at), shared.map(([hash, value]) => [hash, value])]).toEqual([[2000], [[records[0]!.system, [{ text: 'Be brief, please.' }]]]])
    expect(await recorder.records({ session: 'ses_a', after: 2000 })).toEqual({ records: [], shared: [], isMore: false })
  })

  test('come a page at a time', async () => {
    const { recorder, send } = kit()
    for (let count = 1; count <= 230; count++) await send('ses_a', plan(1), count)
    const page = await recorder.records({ session: 'ses_a' })
    const rest = await recorder.records({ session: 'ses_a', after: page.records.at(-1)!.at })
    expect([page.records.length, page.isMore, rest.records.length, rest.isMore, rest.records.at(-1)!.at]).toEqual([200, true, 30, false, 230])
  })

  test('hold what the request held once it had left, not what was planned at first', async () => {
    const one = plan(1)
    // Another plugin's hook runs after this one's, before the request is sent.
    const { recorder } = kit({ settled: async () => { one.messages = [...one.messages, { role: 'user', content: [{ type: 'text', text: 'And this, says another plugin' }] }] } })
    recorder.planned('ses_a', one, 1000)
    await recorder.left('ses_a', () => bodyOf(one))
    const { records } = await recorder.records({ session: 'ses_a' })
    expect([records[0]!.why, records[0]!.tail.map(sent => sent.id)]).toEqual([undefined, ['msg_0', undefined]])
  })

  test('are one for a request that is sent again, and say so when none was seen leaving', async () => {
    const { recorder, send, hear } = kit()
    await send('ses_a', plan(1), 1000)
    await recorder.left('ses_a', () => bodyOf(plan(1)))
    recorder.planned('ses_a', plan(3), 2000)
    await hear('ses_a', 'step.ended', 1900)
    expect((await recorder.records({ session: 'ses_a' })).records.length).toBe(1)
    await hear('ses_a', 'step.ended', 2100)
    const { records } = await recorder.records({ session: 'ses_a' })
    expect(records.map(one => one.why)).toEqual([undefined, 'opencode did not show what it sent'])
    // One that came to nothing before it left is no request.
    recorder.planned('ses_a', plan(5), 3000)
    await hear('ses_a', 'step.failed', 3100)
    await hear('ses_a', 'step.ended', 3200)
    expect((await recorder.records({ session: 'ses_a' })).records.length).toBe(2)
  })

  test('go on after a body that cannot be read, or a store that is full', async () => {
    const { recorder, send, store } = kit()
    await send('ses_a', plan(1), 1000)
    recorder.planned('ses_a', plan(3), 2000)
    await recorder.left('ses_a', () => JSON.parse('<html>'))
    store.isFull = true
    await send('ses_a', plan(5), 3000)
    store.isFull = false
    await send('ses_a', plan(7), 4000)
    const { records } = await recorder.records({ session: 'ses_a' })
    expect(records.map(({ at, keep, tail, why }) => [at, keep, tail.length, why?.slice(0, 29)])).toEqual([[1000, 0, 1, undefined], [2000, 0, 0, 'the request could not be read'], [4000, 0, 7, undefined]])
  })

  test('go on from the last one after the plugin was set up anew', async () => {
    const { recorder, send, store } = kit()
    const shapes = async () => shapeOf(await recorder.records({ session: 'ses_a' }))
    await send('ses_a', plan(1), 1000)
    await send('ses_a', plan(5), 2000)
    // Two messages were taken back.
    await send('ses_a', plan(3), 3000)
    await kit({ store }).send('ses_a', plan(5), 4000)
    // So does a request that holds only what is new, while the provider has the rest.
    const sendNew = async (one: Planned, at: number) => {
      const { recorder } = kit({ store })
      recorder.planned('ses_a', one, at)
      await recorder.left('ses_a', () => ({ previous_response_id: 'resp_1', messages: bodyOf(one).messages.slice(-1) }))
    }
    await sendNew(plan(7), 5000)
    expect(await shapes()).toEqual([[1000, 0, 1], [2000, 1, 4], [3000, 3, 0], [4000, 3, 2], [5000, 5, 2]])
    // Where some are missing, they start over.
    store.values.delete([...store.values.keys()].find(key => key.startsWith('request/ses_a/'))!)
    await sendNew(plan(9), 6000)
    await send('ses_a', plan(9), 7000)
    expect((await shapes()).slice(-2)).toEqual([[6000, 0, 9, 'opencode sent only what is new since a request that was not seen'], [7000, 3, 6]])
  })

  test('are in order even if two requests leave at the same time', async () => {
    const { recorder, send } = kit()
    await Promise.all([send('ses_a', plan(1), 1000), send('ses_a', plan(3), 1000)])
    const { records } = await recorder.records({ session: 'ses_a' })
    expect(records.map(({ at, keep, tail }) => [at, keep, tail.length])).toEqual([[1000, 0, 1], [1001, 1, 2]])
  })
})

test('requests in quick succession wait at the same time, not one after the other', async () => {
  const waits: (() => void)[] = []
  const { recorder } = kit({ settled: () => new Promise<void>(done => waits.push(done)) })
  const saved = [1, 2, 3].map(nth => {
    recorder.planned('ses_a', plan(nth), nth * 1000)
    return recorder.left('ses_a', () => bodyOf(plan(nth)))
  })
  expect(waits.length).toBe(3)
  for (const done of waits.reverse()) done()
  await Promise.all(saved)
  expect((await recorder.records({ session: 'ses_a' })).records.map(one => one.at)).toEqual([1000, 2000, 3000])
})

describe('what is kept', () => {
  test('goes 30 days after the last request, or with the session', async () => {
    const { recorder, send, store } = kit()
    const start = 1000 * DAY
    await send('ses_old', plan(1, 'An old prompt'), start)
    await send('ses_long', plan(1, 'A prompt that changed since'), start)
    await send('ses_long', plan(3), start + 29 * DAY)
    await send('ses_gone', plan(1), start + 29 * DAY)
    const kept = () => [store.under('request/ses_old'), store.under('request/ses_long'), store.under('request/ses_gone'), store.under('session/'), store.under('shared/')]
    expect(kept()).toEqual([1, 2, 1, 3, 4])
    // What is in use stays young.
    const ages = [...store.values].flatMap(([key, value]) => (key.startsWith('shared/') ? [(JSON.parse(value).at - start) / DAY] : []))
    expect(ages.sort((a, b) => a - b)).toEqual([0, 0, 29, 29])
    await recorder.clean(start + 30 * DAY)
    expect(kept()).toEqual([1, 2, 1, 3, 4])
    await recorder.clean(start + 31 * DAY)
    // The prompt that a longer session once had stays with it.
    expect(kept()).toEqual([0, 2, 1, 2, 3])
    await recorder.forget('ses_gone')
    expect(kept()).toEqual([0, 2, 0, 1, 3])
    // A session taken up again starts anew.
    await send('ses_old', plan(3), start + 32 * DAY)
    expect(shapeOf(await recorder.records({ session: 'ses_old' }))).toEqual([[start + 32 * DAY, 0, 3]])
  })

  test('goes when a session is deleted, with what is just leaving, and one failure stays one', async () => {
    const { send, store, hear } = kit()
    await send('ses_a', plan(1), 1000)
    const leaving = send('ses_a', plan(3), 2000)
    await hear('ses_a', 'deleted', 2100)
    await leaving
    expect([store.under('request/'), store.under('session/')]).toEqual([0, 0])
    await send('ses_b', plan(1), 3000)
    store.isLocked = true
    await hear('ses_b', 'deleted', 3100)
    expect(store.under('request/')).toBe(1)
    store.isLocked = false
    await hear('ses_b', 'deleted', 3200)
    expect(store.under('request/')).toBe(0)
  })
})
