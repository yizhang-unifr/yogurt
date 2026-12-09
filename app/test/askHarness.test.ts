import { describe, expect, it } from 'vitest'
import { CALL_TOKENS, runWithTools, type Tool } from '../src/main/ask/harness'
import type { ToolMessage, TurnRequest, TurnResult } from '../src/main/ask/types'

// specs/004-ask-tools: the loop that lets the model call Yogurt's tools before it answers

/** a model that plays its turns from a script, keeping what it was sent each time */
function scripted(turns: Array<TurnResult | ((req: TurnRequest) => TurnResult)>) {
  const sent: TurnRequest[] = []
  const turn = async (req: TurnRequest, onToken: (t: string) => void, signal?: AbortSignal): Promise<TurnResult> => {
    if (signal?.aborted) throw new DOMException('stopped', 'AbortError')
    sent.push({ ...req, messages: [...req.messages] })
    const next = turns.shift()
    if (!next) throw new Error('the script ran out')
    const r = typeof next === 'function' ? next(req) : next
    if (r.text) onToken(r.text)
    return r
  }
  return { turn, sent }
}
const call = (name: string, args: unknown, id = `c_${name}`) => ({ id, name, arguments: typeof args === 'string' ? args : JSON.stringify(args) })
const tool = (name: string, run: (a: Record<string, unknown>) => string | Promise<string>): Tool => ({
  name, description: name, parameters: { type: 'object', properties: {} }, step: (a) => `${name} ${JSON.stringify(a)}`, run: async (a) => run(a),
})
const start: ToolMessage[] = [{ role: 'system', content: 'You are Ask.' }, { role: 'user', content: 'When is the launch?' }]
const run = (m: ReturnType<typeof scripted>, tools: Tool[], o: Partial<Parameters<typeof runWithTools>[0]> = {}) => {
  const shown: string[] = [], steps: string[] = []
  let discarded = 0
  const done = runWithTools({
    turn: m.turn, messages: [...start], tools, signal: new AbortController().signal,
    onToken: (t) => shown.push(t), onDiscard: () => { discarded++; shown.length = 0 }, onStep: (s) => steps.push(s),
    count: async (xs) => xs.map((x) => Math.ceil(x.length / 4)), contextSize: 100_000, ...o,
  })
  return { done, shown, steps, discarded: () => discarded }
}

describe('the tool loop', () => {
  it('HAR-04: runs a call, hands the result back with its id, and returns the answer that follows', async () => {
    const m = scripted([
      { text: 'Let me search.', calls: [call('search_meetings', { query: 'launch' })] },
      { text: 'The site goes live on Tuesday.', calls: [] },
    ])
    const r = run(m, [tool('search_meetings', (a) => `found: ${a.query}`)])
    expect(await r.done).toBe('The site goes live on Tuesday.')
    expect(m.sent[1].messages.slice(2)).toEqual([
      { role: 'assistant', content: 'Let me search.', toolCalls: [call('search_meetings', { query: 'launch' })] },
      { role: 'tool', toolCallId: 'c_search_meetings', content: 'found: launch' },
    ])
    // what was written before a call is not the answer
    expect(r.discarded()).toBe(1)
    expect(r.shown.join('')).toBe('The site goes live on Tuesday.')
    expect(r.steps).toEqual(['search_meetings {"query":"launch"}'])
  })
  it('HAR-04: runs several calls of one turn in order', async () => {
    const order: string[] = []
    const m = scripted([{ text: '', calls: [call('a', {}, '1'), call('b', {}, '2')] }, { text: 'ok', calls: [] }])
    await run(m, [tool('a', () => { order.push('a'); return 'A' }), tool('b', () => { order.push('b'); return 'B' })]).done
    expect(order).toEqual(['a', 'b'])
    expect(m.sent[1].messages.filter((x) => x.role === 'tool')).toEqual([{ role: 'tool', toolCallId: '1', content: 'A' }, { role: 'tool', toolCallId: '2', content: 'B' }])
  })
  it('HAR-05: after 8 turns with calls, the last turn offers no tools and must answer', async () => {
    const loops = Array.from({ length: 8 }, (_, k) => ({ text: '', calls: [call('a', { k }, `c${k}`)] }))
    const m = scripted([...loops, (req) => ({ text: req.final ? 'Answer from what I found.' : 'wrong', calls: [] })])
    expect(await run(m, [tool('a', () => 'x')]).done).toBe('Answer from what I found.')
    expect(m.sent).toHaveLength(9)
    expect(m.sent.slice(0, 8).every((s) => !s.final)).toBe(true)
    expect(m.sent[8].final).toBe(true)
  })
  it('HAR-06: a long result is cut to 4000 tokens and says how to read the rest', async () => {
    const m = scripted([{ text: '', calls: [call('read_meeting', {})] }, { text: 'ok', calls: [] }])
    await run(m, [tool('read_meeting', () => 'word '.repeat(10_000))]).done
    const result = m.sent[1].messages.find((x) => x.role === 'tool')!.content
    expect(Math.ceil(result.length / 4)).toBeLessThanOrEqual(4000)
    expect(result).toMatch(/cut/i)
    expect(result).toMatch(/offset|limit/i)
  })
  it('HAR-06: once the conversation passes 80% of the context, no more tools run and the next turn answers', async () => {
    const m = scripted([{ text: '', calls: [call('a', {})] }, (req) => ({ text: req.final ? 'final' : 'not final', calls: req.final ? [] : [call('a', {})] })])
    // 8000 characters is about 2000 tokens: over 80% of a 2400-token context
    expect(await run(m, [tool('a', () => 'x'.repeat(8000))], { contextSize: 2400 }).done).toBe('final')
    expect(m.sent[1].final).toBe(true)
  })
  it('HAR-07: a call to a tool that is not offered, or with broken arguments, is answered with the error and the loop goes on', async () => {
    const m = scripted([
      { text: '', calls: [call('memory__search_nodes', { query: 'x' }, 'u'), call('a', '{"query": ', 'b')] },
      { text: '', calls: [call('a', { query: 1 }, 'c')] },
      { text: 'answered', calls: [] },
    ])
    const a: Tool = { ...tool('a', () => 'ok'), run: async (x) => { if (typeof x.query !== 'string') throw new Error('query must be text'); return 'ok' } }
    expect(await run(m, [a]).done).toBe('answered')
    const results = m.sent[2].messages.filter((x) => x.role === 'tool').map((x) => x.content)
    expect(results[0]).toMatch(/no tool called "memory__search_nodes".*\ba\b/)
    expect(results[1]).toMatch(/not valid JSON/)
    expect(results[2]).toMatch(/query must be text/)
  })
  it('HAR-08: a stop ends the loop: no more tools run and nothing more is asked', async () => {
    const ac = new AbortController()
    const ran: string[] = []
    const m = scripted([{ text: '', calls: [call('a', {}, '1'), call('b', {}, '2')] }, { text: 'never', calls: [] }])
    const done = runWithTools({
      turn: m.turn, messages: [...start], signal: ac.signal, onToken: () => {}, onDiscard: () => {}, onStep: () => {},
      count: async (xs) => xs.map((x) => x.length), contextSize: 100_000,
      tools: [tool('a', () => { ran.push('a'); ac.abort(); return 'A' }), tool('b', () => { ran.push('b'); return 'B' })],
    })
    await expect(done).rejects.toThrow(/stop/i)
    expect(ran).toEqual(['a'])
    expect(m.sent).toHaveLength(1)
  })
})

describe('checks on the answer', () => {
  const web = tool('web_search', (a) => `FrigadeHQ/yogurt <https://github.com/FrigadeHQ/yogurt>\nfound for ${a.query}`)
  const search = tool('search_meetings', () => 'nothing about GitHub')
  it('HAR-47: an answer given without searching the web is checked once; a NO sends the model to the web', async () => {
    const m = scripted([
      { text: 'The meeting does not mention a GitHub address.', calls: [] },
      (req) => ({ text: req.final && !req.tools.length || req.final ? 'NO' : 'YES', calls: [] }),
      (req) => ({ text: '', calls: req.final ? [] : [call('web_search', { query: 'Yogurt GitHub' })] }),
      { text: 'It is https://github.com/FrigadeHQ/yogurt (from the web).', calls: [] },
    ])
    const r = run(m, [search, web])
    expect(await r.done).toBe('It is https://github.com/FrigadeHQ/yogurt (from the web).')
    // the check offers no tools and wants one word
    expect(m.sent[1].final).toBe(true)
    expect(m.sent[1].messages.at(-1)!.content).toMatch(/YES or NO/)
    // the nudge comes after the answer it replaces, and the tools are back
    expect(m.sent[2].messages.slice(-2).map((x) => x.role)).toEqual(['assistant', 'user'])
    expect(m.sent[2].messages.at(-1)!.content).toMatch(/search the web/i)
    expect(m.sent[2].final).toBeFalsy()
    expect(r.discarded()).toBe(1)
    expect(r.shown.join('')).toBe('It is https://github.com/FrigadeHQ/yogurt (from the web).')
  })
  it('HAR-47: a YES keeps the answer; no check once the web was searched, or without web search', async () => {
    const yes = scripted([{ text: 'Pilot starts 17 March.', calls: [] }, { text: 'YES', calls: [] }])
    expect(await run(yes, [search, web]).done).toBe('Pilot starts 17 March.')
    expect(yes.sent).toHaveLength(2)
    const searched = scripted([{ text: '', calls: [call('web_search', { query: 'x' })] }, { text: 'From the web: https://github.com/FrigadeHQ/yogurt', calls: [] }])
    await run(searched, [search, web]).done
    expect(searched.sent).toHaveLength(2)
    const noWeb = scripted([{ text: 'Not in the meeting.', calls: [] }])
    await run(noWeb, [search]).done
    expect(noWeb.sent).toHaveLength(1)
  })
  it('HAR-48: a link found nowhere sends the answer back once; still there, it is taken out', async () => {
    const m = scripted([
      { text: '', calls: [call('search_meetings', {})] },
      { text: 'It is https://github.com/eykneser/yogurt.', calls: [] },
      (req) => ({ text: req.messages.at(-1)!.content.includes('github.com/eykneser/yogurt') ? 'Still https://github.com/eykneser/yogurt.' : 'x', calls: [] }),
    ])
    const r = run(m, [search])
    const answer = await r.done
    expect(m.sent[2].messages.at(-1)!.content).toMatch(/in neither the meetings nor a web result/)
    expect(answer).not.toContain('eykneser')
    expect(answer).toContain('(link not verified, removed)')
  })
  it('HAR-48: links the meeting or a web result gave are fine', async () => {
    const m = scripted([
      { text: '', calls: [call('web_search', { query: 'yogurt' })] },
      { text: 'See https://github.com/FrigadeHQ/yogurt and https://example.com/notes.', calls: [] },
    ])
    const r = runWithTools({
      turn: m.turn, tools: [web], signal: new AbortController().signal, onToken: () => {}, onDiscard: () => {}, onStep: () => {},
      messages: [{ role: 'user', content: 'The notes link to https://example.com/notes. What is the repo?' }], count: async (xs) => xs.map((x) => x.length), contextSize: 100_000,
    })
    expect(await r).toBe('See https://github.com/FrigadeHQ/yogurt and https://example.com/notes.')
    expect(m.sent).toHaveLength(2)
  })
})

describe('checks on the answer, more', () => {
  it('HAR-48: a link written without https:// is checked too', async () => {
    const { madeUpLinks } = await import('../src/main/ask/harness')
    const sources = [{ role: 'tool' as const, toolCallId: 'c', content: 'FrigadeHQ/yogurt <https://github.com/FrigadeHQ/yogurt>' }]
    expect(madeUpLinks('At github.com/FrigadeHQ/yogurt, with a fork at github.com/ozxy/yogurt.', sources)).toEqual(['github.com/ozxy/yogurt'])
    expect(madeUpLinks('See www.github.com/FrigadeHQ/yogurt/ or Node.js, e.g. 2.5.', sources)).toEqual([])
  })
  it('HAR-47: the check asks whether the thing asked for is in the answer, not just that it is missing', async () => {
    const m = scripted([{ text: 'Not in the meeting; I can search the web if you like.', calls: [] }, { text: 'NO', calls: [] }, { text: 'From the web: it is X.', calls: [] }])
    await run(m, [tool('web_search', () => 'x')]).done
    expect(m.sent[1].messages.at(-1)!.content).toMatch(/the thing they asked for itself.*not only that it is missing/)
  })
})

describe('long writes and empty rounds', () => {
  it('HAR-53: a round that offers tools may write 8192 tokens, the last one only the answer\'s length', async () => {
    expect(CALL_TOKENS).toBe(8192)
    const m = scripted([{ text: '', calls: [call('a', {})] }, { text: 'done', calls: [] }])
    await run(m, [tool('a', () => 'A')], { maxTokens: 1024, maxRounds: 1 }).done
    expect(m.sent.map((r) => [r.final ?? false, r.maxTokens])).toEqual([[false, 8192], [true, 1024]])
  })
  it('HAR-54: a round with neither text nor a call is sent back once, saying to write a long change in parts', async () => {
    const m = scripted([{ text: '', calls: [] }, { text: '', calls: [call('a', {})] }, { text: 'Proposed in two parts.', calls: [] }])
    expect(await run(m, [tool('a', () => 'A')]).done).toBe('Proposed in two parts.')
    expect(m.sent[1].messages.at(-1)).toMatchObject({ role: 'user', content: expect.stringMatching(/cut off.*nothing was done[\s\S]*parts.*edit_notes/) })
  })
  it('HAR-54: empty again, the answer says the model was cut off and nothing was written', async () => {
    const m = scripted([{ text: '', calls: [] }, { text: '  ', calls: [] }])
    expect(await run(m, [tool('a', () => 'A')]).done).toMatch(/cut off before it finished.*nothing was written/i)
    // and with no tools at all, an empty answer says so too
    expect(await run(scripted([{ text: '', calls: [] }]), []).done).toMatch(/cut off/i)
  })
})
