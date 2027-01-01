/** @jsxImportSource @opentui/solid */
import { Plugin } from '@opencode/plugin/tui'
import type { Context, PanelInput } from '@opencode/plugin/tui/context'
import { RGBA, StyledText, TextAttributes } from '@opentui/core'
import type { BoxRenderable, MouseEvent, ScrollBoxRenderable, TextChunk, TextRenderable } from '@opentui/core'
import type { JSX } from '@opentui/solid'
import { batch, createEffect, createMemo, createSignal, mapArray, on, onCleanup, untrack } from 'solid-js'

import { layOut } from '../src/bar.ts'
import type { Group } from '../src/bar.ts'
import { cardsFor } from '../src/cards.ts'
import type { Line } from '../src/detail.ts'
import type { Kind } from '../src/kinds.ts'
import { COLORS, glyph } from '../src/palette.ts'
import { byType, columnNames, inOrder, summary } from '../src/pane.ts'
import { chosenCell, chosenOf, fitted, foldsOf, gistOf, goneLines, openGroups, pageOf, segmentOf } from '../src/segment.ts'
import type { Chosen, Piece } from '../src/segment.ts'
import type { Snapshot } from '../src/snapshot.ts'
import { count } from '../src/words.ts'
import type { Asked, Told } from './recorder.ts'
import { FullContext } from './rpc.ts'
import { Shelf } from './shelf.ts'
import { isWriting } from './stored.ts'
import type { Stored } from './stored.ts'
import { Watch } from './watch.ts'
import type { Host } from './watch.ts'

const PANEL = 'fullcontext'
const CARD_WIDTH = 104
const CARD_ROWS = 15
/** Sessions kept at hand, for when they are shown again. */
const MOST_LIVE = 5
/** Milliseconds in which what happens is taken in together. */
const TOGETHER = 120
const PAGE = 200

const HUES = Object.fromEntries(Object.entries(COLORS).map(([kind, color]) => [kind, RGBA.fromHex(color)])) as Record<Kind, RGBA>
/** What is drawn on a color of its own. */
const DARK = RGBA.fromHex('#101010')

const ink = (text: string, fg: RGBA, { bg, isBold }: { bg?: RGBA; isBold?: boolean } = {}): TextChunk =>
  ({ __isChunk: true, text, fg, ...(bg && { bg }), attributes: isBold ? TextAttributes.BOLD : 0 })

/** What `draw` gives is drawn anew whenever something changes that it reads. */
const changing = (draw: () => unknown): JSX.Element => draw as unknown as JSX.Element
/** The same for what has state of its own: that is gone before anything in it could work with what it no longer has. */
const taking = (draw: () => unknown): JSX.Element => changing(createMemo(draw))

const cutTo = (text: string, most: number): string => (text.length > most ? `${text.slice(0, Math.max(0, most - 1))}…` : text)

/** `text` with line breaks for some of its spaces: the terminal's own would come inside a figure too. It starts in column `from`, and ends in `end`. */
function wrap(text: string, width: number, from = 0): { text: string; end: number } {
  let end = from
  let rows = ''
  text.split(' ').forEach((word, index) => {
    const isNext = index > 0 && end > 0 && end + 1 + word.length > width
    rows += `${index === 0 ? '' : isNext ? '\n' : ' '}${word}`
    end = (isNext ? 0 : index === 0 ? end : end + 1) + word.length
  })
  return { text: rows, end }
}

type Live = { watch: Watch; snapshot: () => Snapshot | undefined; timer?: ReturnType<typeof setTimeout>; isRecorded?: boolean }

export default Plugin.define({
  id: 'fullcontext',
  setup(context: Context) {
    const { client, data, ui } = context
    const shelf = new Shelf(context, () => shown !== undefined && soon(shown))

    const host: Host = {
      now: Date.now,
      later: (ms, run) => {
        const timer = setTimeout(run, ms)
        return () => clearTimeout(timer)
      },
      isShown: session => session === shown,
      async *pages(sessionID) {
        for (let cursor: string | undefined; ;) {
          const page = await client.message.list({ sessionID, limit: PAGE, ...(cursor === undefined ? { order: 'asc' } : { cursor }) })
          yield page.data as unknown as Stored[]
          if (page.data.length === 0 || !page.cursor.next) return
          cursor = page.cursor.next
        }
      },
      newest: session => untrack(() => delivered(session)),
      message: (sessionID, messageID) => client.session.message.get({ sessionID, messageID }) as unknown as Promise<Stored>,
      records: async (asked: Asked) => (await client.rpc(FullContext).records(asked)) as unknown as Told,
      known: (session, model) => untrack(() => shelf.known(session, model)),
    }

    /** What a session holds, without the prompts that still wait for their turn: those lie where they were typed. */
    function delivered(session: string): Stored[] {
      const waiting = new Set<string>(data.session.pending.list(session).map(({ id }) => id))
      return data.session.message.list(session).filter(({ id }) => !waiting.has(id)) as unknown as Stored[]
    }

    const lives = new Map<string, Live>()
    let shown: string | undefined
    function liveOf(session: string): Live {
      let live = lives.get(session)
      if (live === undefined) {
        const [snapshot, show] = createSignal<Snapshot>()
        const watch = new Watch(session, host, () => show(watch.snapshot))
        live = { watch, snapshot }
      }
      lives.delete(session)
      lives.set(session, live)
      if (lives.size > MOST_LIVE) lives.delete(lives.keys().next().value!)
      return live
    }

    /** Takes in what happened in a session, if it is on the screen, along with what follows right after. */
    function soon(session: string, isRecorded = false): void {
      const live = lives.get(session)
      if (live === undefined || session !== shown) return
      live.isRecorded ||= isRecorded
      live.timer ??= setTimeout(() => {
        void live.watch.refresh(live.isRecorded)
        live.timer = undefined
        live.isRecorded = false
      }, TOGETHER)
    }
    onCleanup(data.listen(({ details }) => {
      const { type, data: said } = details as { type: string; data?: { session?: string; sessionID?: string } }
      if (type === `rpc.${FullContext.id}.recorded`) soon(said!.session!, true)
      else if (said?.sessionID !== undefined && !/\.(delta|progress|started)$/.test(type)) soon(said.sessionID)
    }))

    // What the panel shows: the whole window, or the squares that were chosen, whose texts are read as it opens and dropped with it.
    const [chosen, choose] = createSignal<Chosen>()
    const [texts, setTexts] = createSignal<ReadonlyMap<string, { size: number; text: string }>>(new Map())
    const [expanded, setExpanded] = createSignal<ReadonlyMap<string, number>>(new Map())
    const [isInOrder, setInOrder] = createSignal(false)
    const [page, setPage] = createSignal(0)
    const [openKind, setOpenKind] = createSignal<Kind>()
    /** Gives the keys to the panel, or to the one that is about to open. */
    let focus: (() => void) | undefined
    let isToFocus = false

    function open(group: Chosen | undefined): void {
      batch(() => {
        choose(group)
        setTexts(new Map())
        setExpanded(new Map())
      })
      isToFocus = group === undefined
      ui.panel.open(PANEL)
      if (isToFocus) focus?.()
    }
    createEffect(on(() => ui.panel.current(), current => current === undefined && choose(undefined)))
    context.keymap.layer(() => ({
      mode: 'global',
      commands: [{ id: 'fullcontext.show', title: 'Show everything in the context window, by type or in order', slash: { name: 'fullcontext' }, run: () => open(undefined) }],
    }))

    const base = () => context.theme.text.base
    const muted = () => context.theme.text.muted

    /** A text that is drawn anew whenever what `chunks` reads changes. */
    const written = (chunks: () => TextChunk[], props: JSX.IntrinsicElements['text'] = {}): JSX.Element =>
      <text {...props} ref={(node: TextRenderable) => createEffect(() => { node.content = new StyledText(chunks()) })} />

    /** One line, its figure padded to `pad` characters, in rows of `width`; or in only one, where it `isCut` to that. */
    const row = (line: Line, isSent: boolean, pad: number, width: number, isCut: boolean): JSX.Element =>
      written(() => {
        const fg = line.isDim ? muted() : base()
        const text = line.isTitle || line.figure === undefined ? line.text : `${line.figure.padStart(pad)}  ${line.text}`
        const more = line.isTitle && line.figure !== undefined ? `  ${line.figure}` : ''
        const from = line.kind ? 2 : 0
        const first = isCut ? { text: cutTo(text, width - from - more.length), end: 0 } : wrap(text, width, from)
        return [
          ...(line.kind ? [ink(`${glyph(line.kind, isSent)} `, HUES[line.kind])] : []),
          ink(first.text, fg, { isBold: line.isTitle }), ...(more === '' ? [] : [ink(isCut ? more : wrap(more, width, first.end).text, fg)]),
        ]
      }, isCut ? { wrapMode: 'none', truncate: true } : { wrapMode: 'word' })

    function button(label: () => string, press: () => void, isPlain = false): JSX.Element {
      const [isOver, setOver] = createSignal(false)
      return written(() => {
        const { raised } = context.theme.background
        return isPlain ? [ink(label(), isOver() ? base() : muted())] : [ink(` ${label()} `, base(), { bg: isOver() ? raised.max : raised.high })]
      }, {
        selectable: false, flexShrink: 0, wrapMode: 'none', onMouseOver: () => setOver(true), onMouseOut: () => setOver(false),
        onMouseUp: event => { if (event.button === 0) press() },
      })
    }

    context.ui.slot({
      append: 'session.composer.top',
      render: input => {
        let node: BoxRenderable | undefined
        const [width, setWidth] = createSignal(0)
        /** The column that the pointer is on. */
        const [at, setAt] = createSignal<number>()
        const [isLit, setLit] = createSignal(true)

        const live = createMemo(() => liveOf(input.sessionID))
        createEffect(() => {
          shown = input.sessionID
          void live().watch.refresh(true)
        })
        onCleanup(() => { shown = undefined })

        const bar = createMemo(() => {
          const snapshot = live().snapshot()
          if (snapshot === undefined || snapshot.state === 'unavailable' || snapshot.facts.window === 0 || width() === 0) return undefined
          return layOut(snapshot.parts, snapshot.facts.window, snapshot.facts.threshold, width())
        })
        const over = createMemo(() => {
          const column = at()
          const index = column === undefined ? -1 : bar()?.groups.findIndex(({ first, count }) => first <= column && column < first + count) ?? -1
          return index < 0 ? undefined : index
        })
        const lit = createMemo(() => {
          const [snapshot, picked, now] = [live().snapshot(), chosen(), bar()]
          return snapshot && picked && now ? openGroups(chosenCell(picked, snapshot), now) : new Set<number>()
        })
        const isRunning = createMemo(() => data.session.status(input.sessionID) === 'running' && isWriting(delivered(input.sessionID).at(-1)))
        /** The group whose first square blinks. */
        const beat = createMemo(() => {
          const groups = bar()?.groups ?? []
          const first = (kind: Kind) => groups.findIndex(({ cell }) => cell.kind === kind)
          return !isRunning() ? -1 : first('free') < 0 ? first('reserve') : first('free')
        })
        createEffect(() => {
          if (beat() < 0) return
          const timer = setInterval(() => setLit(was => !was), 500)
          onCleanup(() => {
            clearInterval(timer)
            setLit(true)
          })
        })

        const cells = (): TextChunk[] => {
          const snapshot = live().snapshot()
          if (snapshot === undefined) return []
          const { tokens = 0, window } = snapshot.facts
          if (window === 0) return [ink(`Context ${count(tokens)} tokens used · opencode does not know the size of this model’s window`, muted())]
          if (snapshot.state === 'unavailable') return [ink(`Context ${Math.round((100 * tokens) / window)}% used · order unavailable: ${snapshot.why}`, muted())]
          let end = 0
          return (bar()?.groups ?? []).flatMap(({ first, count, cell: { kind } }, index): TextChunk[] => {
            const gap = ink(' '.repeat(first - end), base())
            end = first + count
            const isOpen = over() === index || lit().has(index)
            const [fg, bg] = isOpen ? [DARK, HUES[kind]] : [HUES[kind], undefined]
            const shape = glyph(kind, snapshot.state === 'ready')
            if (index !== beat() || over() === index) return [gap, ink(shape.repeat(count), fg, { bg })]
            return [gap, ink(shape, isLit() ? HUES.reply : fg, { bg }), ink(shape.repeat(count - 1), fg, { bg })]
          })
        }

        const dealt = createMemo(() => {
          const [snapshot, now] = [live().snapshot(), bar()]
          // The rows above the bar are all there is for a card.
          const rows = over() === undefined ? 0 : Math.min(CARD_ROWS, node?.y ?? 0)
          const columns = Math.min(CARD_WIDTH, width())
          return snapshot && now && rows >= 4 ? { cards: cardsFor(snapshot, now, rows - 2, columns - 4), columns, isSent: snapshot.state === 'ready' } : undefined
        })
        const card = () => {
          const [index, hand] = [over(), dealt()]
          const one = index === undefined ? undefined : hand?.cards[index]
          if (hand === undefined || one === undefined) return undefined
          return (
            <box
              position="absolute" zIndex={90} bottom={1} width={hand.columns} height={one.lines.length + 2} flexDirection="column"
              left={Math.round(Math.max(0, Math.min(one.first + one.count / 2 - hand.columns / 2, width() - hand.columns)))}
              border borderStyle="rounded" borderColor={HUES[one.kind]} backgroundColor={context.theme.background.raised.base} paddingLeft={1} paddingRight={1}
            >
              {one.lines.map(line => row(line, hand.isSent, 8, hand.columns - 4, true))}
            </box>
          )
        }

        const point = (event: MouseEvent) => setAt(event.x - (node?.x ?? 0))
        const press = (event: MouseEvent) => {
          point(event)
          const [index, now, snapshot] = [over(), bar(), live().snapshot()]
          if (event.button !== 0 || index === undefined || !now || !snapshot) return
          open(chosenOf(now.groups[index]!, snapshot))
          // opencode gives a panel the keys as it opens, and takes the next click for a wish to have them back.
          queueMicrotask(() => context.keymap.dispatch('pane.focus.left'))
        }
        return (
          <box width="100%" height={1} flexShrink={0} ref={(value: BoxRenderable) => { node = value }} onSizeChange={() => setWidth(node?.width ?? 0)}>
            {written(cells, { selectable: false, wrapMode: 'none', truncate: true, onMouseOver: point, onMouseMove: point, onMouseOut: () => setAt(undefined), onMouseUp: press })}
            {changing(card)}
          </box>
        )
      },
    })

    context.ui.slot({
      append: 'session.panel',
      render: input => {
        const isHere = createMemo(() => input.name === PANEL)
        return taking(() => (isHere() ? untrack(() => panel(input)) : undefined))
      },
    })

    function panel(input: PanelInput): JSX.Element {
      let scroll: ScrollBoxRenderable | undefined
      const live = createMemo(() => liveOf(input.sessionID))
      const snapshot = () => live().snapshot()
      const isSent = () => snapshot()?.state === 'ready'
      /** Characters in a line, beside the panel's edges and its scroll bar. */
      const width = () => Math.max(20, input.width - 5)
      // Where a first line has no room on one row, it has two.
      const room = () => (width() < 72 ? 2 * width() : width())
      const line = (one: Line) => row(one, isSent(), 7, width(), one.figure !== undefined && !one.isTitle)
      const toStart = () => scroll?.scrollTo(0)
      const isThere = createMemo(() => snapshot() !== undefined)
      const isSegment = createMemo(() => chosen() !== undefined && snapshot() !== undefined && snapshot()!.state !== 'unavailable')
      const turnPage = (by: number) => {
        const now = snapshot()
        if (!isInOrder() || now === undefined || isSegment()) return
        setPage(at => Math.max(0, Math.min(inOrder(now, 0).pages - 1, at + by)))
        toStart()
      }
      const swap = () => {
        if (!isSent() || isSegment()) return
        setInOrder(was => !was)
        setPage(0)
      }
      const by = (rows: () => number) => () => scroll?.scrollBy(rows())
      const height = () => scroll?.viewport.height ?? 1
      context.keymap.layer(() => ({
        enabled: () => input.focused,
        commands: [
          { bind: 'escape', title: 'Close Full Context', run: input.close },
          { bind: 'o', title: 'By type or in order', run: swap },
          { bind: 'n', title: 'Later part of the window', run: () => turnPage(1) },
          { bind: 'p', title: 'Earlier part of the window', run: () => turnPage(-1) },
          { bind: 'up', title: 'Scroll up', run: by(() => -1) }, { bind: 'down', title: 'Scroll down', run: by(() => 1) },
          { bind: 'pageup', title: 'Scroll up a page', run: by(() => -height()) }, { bind: 'pagedown', title: 'Scroll down a page', run: by(height) },
          { bind: 'home', title: 'Scroll to the start', run: toStart }, { bind: 'end', title: 'Scroll to the end', run: () => scroll?.scrollTo(scroll.scrollHeight) },
        ],
      }))
      if (isToFocus) queueMicrotask(input.focus)
      focus = input.focus
      onCleanup(() => { focus = undefined })

      const close = () => button(() => (input.focused ? 'esc: close' : 'close'), input.close)
      return (
        <box flexDirection="column" flexGrow={1} minHeight={0} paddingLeft={1} paddingRight={1} paddingTop={1}>
          <scrollbox
            ref={(value: ScrollBoxRenderable) => { scroll = value }} flexGrow={1} minHeight={0}
            verticalScrollbarOptions={{ paddingLeft: 1, trackOptions: { backgroundColor: context.theme.background.raised.base, foregroundColor: context.theme.scrollbar.base } }}
          >
            {taking(() => {
              const isOne = isSegment()
              if (!isThere()) return written(() => [ink('Reading this session…', muted())])
              return untrack(() => (isOne ? segment() : whole()))
            })}
          </scrollbox>
          <box flexDirection="row" gap={1} marginTop={1} flexShrink={0}>
            {changing(() => (isSegment() ? button(() => 'Full view', () => { open(undefined); toStart() }) : undefined))}
            {close()}
          </box>
        </box>
      )

      function segment(): JSX.Element {
        const cell = createMemo(() => chosenCell(chosen()!, snapshot()!))
        const shape = createMemo(() => {
          const found = cell()
          if (found) return segmentOf(found, snapshot()!, room())
          const [title, ...facts] = goneLines(chosen()!, snapshot()!)
          return { title: title!, facts, pieces: [] }
        })
        const pieces = createMemo(() => shape().pieces)
        const said = (piece: Piece) => (piece.source ? texts().get(piece.id)?.text : '(No text is recorded for this.)')
        const isRead = createMemo(() => pieces().every(piece => said(piece) !== undefined))
        const folds = createMemo(() => {
          const isFolded = isRead() ? foldsOf(pieces(), pieces().map(piece => said(piece)!), width()) : []
          return new Set(pieces().filter((_, index) => isFolded[index]).map(piece => piece.id))
        })
        const reading = new Set<string>()
        createEffect(() => {
          const missing = pieces().filter(({ id, source }) => source && texts().get(id)?.size !== source.size && !reading.has(`${id} ${source.size}`))
          if (missing.length === 0) return
          for (const { id, source } of missing) reading.add(`${id} ${source!.size}`)
          void live().watch.read(missing.map(piece => piece.source!)).then(found =>
            setTexts(was => new Map([...was, ...missing.map(({ id, source }): [string, { size: number; text: string }] => [id, { size: source!.size, text: found.get(id)! }])])))
        })
        const ids = createMemo(() => (isRead() ? pieces().map(piece => piece.id) : []), [], { equals: (a, b) => a.join() === b.join() })

        const boxOf = (id: string): JSX.Element => {
          let box: BoxRenderable | undefined
          const piece = createMemo(() => pieces().find(one => one.id === id))
          const text = createMemo(() => (piece() && said(piece()!)) ?? '')
          const isFold = createMemo(() => folds().has(id))
          const isOpen = createMemo(() => expanded().has(id))
          const turn = (by: number) => () => {
            setExpanded(was => new Map(was).set(id, (was.get(id) ?? 0) + by))
            if (scroll && box) scroll.scrollTo(ids().length > 1 ? box.y - scroll.content.y : 0)
          }
          const words = () => {
            const at = expanded().get(id) ?? 0
            const { text: shown, pages } = pageOf(text(), at)
            return (
              <box flexDirection="column">
                {written(() => [ink(shown, base())], { wrapMode: 'word' })}
                {pages > 1 && (
                  <box flexDirection="row" gap={1} marginTop={1}>
                    {at > 0 && button(() => 'earlier', turn(-1))}
                    {at < pages - 1 && button(() => 'later', turn(1))}
                    {written(() => [ink(`part ${at + 1} of ${pages}`, muted())])}
                  </box>
                )}
              </box>
            )
          }
          const toggle = () => setExpanded(was => {
            const next = new Map(was)
            if (!next.delete(id)) next.set(id, 0)
            return next
          })
          return (
            <box flexDirection="column" marginTop={1} ref={(value: BoxRenderable) => { box = value }}>
              {changing(() => (ids().length > 1 && piece() ? line(fitted(piece()!.head, width())) : undefined))}
              {changing(() => (!isFold() ? undefined : (
                <box flexDirection="row" gap={1}>
                  {button(() => (isOpen() ? 'collapse' : 'expand'), toggle)}
                  {changing(() => (isOpen() || !piece() ? undefined : written(() => [ink(cutTo(gistOf(piece()!, text()), width() - 10), base())], { wrapMode: 'none', truncate: true, flexShrink: 1 })))}
                </box>
              )))}
              {changing(() => (isFold() && !isOpen() ? undefined : words()))}
            </box>
          )
        }
        return (
          <box flexDirection="column">
            {changing(() => [shape().title, ...shape().facts].map(line))}
            {changing(() => (isRead() ? undefined : written(() => [ink('Reading…', muted())])))}
            {changing(mapArray(ids, boxOf))}
          </box>
        )
      }

      function whole(): JSX.Element {
        const list = createMemo(() => (isInOrder() && isSent() ? inOrder(snapshot()!, page()) : undefined))
        return (
          <box flexDirection="column">
            {changing(() => summary(snapshot()!, undefined).map(line))}
            {changing(() => (!isSent() ? undefined : <box flexDirection="row" marginTop={1}>{button(() => (isInOrder() ? 'o: by type' : 'o: in order'), swap)}</box>))}
            {changing(() => {
              const now = list()
              if (now === undefined) return undefined
              return (
                <box flexDirection="column" marginTop={1}>
                  {line({ text: '     from  tokens session', isDim: true })}
                  {now.lines.map(line)}
                  {now.pages > 1 && (
                    <box flexDirection="row" gap={1} marginTop={1}>
                      {button(() => 'p: earlier', () => turnPage(-1))}
                      {button(() => 'n: later', () => turnPage(1))}
                      {written(() => [ink(`page ${page() + 1} of ${now.pages}`, muted())])}
                    </box>
                  )}
                </box>
              )
            })}
            {changing(() => {
              if (list() !== undefined) return undefined
              const now = snapshot()!
              return (
                <box flexDirection="column">
                  {isSent() && <box marginTop={1}>{line({ text: columnNames(now), isDim: true })}</box>}
                  {byType(now, openKind(), room()).map(({ kind, head, lines, hidden }) => (
                    <box flexDirection="column" marginTop={1}>
                      {line(head)}
                      {lines.map(line)}
                      {(hidden > 0 || kind === openKind()) && button(
                        () => (kind === openKind() ? `  show fewer${hidden > 0 ? ` (${hidden} smaller ones not listed)` : ''}` : `  show ${hidden} more`),
                        () => setOpenKind(was => (was === kind ? undefined : kind)), true,
                      )}
                    </box>
                  ))}
                </box>
              )
            })}
          </box>
        )
      }
    }
  },
})
