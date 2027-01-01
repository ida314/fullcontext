import { describe, expect, test } from 'claude-code/testing'

import { isWriting } from '../opencode/stored.ts'
import type { Stored } from '../opencode/stored.ts'
import { Watch } from '../opencode/watch.ts'
import type { Host } from '../opencode/watch.ts'
import type { Source } from '../src/parts.ts'
import { segmentOf } from '../src/segment.ts'
import { idOf } from '../src/texts.ts'
import { Session, asTold } from './opencode-session.ts'

const NOTES = 'Heron: grey, stands still.\n'.repeat(40)

/** opencode around one session, with a clock that stands still until it is told to go on. */
class Desk {
  now = Date.parse('2026-12-31T12:00:00Z')
  /** Messages the terminal holds at most, and how many of the last ones it was not told of yet. */
  holds = 20
  lags = 0
  /** Records that the server gives at once. */
  most = 200
  isSilent = false
  isBroken = false
  isShown = true
  asked = 0
  reads = 0
  /** The messages that were asked for one by one. */
  got: string[] = []
  undoneFrom: string | undefined
  private timers: { at: number; run: () => void }[] = []
  readonly session: Session
  readonly drawn: string[] = []
  readonly watch: Watch

  constructor(session: Session) {
    this.session = session
    const page = 3
    const host: Host = {
      now: () => this.now,
      later: (ms, run) => {
        const timer = { at: this.now + ms, run }
        this.timers.push(timer)
        return () => { this.timers = this.timers.filter(one => one !== timer) }
      },
      isShown: () => this.isShown,
      pages: async function* (this: Desk) {
        this.reads++
        if (this.isBroken) throw new Error('no connection')
        for (let from = 0; from < session.messages.length; from += page) yield session.messages.slice(from, from + page)
      }.bind(this),
      newest: () => session.messages.slice(0, session.messages.length - this.lags).slice(-this.holds).map(asTold),
      message: async (_, id) => {
        this.got.push(id)
        if (this.isBroken) throw new Error('no connection')
        return session.messages.find(message => message.id === id) ?? Promise.reject(new Error('not found'))
      },
      records: async ({ after = 0, known = [] }) => {
        this.asked++
        if (this.isSilent) throw new Error('no such method')
        const all = session.records.filter(record => record.at > after), records = all.slice(0, this.most)
        const hashes = records.flatMap(({ tools, system, tail }) => [tools, system, ...tail.flatMap(({ text }) => text ?? [])])
        return { records, shared: [...new Set(hashes)].filter(hash => !known.includes(hash)).map((hash): [string, unknown] => [hash, session.shared.get(hash)]), isMore: all.length > records.length }
      },
      known: () => ({ facts: { window: 200_000, threshold: 170_000, skillSources: {}, agent: 'opencode 2.5.1' }, sizes: new Map(), undoneFrom: this.undoneFrom }),
    }
    this.watch = new Watch('ses_1', host, () => this.drawn.push(this.state))
  }

  /** How many things are to happen later. */
  get planned(): number {
    return this.timers.length
  }

  get state(): string {
    const { snapshot } = this.watch
    return snapshot === undefined ? 'nothing' : snapshot.state === 'unavailable' ? `unavailable: ${snapshot.why}` : `${snapshot.state} ${Math.round(snapshot.used)}`
  }

  /** Lets so many milliseconds pass, and with them whatever was to happen later. */
  async pass(ms: number): Promise<void> {
    const until = this.now + ms
    for (;;) {
      this.timers.sort((a, b) => a.at - b.at)
      if (this.timers.length === 0 || this.timers[0]!.at > until) break
      const { at, run } = this.timers.shift()!
      this.now = Math.max(this.now, at)
      run()
      for (let turns = 0; turns < 50; turns++) await undefined
    }
    this.now = until
  }
}

async function turn(session: Session, question: string): Promise<void> {
  session.prompt(question)
  await session.step({ thinking: 'I should look at the notes first.', calls: [{ name: 'read', input: { path: '/home/me/notes/birds.md' }, output: NOTES }] })
  await session.step({ text: 'A heron.' })
  session.idle()
}

describe('a session on the screen', () => {
  test('is read once, then followed', async () => {
    const session = new Session(), desk = new Desk(session)
    for (const question of ['One?', 'Two?', 'Three?', 'Four?', 'Five?', 'Six?']) await turn(session, question)
    await desk.watch.refresh(true)
    expect(desk.state).toBe(`ready ${session.used}`)
    await turn(session, 'Seven?')
    await desk.watch.refresh(true)
    expect([desk.state, desk.reads, desk.asked, desk.watch.snapshot!.turn]).toEqual([`ready ${session.used}`, 1, 2, 7])
    // Without a new record there is nothing to ask for.
    await desk.watch.refresh()
    expect(desk.asked).toBe(2)
  })

  test('has all its records, which come a page at a time', async () => {
    const session = new Session(), desk = new Desk(session)
    for (let count = 0; count < 8; count++) await turn(session, `And number ${count}?`)
    desk.most = 5
    await desk.watch.refresh(true)
    expect([desk.state, desk.asked, desk.drawn.length]).toEqual([`ready ${session.used}`, 4, 1])
  })

  test('is read once where messages were taken back before, and nothing wrong is said meanwhile', async () => {
    const session = new Session()
    await turn(session, 'One?')
    const gone = session.prompt('Two?')
    await session.step({ text: 'No.' })
    session.messages = session.messages.filter(message => message.id < gone.id)
    await turn(session, 'Rather this?')
    const desk = new Desk(session), late = new Desk(session)
    await desk.watch.refresh(true)
    await desk.pass(20_000)
    expect([desk.drawn, desk.reads]).toEqual([[`ready ${session.used}`], 1])
    // The records can come later than the messages.
    late.isSilent = true
    await late.watch.refresh(true)
    late.isSilent = false
    await late.pass(20_000)
    expect(late.drawn).toEqual([`ready ${session.used}`])
  })

  test('is read anew when more happened than the terminal was told of', async () => {
    const session = new Session(), desk = new Desk(session)
    await turn(session, 'One?')
    await desk.watch.refresh(true)
    for (let count = 0; count < 8; count++) await turn(session, `And number ${count}?`)
    desk.now += 60_000
    await desk.watch.refresh(true)
    expect([desk.state, desk.reads]).toEqual([`ready ${session.used}`, 2])
  })

  test('waits for a message that a record is ahead of', async () => {
    const session = new Session(), desk = new Desk(session)
    await turn(session, 'One?')
    await desk.watch.refresh(true)
    const before = desk.state
    session.prompt('Two?')
    await session.request()
    desk.lags = 1
    await desk.watch.refresh(true)
    expect(desk.state).toBe(before)
    desk.lags = 0
    await desk.pass(200)
    expect([desk.watch.snapshot!.parts.at(-1)!.preview, desk.reads]).toEqual(['Two?', 1])
  })

  test('is read anew for a message the terminal is never told of', async () => {
    const session = new Session(), desk = new Desk(session)
    await turn(session, 'One?')
    await desk.watch.refresh(true)
    session.prompt('Two?')
    await session.request()
    desk.lags = 1
    await desk.watch.refresh(true)
    await desk.pass(2_500)
    expect([desk.watch.snapshot!.parts.at(-1)!.preview, desk.reads]).toEqual(['Two?', 2])
  })

  test('says that the order is not known, but holds the last drawing for a while', async () => {
    const session = new Session(), desk = new Desk(session)
    await turn(session, 'One?')
    await desk.watch.refresh(true)
    const before = desk.state
    session.prompt('Two?')
    await session.step({ text: 'No.' }, { isAway: true })
    await desk.watch.refresh()
    expect(desk.state).toBe(before)
    await desk.pass(8_100)
    expect(desk.state).toBe('unavailable: the last request is not on record, the next one will be')
    session.prompt('Three?')
    await session.step({ text: 'Yes.' })
    await desk.watch.refresh(true)
    expect(desk.state).toBe(`ready ${session.used}`)
  })

  test('says so at once in a session from before the plugin', async () => {
    const session = new Session(), desk = new Desk(session)
    session.prompt('One?')
    await session.step({ text: 'No.' }, { isAway: true })
    await desk.watch.refresh(true)
    expect(desk.drawn).toEqual(['unavailable: no request is on record yet, the next one will be'])
  })

  test('has patience with a server that is still starting, and says so if it never answers', async () => {
    const session = new Session(), desk = new Desk(session)
    await turn(session, 'One?')
    desk.isSilent = true
    await desk.watch.refresh(true)
    expect(desk.drawn).toEqual([])
    desk.isSilent = false
    await desk.pass(600)
    expect(desk.drawn).toEqual([`ready ${session.used}`])
    const other = new Desk(session)
    other.isSilent = true
    await other.watch.refresh(true)
    await other.pass(8_100)
    expect(other.state).toBe('unavailable: Full Context’s other half, in opencode’s server, does not answer')
    other.isSilent = false
    await other.pass(15_000)
    expect(other.state).toBe(`ready ${session.used}`)
  })

  test('asks a server that does not answer less and less, whatever else goes on', async () => {
    const session = new Session(), desk = new Desk(session)
    await turn(session, 'One?')
    desk.isSilent = true
    for (let second = 0; second < 120; second++) {
      await desk.watch.refresh()
      await desk.pass(1_000)
      expect(desk.planned).toBe(1)
    }
    expect([desk.asked < 16, desk.state.startsWith('unavailable: Full Context’s other half')]).toEqual([true, true])
    // Off the screen, it is at rest.
    const { asked } = desk
    desk.isShown = false
    await desk.pass(60_000)
    expect([desk.asked, desk.planned]).toEqual([asked, 0])
    desk.isShown = true
    await desk.watch.refresh()
    await desk.watch.refresh()
    expect(desk.asked).toBe(asked + 1)
    // Once it tells of a record, it does answer.
    desk.isSilent = false
    await desk.watch.refresh(true)
    expect(desk.state).toBe(`ready ${session.used}`)
  })

  test('says so when its messages cannot be read, and tries again', async () => {
    const session = new Session(), desk = new Desk(session)
    await turn(session, 'One?')
    desk.isBroken = true
    await desk.watch.refresh(true)
    expect(desk.drawn).toEqual(['unavailable: opencode’s messages could not be read (no connection)'])
    desk.isBroken = false
    await desk.pass(15_000)
    expect([desk.state, desk.planned]).toEqual([`ready ${session.used}`, 0])
  })

  test('shows a prompt that waited where it was delivered, and drops one taken back', async () => {
    const session = new Session(), desk = new Desk(session)
    await turn(session, 'One?')
    session.prompt('Two?')
    await session.step({ calls: [{ name: 'read', input: { path: 'a.md' }, output: NOTES }] })
    const late = session.prompt('Hurry')
    await desk.watch.refresh(true)
    // It was typed before the next reply, and delivered after it.
    session.messages.pop()
    await session.step({ calls: [{ name: 'read', input: { path: 'b.md' }, output: NOTES }] })
    session.messages.push(late)
    await session.step({ text: 'Done.' })
    await desk.watch.refresh(true)
    expect([desk.state, desk.watch.snapshot!.parts.slice(-4).map(one => one.kind)]).toEqual([`ready ${session.used}`, ['call', 'output', 'user', 'reply']])
    desk.undoneFrom = late.id
    await desk.watch.refresh()
    expect(desk.watch.snapshot!.parts.slice(-2).map(one => one.kind)).toEqual(['call', 'output'])
  })
})

test('a compaction is looked up once: the terminal is not told which messages go along with its summary', async () => {
  const session = new Session(), desk = new Desk(session)
  await turn(session, 'One?')
  await desk.watch.refresh(true)
  const first = session.prompt('And which of them lands? '.repeat(40))
  await session.step({ text: 'The heron does. '.repeat(40) })
  await desk.watch.refresh(true)
  const done = session.store('compaction', { status: 'completed', reason: 'manual', summary: '## Goal\nTo list birds.', metadata: { keepID: first.id } })
  for (let look = 0; look < 3; look++) {
    await desk.watch.refresh()
    const { snapshot } = desk.watch
    const [summary] = snapshot!.parts.slice(-1)
    expect([snapshot!.state, summary!.kind, summary!.est > 400, snapshot!.compaction!.hasNewest, desk.got]).toEqual(['forecast', 'summary', true, true, [done.id]])
  }

  session.prompt('Go on')
  await session.step({ text: 'There are two.' })
  await desk.watch.refresh(true)
  expect([desk.state, desk.watch.snapshot!.compaction!.hasNewest, desk.got]).toEqual([`ready ${session.used}`, true, [done.id]])
  const source = desk.watch.snapshot!.parts.find(one => one.kind === 'summary')!.source as Source
  expect([...(await desk.watch.read([source])).values()]).toEqual(['## Goal\nTo list birds.\n\n(With this summary, opencode sent the newest messages from before it once more, as text.)'])

  // Where that fails, there is the summary alone.
  desk.isBroken = true
  desk.got = []
  const next = session.store('compaction', { status: 'completed', reason: 'auto', summary: 'Birds.' })
  await desk.watch.refresh()
  const { snapshot: after } = desk.watch
  expect([after!.state, after!.parts.at(-1)!.est < 10, after!.compaction!.hasNewest, desk.got]).toEqual(['forecast', true, false, [next.id]])
  desk.isBroken = false
  expect([...(await desk.watch.read([{ at: next.id, size: 0, list: 'content', index: 0 }])).values()]).toEqual(['Birds.'])
})

test('the model writes until its reply has come in, or the session rests', () => {
  const at = (type: string, time: Partial<Stored['time']> = {}) => isWriting({ id: 'msg_1', type, time: { created: 1, ...time } })
  expect([at('user'), at('assistant'), at('assistant', { streamed: 2 }), at('assistant', { completed: 2 }), at('idle'), isWriting(undefined)]).toEqual([true, true, false, false, false, false])
})

describe('the texts of a segment', () => {
  test('come from the records and from opencode’s messages', async () => {
    const session = new Session(), desk = new Desk(session)
    await turn(session, 'One?')
    await desk.watch.refresh(true)
    const { snapshot } = desk.watch
    const pieces = snapshot!.parts.flatMap(part => segmentOf({ kind: part.kind, slices: [{ part, start: 0, tokens: part.size }] }, snapshot!, 80).pieces)
    expect(pieces.every(piece => piece.source !== undefined)).toBe(true)
    const texts = await desk.watch.read(pieces.map(piece => piece.source!))
    const said = pieces.map(({ source }) => texts.get(idOf(source!))!)
    expect([said.length > 20, said.filter(text => text.startsWith('(')), said.at(-1), said.at(-2)]).toEqual([true, [], 'A heron.', NOTES.trimEnd()])
    // A message that is gone is said to be.
    session.messages = session.messages.filter((message: Stored) => message.type !== 'user')
    const user = pieces.find(piece => piece.head.kind === 'user')!
    expect([...(await desk.watch.read([user.source!])).values()]).toEqual(['(opencode no longer has this text.)'])
  })
})
