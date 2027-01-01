import { Rpc } from '@opencode/plugin/rpc'

const text = { type: 'string' } as const
const number = { type: 'number' } as const

/** What the two halves of the plugin say to each other: the one that sees the requests leave, and the one in the terminal. */
export const FullContext = Rpc.define({
  id: 'fullcontext',
  methods: {
    records: {
      input: { type: 'object', properties: { session: text, after: number, known: { type: 'array', items: text } }, required: ['session'] },
      output: { type: 'object', properties: { records: { type: 'array', items: {} }, shared: { type: 'array', items: {} }, isMore: { type: 'boolean' } }, required: ['records', 'shared', 'isMore'] },
    },
  },
  events: {
    recorded: { schema: { type: 'object', properties: { session: text, at: number }, required: ['session', 'at'] } },
  },
})
