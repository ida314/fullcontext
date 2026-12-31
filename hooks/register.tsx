import type { EngineInterface, Register } from 'claude-code'

import { layOut } from '../src/bar.ts'
import type { Bar, Group } from '../src/bar.ts'
import { cardsFor } from '../src/cards.ts'
import type { Card } from '../src/cards.ts'
import type { Line } from '../src/detail.ts'
import type { Kind } from '../src/kinds.ts'
import { closeSegment, countExactly, hear, live, openFull, openSegment, readPrices, refresh, refreshSoon, scrollTo } from '../src/live.ts'
import { PANE, opened } from '../src/opened.ts'
import { COLORS, glyph, paint, scopeOf } from '../src/palette.ts'
import { byType, columnNames, inOrder, summary } from '../src/pane.ts'
import { chosenCell, fitted, foldsOf, gistOf, goneLines, openGroups, pageOf, segmentOf } from '../src/segment.ts'
import type { Piece } from '../src/segment.ts'
import type { Snapshot } from '../src/snapshot.ts'

/** Cells the footer keeps clear at either side, which puts the bar under the prompt's text. */
const EDGE = 2
const CARD_WIDTH = 104
const CARD_ROWS = 15
/** Below this the pane opens above the prompt instead of beside the conversation. */
const DOCKED_FROM = 110

/** Where the status line draws the bar: its width, and the rows between it and the mode line, if those are known. */
let seat: { width: number; under?: number } = { width: 0 }
/** Requests to the model that are being answered now. */
let running = 0

/** What else is drawn follows the bar: draws it all again when the bar moves. */
function sit($: EngineInterface, width: number, under: number | undefined): void {
  if (seat.width === width && seat.under === under) return
  seat = { width, under }
  $.ui.invalidate('ui.render')
}

/** Whether the engine draws its own part, and not another mod in its place. */
const isPlain = (tree: unknown): boolean => (tree as { type?: unknown } | null)?.type === 'engine'

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    if (!e.isInteractive) return next(e)
    refreshSoon($)
    void readPrices($)
    $.clock.every(4_000, () => refresh($))
    $.clock.every(3_600_000, () => readPrices($))
    await $.command.register({ name: 'fullcontext', description: 'Show everything in the context window, by type or in order' })
    return next(e)
  })
  on('session.measure', async ($, e, next) => {
    const done = await next(e)
    refreshSoon($)
    return done
  })
  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    refreshSoon($)
    return done
  })

  // The free square blinks from a request's start to its end, however that comes. (The spinner's `mode` would be
  // cheaper to follow, but after a tool it only changes once the next reply has begun.)
  on('turn.step', async function* ($, e, next) {
    if (e.agentId !== undefined) return yield* next(e)
    running++
    $.ui.invalidate('ui.render')
    const from = $.clock.now()
    try {
      const answer = yield* next(e)
      if (answer.usage) hear({ from: await from, to: await $.clock.now(), usage: answer.usage })
      return answer
    } finally {
      running--
      $.ui.invalidate('ui.render')
    }
  })

  let laid: { snapshot: Snapshot; width: number; bar: Bar } | undefined
  let dealt: { bar: Bar; rows: number; columns: number; cards: Card[] } | undefined

  function barOf(snapshot: Snapshot): Bar {
    if (laid?.snapshot !== snapshot || laid.width !== seat.width) {
      laid = { snapshot, width: seat.width, bar: layOut(snapshot.parts, snapshot.facts.window, snapshot.facts.threshold, seat.width) }
    }
    return laid.bar
  }
  const openIn = (snapshot: Snapshot): Set<number> =>
    openGroups(opened.chosen && chosenCell(opened.chosen, snapshot), barOf(snapshot))

  on('ui.render', { component: 'StatusLine' }, async ($, e, next) => {
    const { snapshot } = live
    const below = await next(e)
    if (e.surface !== 'terminal') return below
    const { Box, Text } = $.ui.resolve(e)
    if (snapshot === undefined || snapshot.facts.window === 0 || e.props.maxRows < 1) {
      sit($, 0, undefined)
      return below
    }
    if (snapshot.state === 'unavailable') {
      sit($, 0, undefined)
      const { tokens = 0, window } = snapshot.facts
      return (
        <Box flexDirection="column">
          <Text dimColor wrap="truncate">{`  Context ${Math.round((100 * tokens) / window)}% used · order unavailable: ${snapshot.why}`}</Text>
          {below}
        </Box>
      )
    }
    const isSent = snapshot.state === 'ready'
    const lines = e.props.text === null ? 0 : e.props.text.split('\n').length
    // A pane above the prompt can leave this slot fewer rows than it says, cut from the bottom of the screen up:
    // there the bar goes last, where the clickable copy finds it whatever is cut.
    const isLast = lines > 0 && e.props.columns + 2 * EDGE < DOCKED_FROM
    sit($, e.props.columns, !isPlain(below) ? undefined : isLast ? 0 : Math.min(e.props.maxRows - 1, lines))
    const open = openIn(snapshot)
    const bar = (
      <Box flexDirection="row">
        {barOf(snapshot).groups.map((group, index) => {
          const { text, ...ink } = paint(group, index, isSent, open.has(index))
          return <Box key={`cells-${index}`} flexShrink={0}><Text {...ink}>{text}</Text></Box>
        })}
      </Box>
    )
    return <Box flexDirection="column">{isLast ? [below, bar] : [bar, below]}</Box>
  })

  // The status line takes no clicks. This slot does, and may draw over it: the same bar again, in Buttons.
  on('ui.render', { component: 'PromptHint' }, async ($, e, next) => {
    const { snapshot } = live
    const below = await next(e)
    if (e.surface !== 'terminal' || snapshot === undefined || seat.under === undefined || !isPlain(below)) return below
    const { Box, Button, Client, Text } = $.ui.resolve(e)
    const isSent = snapshot.state === 'ready'
    const { groups } = barOf(snapshot)
    const open = openIn(snapshot)
    const firstOf = (kind: Kind) => groups.findIndex(({ cell }) => cell.kind === kind)
    const at = running === 0 ? -1 : firstOf('free') < 0 ? firstOf('reserve') : firstOf('free')
    const blinking = groups[at]
    // On cells that are lit it blinks among dark squares, not grey ones.
    const off = open.has(at) ? { off: 'inverseText', ground: COLORS.free } : { off: COLORS.free }
    const button = (group: Group, index: number, part?: 'first' | 'rest') => {
      const count = part === 'first' ? 1 : part === 'rest' ? group.count - 1 : group.count
      const { text, ...ink } = paint({ ...group, count }, index, isSent, open.has(index))
      const cells = <Text {...ink}>{text}</Text>
      return (
        <Button key={`open-${index}${part === 'first' ? '-first' : ''}`} plain label={group.cell.kind} onPress={() => openSegment($, group)} hover={{ inverse: false, scope: scopeOf(index) }}>
          {part === 'rest' ? <Box width={count}>{cells}</Box> : cells}
        </Button>
      )
    }
    // The blinking square lies under its Button, which leaves its first column blank as every Button around a Box does.
    // The pointer on the group draws a mark there, and so brings a still square to lie over it.
    return (
      <Box flexDirection="row">
        {below}
        <Box position="absolute" top={-2 - seat.under} left={0} height={1} flexDirection="row">
          {blinking && (
            <Box key="pulse" position="absolute" top={0} left={blinking.first} width={1} height={1}>
              <Client key="beat" module="./pulse.tsx" props={{ shape: glyph(blinking.cell.kind, isSent), on: COLORS.reply, ...off }} width={1} height={1} />
            </Box>
          )}
          {groups.map((group, index) => {
            if (index !== at) return button(group, index)
            // A Button around nothing would show its label.
            return group.count > 1 ? button(group, index, 'rest') : <Box key="alone" width={1} hover={{ scope: scopeOf(index) }} />
          })}
          {blinking && (
            <Box key="still" position="absolute" top={0} left={blinking.first} width={1} height={1} display="none" hover={{ display: 'flex', scope: scopeOf(at) }}>
              {button(blinking, at, 'first')}
            </Box>
          )}
        </Box>
      </Box>
    )
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const { snapshot } = live
    if (e.surface !== 'terminal' || snapshot === undefined || snapshot.state === 'unavailable' || seat.width === 0 || e.props.hasSurvey || e.props.maxRows < 4) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    const bar = barOf(snapshot)
    const height = Math.min(CARD_ROWS, e.props.maxRows)
    const columns = Math.min(CARD_WIDTH, e.props.bodyColumns)
    if (dealt?.bar !== bar || dealt.rows !== height || dealt.columns !== columns) {
      dealt = { bar, rows: height, columns, cards: cardsFor(snapshot, bar, height - 2, columns - 4) }
    }
    return (
      <Box flexDirection="column">
        {dealt.cards.map((card, index) => (
          <Box
            key={`card-${index}`} display="none" hover={{ display: 'flex', scope: scopeOf(index) }} flexDirection="column" width={columns} height={height}
            marginLeft={Math.round(Math.max(0, Math.min(EDGE + card.first + card.count / 2 - columns / 2, e.props.bodyColumns - columns)))}
            borderStyle="round" borderColor={COLORS[card.kind]} paddingX={1}
          >
            {card.lines.map(line => (
              <Text wrap="truncate" dimColor={line.isDim} bold={line.isTitle}>
                {line.kind && <Text color={COLORS[line.kind]}>{`${glyph(line.kind, snapshot.state === 'ready')} `}</Text>}
                {textOf(line, 8)}
                {line.isTitle && line.figure !== undefined && <Text bold={false}>{`  ${line.figure}`}</Text>}
              </Text>
            ))}
          </Box>
        ))}
      </Box>
    )
  })

  let isInOrder = false
  let page = 0
  let open: Kind | undefined

  on('command.run', { command: 'fullcontext' }, async $ => {
    const trouble = await openFull($)
    return trouble === undefined ? {} : { text: trouble, isTextDisplayOnly: true }
  })
  on('ui.close', async ($, e, next) => {
    const done = await next(e)
    if (e.id === PANE) closeSegment($)
    return done
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const { snapshot } = live
    if (snapshot === undefined) return <Text dimColor>Reading this session’s transcript…</Text>
    const isSent = snapshot.state === 'ready'
    const redraw = () => $.ui.invalidate('ui.render')
    const toStart = () => scrollTo($, 'start')
    // Where a first line has no room on one row, it has two.
    const roomFor = (columns: number) => (columns < 72 ? 2 * columns : columns)
    const row = (line: Line) => (
      <Text wrap={line.figure === undefined || line.isTitle ? 'wrap' : 'truncate'} dimColor={line.isDim} bold={line.isTitle}>
        {line.kind && <Text color={COLORS[line.kind]}>{`${glyph(line.kind, isSent)} `}</Text>}
        {textOf(line, 7)}
        {line.isTitle && line.figure !== undefined && <Text bold={false}>{`  ${line.figure}`}</Text>}
      </Text>
    )

    if (opened.chosen && snapshot.state !== 'unavailable') {
      const cell = chosenCell(opened.chosen, snapshot)
      const [title, ...gone] = goneLines(opened.chosen, snapshot)
      const segment = cell ? segmentOf(cell, snapshot, roomFor(e.props.bodyColumns)) : { title: title!, facts: gone, pieces: [] }
      const { pieces } = segment
      const read = pieces.map(({ id, source }) => (source ? opened.texts.get(id) : '(No text is recorded for this.)'))
      const texts = read.filter(text => text !== undefined)
      const isRead = texts.length === pieces.length
      const width = e.props.bodyColumns - 3
      const folds = isRead ? foldsOf(pieces, texts, width) : []
      // Another key once it is expanded: the pane scrolls to a key when it is drawn, so not before the text is there.
      const keyOf = (id: string) => (opened.expanded.has(id) ? `open-${id}` : id)
      const words = ({ id }: Piece, whole: string) => {
        const { expanded } = opened
        const at = expanded.get(id) ?? 0
        const { text, pages } = pageOf(whole, at)
        const turn = (by: number) => () => {
          expanded.set(id, at + by)
          redraw()
          return pieces.length > 1 ? scrollTo($, { key: keyOf(id) }, 'start') : toStart()
        }
        return (
          <Box flexDirection="column">
            <Text>{text}</Text>
            {pages > 1 && (
              <Box flexDirection="row" gap={1} marginTop={1}>
                {at > 0 && <Button key={`back-${id}`} onPress={turn(-1)}>earlier</Button>}
                {at < pages - 1 && <Button key={`on-${id}`} onPress={turn(1)}>later</Button>}
                <Text dimColor>{`part ${at + 1} of ${pages}`}</Text>
              </Box>
            )}
          </Box>
        )
      }
      const fold = (piece: Piece, whole: string) => {
        const { id } = piece
        const isOpen = opened.expanded.has(id)
        const toggle = () => {
          if (isOpen) opened.expanded.delete(id)
          else opened.expanded.set(id, 0)
          redraw()
          return scrollTo($, { key: keyOf(id) })
        }
        return (
          <Box flexDirection="column">
            <Box flexDirection="row" gap={1}>
              <Button key={`fold-${id}`} onPress={toggle}>{isOpen ? 'collapse' : 'expand'}</Button>
              {!isOpen && <Text wrap="truncate">{gistOf(piece, whole)}</Text>}
            </Box>
            {isOpen && words(piece, whole)}
          </Box>
        )
      }
      return (
        <Box flexDirection="column">
          {row(segment.title)}
          <Box flexDirection="column" overflowY="scroll" paddingRight={3}>
            {segment.facts.map(row)}
            {!isRead && <Text dimColor>Reading…</Text>}
            {isRead && pieces.map((piece, index) => (
              <Box key={keyOf(piece.id)} flexDirection="column" marginTop={1}>
                {pieces.length > 1 && row(fitted(piece.head, width))}
                {(folds[index] ? fold : words)(piece, texts[index]!)}
              </Box>
            ))}
          </Box>
          <Box marginTop={1}>
            <Button key="full" onPress={async () => { await openFull($) }}>Full view</Button>
          </Box>
        </Box>
      )
    }

    const list = isInOrder ? inOrder(snapshot, page) : undefined
    return (
      <Box flexDirection="column">
        {summary(snapshot, live.recount).map(row)}
        {isSent && (
          <Box flexDirection="row" gap={1} marginTop={1}>
            <Button key="view" hotkey="o" onPress={() => { isInOrder = !isInOrder; page = 0; redraw() }}>{isInOrder ? 'o: by type' : 'o: in order'}</Button>
            <Button key="count" hotkey="c" onPress={() => countExactly($)}>{live.isCounting ? 'counting…' : 'c: count exactly (asks the API)'}</Button>
          </Box>
        )}
        {list && (
          <Box flexDirection="column" marginTop={1}>
            <Text dimColor>{'     from  tokens session'}</Text>
            {list.lines.map(row)}
            {list.pages > 1 && (
              <Box flexDirection="row" gap={1} marginTop={1}>
                <Button key="back" hotkey="p" onPress={() => { page = Math.max(0, page - 1); redraw() }}>p: earlier</Button>
                <Button key="on" hotkey="n" onPress={() => { page = Math.min(list.pages - 1, page + 1); redraw() }}>n: later</Button>
                <Text dimColor>{`page ${page + 1} of ${list.pages}`}</Text>
              </Box>
            )}
          </Box>
        )}
        {!list && isSent && <Box marginTop={1}><Text dimColor>{columnNames(snapshot)}</Text></Box>}
        {!list && byType(snapshot, open, roomFor(e.props.bodyColumns)).map(section => (
          <Box flexDirection="column" marginTop={1}>
            {row(section.head)}
            {section.lines.map(row)}
            {(section.hidden > 0 || section.kind === open) && (
              <Button key={`all-${section.kind}`} plain dimColor onPress={() => { open = section.kind === open ? undefined : section.kind; redraw() }}>
                {section.kind === open ? `  show fewer${section.hidden > 0 ? ` (${section.hidden} smaller ones not listed)` : ''}` : `  show ${section.hidden} more`}
              </Button>
            )}
          </Box>
        ))}
      </Box>
    )
  })
}

const textOf = (line: Line, pad: number): string =>
  line.isTitle || line.figure === undefined ? line.text : `${line.figure.padStart(pad)}  ${line.text}`
