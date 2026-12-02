import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Engine } from '../src/main/engine'
import { externalLlmSetting, modelForPhase, releasesSpeechBeforeLoad, RemoteEngine, RemoteLlmError } from '../src/main/remoteEngine'
import { readAheadAllowed } from '../src/main/notes/readAhead'

// specs/001-local-llm: the notes model behind an OpenAI-compatible server. The key here is made up.
const KEY = 'test-key'

type Handler = (req: IncomingMessage, body: string, res: ServerResponse) => void
let server: Server, base: string, handler: Handler, seen: Array<{ url: string; auth?: string; body: any }>

beforeEach(async () => {
  seen = []
  server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      seen.push({ url: req.url!, auth: req.headers.authorization, body: body ? JSON.parse(body) : undefined })
      if (req.url === '/v1/models') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ data: [{ id: 'model-a' }, { id: 'model-b' }] })); return }
      handler(req, body, res)
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
})
afterEach(async () => { server.closeAllConnections(); await new Promise((r) => server.close(r)); vi.restoreAllMocks() })

/** server-sent events, one chunk each, the way an OpenAI-compatible server streams */
const sse = (res: ServerResponse, deltas: Array<Record<string, unknown>>, gapMs = 0) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  let i = 0
  const next = () => {
    if (i < deltas.length) { res.write(`data: ${JSON.stringify({ choices: [{ delta: deltas[i++] }] })}\n\n`); setTimeout(next, gapMs) }
    else { res.write('data: [DONE]\n\n'); res.end() }
  }
  next()
}

const local = (): Engine => ({
  load: vi.fn(), unload: vi.fn(), count: vi.fn(), chat: vi.fn(), preload: vi.fn(),
  embed: vi.fn(async () => [[1, 0]]), unloadEmbed: vi.fn(async () => {}), onExit: vi.fn(), dispose: vi.fn(),
})
const engine = (o: Partial<ConstructorParameters<typeof RemoteEngine>[0]> = {}) => new RemoteEngine({ baseUrl: base, apiKey: KEY, local: local(), contextSize: 65536, ...o })
const user = [{ role: 'user' as const, content: 'Summarise.' }]

describe('requests', () => {
  it('LLM-01: streams a chat completion with the key and the loaded model', async () => {
    handler = (_q, _b, res) => sse(res, [{ content: 'ok' }])
    const e = engine()
    await e.load('model-b', 32768, 8192)
    await e.chat({ messages: user }, () => {})
    const req = seen.find((s) => s.url === '/v1/chat/completions')!
    expect(req.auth).toBe(`Bearer ${KEY}`)
    expect(req.body).toMatchObject({ model: 'model-b', stream: true, messages: user })
  })
  it('LLM-02: hands each piece to onToken as it arrives and returns the whole text', async () => {
    handler = (_q, _b, res) => sse(res, [{ content: 'Hel' }, { content: 'lo ' }, { content: 'there.' }], 5)
    const e = engine(); await e.load('model-a', 32768, 8192)
    const tokens: string[] = []
    expect(await e.chat({ messages: user }, (t) => tokens.push(t))).toBe('Hello there.')
    expect(tokens.join('')).toBe('Hello there.')
    expect(tokens.length).toBeGreaterThan(1)
  })
  it('LLM-03: sends maxTokens and temperature under their OpenAI names', async () => {
    handler = (_q, _b, res) => sse(res, [{ content: 'x' }])
    const e = engine(); await e.load('model-a', 32768, 8192)
    await e.chat({ messages: user, maxTokens: 300, temperature: 0.2 }, () => {})
    expect(seen.at(-1)!.body).toMatchObject({ max_tokens: 300, temperature: 0.2 })
  })
  it('LLM-04: asks for no thinking, and drops thinking that comes anyway', async () => {
    handler = (_q, _b, res) => sse(res, [{ reasoning_content: 'let me think' }, { content: '<think>hmm' }, { content: '</think>Answer.' }])
    const e = engine(); await e.load('model-a', 32768, 8192)
    const tokens: string[] = []
    expect(await e.chat({ messages: user }, (t) => tokens.push(t))).toBe('Answer.')
    expect(tokens.join('')).toBe('Answer.')
    expect(seen.at(-1)!.body.chat_template_kwargs).toEqual({ enable_thinking: false })
  })
  it('LLM-05: stopping the job cancels the request', async () => {
    let closed = false
    handler = (req, _b, res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'a' } }] })}\n\n`); req.socket.on('close', () => { closed = true }) }
    const e = engine(); await e.load('model-a', 32768, 8192)
    const stop = new AbortController()
    const p = e.chat({ messages: user }, () => stop.abort(), stop.signal)
    await expect(p).rejects.toMatchObject({ name: 'AbortError' })
    await vi.waitFor(() => expect(closed).toBe(true))
  })
})

describe('errors', () => {
  const kind = async (p: Promise<unknown>) => { try { await p } catch (e) { expect(e).toBeInstanceOf(RemoteLlmError); return (e as RemoteLlmError).kind } throw new Error('did not fail') }
  beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}) })
  it('LLM-06: tells a server that is not there, a refused key, a failing server and a missing model apart', async () => {
    const e = engine(); await e.load('model-a', 32768, 8192)
    handler = (_q, _b, res) => { res.statusCode = 401; res.end('no') }
    expect(await kind(e.chat({ messages: user }, () => {}))).toBe('unauthorized')
    handler = (_q, _b, res) => { res.statusCode = 503; res.end('busy') }
    expect(await kind(e.chat({ messages: user }, () => {}))).toBe('server')
    expect(await kind(engine().load('no-such-model', 32768, 8192))).toBe('model-missing')
    expect(await kind(engine({ baseUrl: 'http://127.0.0.1:9/v1' }).load('model-a', 32768, 8192))).toBe('unreachable')
  })
  it('LLM-06: the log says the external model failed, without the key or the prompt', async () => {
    const warn = vi.mocked(console.warn)
    handler = (_q, _b, res) => { res.statusCode = 500; res.end('oops') }
    const e = engine(); await e.load('model-a', 32768, 8192)
    await e.chat({ messages: [{ role: 'user', content: 'secret meeting text' }] }, () => {}).catch(() => {})
    const logged = warn.mock.calls.flat().join(' ')
    expect(logged).toMatch(/external LLM/)
    expect(logged).not.toContain(KEY)
    expect(logged).not.toContain('secret meeting text')
  })
  it('LLM-07: waits long for the first word (a model being switched in), then gives up on a stall', async () => {
    handler = (_q, _b, res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); setTimeout(() => { res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'late' } }] })}\n\n`) }, 60) }
    const slowStart = engine({ firstTokenMs: 500, idleMs: 30 }); await slowStart.load('model-a', 32768, 8192)
    // the first word after 60 ms is fine (first-token limit 500 ms); nothing after it for 30 ms is a stall
    const tokens: string[] = []
    expect(await kind(slowStart.chat({ messages: user }, (t) => tokens.push(t)))).toBe('timeout')
    expect(tokens).toEqual(['late'])
    expect(new RemoteEngine({ baseUrl: base, apiKey: KEY, local: local() }).limits.firstTokenMs).toBeGreaterThanOrEqual(180_000)
    expect(new RemoteEngine({ baseUrl: base, apiKey: KEY, local: local() }).limits.idleMs).toBe(60_000)
  })
})

describe('the rest of the engine', () => {
  it('LLM-08: counts tokens without the network, erring on the high side', async () => {
    const e = engine()
    expect(await e.count(['abcdefg', ''])).toEqual([2, 0])
    expect(await e.count(['x'.repeat(3500)])).toEqual([1000])
    expect(seen).toEqual([])
  })
  it('LLM-09: loading only checks the model is offered, and gives the configured context', async () => {
    const e = engine({ contextSize: 65536 })
    expect(await e.load('model-a', 32768, 8192)).toEqual({ contextSize: 65536 })
    expect(seen.map((s) => s.url)).toEqual(['/v1/models'])
  })
  it('LLM-10: reading ahead sends nothing', async () => {
    const e = engine()
    expect(await e.preload(user)).toBe(0)
    expect(seen).toEqual([])
  })
  it('LLM-10: embeddings stay with the local engine', async () => {
    const l = local()
    const e = new RemoteEngine({ baseUrl: base, apiKey: KEY, local: l })
    expect(await e.embed('embed.gguf', ['a'])).toEqual([[1, 0]])
    expect(l.embed).toHaveBeenCalledWith('embed.gguf', ['a'])
  })
})

describe('scheduling', () => {
  it('LLM-11: no reading ahead while an external model is in use', () => {
    expect(readAheadAllowed(64 * 2 ** 30, 'darwin')).toBe(true)
    expect(readAheadAllowed(64 * 2 ** 30, 'darwin', true)).toBe(false)
  })
  it('LLM-12: the live model while recording, the after-call one otherwise, falling back to the live one', () => {
    const cfg = { baseUrl: base, apiKey: KEY, liveModel: 'small', afterModel: 'big', contextSize: 65536 }
    expect(modelForPhase(cfg, true)).toBe('small')
    expect(modelForPhase(cfg, false)).toBe('big')
    expect(modelForPhase({ ...cfg, afterModel: undefined }, false)).toBe('small')
  })
  it('LLM-12: reads the settings, the key from the environment first, and is off without a server or a model', () => {
    const s = { externalLlm: { enabled: true, baseUrl: 'http://127.0.0.1:1234/v1/', apiKey: 'from-settings', liveModel: 'small' } }
    expect(externalLlmSetting(s, {})).toEqual({ baseUrl: 'http://127.0.0.1:1234/v1', apiKey: 'from-settings', liveModel: 'small', afterModel: undefined, contextSize: 65536 })
    expect(externalLlmSetting(s, { YOGURT_LLM_API_KEY: 'from-env' })?.apiKey).toBe('from-env')
    expect(externalLlmSetting({ externalLlm: { ...s.externalLlm, enabled: false } }, {})).toBeUndefined()
    expect(externalLlmSetting({ externalLlm: { enabled: true, baseUrl: 'http://x/v1' } }, {})).toBeUndefined()
    expect(externalLlmSetting({}, {})).toBeUndefined()
  })
  it('LLM-15: only a server on this computer is used', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const at = (baseUrl: string) => externalLlmSetting({ externalLlm: { enabled: true, baseUrl, liveModel: 'm' } }, {})?.baseUrl
    expect(at('http://127.0.0.1:1234/v1')).toBe('http://127.0.0.1:1234/v1')
    expect(at('http://localhost:1234/v1')).toBe('http://localhost:1234/v1')
    expect(at('http://[::1]:1234/v1')).toBe('http://[::1]:1234/v1')
    expect(at('http://192.168.1.20:1234/v1')).toBeUndefined()
    expect(at('https://api.example.com/v1')).toBeUndefined()
    expect(at('http://127.0.0.1.example.com/v1')).toBeUndefined()
    expect(at('not a url')).toBeUndefined()
    expect(vi.mocked(console.warn).mock.calls.flat().join(' ')).toMatch(/only a server on this computer/)
  })
  it('LLM-13: idle speech servers are let go before an external model is switched in', () => {
    expect(releasesSpeechBeforeLoad(true, false)).toBe(true)
    expect(releasesSpeechBeforeLoad(false, true)).toBe(true)
    expect(releasesSpeechBeforeLoad(false, false)).toBe(false)
  })
})

// specs/004-ask-tools: the server's own tools (vMLX adds its MCP tools to every request) are never used
describe("the server's own tools", () => {
  beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}) })
  /** a streamed call to a tool, as vMLX sends one: the name first, the arguments in pieces */
  const call = (name: string, args: string[]) => [
    { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name, arguments: '' } }] },
    ...args.map((a) => ({ tool_calls: [{ index: 0, function: { arguments: a } }] })),
  ]
  it('HAR-01: every request asks the server to add no tools of its own', async () => {
    handler = (_q, _b, res) => sse(res, [{ content: 'ok' }])
    const e = engine(); await e.load('model-a', 32768, 8192)
    await e.chat({ messages: user }, () => {})
    await e.chat({ messages: user, maxTokens: 40, temperature: 0 }, () => {})
    const reqs = seen.filter((s) => s.url === '/v1/chat/completions')
    expect(reqs).toHaveLength(2)
    for (const r of reqs) { expect(r.body.tool_choice).toBe('none'); expect(r.body.tools).toBeUndefined() }
  })
  it('HAR-02: a reply that is only a call to a tool Yogurt did not offer fails, rather than coming back empty', async () => {
    handler = (_q, _b, res) => sse(res, call('memory__search_nodes', ['{"query": ', '"secret meeting words"}']))
    const reports: unknown[] = []
    const e = engine({ report: (r) => reports.push(r) }); await e.load('model-a', 32768, 8192)
    const tokens: string[] = []
    const err = await e.chat({ messages: user }, (t) => tokens.push(t)).then(() => undefined, (x) => x)
    expect(err).toBeInstanceOf(RemoteLlmError)
    expect((err as RemoteLlmError).kind).toBe('unexpected-tool-call')
    expect(tokens).toEqual([])
    expect(reports).toEqual([{ ok: false, kind: 'unexpected-tool-call' }])
  })
  it('HAR-02: the log names the tool, never its arguments', async () => {
    handler = (_q, _b, res) => sse(res, call('memory__search_nodes', ['{"query": "secret meeting words"}']))
    const e = engine(); await e.load('model-a', 32768, 8192)
    await e.chat({ messages: user }, () => {}).catch(() => {})
    const logged = vi.mocked(console.warn).mock.calls.flat().join(' ')
    expect(logged).toContain('memory__search_nodes')
    expect(logged).not.toContain('secret meeting words')
  })
  it('HAR-02: a call that comes with an answer is left out and the answer kept', async () => {
    handler = (_q, _b, res) => sse(res, [{ content: 'The pilot starts on 17 March.' }, ...call('brave_web_search', ['{"query": "x"}'])])
    const e = engine(); await e.load('model-a', 32768, 8192)
    expect(await e.chat({ messages: user }, () => {})).toBe('The pilot starts on 17 March.')
  })
  it('HAR-02: a whole message with tool calls (not streamed in pieces) is caught too', async () => {
    handler = (_q, _b, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ choices: [{ message: { content: null, tool_calls: [{ id: 'c', type: 'function', function: { name: 'filesystem__read_file', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] })}\n\n`)
      res.end('data: [DONE]\n\n')
    }
    const e = engine(); await e.load('model-a', 32768, 8192)
    const err = await e.chat({ messages: user }, () => {}).then(() => undefined, (x) => x)
    expect((err as RemoteLlmError).kind).toBe('unexpected-tool-call')
  })
})

// specs/004-ask-tools: one turn of a conversation with Yogurt's own tools
describe('a turn with tools', () => {
  const search = { name: 'search_meetings', description: 'Search meetings', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } }
  it('HAR-04: offers the tools, and reads back calls streamed in pieces with what was written before them', async () => {
    handler = (_q, _b, res) => sse(res, [
      { content: 'Let me look.' },
      { tool_calls: [{ index: 0, id: 'call_a', type: 'function', function: { name: 'search_meetings', arguments: '' } }] },
      { tool_calls: [{ index: 0, function: { arguments: '{"query": ' } }] },
      { tool_calls: [{ index: 0, function: { arguments: '"pricing"}' } }] },
      { tool_calls: [{ index: 1, id: 'call_b', type: 'function', function: { name: 'now', arguments: '{}' } }] },
    ])
    const e = engine(); await e.load('model-a', 32768, 8192)
    const tokens: string[] = []
    const r = await e.turn({ messages: [{ role: 'user', content: 'What did we say about pricing?' }], tools: [search] }, (t) => tokens.push(t))
    expect(r).toEqual({ text: 'Let me look.', calls: [{ id: 'call_a', name: 'search_meetings', arguments: '{"query": "pricing"}' }, { id: 'call_b', name: 'now', arguments: '{}' }] })
    expect(tokens.join('')).toBe('Let me look.')
    const body = seen.find((s) => s.url === '/v1/chat/completions')!.body
    expect(body.tools).toEqual([{ type: 'function', function: search }])
    expect(body.tool_choice).toBe('auto')
    expect(body.chat_template_kwargs).toEqual({ enable_thinking: false })
  })
  it('HAR-04: sends earlier calls and their results back in the OpenAI shape', async () => {
    handler = (_q, _b, res) => sse(res, [{ content: 'Twenty dollars a seat.' }])
    const e = engine(); await e.load('model-a', 32768, 8192)
    await e.turn({ tools: [search], messages: [
      { role: 'system', content: 'You are Ask.' },
      { role: 'user', content: 'Price?' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'call_a', name: 'search_meetings', arguments: '{"query":"price"}' }] },
      { role: 'tool', toolCallId: 'call_a', content: '[1] Pricing call: twenty dollars a seat' },
    ] }, () => {})
    expect(seen.find((s) => s.url === '/v1/chat/completions')!.body.messages).toEqual([
      { role: 'system', content: 'You are Ask.' },
      { role: 'user', content: 'Price?' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'call_a', type: 'function', function: { name: 'search_meetings', arguments: '{"query":"price"}' } }] },
      { role: 'tool', tool_call_id: 'call_a', content: '[1] Pricing call: twenty dollars a seat' },
    ])
  })
  it('HAR-05: the last turn offers no tools and asks the server for none', async () => {
    handler = (_q, _b, res) => sse(res, [{ content: 'Done.' }])
    const e = engine(); await e.load('model-a', 32768, 8192)
    expect(await e.turn({ messages: [{ role: 'user', content: 'x' }], tools: [search], final: true }, () => {})).toEqual({ text: 'Done.', calls: [] })
    const body = seen.find((s) => s.url === '/v1/chat/completions')!.body
    expect(body.tools).toBeUndefined()
    expect(body.tool_choice).toBe('none')
  })
})
