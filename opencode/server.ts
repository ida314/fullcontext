import { gunzipSync, zstdDecompressSync } from 'node:zlib'

import { Plugin } from '@opencode/plugin'

import type { Planned } from './record.ts'
import { Recorder } from './recorder.ts'
import type { Asked, Heard, Store } from './recorder.ts'
import { FullContext } from './rpc.ts'

const MINUTE = 60_000
/** Milliseconds within which a request has left, once the hooks have seen it. */
const LEAVING = 150

/** A request's body as JSON. opencode packs the large ones for some providers. */
async function bodyOf(request: Request): Promise<unknown> {
  const bytes = Buffer.from(await request.arrayBuffer())
  const how = request.headers.get('content-encoding')
  return JSON.parse((how === 'zstd' ? zstdDecompressSync(bytes) : how === 'gzip' ? gunzipSync(bytes) : bytes).toString('utf8'))
}

/** The half that runs in opencode's server. It puts on record what each request to a model held, and changes none of them. */
export default Plugin.define({
  id: 'fullcontext',
  async setup(ctx) {
    const servers = (): Promise<string[]> => ctx.mcp.list().then(({ data }) => data.map(({ name }) => name), () => [])
    let tell = (_session: string, _at: number): unknown => undefined
    const recorder = new Recorder(ctx.storage as Store, servers, (session, at) => tell(session, at), () => new Promise(done => setTimeout(done, LEAVING)))
    const { events } = await ctx.rpc.register(FullContext, { records: input => recorder.records(input as Asked) })
    tell = (session, at) => events.emit('recorded', { session, at })

    // The hooks of all plugins share one event, so what it holds after they ran is what opencode goes on with.
    await ctx.session.hook('context', event => recorder.planned(event.sessionID, event as unknown as Planned))
    await ctx.session.hook('http.request', event => {
      if (event.kind === 'primary') void recorder.left(event.sessionID, () => bodyOf(event.request.clone()))
    })
    await ctx.session.hook('experimental.ws.send', event => {
      if (event.kind === 'primary') void recorder.left(event.sessionID, () => JSON.parse(event.frame))
    })

    const ends = ctx.event.subscribe({ types: ['session.step.ended', 'session.step.failed', 'session.deleted'] })[Symbol.asyncIterator]()
    void (async () => {
      for (let next = await ends.next(); !next.done; next = await ends.next()) void recorder.heard(next.value as Heard)
    })().catch(() => undefined)

    const clean = () => void recorder.clean().catch(() => undefined)
    const timers = [setTimeout(clean, 5 * MINUTE), setInterval(clean, 24 * 60 * MINUTE)]
    for (const timer of timers) timer.unref()
    return () => {
      for (const timer of timers) clearTimeout(timer)
      void ends.return?.()
    }
  },
})
