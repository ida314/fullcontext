import { describe, expect, test } from 'claude-code/testing'

import { footer } from '../codex/footer.ts'
import type { Element, State } from '../codex/footer.ts'
import { Provider } from '../codex/provider.ts'
import { Session } from '../codex/session.ts'
import { Thread } from '../codex/thread.ts'
import type { Disk } from '../codex/thread.ts'
import { COLORS } from '../src/palette.ts'
import { count } from '../src/words.ts'
import { Codex, THREAD } from './codex-session.ts'

const HOME = '/home/me/.codex'
const OTHER = '01a2ceaa-0000-7000-8000-000000000002'
const LATER = '01a2ceaa-0000-7000-8000-000000000003'
const nameOf = (time: string, id = THREAD, file?: string) => `${HOME}/sessions/2026/12/${time.slice(0, 2)}/rollout-2026-12-${time}-${id}${file ? `_${file}` : ''}.jsonl`
const FILE = nameOf('30T12-00-00')

/** Files in memory. One that ends in `.zst` is packed by turning its bytes around. */
class Files implements Disk {
  readonly all = new Map<string, Uint8Array>()
  private at(path: string): Uint8Array {
    const bytes = this.all.get(path)
    if (bytes === undefined) throw new Error(`no such file: ${path}`)
    return bytes
  }
  size = async (path: string) => this.at(path).length
  read = async (path: string, offset: number, length: number) => this.at(path).slice(offset, offset + length)
  unpack = (bytes: Uint8Array) => bytes.toReversed()
  list = async (folder: string, isDeep: boolean) => {
    const below = [...this.all.keys()].filter(path => path.startsWith(`${folder}/`)).map(path => path.slice(folder.length + 1))
    return isDeep ? below : [...new Set(below.map(path => path.split('/')[0]!))]
  }
}

function turn(codex: Codex, question = 'Which birds are in my notes?'): void {
  codex.prompt(question)
  codex.step({ thought: 420, calls: [{ name: 'exec', input: 'text(1)', output: 'heron, swift '.repeat(200) }] })
  codex.step({ thought: 90, text: 'A heron and a swift.' })
  codex.end()
}
const session = (codex: Codex): Session => {
  const one = new Session()
  for (const row of codex.rows) one.take(row)
  return one
}
const totalOf = ({ session }: Thread) => Math.round(session.contents().reduce((sum, one) => sum + (one.size || one.est), 0))

describe('a thread of Codex', () => {
  const begun = (codex = new Codex()) => {
    turn(codex)
    const files = new Files()
    files.all.set(FILE, codex.file())
    return { codex, files, thread: new Thread(HOME, THREAD, files) }
  }

  test('is read from its own file, and followed as that grows', async () => {
    const { codex, files, thread } = begun()
    files.all.set(nameOf('31T09-00-00', OTHER), new Codex().file())
    await thread.update()
    expect([thread.isFound, totalOf(thread)]).toEqual([true, codex.used])
    turn(codex, 'And which of them lands?')
    const whole = codex.file()
    files.all.set(FILE, whole.slice(0, -40))
    await thread.update()
    expect(thread.session.isExact).toBe(true)
    files.all.set(FILE, whole)
    await Promise.all([thread.update(), thread.update()])
    expect([totalOf(thread), thread.session.requests]).toEqual([codex.used, 4])
  })

  test('has nothing until it has a file', async () => {
    const files = new Files()
    const thread = new Thread(HOME, THREAD, files)
    await thread.update()
    expect(thread.isFound).toBe(false)
    const { codex } = begun()
    files.all.set(FILE, codex.file())
    await thread.update()
    expect([thread.isFound, totalOf(thread)]).toEqual([true, codex.used])
  })

  test('goes on from an earlier place, in the file that going back to it begins', async () => {
    const { codex, files, thread } = begun()
    const { used } = codex
    const end = codex.file().length
    turn(codex, 'And which of them lands?')
    files.all.set(FILE, codex.file())
    await thread.update()
    expect(totalOf(thread)).toBe(codex.used)

    const anew = new Codex({ base: { thread_id: THREAD, end_byte_offset: end } })
    files.all.set(nameOf('31T08-00-00', THREAD, LATER), anew.file())
    await thread.update()
    expect([totalOf(thread), thread.session.requests]).toEqual([used, 2])
    // Going back once more goes on from a place in that file.
    files.all.set(nameOf('31T08-30-00', THREAD, OTHER), new Codex({ base: { thread_id: LATER, end_byte_offset: anew.file().length } }).file())
    await thread.update()
    expect([totalOf(thread), thread.session.requests, thread.session.fault]).toEqual([used, 2, undefined])
  })

  test('waits for the first line of a new file, which tells what it goes on from', async () => {
    const { codex, files, thread } = begun()
    const { used } = codex
    const end = codex.file().length
    turn(codex, 'And which of them lands?')
    files.all.set(FILE, codex.file())
    await thread.update()
    const anew = new Codex({ base: { thread_id: THREAD, end_byte_offset: end } }).file()
    for (const file of [new Uint8Array(0), anew.slice(0, 90)]) {
      files.all.set(nameOf('31T08-00-00', THREAD, LATER), file)
      await thread.update()
      expect([totalOf(thread), thread.session.requests]).toEqual([codex.used, 4])
    }
    files.all.set(nameOf('31T08-00-00', THREAD, LATER), anew)
    await thread.update()
    expect([totalOf(thread), thread.session.requests]).toEqual([used, 2])
    // One that nothing came before is there once its first line is.
    const first = nameOf('31T10-00-00', OTHER), fresh = new Thread(HOME, OTHER, files)
    files.all.set(first, new Uint8Array(0))
    await fresh.update()
    expect(fresh.isFound).toBe(false)
    files.all.set(first, codex.file())
    await fresh.update()
    expect([fresh.isFound, totalOf(fresh)]).toEqual([true, codex.used])
  })

  test('is read anew when its file begins anew, and from the plain one while there is a packed one, too', async () => {
    const { codex, files, thread } = begun()
    await thread.update()
    const other = new Codex()
    other.prompt('Hello')
    other.step({ text: 'Hello to you.' })
    files.all.set(FILE, other.file())
    await thread.update()
    expect([other.used < codex.used, totalOf(thread)]).toEqual([true, other.used])
    files.all.set(`${FILE}.zst`, new Uint8Array(9))
    const anew = new Thread(HOME, THREAD, files)
    await anew.update()
    expect(totalOf(anew)).toBe(other.used)
  })

  test('says so when what it goes on from is gone, or too short', async () => {
    const { codex, files } = begun()
    files.all.set(nameOf('31T08-00-00', OTHER), new Codex({ base: { thread_id: THREAD, end_byte_offset: codex.file().length + 1 } }).file())
    const fork = new Thread(HOME, OTHER, files)
    await fork.update()
    expect(fork.session.fault).toBe('a part of the session that this one goes on from is missing')
    files.all.delete(FILE)
    const orphan = new Thread(HOME, OTHER, files)
    await orphan.update()
    expect(orphan.session.fault).toBe('the session that this one goes on from was not found')
  })

  test('is found again once its file was packed or put away', async () => {
    const { codex, files, thread } = begun()
    await thread.update()
    for (const path of [`${HOME}/archived_sessions/${FILE.split('/').at(-1)}`, `${FILE}.zst`]) {
      files.all.clear()
      files.all.set(path, path.endsWith('.zst') ? codex.file().toReversed() : codex.file())
      await thread.update().catch(() => {})
      await thread.update()
      expect([path, thread.isFound, totalOf(thread)]).toEqual([path, true, codex.used])
    }
  })
})

const words = (element: Element | string): string => (typeof element === 'string' ? element : element.children.map(words).join(element.type === 'row' ? ' ' : ''))
const linesOf = (tree: Element) => tree.children.map(words)
/** The squares and their colors, one by one. */
const squaresIn = (tree: Element): [string, string][] => {
  const [first] = tree.children as Element[]
  const line = (first!.type === 'row' ? first!.children[0] : first) as Element
  return line.children.flatMap(run => [...words(run)].map((shape): [string, string] => [shape, (run as Element).props.color as string]))
}
const STATE: State = {
  thread: {
    id: THREAD, name: 'Birds', agent: { state: 'ready' }, model: { display_name: 'GPT-6 Sol', reasoning_level: 'medium', service_tier_display_name: 'Fast' },
    workspace: { cwd: '/srv/birds' }, usage: { context: { context_window_size: 258_400, used_tokens: 4_000 } },
  },
}

describe('the footer', () => {
  test('has 60 squares in the order sent, the totals, and what Codex itself would show', () => {
    const codex = new Codex()
    turn(codex)
    const tree = footer(STATE, session(codex))
    expect(linesOf(tree)).toEqual([`${'■'.repeat(57)}□□□ ${count(codex.used)}/258,400`, 'GPT-6 Sol medium fast · /srv/birds · Birds'])
    const colors = squaresIn(tree).map(([, color]) => color)
    expect([colors.length, colors[0], colors.at(-1)]).toEqual([60, COLORS.tools, COLORS.free])
  })

  test('has an empty column behind tools whose position is not known, where the line never breaks', () => {
    const codex = new Codex({ isOutside: true })
    turn(codex)
    const shapes = squaresIn(footer(STATE, session(codex))).map(([shape]) => shape)
    expect([shapes.length, shapes.indexOf('\u00a0'), shapes.includes(' ')]).toEqual([60, 1, false])
  })

  test('marks an estimate, and is hollow once compacted', () => {
    const codex = new Codex()
    turn(codex)
    codex.prompt('And which of them lands?')
    expect(linesOf(footer(STATE, session(codex)))[0]).toMatch(/ ~[\d,]+\/258,400$/)
    codex.compact()
    const [line] = linesOf(footer(STATE, session(codex)))
    expect([line!.startsWith('□'), /~[\d,]+\/258,400$/.test(line!)]).toEqual([true, true])
  })

  test('blinks in the reserve once nothing else is free', () => {
    const codex = new Codex()
    turn(codex)
    const full: State = { thread: { usage: { context: { context_window_size: Math.round(codex.used / 0.96) } } } }
    const squares = squaresIn(footer(full, session(codex), { isLit: true }))
    expect(squares.slice(-2)).toEqual([['□', COLORS.reply], ['□', COLORS.reserve]])
    expect(squares.some(([shape, color]) => shape === '■' && color === COLORS.free)).toBe(false)
  })

  test('is empty before the first message, and when nothing at all is known', () => {
    const empty = `${'■'.repeat(57)}□□□`
    expect(linesOf(footer({ thread: { id: THREAD, model: { display_name: 'GPT-6 Sol' } } }, undefined))).toEqual([empty, 'GPT-6 Sol default'])
    expect(linesOf(footer({}, undefined))).toEqual([empty])
    // Unrecorded tools could be of any size until something was counted.
    const codex = new Codex({ isOutside: true })
    codex.prompt('Which birds are in my notes?')
    expect(linesOf(footer(STATE, session(codex)))[0]).toBe(empty)
  })

  test('says why there is no order, with what Codex counts', () => {
    const lost = session(new Codex())
    lost.lose('a part is missing')
    expect(linesOf(footer(STATE, lost))[0]).toBe('Context 2% used · order unavailable: a part is missing')
    expect(linesOf(footer({}, lost))).toEqual(['order unavailable: a part is missing'])
  })
})

describe('what Codex asks for', () => {
  const never = () => new Promise<void>(() => {})
  const provide = (files = new Files(), sleep: () => Promise<void> = never) => new Provider(HOME, files, sleep)
  const ask = async (provider: Provider, state: State): Promise<Element> => {
    const answer = (await provider.answer('resources/read', { _meta: { 'com.openai/codex-statusline-state': state } })) as { contents: { text: string }[] }
    return JSON.parse(answer.contents[0]!.text)
  }
  const as = (state: string): State => ({ thread: { ...STATE.thread, agent: { state } } })

  test('is one tool, hidden from the model, that points to a footer', async () => {
    const { tools } = (await provide().answer('tools/list')) as { tools: any[] }
    expect([tools.length, tools[0]._meta.ui.visibility, tools[0]._meta['openai/ui'].entrypoints]).toEqual([1, ['app'], [{ type: 'statusline', resourceUri: 'ui://fullcontext/footer' }]])
  })

  test('is nothing that this does not know', async () => {
    expect(await provide().answer('prompts/list')).toBe(undefined)
  })

  test('has the next square blink while the model writes, and not while a tool is at work', async () => {
    const codex = new Codex()
    const files = new Files()
    const provider = provide(files)
    /** Whether the first free square is lit, each time that Codex asks. */
    const watch = async (states: string[]): Promise<boolean[]> => {
      files.all.set(FILE, codex.file())
      const next = squaresIn(footer(STATE, session(codex))).findIndex(([, color]) => color === COLORS.free)
      const lit: boolean[] = []
      for (const state of states) lit.push(squaresIn(await ask(provider, as(state)))[next]![1] === COLORS.reply)
      return lit
    }
    turn(codex)
    codex.prompt('And which of them lands?')
    expect(await watch(['working', 'thinking', 'working', 'ready', 'working'])).toEqual([true, false, true, false, true])
    codex.step({ calls: [{ name: 'exec', input: 'text(1)' }] })
    expect(await watch(['working', 'working', 'thinking'])).toEqual([false, false, false])
  })

  test('is kept in mind for the six threads looked at last', async () => {
    const files = new Files(), provider = provide(files)
    let searches = 0
    const { list } = files
    files.list = (folder, isDeep) => {
      if (isDeep && folder.endsWith('/sessions')) searches++
      return list(folder, isDeep)
    }
    const look = async (...nths: number[]): Promise<number> => {
      for (const nth of nths) await ask(provider, { thread: { id: THREAD.replace(/.$/, String(nth)) } })
      return searches
    }
    expect([await look(1, 2, 3, 4, 5, 6), await look(1), await look(7), await look(1), await look(2)]).toEqual([6, 6, 7, 7, 8])
  })

  test('is told when the file is missing, takes too long, or cannot be read', async () => {
    const files = new Files()
    const first = async (provider: Provider) => linesOf(await ask(provider, STATE))[0]
    expect(await first(provide(files))).toBe('Context 2% used · order unavailable: the session file was not found')
    files.all.set(FILE, new Codex().file())
    files.read = () => new Promise(() => {})
    expect(await first(provide(files, async () => {}))).toBe('Context 2% used · order unavailable: the session is still being read')
    files.read = async () => { throw new Error('not allowed') }
    expect(await first(provide(files))).toBe('Context 2% used · order unavailable: the session file could not be read')
  })
})
