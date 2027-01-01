import { describe, expect, test } from 'claude-code/testing'

import { partsOf } from '../codex/items.ts'
import { Session } from '../codex/session.ts'
import { sizeOf } from '../src/account.ts'
import type { Part } from '../src/parts.ts'
import { Codex, counted } from './codex-session.ts'

const NOTES = '# Birds\n\n- Heron: grey, stands still\n- Swift: never lands\n'.repeat(60)
const SETUP = 'tools mcp system skills context memory context'
const look = { name: 'exec', input: 'const r = await tools.exec_command({ cmd: "cat birds.md" }); text(r.output)', output: NOTES }

const read = (codex: Codex, session = new Session()): Session => {
  for (const row of codex.rows) session.take(row)
  return session
}
const total = (parts: readonly Part[]) => Math.round(parts.reduce((sum, one) => sum + sizeOf(one), 0))
const kindsOf = (parts: readonly Part[]) => parts.map(one => one.kind).join(' ')

/** A question, a look at the notes, an answer. */
function turn(codex: Codex, question = 'Which birds are in my notes?'): void {
  codex.prompt(question)
  codex.step({ thought: 420, calls: [look] })
  codex.step({ thought: 90, text: 'A heron and a swift.' })
  codex.end()
}

describe('a session of Codex', () => {
  test('is held in the order sent, and adds up to what Codex counted', () => {
    const codex = new Codex()
    turn(codex)
    turn(codex, 'And which of them lands?')
    const session = read(codex)
    expect([session.fault, session.refits, session.requests, session.isExact]).toEqual([undefined, 0, 4, true])
    expect(kindsOf(session.contents())).toBe(`${SETUP} user thinking call output thinking reply user thinking call output thinking reply`)
    expect(total(session.contents())).toBe(codex.used)
  })

  test('has what the next request will add, as an estimate until it is counted', () => {
    const codex = new Codex()
    codex.prompt('Which birds are in my notes?')
    expect([kindsOf(read(codex).contents()), read(codex).isExact, read(codex).isBlank]).toEqual([`${SETUP} user`, false, false])
    codex.step({ thought: 420, calls: [look] })
    const session = read(codex)
    expect([kindsOf(session.contents()), session.isExact]).toEqual([`${SETUP} user thinking call output`, false])
    expect(Math.abs(total(session.contents()) - codex.used - counted(NOTES)) / counted(NOTES)).toBeLessThan(0.35)
  })

  test('keeps the order where an output comes in between two calls of one reply', () => {
    const codex = new Codex()
    codex.prompt('Which birds are in my notes?')
    codex.step({ thought: 420, calls: [look, { ...look, input: 'text(2)' }] })
    const at = codex.rows.findIndex(row => row.payload.type === 'custom_tool_call_output')
    const second = codex.rows.findIndex(row => row.payload.input === 'text(2)')
    codex.rows.splice(second, 0, ...codex.rows.splice(at, 1))
    codex.step({ text: 'A heron and a swift.' })
    const session = read(codex)
    expect([kindsOf(session.contents()), total(session.contents()), session.refits]).toEqual([`${SETUP} user thinking call output call output reply`, codex.used, 0])
  })

  test('has tools that are not on record set apart, at the size that the rest leaves', () => {
    const codex = new Codex({ isOutside: true })
    codex.prompt('Which birds are in my notes?')
    expect(read(codex).isBlank).toBe(true)
    codex.step({ text: 'Let me see.' })
    const session = read(codex)
    const [tools, prompt] = session.contents()
    expect([tools!.kind, tools!.isApart, prompt!.kind, prompt!.isApart, session.isBlank]).toEqual(['tools', true, 'system', undefined, false])
    expect(total(session.contents())).toBe(codex.used)
    expect(Math.abs(sizeOf(tools!) / 1_070 - 1)).toBeLessThan(0.3)
  })

  test('leaves out the thoughts of earlier turns where the model does not count them', () => {
    const codex = new Codex({ isOutside: true })
    for (const question of ['Which birds are in my notes?', 'And which of them lands?', 'Thanks. Anything else?']) turn(codex, question)
    const session = read(codex)
    expect(kindsOf(session.contents())).toBe('tools system skills context memory context user call output reply user call output reply user thinking call output thinking reply')
    expect([total(session.contents()), session.refits]).toEqual([codex.used, 0])
  })

  test('is read the same from versions that recorded less', () => {
    const codex = new Codex({ isOld: true })
    turn(codex)
    turn(codex, 'And which of them lands?')
    const session = read(codex)
    expect(kindsOf(session.contents())).toBe(`${SETUP.replace('system', 'context')} user thinking call output thinking reply user thinking call output thinking reply`)
    expect([total(session.contents()), session.refits, session.requests]).toEqual([codex.used, 0, 4])
  })

  test('is stale once compacted, and goes on from what was kept', () => {
    const codex = new Codex()
    turn(codex)
    turn(codex, 'And which of them lands?')
    const before = read(codex).contents()
    codex.compact()
    const session = read(codex)
    expect([kindsOf(session.contents()), session.isStale, session.isExact]).toEqual(['tools mcp system skills context user memory context user summary', true, false])
    expect(session.contents().slice(0, 5).map(one => one.size)).toEqual(before.slice(0, 5).map(one => one.size))
    turn(codex, 'Thanks. Anything else?')
    const after = read(codex)
    expect([after.isStale, after.isExact, total(after.contents()), after.refits]).toEqual([false, true, codex.used, 0])
  })

  test('knows how large the window is, as Codex gave it last', () => {
    const codex = new Codex()
    turn(codex)
    expect(read(codex).window).toBe(258_400)
    codex.event('token_count', { info: { model_context_window: 950_000 } })
    expect(read(codex).window).toBe(950_000)
  })

  test('has no known order after a compaction that left no record, until the next that does', () => {
    const codex = new Codex({ isOld: true })
    turn(codex)
    codex.row('compacted', { message: 'The notes name a heron and a swift.' })
    expect(read(codex).fault).toBe('an old version of Codex compacted this session and did not record what was left')
    codex.compact()
    expect(read(codex).fault).toBe(undefined)
  })

  test('goes on after a reply that broke off', () => {
    const codex = new Codex()
    codex.prompt('Which birds are in my notes?')
    codex.step({ thought: 420, calls: [look] })
    codex.step({ thought: 300 }, { isCut: true })
    codex.step({ thought: 90, text: 'A heron and a swift.' })
    codex.end()
    const session = read(codex)
    expect(kindsOf(session.contents())).toBe(`${SETUP} user thinking call output thinking thinking reply`)
    expect([total(session.contents()), session.requests, session.refits]).toEqual([codex.used, 3, 0])
  })

  test('takes back turns as older versions did, in the same file', () => {
    const codex = new Codex()
    turn(codex)
    const { used } = codex
    codex.says('developer', [['environments.environment_context', '<environment_context>\n  <date>2027-01-01</date>\n</environment_context>']])
    turn(codex, 'And which of them lands?')
    codex.event('thread_rolled_back', { num_turns: 1 })
    expect([kindsOf(read(codex).contents()), total(read(codex).contents())]).toEqual([`${SETUP} user thinking call output thinking reply`, used])
    codex.event('thread_rolled_back', { num_turns: 5 })
    expect(kindsOf(read(codex).contents())).toBe(SETUP)
  })

  test('tells whether a tool is at work', () => {
    const codex = new Codex()
    codex.prompt('Which birds are in my notes?')
    codex.step({ calls: [look] })
    expect(read(codex).isCalling).toBe(false)
    codex.step({ calls: [look, { name: 'exec', input: 'text(1)' }] })
    expect(read(codex).isCalling).toBe(true)
    codex.end()
    expect(read(codex).isCalling).toBe(false)
  })
})

describe('an item of Codex', () => {
  const message = (role: string, text: string, label?: string) => ({ type: 'message', role, content: [{ type: 'input_text', text }], ...(label && { internal_chat_message_metadata_passthrough: { content_item_kinds: [label] } }) })

  test('is of the kind its label says, or else its first words', () => {
    const cases: [string, string, string | undefined, string][] = [
      ['user', 'Hello', 'user.text', 'user'], ['user', 'Hello', undefined, 'user'], ['developer', 'Hello', undefined, 'context'],
      ['developer', 'Be brief.', 'model.base_instructions', 'system'], ['user', '# AGENTS.md instructions for /home/me', undefined, 'memory'],
      ['developer', '<skills_instructions>', undefined, 'skills'], ['user', '<environment_context>', undefined, 'context'], ['developer', 'Plugins', 'plugins.usage_instructions', 'context'],
      ['user', 'Done: two birds', 'multi_agent.inter_agent_message', 'output'], ['developer', 'You are `/root`', 'multi_agent.role_instructions', 'agents'],
    ]
    for (const [role, text, label, kind] of cases) expect([text, label, kindsOf(partsOf(message(role, text, label)))]).toEqual([text, label, kind])
  })

  test('that is never sent has no parts', () => {
    const delivered = { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Two birds so far.' }] }
    expect(partsOf(delivered, { delivered_assistant_message: 'whole', user_input_order: 3 })).toEqual([])
    expect(kindsOf(partsOf({ type: 'function_call_output', call_id: 'a', output: 'sent' }, { delivered_assistant_message: 'Two birds so far.' }))).toBe('output')
    for (const type of ['ghost_snapshot', 'compaction_trigger', 'configuration_update']) expect(partsOf({ type })).toEqual([])
  })

  test('is as large as what Codex sends of it', () => {
    const size = (output: unknown, limit?: number) => partsOf({ type: 'custom_tool_call_output', call_id: 'a', output }, { fallback_token_limit_override: limit })[0]!.est
    const long = 'A heron stands still. '.repeat(10_000)
    expect(size(long)).toBe(size(long.slice(0, 24_000) + long.slice(-24_000)))
    expect(size(long, 1_000)).toBe(size(long.slice(0, 2_000) + long.slice(-2_000)))
    expect(size([{ type: 'input_text', text: long }, { type: 'input_text', text: 'And this.' }])).toBe(size(long))
    expect(size(long, 100_000)).toBeGreaterThan(4 * size(long))
    expect(Math.round(size([{ type: 'input_image', image_url: 'data:image/png;base64,AAAA' }]))).toBe(1855)
  })
})
