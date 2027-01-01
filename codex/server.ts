import { open, readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { zstdDecompressSync } from 'node:zlib'
import { Provider } from './provider.ts'
import type { Disk } from './thread.ts'

const disk: Disk = {
  size: async path => (await stat(path)).size,
  async read(path, offset, length) {
    const file = await open(path)
    try {
      const { buffer, bytesRead } = await file.read(new Uint8Array(length), 0, length, offset)
      return buffer.subarray(0, bytesRead)
    } finally {
      await file.close()
    }
  },
  list: (folder, isDeep) => readdir(folder, { recursive: isDeep }).catch(() => []),
  unpack: bytes => zstdDecompressSync(bytes),
}

/** Codex starts this as an MCP server, which takes and gives one JSON message a line. */
const provider = new Provider(process.env.CODEX_HOME || join(homedir(), '.codex'), disk, sleep)

const say = (message: object): boolean => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)

createInterface({ input: process.stdin }).on('line', async line => {
  let message: Record<string, any>
  try {
    message = JSON.parse(line)
  } catch {
    return
  }
  const { id, method, params } = message ?? {}
  // What has no id wants no answer.
  if (id === undefined || method === undefined) return
  try {
    const result = await provider.answer(method, params)
    say(result === undefined ? { id, error: { code: -32601, message: 'Method not found' } } : { id, result })
  } catch (error) {
    say({ id, error: { code: -32603, message: String(error) } })
  }
}).on('close', () => process.exit(0))
