import { describe, expect, mock, test } from 'claude-code/testing'
import type { On, TurnStepResult } from 'claude-code'

import { SYSTEM, Transcript, session, text } from './transcript.ts'
import { PAGE } from './pricing-page.ts'

const NOW = Date.parse('2026-12-31T12:05:00Z')
const LINE = { plugin: 'fullcontext', component: 'StatusLine', surface: 'terminal', props: { text: null, isManaged: false, isWorking: false, maxRows: 5, columns: 76 } } as const
const BAND = {
  plugin: 'fullcontext', component: 'AbovePrompt', surface: 'terminal',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 14, bodyColumns: 120, scroll: { offset: 0, bodyRows: 14 }, view: {} },
} as const
const HINT = { plugin: 'fullcontext', component: 'PromptHint', surface: 'terminal', props: { isDraft: false, isWorking: false, hint: '? for shortcuts' } } as const
const PANE = {
  plugin: 'fullcontext', component: 'Pane', requestId: 'fullcontext', surface: 'terminal',
  props: { title: 'Full context', isFocused: true, bodyColumns: 78, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} },
} as const

/** Stands for the engine: a session whose transcript is `log`, the pricing page answering `page`, and what the mod `kept` earlier. */
function engine(on: On, log: Transcript, { tokens, page = PAGE, window = 400_000, kept }: { tokens?: number; page?: string; window?: number; kept?: Record<string, unknown> }) {
  const bytes = new TextEncoder().encode(log.toString())
  const clock = mock.clock(on, { now: NOW })
  mock.store(on, kept)
  const asked: string[] = []
  on('command.register', () => ({ value: { command: 'fullcontext' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.info', () => ({ value: { transcriptPath: '/session.jsonl' } }) as never)
  on('session.model', () => ({ value: 'claude-opus-5-6' }) as never)
  on('session.version', () => ({ value: { version: '2.1.358' } }) as never)
  on('fs.stat', () => ({ value: { size: bytes.length } }) as never)
  on('fs.read', (_, e) => {
    const { offset = 0, length = bytes.length } = e as { offset?: number; length?: number }
    let binary = ''
    for (const byte of bytes.subarray(offset, offset + length)) binary += String.fromCharCode(byte)
    return { value: { base64: btoa(binary) } } as never
  })
  on('session.usage', (_, e) => {
    const breakdown = (e as { breakdown?: string }).breakdown && {
      rawMaxTokens: window, autoCompactThreshold: window - 33_000, autocompactSource: 'model-default',
      categories: [{ id: 'system_prompt', name: 'System prompt', tokens: 3_000, kind: 'used' }, { id: 'system_tools', name: 'System tools', tokens: 12_000, kind: 'used' }],
    }
    return { value: { context: { tokens, window, breakdown }, cost: { usd: 0.05 }, promptCache: { isWarm: true, ttl: '1h', expiresAt: NOW + 3_000_000, recacheTokens: tokens } } } as never
  })
  on('http.fetch', (_, e) => {
    asked.push((e as { url: string }).url)
    return { value: { status: 200, ok: true, headers: {}, text: page } } as never
  })
  const opens: unknown[] = []
  on('ui.open', (_, e) => {
    opens.push(e)
    return { value: { isPlaced: true } }
  })
  return { clock, asked, opens }
}

type Node = { type?: string; key?: string; props?: Record<string, any>; hover?: { scope?: string }; children?: unknown[] } & Record<string, any>

/** Every element of a drawing, in document order. */
function nodes(node: unknown): Node[] {
  if (node === null || typeof node !== 'object') return []
  return [node as Node, ...((node as Node).children ?? []).flatMap(nodes)]
}
/** The hover groups named in a drawing, each once. */
const scopes = (tree: unknown): string[] => [...new Set(nodes(tree).flatMap(node => node.hover?.scope ?? []))]

/** The transcript is read in the background: looks again, as time passes, until there is something to find. */
async function eventually<Found>(clock: { advance: (ms: number) => Promise<unknown> }, find: () => Promise<Found | undefined>): Promise<Found | undefined> {
  for (let tries = 0; tries < 500; tries++) {
    const found = await find()
    if (found !== undefined) return found
    await clock.advance(20)
  }
  return undefined
}

const CELLS = { type: 'Text', text: /^[■□]+$/ } as const
const START = { cwd: '/', surface: 'terminal', isInteractive: true } as const

describe('the mod', () => {
  test('draws a full row of cells, each with a card to its hover group', async ($, on) => {
    const { clock } = engine(on, await session(), { tokens: 4_290 })
    await $.session.start(START)
    const line = await $.ui.mount(LINE)
    await eventually(clock, () => line.find(CELLS))
    const cells = await line.findAll(CELLS)
    expect(cells.reduce((total, one) => total + [...one.text].length, 0)).toBe(76)
    const band = await $.ui.mount(BAND)
    const lit = scopes(await line.drawn())
    expect(lit).toEqual(lit.map((_, index) => `cells-${index}`))
    expect(scopes(await band.drawn())).toEqual(lit)
    // Whatever stood in the status line still does, under the bar.
    expect((await line.drawn() as Node).children?.at(-1)).toMatchObject({ type: 'engine' })
    expect((await band.find({ type: 'Text', text: /^■ System prompt/ }))?.text).toContain('% of window')
  })

  test('says the order is unavailable when nothing was recorded, once it has waited', async ($, on) => {
    const log = new Transcript()
    log.prompt('hello')
    log.reply('gone', [text('Hi.')], { plain: 5_000, output: 4 })
    const { clock } = engine(on, log, { tokens: 5_000 })
    await $.session.start(START)
    await clock.advance(1_000)
    const line = await $.ui.mount(LINE)
    expect(await line.find({ type: 'Text', text: /order unavailable/ })).toBeUndefined()
    await clock.advance(16_000)
    const told = await eventually(clock, () => line.find({ type: 'Text', text: /order unavailable/ }))
    expect(told?.text).toContain('Context 1% used')
    expect(await line.find({ type: 'Text', text: /■/ })).toBeUndefined()
  })

  test('shows /context’s estimate, marked as one, before anything is sent', async ($, on) => {
    const { clock } = engine(on, new Transcript(), {})
    await $.session.start(START)
    const line = await $.ui.mount(LINE)
    await eventually(clock, () => line.find(CELLS))
    const cells = await line.findAll(CELLS)
    expect(cells.reduce((total, one) => total + [...one.text].length, 0)).toBe(76)
    expect(cells.map(one => one.text[0])).toEqual(['□', '□', '■', '□'])
    const band = await $.ui.mount(BAND)
    expect(await band.find({ type: 'Text', text: /Not sent yet/ })).toBeDefined()
  })

  test('goes by the window Claude Code last used with the model, until it has an answer in this session', async ($, on) => {
    const kept = { limits: { 'claude-opus-5-6': { window: 400_000, threshold: 367_000 } } }
    const { clock } = engine(on, await session(), { tokens: 4_290, window: 1_000_000, kept })
    on('turn.step', async function* (_, e): AsyncGenerator<never, TurnStepResult> {
      return { turnId: e.turnId, index: e.index, answer: 'Done.', toolUses: [], stopReason: 'end_turn', usage: { input_tokens: 10, output_tokens: 5 } } as never
    })
    await $.session.start(START)
    const pane = await $.ui.mount(PANE)
    const head = (window: RegExp) => eventually(clock, () => pane.find({ type: 'Text', text: window }))
    expect(await head(/ of 400,000 tokens in use/)).toBeDefined()
    expect(await pane.find({ type: 'Text', text: /^Room until auto-compact: 36\d,\d+ tokens$/ })).toBeDefined()
    await $.turn.step({ turnId: 'turn', index: 0, model: 'claude-opus-5-6', messageCount: 5 } as never).next()
    expect(await head(/ of 1,000,000 tokens in use/)).toBeDefined()
  })

  test('/fullcontext lists by type, then in order', async ($, on) => {
    const { clock } = engine(on, await session(), { tokens: 4_290 })
    await $.session.start(START)
    const answer = await $.command.run({ command: 'fullcontext', args: '' } as never)
    expect((answer as { text?: string }).text).toBeUndefined()
    const pane = await $.ui.mount(PANE)
    const head = await eventually(clock, () => pane.find({ type: 'Text', text: /tokens in use/ }))
    expect(head?.text).toBe('4,298 of 400,000 tokens in use (1.1%)')
    expect(await pane.find({ type: 'Text', text: /forecast · weather/ })).toBeDefined()
    await pane.press({ key: 'view' })
    const rows = (await pane.findAll({ type: 'Text', text: /^[■] +[\d,]+ / })).map(one => one.text)
    expect(rows.length).toBe(12)
    expect(rows[0]).toContain('Tool definitions')
    expect(rows[8]).toContain('Bash · List files')
  })

  test('reads prices once a day, and keeps the last good ones when the page breaks', async ($, on) => {
    const { clock, asked } = engine(on, await session(), { tokens: 4_290, page: 'moved' })
    await $.session.start(START)
    await $.ui.mount(LINE)
    const band = await $.ui.mount(BAND)
    expect(await eventually(clock, () => band.find({ type: 'Text', text: /API list prices, Dec 31/ }))).toBeDefined()
    expect(asked).toEqual(['https://platform.claude.com/docs/en/about-claude/pricing.md'])
  })

  test('puts the same bar in buttons over the status line, which open what they show', async ($, on) => {
    const { clock, opens } = engine(on, await session(), { tokens: 4_290 })
    await $.session.start(START)
    const line = await $.ui.mount(LINE)
    await eventually(clock, () => line.find(CELLS))
    const hint = await $.ui.mount(HINT)
    const shown = async (ui: { findAll: (query: typeof CELLS) => Promise<{ text: string }[]> }) => (await ui.findAll(CELLS)).map(one => one.text).join('')
    expect(await shown(hint)).toBe(await shown(line))
    const layer = nodes(await hint.drawn()).find(node => node.position === 'absolute' || node.props?.position === 'absolute')
    // Two rows above the hint: the one between them is the status line's own.
    expect(layer?.top ?? layer?.props?.top).toBe(-2)

    const pane = await $.ui.mount(PANE)
    const band = await $.ui.mount(BAND)
    const cards = (await band.findAll({ type: 'Text', text: /^[■□] .*tokens/ })).map(one => one.text)
    const system = cards.findIndex(card => card.startsWith('■ System prompt'))
    await hint.press({ key: `open-${system}` })
    const title = await eventually(clock, () => pane.find({ type: 'Text', text: /^■ System prompt/ }))
    expect(title?.text).toBe(cards[system])
    const section = await eventually(clock, () => pane.find({ type: 'Text', text: /^# Harness/ }))
    expect(section?.text).toBe(SYSTEM.split('\n\n')[1]?.trim())
    // The open segment's cells look as they do under the pointer.
    const lit = async () => nodes(await line.drawn()).filter(node => (node.backgroundColor ?? node.props?.backgroundColor) === '#c369e1').length
    expect(await lit()).toBe(1)

    // The button under a segment opens the very page the command does, in the same way.
    await pane.press({ key: 'full' })
    const page = await pane.drawn()
    expect((await pane.find({ type: 'Text', text: /tokens in use/ }))?.text).toContain('of 400,000')
    expect(await lit()).toBe(0)
    await $.command.run({ command: 'fullcontext', args: '' } as never)
    expect(await pane.drawn()).toEqual(page)
    expect(opens.length).toBe(3)
    expect(opens[1]).toMatchObject({ focus: true, closeOnEscape: true })
    expect(opens[2]).toEqual(opens[1])
  })

  test('folds what a tool gave to one line, until it is expanded', async ($, on) => {
    const { clock } = engine(on, await session(), { tokens: 4_290 })
    await $.session.start(START)
    const line = await $.ui.mount(LINE)
    await eventually(clock, () => line.find(CELLS))
    const hint = await $.ui.mount(HINT)
    const pane = await $.ui.mount(PANE)
    const band = await $.ui.mount(BAND)
    const cards = await band.findAll({ type: 'Text', text: /^[■□] .*tokens/ })
    await hint.press({ key: `open-${cards.findIndex(card => card.text.startsWith('■ Mostly tool outputs'))}` })

    const gist = { type: 'Text', text: /^400 lines: a\.txt$/ } as const
    expect(await eventually(clock, () => pane.find(gist))).toBeDefined()
    expect(await pane.find({ type: 'Text', text: /^■ Bash output · List files {2}/ })).toBeDefined()
    // Short texts stand as they are: the call has two rows.
    expect(await pane.find({ type: 'Text', text: 'command: ls\ndescription: List files' })).toBeDefined()
    const [button, ...others] = (await pane.findAll({ type: 'Button' })).filter(({ key }) => key?.startsWith('fold-'))
    expect(others).toEqual([])
    expect(button?.text).toBe('expand')

    const whole = { type: 'Text', text: 'a.txt\n'.repeat(400).trim() } as const
    await pane.press({ key: button!.key! })
    expect(await pane.find(whole)).toBeDefined()
    expect(await pane.find(gist)).toBeUndefined()
    await pane.press({ key: button!.key! })
    expect(await pane.find(whole)).toBeUndefined()
    expect(await pane.find(gist)).toBeDefined()
  })

  test('blinks the first free square while a request is being answered, and not a moment longer', async ($, on) => {
    const { clock, opens } = engine(on, await session(), { tokens: 4_290 })
    let answer: () => void = () => {}
    on('turn.step', async function* (_, e): AsyncGenerator<never, TurnStepResult> {
      await new Promise<void>(resolve => { answer = resolve })
      return { turnId: e.turnId, index: e.index, answer: 'Done.', toolUses: [], stopReason: 'end_turn', usage: null }
    })
    await $.session.start(START)
    const line = await $.ui.mount(LINE)
    await eventually(clock, () => line.find(CELLS))
    const hint = await $.ui.mount(HINT)
    const pulse = () => hint.find({ type: 'Client' })
    expect(await pulse()).toBeUndefined()

    const step = (more = {}) => ({ turnId: 'turn', index: 0, model: 'claude-opus-5-6', messageCount: 5, ...more }) as never
    const helper = $.turn.step(step({ agentId: 'helper' })).next()
    await clock.settle()
    expect(await pulse()).toBeUndefined()
    answer()
    await helper

    const running = $.turn.step(step()).next()
    await eventually(clock, pulse)
    expect(await hint.drawn({ in: 'beat' })).toMatchObject({ type: 'Text', children: ['■'] })
    await hint.advance(500)
    expect(await hint.drawn({ in: 'beat' })).toMatchObject({ props: { color: '#444444' }, children: ['■'] })
    // It lies where the free space begins, under a Button. The pointer on any of that lays a still square over both, which opens the same.
    const cells = await line.findAll(CELLS)
    const free = cells.length - 2
    const place = { position: 'absolute', left: cells.slice(0, free).reduce((total, one) => total + one.text.length, 0) }
    const covers = nodes(await hint.drawn()).filter(({ props }) => props?.key === 'pulse' || props?.key === 'still')
    expect(covers).toMatchObject([
      { props: place },
      { props: { ...place, display: 'none' }, hover: { display: 'flex', scope: `cells-${free}` } },
    ])
    await hint.press({ key: `open-${free}-first` })
    expect(opens.length).toBe(1)
    expect((await (await $.ui.mount(PANE)).find({ type: 'Text', text: /^■ Free space/ }))?.text).toContain('of window')
    answer()
    await running
    expect(await pulse()).toBeUndefined()
  })

  test('keeps every square in its place where only one is free', async ($, on) => {
    const { clock } = engine(on, await session(), { tokens: 4_290, window: 37_800 })
    let answer: () => void = () => {}
    on('turn.step', async function* (_, e): AsyncGenerator<never, TurnStepResult> {
      await new Promise<void>(resolve => { answer = resolve })
      return { turnId: e.turnId, index: e.index, answer: 'Done.', toolUses: [], stopReason: 'end_turn', usage: null }
    })
    await $.session.start(START)
    const line = await $.ui.mount(LINE)
    await eventually(clock, () => line.find(CELLS))
    expect((await line.findAll(CELLS)).at(-2)?.text).toBe('■')
    const hint = await $.ui.mount(HINT)
    const running = $.turn.step({ turnId: 'turn', index: 0, model: 'claude-opus-5-6', messageCount: 5 } as never).next()
    await eventually(clock, () => hint.find({ type: 'Client' }))
    const [layer] = nodes(await hint.drawn()).filter(({ props }) => props?.position === 'absolute')
    const placed = (layer!.children as Node[]).filter(({ props }) => props?.position !== 'absolute')
    expect(placed.map(({ type, props }) => (type === 'Box' ? props?.width : 'cells'))).toEqual([...placed.slice(2).map(() => 'cells'), 1, 'cells'])
    answer()
    await running
  })
})
