import { Follower } from '../src/follow.ts'
import type { Files } from '../src/follow.ts'
import type { Row } from '../src/ledger.ts'
import { Session } from './session.ts'
import type { Line } from './session.ts'

export type Disk = Files & {
  /** The names of what is in a folder, or at any depth below it. A folder that is not there has nothing in it. */
  list: (folder: string, isDeep: boolean) => Promise<string[]>
  /** What a `.zst` file holds. */
  unpack: (bytes: Uint8Array) => Uint8Array
}

/** A session file, as its name tells: when it was begun, for which thread, and its own id. */
type Named = { path: string; time: string; thread: string; id: string }

const NAME = /(?:^|[/\\])rollout-(\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d)-([\da-f-]{36})(?:_([\da-f-]{36}))?\.jsonl(?:\.zst)?$/

/** The one begun last; of the same one twice, the one that is not compressed. */
const newest = (files: readonly Named[]): Named | undefined =>
  files.toSorted((a, b) => (a.time + a.id < b.time + b.id ? -1 : a.time + a.id > b.time + b.id ? 1 : b.path.length - a.path.length)).at(-1)

/**
 * A thread of Codex and its session file.
 *
 * Going back to an earlier message begins another file for the same thread,
 * which goes on from a place in the one before, as a fork does.
 */
export class Thread {
  session = new Session()
  private readonly home: string
  private readonly id: string
  private readonly disk: Disk
  private file: Named | undefined
  private follower: Follower | undefined
  /** All folders were searched once: what is new since then is in the newest. */
  private isSearched = false
  private work: Promise<void> = Promise.resolve()

  constructor(home: string, id: string, disk: Disk) {
    this.home = home
    this.id = id
    this.disk = disk
  }

  get isFound(): boolean {
    return this.file !== undefined
  }

  /** Takes in what was added since, one call after the other. */
  update(): Promise<void> {
    const done = this.work.then(() => this.read())
    // A file can have been moved or compressed: then it is looked for again.
    this.work = done.catch(() => {
      this.file = undefined
      this.isSearched = false
    })
    return done
  }

  private async read(): Promise<void> {
    const files = [...(this.file ? [this.file] : []), ...(await (this.isSearched ? this.latest() : this.all()))]
    this.isSearched = true
    const found = newest(files.filter(one => one.thread === this.id))
    if (found === undefined) return
    if (found.path !== this.file?.path || (await this.follower!.isReplaced())) await this.begin(found)
    if (this.follower) await feed(this.session, this.follower)
  }

  private async all(): Promise<Named[]> {
    const folders = ['sessions', 'archived_sessions'].map(name => `${this.home}/${name}`)
    return (await Promise.all(folders.map(async folder => named(folder, await this.disk.list(folder, true))))).flat()
  }

  /** The files of the newest day, `sessions/2026/12/31`. */
  private async latest(): Promise<Named[]> {
    let folder = `${this.home}/sessions`
    for (let depth = 0; depth < 3; depth++) {
      const last = (await this.disk.list(folder, false)).filter(name => /^\d+$/.test(name)).sort().at(-1)
      if (last === undefined) return []
      folder += `/${last}`
    }
    return named(folder, await this.disk.list(folder, false))
  }

  /**
   * Reads what `file` goes on from, as far as it does, and is then ready to
   * follow it. Its first line tells that. Codex makes the file and writes the
   * line a moment later: until then, all stays as it is.
   */
  private async begin(file: Named): Promise<void> {
    const session = new Session()
    const own = await this.follow(file.path)
    const first = await firstOf(own)
    if (first === undefined) return
    const before: { follower: Follower; end: number }[] = []
    let all: Named[] | undefined
    for (let base = baseIn(first); base !== undefined; base = baseIn(await firstOf(before[0]!.follower))) {
      const { thread_id: id, end_byte_offset: end } = base
      all ??= await this.all()
      const from = newest(all.filter(one => one.id === id))
      if (from === undefined || before.length > 99) {
        session.lose('the session that this one goes on from was not found')
        break
      }
      before.unshift({ follower: await this.follow(from.path, end), end })
    }
    for (const { follower, end } of before) {
      await feed(session, follower)
      if (follower.offset < end) session.lose('a part of the session that this one goes on from is missing')
    }
    this.session = session
    this.follower = own
    this.file = file
  }

  /** Follows a file, or reads it up to byte `end`. Codex compresses those that were not used for a week. */
  private async follow(path: string, end = Infinity): Promise<Follower> {
    const { size, read, unpack } = this.disk
    if (!path.endsWith('.zst')) return new Follower(path, { size: async () => Math.min(end, await size(path)), read })
    const bytes = unpack(await read(path, 0, await size(path)))
    return new Follower(path, { size: async () => Math.min(end, bytes.length), read: async (_, offset, length) => bytes.subarray(offset, offset + length) })
  }
}

const named = (folder: string, names: readonly string[]): Named[] =>
  names.flatMap(name => {
    const [, time, thread, id] = NAME.exec(name) ?? []
    return time && thread ? [{ path: `${folder}/${name}`, time, thread, id: id ?? thread }] : []
  })

async function feed(session: Session, follower: Follower): Promise<void> {
  for await (const { rows } of follower.rows()) for (const row of rows) session.take(row as Line)
}

/** The first line of a file, once all of it is there. */
async function firstOf(follower: Follower): Promise<Row | undefined> {
  for await (const { rows } of follower.rows()) {
    follower.offset = 0
    return rows[0]
  }
  return undefined
}

/** The file that a file goes on from, and up to where, as its first line says. */
const baseIn = (first: Row | undefined): { thread_id: string; end_byte_offset: number } | undefined => first?.payload?.history_base ?? undefined
