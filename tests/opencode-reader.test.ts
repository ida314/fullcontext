import { describe, expect, test } from 'claude-code/testing'

import { limitsOf, pricesOf, rateName } from '../opencode/prices.ts'
import type { ModelFacts } from '../opencode/prices.ts'
import { Reader } from '../opencode/reader.ts'
import { toolboxParts } from '../opencode/shape.ts'
import { blocksIn, partsIn } from '../opencode/stored.ts'
import { sizeOf } from '../src/account.ts'
import { about, costSoFar, describe as say } from '../src/detail.ts'
import { costOf, driftOf, requestCost } from '../src/money.ts'
import { summary } from '../src/pane.ts'
import type { Part, Source } from '../src/parts.ts'
import { snapshotOf } from '../src/snapshot.ts'
import type { Facts } from '../src/snapshot.ts'
import { textIn } from '../src/texts.ts'
import { CATALOG, Session, asTold, counted } from './opencode-session.ts'

const NOTES = '# Birds\n\n- Heron: grey, stands still\n- Swift: never lands\n'.repeat(60)
const THOUGHT = 'The person wants to know which birds are in the notes, so I should read them first. '.repeat(14)
const AFTERTHOUGHT = 'Two birds are listed, over and over. '.repeat(12)
const MODEL: ModelFacts = {
  id: 'model-1', providerID: 'made-up', name: 'Model One', limit: { context: 200_000 },
  cost: [{ input: 2, output: 10, cache: { read: 0.2, write: 0 } }, { tier: { size: 100_000 }, input: 4, output: 20, cache: { read: 0.4, write: 0 } }],
}
const FACTS: Facts = { ...limitsOf(MODEL), skillSources: {}, forecast: [] }

/** Reads a session from its start, or with every step as it comes. */
const read = (session: Session, reader = new Reader()) => {
  reader.update(session.messages, session.records, session.shared)
  return reader
}
const total = (parts: readonly Part[]) => Math.round(parts.reduce((sum, one) => sum + sizeOf(one), 0))
const kindsOf = (parts: readonly Part[]) => parts.map(one => one.kind).join(' ')
const SETUP = 'tools mcp system system context memory skills tools mcp tools mcp'

/** A question, a look at two files, an answer. */
async function turn(session: Session, question = 'Which birds are in my notes?'): Promise<void> {
  session.prompt(question)
  await session.step({ thinking: THOUGHT, text: 'I will look.', calls: [{ name: 'read', input: { path: '/home/me/notes/birds.md' }, output: NOTES }, { name: 'shell', input: { command: 'ls *.txt' }, error: 'No such file' }] })
  await session.step({ thinking: AFTERTHOUGHT, text: 'A heron and a swift.' })
  session.idle()
}

describe('a session of opencode', () => {
  test('is held in the order sent, and adds up to what opencode counted', async () => {
    const session = new Session()
    await turn(session)
    const reader = read(session)
    expect([reader.fault, reader.refits, reader.unmatched, reader.workedOut]).toEqual([undefined, 0, 0, 0])
    const parts = reader.parts()
    expect(kindsOf(parts)).toBe(`${SETUP} user thinking reply call call output output thinking reply`)
    expect([total(parts), reader.tokens, reader.replyCount()]).toEqual([session.used, session.used, 2])
    expect(parts.slice(11).map(say)).toEqual([
      'You: Which birds are in my notes?', `Thinking · ${THOUGHT.slice(0, 90)}`, 'Model: I will look.', 'Call read · /home/me/notes/birds.md', 'Call shell · ls *.txt',
      'read · /home/me/notes/birds.md', 'shell (failed) · ls *.txt', `Thinking · ${AFTERTHOUGHT.slice(0, 90)}`, 'Model: A heron and a swift.',
    ])
    expect(parts.slice(11).every(one => one.turn === 1)).toBe(true)
  })

  test('comes out the same read at once or step by step', async () => {
    const session = new Session(), steps = new Reader()
    let seen = 0
    const follow = () => {
      steps.update(session.messages.slice(-4), session.records.slice(seen), session.shared)
      seen = session.records.length
    }
    for (const question of ['Which birds are in my notes?', 'And which of them lands?', 'Thanks. Anything else?']) {
      session.prompt(question)
      await session.request()
      follow()
      session.reply({ thinking: THOUGHT, calls: [{ name: 'read', input: { path: '/home/me/notes/birds.md' }, output: NOTES }] })
      follow()
      await session.step({ text: 'A heron and a swift.' })
      follow()
      session.idle()
    }
    const whole = read(session)
    const told = (reader: Reader) => reader.parts().map(one => [one.kind, say(one), one.turn, Math.round(one.size)])
    expect(told(steps)).toEqual(told(whole))
    expect([steps.turn, total(steps.parts()), costOf([steps.all], pricesOf([MODEL]).table)]).toEqual([3, session.used, costOf([whole.all], pricesOf([MODEL]).table)])
  })

  test('has its tools set apart, unless the model is known to read them first', async () => {
    for (const [model, isApart] of [['made-up/model-1', true], ['anthropic/claude-opus-5-6', undefined], ['openrouter/anthropic/claude-sonnet-5.6', undefined]] as const) {
      const session = new Session({ model })
      await turn(session)
      const [tools, server, system] = read(session).parts()
      expect([tools!.label, tools!.isApart, server!.label, server!.isApart, system!.isApart]).toEqual(['Tools', isApart, 'bird books', isApart, undefined])
      expect(server!.items!.map(item => [item.name, item.note])).toEqual([['find', 'bird books']])
    }
  })

  test('has the prompt in its sections, files, skills and servers', async () => {
    const session = new Session()
    await turn(session)
    const named = read(session).parts().slice(2, 11).map(one => [one.kind, one.label, ...(one.items ?? []).filter(item => !item.isOpening).map(item => item.name)])
    expect(named).toEqual([
      ['system', 'System prompt', 'Identity', 'Harness', 'Communication'], ['system', 'System prompt', 'Your Model'], ['context', 'Date'],
      ['memory', 'Instruction files', '/home/me/.config/opencode/AGENTS.md', '/home/me/notes/AGENTS.md'], ['skills', 'Skill listing', 'sketch', 'sort'],
      ['tools', 'Code mode', 'How to use code mode'], ['mcp', 'bird books', 'find', 'list-all'], ['tools', 'Code mode', 'count'], ['mcp', 'Server instructions', 'bird books'],
    ])
  })

  test('tells where the words of each part are, as they were sent', async () => {
    const session = new Session()
    session.prompt('Look at this', { skills: [{ id: 'sketch', name: 'sketch', text: 'Draw it with a pencil.' }], files: [{ name: 'list.txt', mime: 'text/plain', data: btoa('heron, swift'), source: { type: 'inline' } }] })
    await session.step({ thinking: THOUGHT, text: 'I see.' })
    const parts = read(session).parts()
    const wordsOf = ({ at, list, index, from, to }: Source): string => {
      const [store, hash] = String(at).split('/')
      if (hash !== undefined) {
        const value = session.shared.get(hash) as any
        return textIn(store === 'tools' ? value.tools[index] : { type: 'text', text: value[index].text }, { list, from, to })
      }
      const { content, results } = blocksIn(session.messages.find(message => message.id === at)!)
      return textIn((list === 'results' ? results : content)[index]!, { list, from, to })
    }
    const words = parts.flatMap(one => (one.items?.every(item => item.source) ? one.items.map(item => wordsOf(item.source as Source)) : [wordsOf(one.source as Source)]))
    expect(words.slice(-5)).toEqual(['Draw it with a pencil.', 'Look at this', 'heron, swift', THOUGHT.trim(), 'I see.'])
    expect(words.find(text => text.startsWith('Instructions from: /home/me/notes'))).toBe('Instructions from: /home/me/notes/AGENTS.md\nThese are notes on birds. Keep them sorted by name.')
    expect(words[0]!.startsWith('Reads a file.')).toBe(true)
    expect(parts.slice(11, 14).map(one => [one.kind, one.preview ?? one.label])).toEqual([['skills', 'Loaded: sketch'], ['user', 'Look at this'], ['user', 'Attached: list.txt']])
  })

  test('shows a reply as it comes, and once it is done in the size it was counted as', async () => {
    const session = new Session(), reader = new Reader()
    session.prompt('Hello')
    await session.request()
    const whole = session.reply({ thinking: THOUGHT, text: 'Hello to you.' })
    const { finish, tokens, cost, ...rest } = whole
    const part = { ...rest, time: { created: whole.time.created }, content: [{ ...whole.content[0], text: THOUGHT.slice(0, 200) }] }
    reader.update([session.messages[0]!, part], session.records, session.shared)
    expect([kindsOf(reader.parts()), reader.current!.total]).toEqual([`${SETUP} user thinking`, undefined])
    reader.update([session.messages[0]!, whole], [], session.shared)
    expect([kindsOf(reader.parts()), total(reader.parts())]).toEqual([`${SETUP} user thinking reply`, session.used])
  })

  test('has a share of the reply for its thoughts, where the provider does not count them apart', async () => {
    const session = new Session({ model: 'anthropic/claude-opus-5-6' })
    session.prompt('Hello')
    await session.step({ thinking: THOUGHT, text: 'Hello to you. '.repeat(10), isLumped: true })
    const [thought, reply] = read(session).parts().slice(-2)
    expect([Math.round(thought!.size + reply!.size), thought!.size > 4 * reply!.size, thought!.isExact]).toEqual([counted(THOUGHT) + counted('Hello to you. '.repeat(10)), true, false])
  })

  for (const isNaming of [false, true]) test(`has notes of opencode’s own${isNaming ? ' by their names' : ''}, and files it loaded on the way`, async () => {
    const session = new Session({ isNaming })
    await turn(session)
    session.store('system', { text: CATALOG, metadata: { instructionSources: ['core/codemode'] } })
    session.store('system', { text: "Today's date is now: Fri Jan 01 2027", metadata: { instructionSources: ['core/date'] } })
    session.store('synthetic', { text: 'Instructions from: /home/me/notes/old/AGENTS.md\nOld notes.', description: 'Loaded old/AGENTS.md', metadata: { instruction: { paths: ['/home/me/notes/old/AGENTS.md'] } } })
    session.store('synthetic', { text: '<background-result kind="shell">done</background-result>', metadata: { source: 'shell', state: 'completed' } })
    await session.step({ text: 'Noted.' })
    const reader = read(session)
    expect(reader.parts().slice(-4).map(say)).toEqual([
      "Date · Today's date is now: Fri Jan 01 2027", 'Instruction files and memory: /home/me/notes/old/AGENTS.md', 'shell · In the background: done', 'Model: Noted.',
    ])
    expect(kindsOf(reader.parts().slice(-7))).toBe('tools mcp tools context memory output reply')
    expect([reader.unmatched, total(reader.parts())]).toEqual([0, session.used])
    // The terminal is told less of them, which is enough.
    const told = new Reader()
    told.update(session.messages.map(asTold), session.records, session.shared)
    expect(told.parts().map(say)).toEqual(reader.parts().map(say))
  })

  test('has the files that a note on changed instructions is about, in each of opencode’s wordings', async () => {
    const session = new Session(), path = '/home/me/my notes/AGENTS.md'
    await turn(session)
    const notes = [`The instructions from ${path} changed. Here's the diff:\n\`\`\`diff\n-Keep to birds.\n+Keep to herons.\n\`\`\``, `The instructions from ${path} no longer apply.`, `The instructions changed:\nInstructions from: ${path}\nKeep to swifts.`]
    for (const text of notes) session.store('system', { text, metadata: { instructionSources: ['core/instructions'] } })
    await session.step({ text: 'Noted.' })
    expect(read(session).parts().slice(-4).map(say)).toEqual([...notes.map(() => `Instruction files and memory: ${path}`), 'Model: Noted.'])
  })

  test('has one note for several changes, which names them all', async () => {
    const session = new Session()
    await turn(session)
    session.store('system', { text: 'You plan, and change nothing.\n\nInstructions from: /home/me/notes/AGENTS.md\nKeep to birds.', metadata: { instructionSources: ['core/agent', 'core/instructions', 'core/cwd-instructions'] } })
    await session.step({ text: 'Noted.' })
    expect(read(session).parts().slice(-2).map(say)).toEqual(['Instructions of the agent in use, Instruction files · You plan, and change nothing. Instructions from: /home/me/notes/AGENTS.md Keep to birds.', 'Model: Noted.'])
  })
})

describe('notes that say the same', () => {
  for (const isNaming of [false, true]) test(`are each in their own place${isNaming ? ', by their names' : ''}`, async () => {
    const session = new Session({ isNaming }), steps = new Reader()
    const notes: string[] = []
    for (const question of ['One?', 'Two?', 'Three?']) {
      session.prompt(question)
      notes.push(session.store('system', { text: 'The files are open for writing again.' }).id)
      const seen = session.records.length
      await session.step({ text: 'A heron.' })
      steps.update(session.messages, session.records.slice(seen), session.shared)
    }
    for (const reader of [steps, read(session)]) {
      expect(reader.parts().filter(one => one.label === 'Note from the agent').map(one => one.source!.at)).toEqual(notes)
      expect([reader.unmatched, total(reader.parts())]).toEqual([0, session.used])
    }
  })
})

test('a note that opencode no longer has is still shown with its words', async () => {
  const session = new Session(), reader = new Reader()
  session.prompt('Which birds are in my notes?')
  session.store('system', { text: 'The files are open for writing again.' })
  await session.step({ text: 'A heron.' })
  reader.update(session.messages.filter(message => message.type !== 'system'), session.records, session.shared)
  expect(reader.parts().slice(-3).map(say)).toEqual(['You: Which birds are in my notes?', 'Note from the agent · The files are open for writing again.', 'Model: A heron.'])
})

describe('thoughts that are sent back', () => {
  for (const forgets of ['nothing', 'earlier', 'all'] as const) {
    test(`stay in the window as the provider counts them: it leaves out ${forgets}`, async () => {
      const session = new Session({ forgets })
      for (const question of ['Which birds are in my notes?', 'And which of them lands?', 'Is there a third?']) await turn(session, question)
      session.prompt('Thanks')
      await session.request()
      session.reply({ text: 'You are welcome.' })
      const reader = read(session)
      const thoughts = reader.parts().filter(one => one.kind === 'thinking')
      expect([thoughts.length, total(reader.parts())]).toEqual([forgets === 'nothing' ? 6 : 0, session.used])
      // What a tool gave back is as large as the provider has it, give or take what the estimate is off by.
      const outputs = reader.parts().filter(one => one.kind === 'output' && one.tool === 'read')
      for (const one of outputs) expect(Math.abs(one.size / counted(NOTES) - 1) < 0.12).toBe(true)
    })
  }
})

test('small differences do not pass for thoughts that were dropped', async () => {
  // A reply that is some tokens shorter once it is sent back, after a prompt of a few words.
  const session = new Session()
  for (const question of ['Hello', 'And?', 'More?', 'Thanks']) {
    session.prompt(question)
    await session.step({ thinking: 'Something short to begin with, as thoughts often are.', text: 'Well.' })
    session.messages.at(-1)!.tokens.output += 14
  }
  const kinds = read(session).parts().slice(11).map(one => one.kind)
  expect(kinds.filter(kind => kind === 'thinking').length).toBe(4)
})

describe('what happens to a session', () => {
  test('a compaction: until the next request the parts to come are a forecast, then it starts with the summary', async () => {
    const session = new Session()
    await turn(session)
    const used = session.used
    session.store('compaction', { status: 'completed', reason: 'manual', summary: '## Goal\nTo list birds.\n\n## Done\nTwo of them are listed.' })
    const reader = read(session)
    const snapshot = snapshotOf(reader, { ...FACTS, forecast: reader.forecast() }, undefined, undefined, session.time)
    expect([snapshot.state, kindsOf(snapshot.parts)]).toEqual(['forecast', 'tools tools mcp mcp system context memory skills summary'])
    expect(snapshot.parts.filter(one => one.isApart).map(one => one.kind)).toEqual(['tools', 'mcp'])
    expect([Math.round(reader.compaction!.before!), reader.compaction!.after]).toEqual([used, undefined])
    session.prompt('Go on')
    const seen = session.records.length
    await session.step({ text: 'There are two.' })
    reader.update(session.messages, session.records.slice(seen), session.shared)
    expect([reader.isStale, kindsOf(reader.parts()), total(reader.parts())]).toEqual([false, `${SETUP} summary user reply`, session.used])
    expect([Math.round(reader.compaction!.before!), reader.compaction!.after, reader.compaction!.headings]).toEqual([used, reader.current!.total, ['Goal', 'Done']])
    // Read from the start, it is the same.
    const again = read(session)
    expect([again.isStale, again.compaction!.before, again.compaction!.after]).toEqual([false, reader.compaction!.before, reader.compaction!.after])
  })

  test('a compaction that sends the newest messages once more with its summary: the forecast has them too, and so has the card', async () => {
    const session = new Session()
    await turn(session, 'Before all of this')
    const first = session.prompt('Which of them lands? '.repeat(30), { files: [{ name: 'heron.png', mime: 'image/png', data: 'aGVyb24=' }] })
    await session.step({ thinking: THOUGHT, text: 'I will look again. '.repeat(20), calls: [{ name: 'read', input: { path: '/home/me/notes/birds.md' }, output: NOTES }] })
    session.store('system', { text: CATALOG.repeat(4), metadata: { instructionSources: ['core/codemode'] } })
    await session.step({ text: 'The heron does. '.repeat(20) })
    // Of these none goes along: a prompt that is taken back, and the summary before.
    const wrong = session.prompt('Draw all of them. '.repeat(200))
    const reader = read(session)
    session.messages = session.messages.filter(message => message !== wrong)
    session.store('shell', { command: 'cat birds.md', output: { output: NOTES, size: NOTES.length } })
    session.store('compaction', { status: 'completed', reason: 'auto', summary: '- A bird\n'.repeat(400) })
    const done = session.store('compaction', { status: 'completed', reason: 'manual', summary: '## Goal\nTo list birds.', metadata: { keepID: first.id } })
    read(session, reader)
    const { tokens } = reader.forecast().at(-1)!
    session.prompt('Go on. '.repeat(200))
    expect(read(session, reader).forecast().at(-1)!.tokens).toBe(tokens)
    const note = 'With it go the newest messages from before, once more as text'
    const cardOf = () => about('summary', snapshotOf(reader, { ...FACTS, forecast: reader.forecast() }, undefined, undefined, session.time)).map(line => line.text)
    expect(cardOf()).toContain(note)
    await session.step({ text: 'There are two.' })
    const sent = session.sizes.find(one => one.name === 'user')!.tokens
    expect([tokens > sent * 0.8, tokens < sent * 1.2, tokens > 500]).toEqual([true, true, true])
    reader.update(session.messages, session.records.slice(-1), session.shared)
    expect([kindsOf(reader.parts()), total(reader.parts()), reader.ahead]).toEqual([`${SETUP} summary user reply`, session.used, undefined])
    expect(cardOf()).toContain(note)
    // Without the pointer there is the summary alone, and nothing is said of them.
    const alone = new Reader()
    alone.update(session.messages.slice(0, -2).map(asTold), session.records.slice(0, -1), session.shared)
    expect([alone.ahead, alone.forecast().at(-1)!.tokens < 20, alone.compaction!.hasNewest]).toEqual([done.id, true, false])
  })

  for (const isNaming of [false, true]) test(`a compaction by the provider: what it left is known by kind and size${isNaming ? ', and the last of it by name' : ''}`, async () => {
    const session = new Session({ isNaming })
    await turn(session)
    const kept = { role: 'user', content: [{ type: 'text', text: 'Which birds are in my notes?' }] }
    const summary = { role: 'assistant', content: [{ type: 'compaction', provider: 'made-up', id: 'cmp_1', encrypted: 'c2VhbGVk'.repeat(90) }] }
    session.store('compaction', { status: 'completed', reason: 'auto', summary: '', native: { messages: [kept, summary] } })
    session.prompt('Go on')
    await session.step({ text: 'There are two.' })
    const reader = read(session)
    expect(reader.parts().slice(11).map(one => [one.kind, one.label])).toEqual([['summary', 'Kept by the compaction'], ['summary', 'Compaction summary'], ['user', 'Message'], ['reply', 'Reply']])
    expect([reader.fault, reader.unmatched, total(reader.parts())]).toEqual([undefined, 0, session.used])
  })

  test('messages taken back are gone from the window at once', async () => {
    const session = new Session()
    await turn(session)
    const before = session.used
    const question = session.prompt('Draw them')
    await session.step({ text: 'Here is a drawing: ~<>' })
    const reader = read(session)
    reader.update(session.messages, [], session.shared, question.id)
    expect([kindsOf(reader.parts()).endsWith('thinking reply'), Math.abs(total(reader.parts()) - before) < 3, reader.replyCount(), reader.fault]).toEqual([true, true, 0, undefined])
    reader.update(session.messages, [], session.shared)
    expect([total(reader.parts()), reader.replyCount()]).toEqual([session.used, 1])
    // For good, once the next prompt is sent.
    session.messages = session.messages.filter(message => message.id < question.id)
    session.prompt('Rather not')
    const seen = session.records.length
    await session.step({ text: 'All right.' })
    reader.update(session.messages, session.records.slice(seen), session.shared)
    expect([reader.parts().slice(-2).map(say), total(reader.parts())]).toEqual([['You: Rather not', 'Model: All right.'], session.used])
    // Read from the start, the records name messages that opencode no longer has.
    const anew = read(session)
    expect([anew.fault, anew.unmatched, anew.parts().map(say), total(anew.parts())]).toEqual([undefined, 0, reader.parts().map(say), session.used])
    // What they cost is gone with them.
    expect([reader.unrecorded, anew.unrecorded]).toEqual([0, 1])
  })

  test('of a longer turn that was taken back, the cost is worked out from the requests that are on record, but for the last', async () => {
    const session = new Session()
    await turn(session)
    const from = session.messages.length
    await turn(session, 'Draw them')
    session.messages = session.messages.slice(0, from)
    session.prompt('Thanks')
    await session.step({ text: 'Gladly.' })
    const reader = read(session)
    expect([reader.requests, reader.workedOut, reader.unrecorded, total(reader.parts())]).toEqual([5, 1, 1, session.used])
  })

  test('a request that fails and is sent again counts once', async () => {
    const session = new Session()
    session.prompt('Which birds are in my notes?')
    await session.step({ error: 'Too many requests' })
    await session.step({ text: 'A heron.' })
    const reader = read(session)
    expect([reader.requests, reader.workedOut, reader.parts().slice(-2).map(say), total(reader.parts())]).toEqual([1, 0, ['You: Which birds are in my notes?', 'Model: A heron.'], session.used])
    session.prompt('And which of them lands?')
    await session.step({ error: 'Stopped' })
    await turn(session, 'Thanks')
    expect([read(session).unrecorded, read(session).workedOut, total(read(session).parts())]).toEqual([0, 0, session.used])
  })

  test('a reply that nobody counted is worked out, and set right by the next one', async () => {
    const session = new Session()
    session.prompt('Which birds are in my notes?')
    await session.step({ text: 'I will look.', calls: [{ name: 'read', input: { path: '/home/me/notes/birds.md' }, output: NOTES }], isUncounted: true })
    await session.step({ text: 'A heron and a swift.' })
    const reader = read(session)
    expect([reader.workedOut, reader.fault, total(reader.parts())]).toEqual([1, undefined, session.used])
    // What it had cached is not known, and so not billed for.
    for (const [plain, write5m, write1h] of Object.values(reader.all)) expect([plain > 2 * total(reader.parts().slice(0, 12)), write5m, write1h]).toEqual([true, 0, 0])
  })

  test('a picture is as large as the note in its place, once the model cannot see it', async () => {
    const session = new Session()
    session.prompt('Which bird is this?', { files: [{ name: 'shot.png', mime: 'image/png', data: btoa('a picture of a heron '.repeat(50)), source: { type: 'inline' } }] })
    await session.step({ text: 'A heron.' })
    const reader = read(session)
    const size = () => reader.parts().find(one => one.label === 'Attached file')!.size
    expect([size() > 900, reader.unmatched, total(reader.parts())]).toEqual([true, 0, session.used])
    session.isBlind = true
    session.prompt('And what is it doing?')
    const seen = session.records.length
    await session.step({ text: 'I cannot see it.' })
    reader.update(session.messages, session.records.slice(seen), session.shared)
    expect([size() < 100, reader.unmatched, total(reader.parts())]).toEqual([true, 0, session.used])
  })

  test('another model counts in its own way, from its first reply on', async () => {
    const session = new Session()
    await turn(session)
    session.model = { providerID: 'made-up', id: 'model-2' }
    await turn(session, 'Once more')
    const reader = read(session)
    expect([reader.refits, reader.current!.model, total(reader.parts())]).toEqual([1, 'made-up/model-2', session.used])
  })
})

describe('the order is not known', () => {
  test('of a session from before the plugin, until its next message', async () => {
    const session = new Session()
    session.prompt('Which birds are in my notes?')
    await session.step({ text: 'A heron.' }, { isAway: true })
    const reader = read(session)
    expect([reader.fault, reader.tokens]).toEqual(['no request is on record yet, the next one will be', session.used])
    session.prompt('And?')
    await session.step({ text: 'A swift.' })
    read(session, reader)
    expect([reader.fault, reader.parts().slice(-4).map(say), total(reader.parts())]).toEqual([undefined, ['You: Which birds are in my notes?', 'Model: A heron.', 'You: And?', 'Model: A swift.'], session.used])
    const snapshot = snapshotOf(reader, FACTS, pricesOf([MODEL]).table, undefined, session.time)
    expect(summary(snapshot, undefined).map(line => line.text)).toContain('The cost of 1 earlier request is missing here: it or its answer is not on record')
    expect(summary({ ...snapshot, unrecorded: 2 }, undefined).map(line => line.text)).toContain('The cost of 2 earlier requests is missing here: they or their answers are not on record')
  })
  test('when the last request was not seen, or not as it left', async () => {
    const session = new Session()
    await turn(session)
    session.prompt('And?')
    await session.step({ text: 'A swift.' }, { isAway: true })
    expect(read(session).fault).toBe('the last request is not on record, the next one will be')
    session.prompt('More?')
    await session.step({ text: 'No.' }, { isUnseen: true })
    expect(read(session).fault).toBe('opencode did not show what it sent')
    session.prompt('Sure?')
    await session.step({ text: 'Yes.' })
    expect([read(session).fault, total(read(session).parts())]).toEqual([undefined, session.used])
  })
  test('when records are missing', async () => {
    const session = new Session()
    await turn(session)
    await turn(session, 'Once more')
    session.records.splice(1, 1)
    expect(read(session).fault).toBe('part of the records is missing')
  })
})

describe('what opencode has stored', () => {
  const lookUp = (output: string, more = {}) => ({
    id: 'msg_1', type: 'assistant', time: { created: 1 },
    content: [{ type: 'tool', id: 'call_1', name: 'search', state: { status: 'completed', input: { query: 'heron' }, content: [{ type: 'text', text: output }] }, ...more }, { type: 'text', text: 'It is a bird.' }],
  })
  test('has what the provider’s own tools gave back where the reply has it, and the rest behind the reply', () => {
    const kinds = ({ content, results }: ReturnType<typeof partsIn>) => [content.map(kindsOf), results.map(kindsOf)]
    expect(kinds(partsIn(lookUp('A heron is a bird.'), 1, []))).toEqual([['call', 'reply'], ['output', '']])
    expect(kinds(partsIn(lookUp('A heron is a bird.', { executed: true }), 1, []))).toEqual([['call output', 'reply'], ['', '']])
  })
  test('says which outputs were shortened', () => {
    const cutOf = (output: string) => partsIn(lookUp(output), 1, []).results[0]![0]!.cut
    expect([cutOf(NOTES), cutOf(`${NOTES}\n[Output truncated]`), cutOf(`${NOTES}\nFull output saved to: /tmp/out.txt`)]).toEqual([undefined, 'shortened', 'shortened, the rest is in a file'])
  })
  test('tells servers apart whose names begin the same', () => {
    const tools = ['birds_find', 'birds_of_prey_find', 'read'].map(name => ({ name, description: 'Finds or reads something' }))
    const parts = toolboxParts({ tools, servers: ['birds', 'birds of prey'] }, 'abc', false)
    expect(parts.map(one => [one.label, one.items!.map(item => item.name)])).toEqual([['birds', ['find']], ['birds of prey', ['find']], ['Tools', ['read']]])
  })
})

describe('the limits and prices of a model', () => {
  test('leave room for the next reply, as the settings say where that is possible', () => {
    const at = (settings: Parameters<typeof limitsOf>[1]) => limitsOf(MODEL, settings).threshold
    expect([at({}), at({ buffer: 20_000 }), at({ buffer: '25%' }), at({ buffer: 300_000 }), at({ auto: false })]).toEqual([170_000, 180_000, 150_000, 170_000, undefined])
  })
  test('have the price of a larger prompt above its size, and writing to the cache at no less than reading in', () => {
    const { table, sizes } = pricesOf([MODEL])
    const ratesAt = (total: number) => table.models.find(({ key }) => rateName('made-up/model-1', total, sizes.get('made-up/model-1')).startsWith(key))!.rates
    expect([ratesAt(100_000).input, ratesAt(100_001).input, ratesAt(100_000).write5m, ratesAt(100_001).write1h]).toEqual([2, 4, 2, 4])
  })
})

describe('costs', () => {
  test('are those of opencode, at the prices it has', async () => {
    const { table, sizes } = pricesOf([MODEL])
    const session = new Session(), reader = new Reader()
    reader.sizes = sizes
    session.prompt('Which birds are in my notes?')
    await session.step({ text: 'I will look.', calls: [{ name: 'read', input: { path: 'a.md' }, output: NOTES.repeat(120) }] })
    await session.step({ text: 'A heron.' })
    for (const message of session.messages) {
      if (message.type !== 'assistant') continue
      const { input, output, reasoning, cache } = message.tokens
      const rates = input + cache.read > 100_000 ? MODEL.cost![1]! : MODEL.cost![0]!
      message.cost = (input * rates.input + (output + reasoning) * rates.output + cache.read * rates.cache.read) / 1e6
    }
    expect([Math.abs(total(read(session, reader).parts()) - session.used) < 1, session.used > 100_000]).toEqual([true, true])
    const theirs = session.messages.reduce((sum, message) => sum + (message.cost ?? 0), 0)
    expect(Math.abs(costOf([reader.all], table)! / theirs - 1)).toBeLessThan(1e-9)
    expect([reader.billed.length, driftOf(reader.billed.map(({ request, usd }) => usd / requestCost(request, table)!))]).toEqual([2, undefined])
  })
  test('of a free model are $0, and of an unknown one there are none', async () => {
    const session = new Session()
    await turn(session)
    const free = pricesOf([{ ...MODEL, cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }] }])
    for (const [prices, cost] of [[free, 0], [pricesOf([]), undefined]] as const) {
      const snapshot = snapshotOf(read(session), FACTS, prices.table, undefined, session.time)
      expect([snapshot.cost.session, costSoFar(snapshot, [{ part: snapshot.parts[0]!, tokens: 5 }])]).toEqual([cost, cost])
    }
  })
  test('the window ends where opencode compacts', () => {
    const limits = (context: number, settings = {}, input?: number) => limitsOf({ ...MODEL, limit: { context, ...(input && { input }) } }, settings)
    expect([limits(200_000), limits(100_000), limits(200_000, { auto: false }), limits(200_000, { buffer: '20%' }), limits(200_000, { buffer: 5_000 }), limits(400_000, {}, 272_000)]).toEqual([
      { window: 200_000, threshold: 170_000 }, { window: 100_000, threshold: 84_000 }, { window: 200_000 }, { window: 200_000, threshold: 160_000 }, { window: 200_000, threshold: 195_000 },
      { window: 272_000, threshold: 231_200 },
    ])
  })
})
