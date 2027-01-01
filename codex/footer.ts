import { sizeOf } from '../src/account.ts'
import { layOut } from '../src/bar.ts'
import { COLORS, glyph } from '../src/palette.ts'
import { count, shortPath } from '../src/words.ts'
import type { Session } from './session.ts'

/** What Codex says about the thread on the screen; only what is used here. */
export type State = {
  thread?: {
    id?: string
    name?: string
    agent?: { state?: string }
    model?: { display_name?: string; reasoning_level?: string; service_tier_display_name?: string }
    workspace?: { cwd?: string }
    usage?: { context?: { context_window_size?: number; used_tokens?: number } }
  }
}

/** An element of Codex's footer. */
export type Element = { type: 'col' | 'row' | 'text'; props: Record<string, unknown>; children: (Element | string)[] }

/** Codex does not say how wide the terminal is. With this many squares, the totals still fit next to them in 80 columns. */
const WIDTH = 60
/** Codex shows 95% of a model's window, and compacts once 90% of it is full. */
const LIMIT = 90 / 95

/** A space at which Codex does not break the line. */
const NO_BREAK = '\u00a0'

const ink = (words: string, color = COLORS.output): Element => ({ type: 'text', props: { color, preserveWhitespace: true }, children: [words] })
const line = (children: Element[], props = {}): Element => ({ type: 'text', props: { preserveWhitespace: true, ...props }, children })

/** The bar with its totals, or `why` there is none, and below it what Codex's own footer shows. */
export function footer(state: State, session: Session | undefined, { isLit = false, why = session?.fault }: { isLit?: boolean; why?: string } = {}): Element {
  return { type: 'col', props: { gap: 0 }, children: [why === undefined ? bar(state, session, isLit) : ink(reasonFor(state, why)), ...about(state)] }
}

function reasonFor({ thread }: State, why: string): string {
  const { context_window_size: window = 0, used_tokens: used = 0 } = thread?.usage?.context ?? {}
  return `${window > 0 ? `Context ${Math.round((100 * used) / window)}% used · ` : ''}order unavailable: ${why}`
}

function bar({ thread }: State, session: Session | undefined, isLit: boolean): Element {
  const size = thread?.usage?.context?.context_window_size ?? session?.window
  // Until the first answer, unrecorded tools could be of any size.
  const parts = session === undefined || session.isBlank ? [] : session.contents()
  // Without a window's size, an empty one looks the same whatever that is.
  const window = size ?? 1
  const { groups, used } = layOut(parts, window, window * LIMIT, WIDTH)

  const runs: { words: string; color: string }[] = []
  const add = (words: string, color: string) => {
    const last = runs.at(-1)
    if (last?.color === color) last.words += words
    else if (words !== '') runs.push({ words, color })
  }
  const next = groups.some(({ cell }) => cell.kind === 'free') ? 'free' : 'reserve'
  let end = 0
  for (const { first, count: cells, cell } of groups) {
    add(NO_BREAK.repeat(first - end), COLORS.free)
    const shape = glyph(cell.kind, session?.isStale !== true)
    const isNext = isLit && cell.kind === next
    if (isNext) add(shape, COLORS.reply)
    add(shape.repeat(cells - (isNext ? 1 : 0)), COLORS[cell.kind])
    end = first + cells
  }
  // Where even the squares do not fit, the last ones are left out.
  const squares = line(runs.map(({ words, color }) => ink(words, color)), { maxLines: 1 })
  if (size === undefined || parts.length === 0) return squares
  return { type: 'row', props: { gap: 1, rowGap: 0, wrap: 'wrap' }, children: [squares, ink(`${session!.isExact ? '' : '~'}${count(used)}/${count(size)}`)] }
}

/** Choosing this footer hides Codex's own, so its usual contents go below: the model, the folder and the thread's name. */
function about({ thread }: State): Element[] {
  const { display_name: model, reasoning_level: effort = 'default', service_tier_display_name: tier } = thread?.model ?? {}
  const shown: [string | undefined, string][] = [
    [model && [model, effort, tier?.toLowerCase()].filter(Boolean).join(' '), 'status-model'],
    [thread?.workspace?.cwd && shortPath(thread.workspace.cwd, 200), 'status-path'],
    [thread?.name, 'status-thread'],
  ]
  const pieces = shown.flatMap(([words, color]) => (words ? [ink(words, color)] : []))
  return pieces.length === 0 ? [] : [line(pieces.flatMap((piece, index) => (index === 0 ? [piece] : [ink(' · '), piece])))]
}
