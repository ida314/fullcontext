import { driftOf, requestCost } from '../src/money.ts'
import type { Source } from '../src/parts.ts'
import type { PriceTable } from '../src/pricing.ts'
import { snapshotOf } from '../src/snapshot.ts'
import type { Facts, Snapshot } from '../src/snapshot.ts'
import { idOf, textIn } from '../src/texts.ts'
import { Reader } from './reader.ts'
import type { Kept, Stretch, Toolbox } from './record.ts'
import type { Asked, Told } from './recorder.ts'
import { blocksIn } from './stored.ts'
import type { Stored } from './stored.ts'

/** What opencode can tell of a session now. */
export type Known = {
  facts: Omit<Facts, 'tokens' | 'forecast'>
  prices?: PriceTable
  /** The prompt sizes at which each model's prices change. */
  sizes: ReadonlyMap<string, readonly number[]>
  /** The first message that was taken back, for as long as it could still return. */
  undoneFrom?: string
}

/** The ways to ask opencode, and the clock. */
export type Host = {
  now: () => number
  /** Runs `run` after so long, unless what it gives back is called before. */
  later: (ms: number, run: () => void) => () => void
  /** Whether a session is on the screen. It is looked at again whenever it comes back to it. */
  isShown: (session: string) => boolean
  /** Every message of a session, oldest first. */
  pages: (session: string) => AsyncIterable<readonly Stored[]>
  /** The newest messages, oldest of them first, as many as the terminal holds. */
  newest: (session: string) => readonly Stored[]
  message: (session: string, id: string) => Promise<Stored>
  records: (asked: Asked) => Promise<Told>
  /** `model`: that of the last request. */
  known: (session: string, model: string | undefined) => Known
}

/** How long the order may be unknown before the last drawing goes: the parts of an answer do not land all at once. */
const PATIENCE = 8_000
/** How long a record waits for a message in it that the terminal was not told of yet. */
const LAG = 2_000
const RETRY = [500, 1_000, 2_000, 4_000, 8_000, 15_000]

const SILENT = 'Full Context’s other half, in opencode’s server, does not answer'
const UNREADABLE = '(opencode no longer has this text.)'
const AGAIN = '(With this summary, opencode sent the newest messages from before it once more, as text.)'

/** Follows one session: what its requests held, as far as the terminal can tell. */
export class Watch {
  readonly session: string
  snapshot: Snapshot | undefined
  private readonly host: Host
  private readonly onChange: () => void
  private reader = new Reader()
  private readonly shared = new Map<string, unknown>()
  /** When the last known request left. */
  private after = 0
  /** Records that name a message which is not known yet, and since when they wait. */
  private waiting: Kept[] = []
  private waitingSince: number | undefined
  private isRead = false
  private readAt = -Infinity
  private isToAsk = true
  private failures = 0
  /** The other half did not answer, and is left alone until the next look that was planned. */
  private isResting = false
  /** The one look that is planned, whatever for. */
  private next: { at: number; cancel: () => void } | undefined
  private faultSince: number | undefined
  /** The last compaction whose stored form was asked for. */
  private looked: string | undefined
  private isBusy = false
  private isAsked = false

  constructor(session: string, host: Host, onChange: () => void) {
    this.session = session
    this.host = host
    this.onChange = onChange
  }

  /** Takes in what is new; `isRecorded` once there is a new record, or may be. Asked again while it does, it does so once more. */
  async refresh(isRecorded = false): Promise<void> {
    if (isRecorded) {
      this.isToAsk = true
      this.isResting = false
    }
    this.isAsked = true
    if (this.isBusy) return
    this.isBusy = true
    try {
      while (this.isAsked) {
        this.isAsked = false
        await this.look()
      }
    } catch (error) {
      // Better no map than an old one.
      this.show(`opencode’s messages could not be read (${error instanceof Error ? error.message.slice(0, 80) : 'unknown error'})`)
      this.isToAsk = true
      this.lookIn(RETRY.at(-1)!)
    } finally {
      this.isBusy = false
    }
  }

  /** Looks again after so long, or sooner if that is planned already. */
  private lookIn(ms: number): void {
    const at = this.host.now() + ms
    if (this.next !== undefined && this.next.at <= at) return
    this.next?.cancel()
    const cancel = this.host.later(ms, () => {
      this.next = undefined
      this.isResting = false
      if (this.host.isShown(this.session)) void this.refresh()
    })
    this.next = { at, cancel }
  }

  private async look(): Promise<void> {
    const { host, session } = this
    if ((this.isToAsk || this.reader.fault !== undefined) && !this.isResting) await this.ask()
    const isFirst = !this.isRead
    if (isFirst) {
      for await (const page of host.pages(session)) this.reader.read(page)
      this.isRead = true
      this.readAt = host.now()
    }
    const newest = host.newest(session)
    // More has happened than the terminal was told of.
    if (newest.length > 0 && !this.reader.follows(newest[0]!) && host.now() - this.readAt >= LAG) return this.startOver()

    const { undoneFrom, sizes } = host.known(session, undefined)
    this.reader.sizes = sizes
    this.reader.update(newest, [], this.shared, undoneFrom)
    if (this.waiting.length > 0) {
      // What is missing once all messages were read was taken back. Later on, the terminal may not have been told of it yet.
      if (!isFirst && this.reader.missing(this.waiting).length > 0) {
        this.waitingSince ??= host.now()
        return host.now() - this.waitingSince < LAG ? this.lookIn(LAG / 10) : this.startOver()
      }
      this.reader.update([], this.waiting, this.shared, undoneFrom)
      this.waiting = []
      this.waitingSince = undefined
    }
    const { ahead } = this.reader
    if (ahead !== undefined && ahead !== this.looked) {
      this.looked = ahead
      const stored = await host.message(session, ahead).catch(() => undefined)
      if (stored) this.reader.read([stored])
      this.reader.update([], [], this.shared, undoneFrom)
    }
    this.draw()
  }

  /** Asks for the records since the last one. */
  private async ask(): Promise<void> {
    try {
      for (let isMore = true; isMore; ) {
        const told = await this.host.records({ session: this.session, after: this.after, known: [...this.shared.keys()] })
        for (const [hash, value] of told.shared) this.shared.set(hash, value)
        this.waiting.push(...told.records)
        this.after = told.records.at(-1)?.at ?? this.after
        isMore = told.isMore && told.records.length > 0
      }
      this.isToAsk = false
      this.failures = 0
    } catch {
      this.isToAsk = true
      this.isResting = true
      this.lookIn(RETRY[this.failures] ?? RETRY.at(-1)!)
      this.failures++
    }
  }

  /** Has the next look read everything anew. */
  private startOver(): void {
    this.reader = new Reader()
    this.after = 0
    this.waiting = []
    this.waitingSince = undefined
    this.isRead = false
    this.isToAsk = true
    this.isAsked = true
  }

  private draw(): void {
    const { host } = this
    // The server's half can still be starting when the terminal's is there, and answer a moment later.
    const why = this.failures > 0 ? SILENT : this.reader.fault
    const now = host.now()
    if (why === undefined) this.faultSince = undefined
    else {
      this.faultSince ??= now
      const left = PATIENCE - (now - this.faultSince)
      const hasDrawing = this.snapshot !== undefined && this.snapshot.state !== 'unavailable'
      if (left > 0 && (hasDrawing || why === SILENT)) return this.lookIn(left)
    }
    this.show(why)
  }

  private show(why: string | undefined): void {
    const { reader, host } = this
    const { facts, prices } = host.known(this.session, reader.current?.model)
    const ratios = reader.billed.map(({ request, usd }) => usd / (requestCost(request, prices) ?? Number.NaN)).filter(Number.isFinite)
    const snapshot = snapshotOf(reader, { ...facts, tokens: reader.tokens, forecast: reader.forecast() }, prices, driftOf(ratios), host.now())
    this.snapshot = why === undefined ? snapshot : { ...snapshot, state: 'unavailable', why, parts: [] }
    this.onChange()
  }

  /** What `sources` hold, by `idOf`. The plugin has the prompt and the tools; the rest is in opencode's messages. */
  async read(sources: readonly Source[]): Promise<Map<string, string>> {
    const messages = new Map<string, Promise<Stored | undefined>>()
    const texts = await Promise.all(sources.map(async (source): Promise<[string, string]> => {
      const [store, hash] = String(source.at).split('/') as [string, string | undefined]
      const { list, index } = source
      let block, more = ''
      if (hash !== undefined) {
        const value = this.shared.get(hash)
        if (store === 'tools') block = (value as Toolbox | undefined)?.tools[index]
        else if (value !== undefined) block = { type: 'text', text: store === 'system' ? (value as Stretch[])[index]?.text : value }
      } else {
        if (!messages.has(store)) messages.set(store, this.host.message(this.session, store).catch(() => undefined))
        const message = await messages.get(store)
        block = message && blocksIn(message)[list === 'results' ? 'results' : 'content'][index]
        if (message?.type === 'compaction' && message.metadata?.keepID !== undefined) more = `\n\n${AGAIN}`
      }
      return [idOf(source), block === undefined ? UNREADABLE : `${textIn(block, source)}${more}`]
    }))
    return new Map(texts)
  }
}
