import { blanks, heaviest } from './bar.ts'
import type { Bar, Cell, Group, Slice } from './bar.ts'
import { factsOf, ownOf, topOf } from './cards.ts'
import { costSoFar, inFull, notesOf, sectionNote, spread, titleOf, when } from './detail.ts'
import type { Line } from './detail.ts'
import { oneLine } from './json.ts'
import { isSetup } from './kinds.ts'
import type { Kind } from './kinds.ts'
import { sizeOf } from './ledger.ts'
import type { Item, Part, Source } from './parts.ts'
import type { Snapshot } from './snapshot.ts'
import { idOf } from './texts.ts'
import { clock, count, plural, roughly, shortPath, tokensText } from './words.ts'

/** The squares that were clicked, as shares of the parts they hold: a part's size can change with every answer. */
export type Chosen = { kind: Kind; name: string; holds: { part: Part; from: number; share: number }[] }

/** One text of a segment, under its own heading. */
export type Piece = {
  id: string
  head: Line
  source?: Source
  /** A tool call or a tool's output, which starts folded; and what the call was for. */
  isCall?: boolean
  gist?: string
}

export type Segment = {
  title: Line
  facts: Line[]
  pieces: Piece[]
}

export const chosenOf = ({ cell }: Group, snap: Snapshot): Chosen => ({
  kind: cell.kind,
  name: topOf(cell, snap, 200)[0]!.text,
  holds: cell.kind === 'free' || cell.kind === 'reserve' ? [] : cell.slices.map(({ part, start, tokens }) => ({
    part, from: (start + 1 - (snap.starts.get(part) ?? start + 1)) / sizeOf(part), share: tokens / sizeOf(part),
  })),
})

/** What was chosen, as it lies in the window now; undefined once none of it does. */
export function chosenCell({ kind, holds }: Chosen, snap: Snapshot): Cell | undefined {
  const slices = holds.flatMap(({ part, from, share }): Slice[] => {
    const now = snap.starts.has(part) ? part : twinOf(part, snap)
    return now ? [{ part: now, start: snap.starts.get(now)! - 1 + from * sizeOf(now), tokens: share * sizeOf(now) }] : []
  })
  // Of a stretch of conversation, what is left decides what it is.
  if (slices.length > 0) return { kind: isSetup(kind) ? kind : heaviest(slices), slices }
  if (kind === 'free' || kind === 'reserve') return blanks(snap.used, snap.facts.window, snap.facts.threshold).find(span => span.kind === kind)
  if (!isSetup(kind) && snap.state !== 'forecast') return undefined
  // A block that was sent anew is still that block.
  let start = 0
  const all = snap.parts.map((part): Slice => ({ part, start: (start += sizeOf(part)) - sizeOf(part), tokens: sizeOf(part) }))
  const first = all.findIndex(({ part }) => part.kind === kind)
  const next = all.findIndex(({ part }, index) => index > first && part.kind !== kind)
  return first < 0 ? undefined : { kind, slices: all.slice(first, next < 0 ? undefined : next) }
}

/** The same part after the transcript was read anew. */
const twinOf = (part: Part, snap: Snapshot): Part | undefined =>
  snap.parts.find(one => one.kind === part.kind && one.label === part.label && one.at === part.at && one.preview === part.preview && one.est === part.est)

/** The groups that show the chosen cell: each has most of itself in it, or most of it in itself. */
export function openGroups(cell: Cell | undefined, bar: Bar): Set<number> {
  if (cell === undefined) return new Set()
  const ends = ({ slices }: Cell): [number, number] => [slices[0]!.start, slices.at(-1)!.start + slices.at(-1)!.tokens]
  const [from, to] = ends(cell)
  const shares = bar.groups.map(group => {
    const [start, end] = ends(group.cell)
    return Math.max(0, Math.min(to, end) - Math.max(from, start)) / Math.max(1e-9, Math.min(to - from, end - start))
  })
  const best = Math.max(...shares)
  return new Set(shares.flatMap((share, index) => (share > 0 && (share > 0.5 || share === best) ? [index] : [])))
}

/** Everything about a cell: the facts of its card, then each piece of it in the order sent. */
export function segmentOf(cell: Cell, snap: Snapshot, width: number): Segment {
  const [title, ...facts] = topOf(cell, snap, width)
  const own = [...new Set(ownOf(cell).map(slice => slice.part))]
  const isFilled = snap.state === 'ready' && cell.kind !== 'free' && cell.kind !== 'reserve'
  if (!isFilled || isSetup(cell.kind)) facts.push(...notesOf(cell.kind, snap, own).map(inFull))
  // A single thing says here what a heading of its own would.
  else if (own.length === 1) facts.push(...factsOf(own[0]!, snap.now).slice(0, own[0]!.kind === 'output' ? 2 : 1))
  else {
    const mine = own.filter(one => one.kind === 'user').length
    facts.push({ text: `${plural(own.length, 'item')}${mine === 0 ? '' : `, ${mine === 1 ? 'one of them your message' : `${mine} of them your messages`}`}`, isDim: true })
  }
  // The title counts the block alone, and the pieces below hold these too.
  const guests = isFilled ? cell.slices.filter(({ part }) => !own.includes(part)) : []
  if (guests.length > 0) {
    const tokens = guests.reduce((total, slice) => total + slice.tokens, 0)
    facts.push({ text: `Also here, too small for a square: ~${count(tokens)} tokens${priceText(snap, guests)}`, isDim: true })
  }
  return { title: title!, facts, pieces: isFilled ? piecesOf(cell, snap) : [] }
}

const priceText = (snap: Snapshot, stretches: readonly { part: Part; tokens: number }[]): string => {
  const cost = costSoFar(snap, stretches)
  return cost === undefined ? '' : ` · ${roughly(cost)}`
}

function piecesOf({ kind, slices }: Cell, snap: Snapshot): Piece[] {
  const priceOf = (part: Part, tokens: number): string => priceText(snap, [{ part, tokens }])
  return slices.flatMap(({ part, tokens }, index) => {
    const start = snap.starts.get(part) ?? 1
    // Things too small for a cell of their own keep their color, to tell them from the block they lie by.
    const mark = isSetup(kind) && part.kind === kind ? {} : { kind: part.kind }
    if (part.items?.length && part.items.every(item => isWhole(item.source))) {
      return spread(part, start).map(({ item, tokens }): Piece => {
        const head = { ...mark, isTitle: true, text: nameOf(part, item), figure: `~${count(tokens)} tokens${priceOf(part, tokens)}${noteOf(part, item, snap)}` }
        return { id: idOf(item.source as Source), head, source: item.source as Source }
      })
    }
    const size = sizeOf(part)
    const isCut = tokens < size - 1
    const amount = isCut ? `${count(tokens)} of ${count(size)} tokens` : `${tokensText(size, part.isExact)} tokens`
    const more = [when(part, snap.now), part.status === 'error' ? 'failed' : '', part.cut ?? ''].filter(Boolean).map(fact => ` · ${fact}`).join('')
    const about = part.kind === 'output' && (part.path?.split('/').at(-1) ?? part.preview)
    const text = `${titleOf(part)}${about ? ` · ${about}` : ''}`
    const head = { kind: part.kind, isTitle: true, text, figure: `${amount}${isCut ? IN_PART : ''}${priceOf(part, tokens)}${more}` }
    const source = isWhole(part.source) ? part.source : undefined
    return [{
      id: source ? idOf(source) : `part ${index}`, head, source,
      ...((part.kind === 'call' || part.kind === 'output') && { isCall: true }), ...(part.kind === 'call' && part.preview && { gist: part.path ? shortPath(part.path) : part.preview }),
    }]
  })
}

const isWhole = (source: Partial<Source> | undefined): source is Source => source?.at !== undefined && source.index !== undefined

const nameOf = (part: Part, item: Item): string =>
  part.kind === 'memory' && !item.isOpening ? shortPath(item.name, 200) : item.name

function noteOf(part: Part, item: Item, snap: Snapshot): string {
  if (item.isOpening) return ''
  const note = part.kind === 'system' ? sectionNote(item.name) : part.kind === 'skills' ? snap.facts.skillSources[item.name] : item.note
  return note === undefined ? '' : ` · ${note}`
}

/** What stands in the pane once a compaction, or a new conversation, took the segment out of the window. */
export const goneLines = ({ name }: Chosen, snap: Snapshot): Line[] => [
  { isTitle: true, text: name },
  { text: `No longer in the window${snap.compaction?.at === undefined ? '' : `: the conversation was compacted at ${clock(snap.compaction.at, snap.now)}`}.` },
]

const IN_PART = ' in this square'
const TIME = / · (?:[A-Z][a-z]+ \d+ )?\d\d:\d\d(?= · |$)/
/** Characters of its name a heading always keeps. */
const LEAST = 16

/** A heading on one row, if it can be. It leaves out what the pane's first line tells too, then the time if its name would be lost, then the end of its name. */
export function fitted(line: Line, width: number): Line {
  const { text } = line
  let figure = line.figure!
  const room = () => width - figure.length - 4
  if (text.length > room()) figure = figure.replace(IN_PART, '')
  if (text.length > room() && room() < LEAST) figure = figure.replace(TIME, '')
  const most = Math.max(LEAST, room())
  return { ...line, figure, text: text.length > most ? `${text.slice(0, most - 1)}…` : text }
}

/** A text of no more rows than this is never folded. */
const FEW = 3
/** More characters than this, calls and outputs aside, and every text of a segment starts folded. */
const MOST_OPEN = 20_000

const rowsOf = (text: string, width: number): number =>
  text.split('\n').reduce((rows, line) => rows + Math.max(1, Math.ceil(line.length / width)), 0)

/** Which of the texts can be folded to a line, as they are to begin with. */
export function foldsOf(pieces: readonly Piece[], texts: readonly string[], width: number): boolean[] {
  const toRead = pieces.reduce((total, piece, index) => total + (piece.isCall ? 0 : texts[index]!.length), 0)
  const isLong = pieces.length > 1 && toRead > MOST_OPEN
  return pieces.map((piece, index) => (piece.isCall === true || isLong) && rowsOf(texts[index]!, width) > FEW)
}

/** The line a folded text leaves: what the call was for, or the text's length and how it opens. */
export function gistOf({ gist }: Piece, text: string): string {
  if (gist !== undefined) return gist
  const lines = text.split('\n')
  const opening = oneLine(lines.find(line => line.trim() !== '') ?? '', 200)
  return lines.length > 1 ? `${count(lines.length)} lines: ${opening}` : opening
}

/** Characters of one text shown at a time. */
const PAGE_SIZE = 40_000

/** One page of a text, cut between two lines where it can be. */
export function pageOf(text: string, page: number): { text: string; pages: number } {
  const starts = [0]
  while (text.length - starts.at(-1)! > PAGE_SIZE) {
    const start = starts.at(-1)!
    const line = text.lastIndexOf('\n', start + PAGE_SIZE) + 1
    const end = line > start + PAGE_SIZE / 2 ? line : start + PAGE_SIZE
    // Never between the halves of one character.
    starts.push(/[\udc00-\udfff]/.test(text[end]!) ? end - 1 : end)
  }
  return { text: text.slice(starts[page], starts[page + 1]), pages: starts.length }
}
