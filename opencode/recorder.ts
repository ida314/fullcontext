import { keep } from './record.ts'
import type { Before, Kept, Planned, Sent } from './record.ts'

/** The storage opencode gives a plugin: JSON by key, listed in the order of the keys. */
export type Store = {
  get: (key: string) => Promise<unknown>
  set: (key: string, value: any) => Promise<void>
  remove: (key: string) => Promise<void>
  scan: (options: { prefix: string; after?: string; limit?: number }) => Promise<{ entries: readonly { key: string; value: unknown }[]; next?: string }>
}

/** What the terminal asks for: the records after a moment, and what they refer to, but for what it knows. */
export type Asked = { session: string; after?: number; known?: string[] }
export type Told = { records: Kept[]; shared: [hash: string, value: unknown][]; isMore: boolean }

/** What opencode tells of a session: that a step came to its end, or that the session was deleted. */
export type Heard = { type: string; created: number; data: { sessionID: string } }

const DAY = 86_400_000
/** A session that was sent nothing for so long loses its records; its next request puts it on record anew. */
const KEPT_FOR = 30 * DAY
/** Records read at once. */
const PAGE = 200
/** Sessions whose last record is at hand, for the next to go on from. */
const AT_HAND = 50

const requestsOf = (session: string): string => `request/${session}/`
const keyOf = (session: string, at: number): string => `${requestsOf(session)}${String(at).padStart(15, '0')}`
/** What a record refers to. */
const hashesOf = ({ tools, system, tail }: Kept): string[] => [tools, system, ...tail.flatMap(({ text }) => text ?? [])].filter(hash => hash !== '')
/** Without the fields that have no value, which are no JSON. */
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value))

/**
 * Keeps the records of what opencode sends, session by session.
 *
 * opencode plans a request, then other plugins may change the plan, then it
 * leaves. Its record is made once it has left, so that nothing waits for it.
 */
export class Recorder {
  private readonly store: Store
  private readonly servers: () => Promise<string[]>
  private readonly onSaved: (session: string, at: number) => unknown
  private readonly settled: () => Promise<unknown>
  private readonly plans = new Map<string, { plan: Planned; at: number }>()
  private readonly before = new Map<string, Before>()
  private readonly queues = new Map<string, Promise<void>>()

  /** `settled` waits until a request that is about to leave has left. */
  constructor(store: Store, servers: () => Promise<string[]>, onSaved: (session: string, at: number) => unknown, settled: () => Promise<unknown>) {
    this.store = store
    this.servers = servers
    this.onSaved = onSaved
    this.settled = settled
  }

  /** `plan` is what a request will hold, as far as that is settled: it is read again once the request has left. */
  planned(session: string, plan: Planned, at = Date.now()): void {
    this.plans.set(session, { plan, at })
  }

  /**
   * The planned request leaves, with the body that `read` finds once it has. The same sent again is the same request.
   * Whatever goes wrong here stays here: a request without a record says so in the bar, and opencode goes on.
   */
  left(session: string, read: () => unknown): Promise<void> {
    const planned = this.plans.get(session)
    if (planned === undefined) return Promise.resolve()
    this.plans.delete(session)
    // It waits alongside the requests before it, and is put on record after them.
    const saved = Promise.all([this.settled(), this.queues.get(session)]).then(() => this.save(session, planned, read))
      .catch(() => undefined).then(() => { if (this.queues.get(session) === saved) this.queues.delete(session) })
    this.queues.set(session, saved)
    return saved
  }

  /** A step came to its end at `at`. Had its request been seen, it would be on record by now. */
  ended(session: string, at: number, isAnswered: boolean): Promise<void> {
    const planned = this.plans.get(session)
    if (planned === undefined || at <= planned.at) return Promise.resolve()
    if (isAnswered) return this.left(session, () => undefined)
    this.plans.delete(session)
    return Promise.resolve()
  }

  private async save(session: string, { plan, at: planned }: { plan: Planned; at: number }, read: () => unknown): Promise<void> {
    const last = await this.last(session)
    const at = Math.max(planned, (last?.kept.at ?? 0) + 1)
    let record: Awaited<ReturnType<typeof keep>>
    try {
      record = await keep(plan, at, await read(), await this.servers(), last)
    } catch (error) {
      const why = `the request could not be read (${error instanceof Error ? error.message.slice(0, 80) : 'unknown error'})`
      record = { kept: { at, model: `${plan.model.providerID}/${plan.model.id}`, tools: '', system: '', keep: 0, tail: [], plan: { count: 0, hash: '' }, why }, sent: [], shared: new Map() }
    }
    const { kept, sent, shared } = record
    for (const [hash, value] of shared) {
      const known = (await this.store.get(`shared/${hash}`)) as { at: number } | undefined
      if (known === undefined || at - known.at > DAY) await this.store.set(`shared/${hash}`, plain({ at, value }))
    }
    await this.store.set(keyOf(session, at), plain(kept))
    await this.store.set(`session/${session}`, at)
    this.before.delete(session)
    this.before.set(session, { kept, sent })
    if (this.before.size > AT_HAND) this.before.delete(this.before.keys().next().value!)
    await this.onSaved(session, at)
  }

  /** The last record of a session, put together from all of them where it is not at hand: opencode can set a plugin up anew at any time. */
  private async last(session: string): Promise<Before | undefined> {
    const known = this.before.get(session)
    if (known !== undefined) return known
    let kept: Kept | undefined
    const sent: Sent[] = []
    for await (const { value } of this.all(requestsOf(session))) {
      kept = value as Kept
      if (kept.keep > sent.length) return undefined
      sent.splice(kept.keep, Infinity, ...kept.tail)
    }
    return kept && { kept, sent }
  }

  /** Takes in what opencode tells. Nothing that goes wrong with it keeps the next from being heard. */
  async heard({ type, created, data }: Heard): Promise<void> {
    try {
      await (type === 'session.deleted' ? this.forget(data.sessionID) : this.ended(data.sessionID, created, type === 'session.step.ended'))
    } catch {
      // Records that could not be removed go with the old ones.
    }
  }

  async records({ session, after = 0, known = [] }: Asked): Promise<Told> {
    const { entries, next } = await this.store.scan({ prefix: requestsOf(session), after: keyOf(session, after), limit: PAGE })
    const records = entries.map(entry => entry.value as Kept)
    const hashes = new Set(records.flatMap(hashesOf))
    for (const hash of known) hashes.delete(hash)
    const found = await Promise.all([...hashes].map(async hash => [hash, ((await this.store.get(`shared/${hash}`)) as { value: unknown } | undefined)?.value] as [string, unknown]))
    return { records, shared: found.filter(([, value]) => value !== undefined), isMore: next !== undefined }
  }

  /** Drops all records of a session, and that of a request which is just leaving. */
  async forget(session: string): Promise<void> {
    this.plans.delete(session)
    await this.queues.get(session)
    this.before.delete(session)
    for await (const { key } of this.all(requestsOf(session))) await this.store.remove(key)
    await this.store.remove(`session/${session}`)
  }

  /** Drops the records of sessions that have been left alone, and what no other session refers to. */
  async clean(now = Date.now()): Promise<void> {
    const sessions: string[] = []
    for await (const { key, value } of this.all('session/')) {
      const session = key.slice('session/'.length)
      if (now - Number(value) > KEPT_FOR) await this.forget(session)
      else sessions.push(session)
    }
    const unused = new Set<string>()
    for await (const { key, value } of this.all('shared/')) if (now - (value as { at: number }).at > KEPT_FOR) unused.add(key.slice('shared/'.length))
    if (unused.size > 0) for (const session of sessions) for await (const { value } of this.all(requestsOf(session))) for (const hash of hashesOf(value as Kept)) unused.delete(hash)
    for (const hash of unused) await this.store.remove(`shared/${hash}`)
  }

  private async *all(prefix: string): AsyncGenerator<{ key: string; value: unknown }> {
    for (let after: string | undefined; ;) {
      const { entries, next } = await this.store.scan({ prefix, limit: PAGE, ...(after !== undefined && { after }) })
      yield* entries
      if (next === undefined) return
      after = next
    }
  }
}
