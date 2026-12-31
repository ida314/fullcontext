import type { Row } from './ledger.ts'

export type Files = {
  size: (path: string) => Promise<number>
  read: (path: string, offset: number, length: number) => Promise<Uint8Array>
}

/** Where a row lies in the file, in bytes. */
export type Place = { at: number; size: number }
export type Batch = { rows: Row[]; places: Place[] }

export const CHUNK = 2 * 1024 * 1024
const decoder = new TextDecoder()

/** Reads the whole lines added to a growing JSON-lines file since the last read. */
export class Follower {
  /** Bytes read, always up to the end of a line. */
  offset = 0
  readonly path: string
  private readonly files: Files

  constructor(path: string, files: Files) {
    this.path = path
    this.files = files
  }

  /** Whether the file is shorter than what was already read: another file now stands there. */
  async isReplaced(): Promise<boolean> {
    return (await this.files.size(this.path)) < this.offset
  }

  async *rows(): AsyncGenerator<Batch> {
    const size = await this.files.size(this.path)
    let from = this.offset
    let held = new Uint8Array(0)
    while (from < size) {
      const added = await this.files.read(this.path, from, Math.min(CHUNK, size - from))
      if (added.length === 0) return
      from += added.length
      const bytes = held.length === 0 ? added : join(held, added)
      const end = bytes.lastIndexOf(10)
      held = bytes.slice(end + 1)
      if (end < 0) continue
      this.offset = from - held.length
      yield split(bytes, end, from - bytes.length)
    }
  }
}

export function join(a: Uint8Array, b: Uint8Array): Uint8Array<ArrayBuffer> {
  const both = new Uint8Array(a.length + b.length)
  both.set(a)
  both.set(b, a.length)
  return both
}

/** The rows in `bytes` up to `end`; the first byte is the file's byte `offset`. */
function split(bytes: Uint8Array, end: number, offset: number): Batch {
  const batch: Batch = { rows: [], places: [] }
  for (let start = 0; start < end;) {
    const found = bytes.indexOf(10, start)
    const stop = found < 0 ? end : Math.min(found, end)
    const row = stop > start ? parseRow(bytes.subarray(start, stop)) : undefined
    if (row) {
      batch.rows.push(row)
      batch.places.push({ at: offset + start, size: stop - start })
    }
    start = stop + 1
  }
  return batch
}

/** A torn line is no row: whatever it held shows up as an unidentified message. */
export function parseRow(line: Uint8Array): Row | undefined {
  try {
    const row = JSON.parse(decoder.decode(line))
    return row !== null && typeof row === 'object' ? row : undefined
  } catch {
    return undefined
  }
}
