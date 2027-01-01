import { describe, expect, test } from 'claude-code/testing'

import { keep, stretchesOf } from '../opencode/record.ts'
import type { Before, Kept, Planned, Sent, Stretch, Toolbox } from '../opencode/record.ts'

type Json = Record<string, any>

const PROMPT = 'You are a coding agent. '.repeat(30)
const FILES = 'Instructions from: /home/me/AGENTS.md\nUse tabs & <b>no</b> semicolons.'
const DATE = "Today's date: Thu Dec 31 2026"
const NOTE = `Today's date is now: Fri Jan 01 2027 & <happy new year>\n${'Notes are sorted by date from now on. '.repeat(15)}`
const PICTURE = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk'.repeat(12)
const OUTPUT = '# Notes\n\n"Quoted" words, and a list.\n'.repeat(40)
const SEALED = 'c2VhbGVk'.repeat(60)

/** A session as opencode hands it to a hook: a question, a look at a file, an answer; then a note of its own and a picture. */
const PLAN: Planned = {
  model: { providerID: 'made-up', id: 'model-1' },
  system: [
    { type: 'text', text: PROMPT },
    { type: 'text', text: `${DATE}\n\n${FILES}`, metadata: { experimental: { instructions: [{ key: 'core/date', text: DATE }, { key: 'core/instructions', text: FILES }] } } },
  ],
  messages: [
    { id: 'msg_1', role: 'user', content: [{ type: 'text', text: 'Read the notes, please' }] },
    {
      id: 'msg_2', role: 'assistant', content: [
        { type: 'reasoning', text: 'The notes are in a file.', encrypted: SEALED },
        { type: 'text', text: 'I will look.' },
        { type: 'tool-call', id: 'call_abc.DEF-1234567', name: 'read', input: { path: '/home/me/notes.md' } },
        { type: 'tool-call', id: 'call_xyz.DEF-7654321', name: 'glob', input: { pattern: '*.md' } },
      ],
    },
    { role: 'tool', content: [{ type: 'tool-result', id: 'call_abc.DEF-1234567', name: 'read', result: { type: 'text', value: OUTPUT } }] },
    { role: 'tool', content: [{ type: 'tool-result', id: 'call_xyz.DEF-7654321', name: 'glob', result: { type: 'json', value: { files: ['notes.md'] } } }] },
    { id: 'msg_3', role: 'assistant', content: [{ type: 'text', text: 'They are a list.' }] },
    { role: 'system', content: [{ type: 'text', text: NOTE }] },
    {
      id: 'msg_4', role: 'user', content: [
        { type: 'text', text: 'And this?' },
        { type: 'text', text: 'Attached file: shot.png' },
        { type: 'media', filename: 'shot.png', media: { mediaType: 'image/png', source: { type: 'base64', data: PICTURE } } },
      ],
    },
  ],
  tools: { read: { description: 'Reads a file', input: { type: 'object', properties: {} } }, glob: { description: 'Finds files', input: { type: 'object' } } },
}

/** The same from opencode 2.7.0 on, where its own notes go by the names they are stored under. */
const NAMED: Planned = { ...PLAN, messages: PLAN.messages.map(one => (one.role === 'system' ? { ...one, id: 'msg_note' } : one)) }

const valueOf = ({ type, value }: Json): string => (type === 'text' ? value : JSON.stringify(value))
const escaped = (text: string) => `<system-update>\n${text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}\n</system-update>`
const definitions = (plan: Planned) => Object.entries(plan.tools).map(([name, { description, input }]) => ({ name, description, input }))

/** Each way of writing a request, after opencode's own; `order` is what then leaves, where it is not as planned. */
const FORMATS: Record<string, { write: (plan: Planned) => Json; order?: string[] }> = {
  'Anthropic, where notes are held until after your message': {
    order: ['msg_1', 'msg_2', 'tool', 'tool', 'msg_3', 'msg_4', 'note'],
    write: plan => {
      const messages: Json[] = []
      let held: Json[] = []
      const push = (role: string, content: Json[]) => {
        const last = messages.at(-1)
        if (last?.role === role) last.content.push(...content)
        else messages.push({ role, content })
      }
      for (const { role, content } of plan.messages) {
        if (role === 'system') held.push({ role, content: content.map((part: Json) => ({ type: 'text', text: part.text })) })
        else if (role === 'tool') push('user', content.map((part: Json) => ({ type: 'tool_result', tool_use_id: part.id.replace(/[^\w-]/g, '_'), content: valueOf(part.result) })))
        else push(role, content.map((part: Json) =>
          part.type === 'reasoning' ? { type: 'thinking', thinking: part.text, signature: part.encrypted }
          : part.type === 'tool-call' ? { type: 'tool_use', id: part.id.replace(/[^\w-]/g, '_'), name: part.name, input: part.input }
          : part.type === 'media' ? { type: 'image', source: { type: 'base64', media_type: 'image/png', data: part.media.source.data } }
          : { type: 'text', text: part.text }))
        if (role === 'user') { messages.push(...held); held = [] }
      }
      return {
        model: 'model-1', max_tokens: 32_000, stream: true, tools: definitions(plan).map(({ input, ...tool }) => ({ ...tool, input_schema: input, cache_control: { type: 'ephemeral' } })),
        system: plan.system.map(({ text }) => ({ type: 'text', text })), messages: [...messages, ...held],
      }
    },
  },
  'chat completions, with the note as words of yours': {
    write: plan => {
      const messages: Json[] = [{ role: 'system', content: plan.system.map(part => part.text).join('\n') }]
      for (const { role, content } of plan.messages) {
        if (role === 'system') messages.push({ role: 'user', content: escaped(content[0].text) })
        else if (role === 'tool') messages.push({ role, tool_call_id: content[0].id.slice(0, 40), content: valueOf(content[0].result) })
        else if (role === 'user') messages.push({ role, content: content.map((part: Json) => (part.type === 'media' ? { type: 'image_url', image_url: { url: `data:image/png;base64,${part.media.source.data}` } } : { type: 'text', text: part.text })) })
        else messages.push({
          role, content: content.filter((part: Json) => part.type === 'text').map((part: Json) => part.text).join('') || null,
          tool_calls: content.filter((part: Json) => part.type === 'tool-call').map((part: Json) => ({ id: part.id, type: 'function', function: { name: part.name, arguments: JSON.stringify(part.input) } })),
          reasoning_content: content.find((part: Json) => part.type === 'reasoning')?.text,
        })
      }
      return { model: 'model-1', stream: true, messages, tools: definitions(plan).map(({ input, ...tool }) => ({ type: 'function', function: { ...tool, parameters: input, strict: false } })) }
    },
  },
  'Responses, with the prompt from the developer': {
    write: plan => ({
      model: 'model-1', store: false, stream: true,
      tools: definitions(plan).map(({ input, ...tool }) => ({ type: 'function', ...tool, parameters: input, strict: false })),
      input: [
        { role: 'developer', content: plan.system.map(part => part.text).join('\n') },
        ...plan.messages.flatMap(({ role, content }): Json[] => content.map((part: Json) =>
          role === 'system' ? { role: 'developer', content: part.text }
          : part.type === 'tool-result' ? { type: 'function_call_output', call_id: part.id, output: valueOf(part.result) }
          : part.type === 'tool-call' ? { type: 'function_call', call_id: part.id, name: part.name, arguments: JSON.stringify(part.input) }
          : part.type === 'reasoning' || part.type === 'compaction' ? { type: part.type, ...(part.type === 'reasoning' && { summary: [] }), encrypted_content: part.encrypted }
          : part.type === 'media' ? { role, content: [{ type: 'input_image', image_url: `data:image/png;base64,${part.media.source.data}` }] }
          : { role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text: part.text }] })),
      ],
    }),
  },
  'Gemini, without the names of calls': {
    write: plan => ({
      systemInstruction: { parts: [{ text: plan.system.map(part => part.text).join('\n') }] },
      tools: [{ functionDeclarations: definitions(plan).map(({ input, ...tool }) => ({ ...tool, parametersJsonSchema: input })) }],
      contents: plan.messages.map(({ role, content }) => ({
        role: role === 'assistant' ? 'model' : 'user',
        parts: content.map((part: Json) =>
          role === 'system' ? { text: escaped(part.text) }
          : part.type === 'tool-result' ? { functionResponse: { name: part.name, response: { name: part.name, content: valueOf(part.result) } } }
          : part.type === 'tool-call' ? { functionCall: { name: part.name, args: part.input }, thoughtSignature: 'c2ln' }
          : part.type === 'reasoning' ? { text: part.text, thought: true }
          : part.type === 'media' ? { inlineData: { mimeType: 'image/png', data: part.media.source.data } }
          : { text: part.text }),
      })),
    }),
  },
  'Bedrock, with marks for its cache': {
    write: plan => ({
      system: [...plan.system.map(({ text }) => ({ text })), { cachePoint: { type: 'default' } }],
      toolConfig: { tools: [...definitions(plan).map(({ input, ...tool }) => ({ toolSpec: { ...tool, inputSchema: { json: input } } })), { cachePoint: { type: 'default' } }] },
      messages: plan.messages.map(({ role, content }) => ({
        role: role === 'assistant' ? role : 'user',
        content: content.map((part: Json) =>
          role === 'system' ? { text: escaped(part.text) }
          : part.type === 'tool-result' ? { toolResult: { toolUseId: part.id.replace(/[^\w-]/g, '_'), content: [{ text: valueOf(part.result) }], status: 'success' } }
          : part.type === 'tool-call' ? { toolUse: { toolUseId: part.id.replace(/[^\w-]/g, '_'), name: part.name, input: part.input } }
          : part.type === 'reasoning' ? { reasoningContent: { reasoningText: { text: part.text, signature: part.encrypted } } }
          : part.type === 'media' ? { image: { format: 'png', source: { bytes: part.media.source.data } } }
          : { text: part.text }),
      })),
    }),
  },
}

const nameOf = ({ role, id }: Sent): string => (role === 'tool' ? role : role === 'system' ? 'note' : id ?? 'nameless')
const orderOf = ({ tail }: Kept): string[] => tail.map(nameOf)
const chat = FORMATS['chat completions, with the note as words of yours']!.write
const anthropic = FORMATS['Anthropic, where notes are held until after your message']!.write
const responses = FORMATS['Responses, with the prompt from the developer']!.write
const record = (plan: Planned, body: unknown, before?: Before) => keep(plan, 1, body, ['files'], before)
const planOf = (count: number): Planned => ({ ...PLAN, messages: PLAN.messages.slice(0, count) })

describe('a request on record', () => {
  for (const [name, { write, order = ['msg_1', 'msg_2', 'tool', 'tool', 'msg_3', 'note', 'msg_4'] }] of Object.entries(FORMATS)) {
    test(`has its messages in the order they left in: ${name}`, async () => {
      for (const plan of [PLAN, NAMED]) {
        const { kept, shared } = await record(plan, write(plan))
        expect([kept.why, orderOf(kept)]).toEqual([undefined, order])
        expect(kept.tail[1]!.pieces.map(piece => piece.type)).toEqual(['thinking', 'text', 'call', 'call'])
        expect(kept.tail[2]!).toEqual({ role: 'tool', id: 'msg_2', pieces: [{ type: 'output', call: 'call_abc.DEF-1234567', name: 'read', est: kept.tail[2]!.pieces[0]!.est }] })
        expect(kept.tail.find(one => one.id === 'msg_4')!.pieces.map(piece => [piece.type, piece.name])).toEqual([['text', undefined], ['media', 'shot.png']])
        expect((shared.get(kept.tools) as Toolbox).tools).toEqual([
          { name: 'read', description: 'Reads a file', input_schema: { type: 'object', properties: {} } }, { name: 'glob', description: 'Finds files', input_schema: { type: 'object' } },
        ])
      }
    })
  }

  test('has a call under the shortened name that some providers take, and an output that was packed once more', async () => {
    const body = chat(PLAN)
    const short = (id: string) => id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 9)
    for (const message of body.messages) {
      for (const call of message.tool_calls ?? []) Object.assign(call, { id: short(call.id), function: { ...call.function, name: `functions.${call.function.name}` } })
      if (message.role === 'tool') Object.assign(message, { tool_call_id: short(message.tool_call_id), content: JSON.stringify([{ type: 'text', text: message.content }]) })
    }
    const { kept } = await record(PLAN, body)
    expect([kept.why, orderOf(kept)]).toEqual([undefined, ['msg_1', 'msg_2', 'tool', 'tool', 'msg_3', 'note', 'msg_4']])
  })

  test('has each of several notes that say the same, and none where a message quotes it', async () => {
    const [one, , , , answer] = PLAN.messages as [Json, Json, Json, Json, Json]
    for (const text of [NOTE, 'The files are open for writing again.']) {
      const note = { role: 'system', content: [{ type: 'text', text }] }
      const quote = { id: 'msg_4', role: 'user', content: [{ type: 'text', text: `What is "${text}" about?` }] }
      const plan = { ...PLAN, messages: [one, note, note, answer, quote, { ...answer, id: 'msg_5' }, note] }
      const { kept } = await record(plan, chat(plan))
      expect([kept.why, orderOf(kept)]).toEqual([undefined, ['msg_1', 'note', 'note', 'msg_3', 'msg_4', 'msg_5', 'note']])
    }
  })

  test('keeps no words that opencode has, only those it does not store', async () => {
    const { kept, shared } = await record(PLAN, chat(PLAN))
    const all = JSON.stringify([kept, ...shared.values()])
    for (const words of ['Read the notes, please', 'I will look.', 'They are a list.', 'Quoted', 'notes.md', 'in a file', PICTURE]) expect(all.includes(words)).toBe(false)
    expect(shared.get(kept.tail.find(one => one.text)!.text!)).toBe(NOTE)
    // Under its name, opencode has a note, too.
    const named = await record(NAMED, chat(NAMED))
    expect([named.kept.tail.find(one => one.role === 'system')!.id, [...named.shared.values()].includes(NOTE)]).toEqual(['msg_note', false])
  })

  test('keeps no words of what the provider left of a conversation, though that has no names', async () => {
    const [one, , , , , , last] = PLAN.messages as Json[]
    const summary = { role: 'assistant', content: [{ type: 'compaction', provider: 'made-up', id: 'cmp_1', encrypted: SEALED }] }
    const note = { role: 'system', content: [{ type: 'text', text: NOTE }] }
    const added = { role: 'user', content: [{ type: 'text', text: 'And this, says another plugin' }] }
    const nameless = { ...one, id: undefined }
    for (const left of [[nameless, summary], [summary, nameless], [nameless, { ...summary, id: 'msg_3' }], [one, nameless, summary]] as Json[][]) {
      const plan = { ...PLAN, messages: [...left, note, last!, added] }
      const { kept, shared } = await record(plan, responses(plan))
      const pieces = kept.tail.slice(0, left.length).map(sent => [sent.text, ...sent.pieces.map(piece => piece.type)])
      expect([kept.why, pieces.slice(-2)]).toEqual([undefined, [[undefined, 'summary'], [undefined, 'summary']]])
      expect([...shared.values()].filter(value => typeof value === 'string')).toEqual([NOTE, 'And this, says another plugin'])
    }
  })

  test('has the system prompt in the stretches opencode made it of', () => {
    const [prompt, date, files] = stretchesOf(PLAN.system) as [Stretch, Stretch, Stretch]
    expect([prompt.key, date, files]).toEqual([undefined, { key: 'core/date', text: DATE }, { key: 'core/instructions', text: FILES }])
    // Another plugin's words among them have no name.
    const more = [{ ...PLAN.system[1], text: `${DATE}\n\nSpeak like a pirate.\n\n${FILES}` }]
    expect(stretchesOf(more).map(({ key, text }) => [key, text.trim()])).toEqual([['core/date', DATE], [undefined, 'Speak like a pirate.'], ['core/instructions', FILES]])
  })

  test('says how many messages are those of the one before', async () => {
    const first = await record(planOf(4), chat(planOf(4)))
    const next = await record(PLAN, chat(PLAN), first)
    expect([first.kept.keep, first.kept.tail.length, next.kept.keep, next.kept.tail.length]).toEqual([0, 4, 4, 3])
    expect([next.kept.tools, next.kept.system]).toEqual([first.kept.tools, first.kept.system])
    const same = await record(PLAN, chat(PLAN), next)
    expect([same.kept.keep, same.kept.tail]).toEqual([7, []])
  })

  test('leaves out what stayed behind: thoughts after a change of model, and a picture the model cannot see', async () => {
    const body = chat(PLAN)
    for (const message of body.messages) delete message.reasoning_content
    body.messages.at(-1).content[2] = { type: 'text', text: 'ERROR: Cannot read "shot.png" (this model does not support image input).' }
    const { kept } = await record(PLAN, body)
    expect(kept.why).toBe(undefined)
    expect(kept.tail[1]!.pieces.map(piece => piece.type)).toEqual(['text', 'call', 'call'])
    expect(kept.tail.at(-1)!.pieces.at(-1)).toEqual({ type: 'media', name: 'shot.png', est: 30 })
  })

  test('a thought that stayed behind is not taken for the same one later on', async () => {
    const plan = { ...PLAN, messages: [...PLAN.messages, { ...PLAN.messages[1], id: 'msg_5' }, ...PLAN.messages.slice(2, 4), { id: 'msg_6', role: 'user', content: [{ type: 'text', text: 'Thanks' }] }] }
    const body = chat(plan)
    delete body.messages[2].reasoning_content
    const { kept } = await record(plan, body)
    expect(orderOf(kept)).toEqual(['msg_1', 'msg_2', 'tool', 'tool', 'msg_3', 'note', 'msg_4', 'msg_5', 'tool', 'tool', 'msg_6'])
    expect([kept.tail[1]!.pieces.length, kept.tail[7]!.pieces.length]).toEqual([3, 4])
  })
})

describe('the order is not known', () => {
  const why = async (body: unknown, before?: Before) => (await record(PLAN, body, before)).kept.why
  test('when another plugin changed what leaves', async () => {
    const left = chat(PLAN), noteless = chat(PLAN), added = chat(PLAN), reworded = chat(PLAN), prompt = chat(PLAN), swapped = chat(PLAN)
    left.messages.splice(3, 1)
    noteless.messages.splice(6, 1)
    added.messages.splice(2, 0, { role: 'user', content: 'More words that nobody wrote. '.repeat(20) })
    reworded.messages[1].content[0].text = 'Do read the notes'
    prompt.messages[0].content = prompt.messages[0].content.replace('coding agent', 'pirate')
    swapped.messages.splice(1, 0, ...swapped.messages.splice(5, 1))
    for (const body of [left, noteless, added, reworded, prompt, swapped]) expect(await why(body)).toBe('what left is not what opencode had put together')
    expect(await why(chat(PLAN))).toBe(undefined)
  })
  test('when what left was not seen, or is in no known layout', async () => {
    for (const body of [undefined, {}, { prompt: 'Read' }, 'Read']) expect(await why(body)).toBe('opencode did not show what it sent')
  })
  test('when tools joined partway through', async () => {
    const body = anthropic(PLAN)
    body.messages.push({ role: 'system', content: [{ type: 'tool_addition', tools: [] }] })
    expect(await why(body)).toBe('tools joined partway through, which Full Context cannot place yet')
  })
})

describe('a request that goes on from the one before', () => {
  const [first, , ...rest] = [planOf(1), 0, planOf(4), PLAN] as [Planned, number, Planned, Planned]
  /** Only what is new since `before`, which the provider has, and its own reply to it. */
  const more = (plan: Planned, items: number): Json => {
    const { input, tools, ...body } = responses(plan)
    return { type: 'response.create', ...body, previous_response_id: 'resp_1', input: input.slice(items) }
  }
  test('has what the provider still has, and then what is new', async () => {
    const one = await record(first, responses(first))
    const two = await record(rest[0]!, more(rest[0]!, 6), one)
    expect([two.kept.why, two.kept.keep, orderOf(two.kept)]).toEqual([undefined, 1, ['msg_2', 'tool', 'tool']])
    // Its thoughts too, which it was not sent.
    expect(two.kept.tail[0]!.pieces.map(piece => piece.type)).toEqual(['thinking', 'text', 'call', 'call'])
    expect([two.kept.tools, two.kept.system]).toEqual([one.kept.tools, one.kept.system])
    const three = await record(PLAN, more(PLAN, 9), two)
    expect([three.kept.why, three.kept.keep, orderOf(three.kept)]).toEqual([undefined, 4, ['msg_3', 'note', 'msg_4']])
  })
  test('has what that one held, without what had stayed behind', async () => {
    const reply = { id: 'msg_5', role: 'assistant', content: [{ type: 'text', text: 'It is a heron.' }] }
    const next: Planned = { ...PLAN, messages: [...PLAN.messages, reply, { id: 'msg_6', role: 'user', content: [{ type: 'text', text: 'Thanks' }] }] }
    // Another model thought this. The one that took over was not sent it.
    const body = responses(PLAN)
    const one = await record(PLAN, { ...body, input: body.input.filter((item: Json) => item.type !== 'reasoning') })
    const two = await record(next, more(next, -1), one)
    expect([two.kept.why, two.kept.keep, orderOf(two.kept)]).toEqual([undefined, 7, ['msg_5', 'msg_6']])
    expect(two.sent[1]!.pieces.map(piece => piece.type)).toEqual(['text', 'call', 'call'])
    expect((await record(next, more(next, -1), { kept: JSON.parse(JSON.stringify(one.kept)), sent: one.sent })).kept).toEqual(two.kept)
  })
  test('has the tools of that one, of which it can name a few', async () => {
    const { tools, input, ...body } = responses(first)
    const one = await record(first, { ...body, input: [{ type: 'additional_tools', role: 'developer', tools: [...tools, { type: 'web_search' }] }, ...input] })
    expect((one.shared.get(one.kept.tools) as Toolbox).tools.map(tool => tool.name)).toEqual(['read', 'glob', 'web_search'])
    const two = await record(rest[0]!, { ...more(rest[0]!, 6), tools: [{ type: 'web_search' }] }, one)
    expect([two.kept.why, two.kept.tools, two.kept.isToolsFirst]).toEqual([undefined, one.kept.tools, true])
  })
  test('is not known where that one was not', async () => {
    const lost = await record(first, undefined)
    expect((await record(rest[0]!, more(rest[0]!, 6), lost)).kept.why).toBe('opencode did not show what it sent')
    const other = await record({ ...first, messages: [{ ...first.messages[0], id: 'msg_0' }] }, responses(first))
    for (const before of [undefined, other]) expect((await record(rest[0]!, more(rest[0]!, 6), before)).kept.why).toBe('opencode sent only what is new since a request that was not seen')
    // Of the two outputs, one is in neither.
    const one = await record(first, responses(first))
    expect((await record(rest[0]!, more(rest[0]!, 7), one)).kept.why).toBe('what left is not what opencode had put together')
  })
})

describe('tools at the head of the message list', () => {
  test('are known to come first', async () => {
    const { tools, input, ...body } = responses(PLAN)
    const { kept, shared } = await record(PLAN, { ...body, input: [{ type: 'additional_tools', role: 'developer', tools }, ...input] })
    expect([kept.why, kept.isToolsFirst, (shared.get(kept.tools) as Toolbox).tools.map(tool => tool.name)]).toEqual([undefined, true, ['read', 'glob']])
    expect((await record(PLAN, responses(PLAN))).kept.isToolsFirst).toBe(undefined)
  })
})
