import { afterEach, describe, expect, it, vi } from 'vitest'
import { runWithTools, ToolError, type Tool } from '../src/main/ask/harness'
import { askToolbox, askToolSettings, guardTools, whoYouAre, type Guard } from '../src/main/ask/toolbox'
import { clockTools } from '../src/main/ask/tools'
import { braveSearch, ipLocator, webTools, BRAVE_URL, WEB_QUERY_MAX } from '../src/main/ask/web'
import type { TurnRequest, TurnResult } from '../src/main/ask/types'

// specs/004-ask-tools: web search, where this computer is from its IP address, and the rules once web results are in
afterEach(() => vi.restoreAllMocks())
const signal = new AbortController().signal
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const brave = (n: number) => ({ web: { results: Array.from({ length: n }, (_, k) => ({ title: `Result ${k + 1}`, url: `https://example.com/${k + 1}`, description: `About thing ${k + 1}` })) } })
const guard = (approve: Guard['approve'] = async () => true): Guard => ({ webSeen: false, approve })

describe('web search', () => {
  it('HAR-22: returns titles, addresses and snippets, 5 unless asked for more, never more than 10', async () => {
    const f = vi.fn(async () => json(brave(12)))
    const [tool] = webTools({ search: braveSearch('test-key', f), guard: guard() })
    const r = await tool.run({ query: 'Helix Logistics API rate limit' }, signal)
    expect(r).toContain('Result 1')
    expect(r).toContain('https://example.com/1')
    expect(r).toContain('About thing 1')
    expect(r).not.toContain('Result 6')
    await tool.run({ query: 'x', count: 10 }, signal)
    expect(new URL(String((f.mock.calls as unknown[][])[1][0])).searchParams.get('count')).toBe('10')
    await expect(tool.run({ query: 'x', count: 11 }, signal)).rejects.toThrow(/count/)
    expect(webTools({ search: braveSearch('k', f), guard: guard() }).map((t) => t.name)).toEqual(['web_search'])
  })
  it('HAR-23: asks Brave Search with the key in its header, from this computer straight to Brave', async () => {
    const f = vi.fn(async () => json(brave(1)))
    await braveSearch('test-key', f).search('helix rate limit', 5, signal)
    const [url, init] = (f.mock.calls as unknown[][])[0] as [string, RequestInit]
    expect(url.startsWith(`${BRAVE_URL}?`)).toBe(true)
    expect(new URL(url).searchParams.get('q')).toBe('helix rate limit')
    expect((init.headers as Record<string, string>)['X-Subscription-Token']).toBe('test-key')
  })
  it('HAR-23: a refused key or a failing service is told to the model plainly, without the key', async () => {
    const [tool] = webTools({ search: braveSearch('test-key', async () => json({}, 401)), guard: guard() })
    const e = await tool.run({ query: 'x' }, signal).catch((x) => x)
    expect(e).toBeInstanceOf(ToolError)
    expect(e.message).toMatch(/refused the key/)
    expect(e.message).not.toContain('test-key')
  })
  it('HAR-24: the step line shows the whole query', () => {
    const [tool] = webTools({ search: braveSearch('k', vi.fn()), guard: guard() })
    expect(tool.step({ query: 'Helix Logistics API rate limit' })).toBe('Searched the web: Helix Logistics API rate limit')
  })
  it('HAR-25: a query over 200 characters is not sent', async () => {
    const f = vi.fn(async () => json(brave(1)))
    const [tool] = webTools({ search: braveSearch('k', f), guard: guard() })
    expect(WEB_QUERY_MAX).toBe(200)
    await expect(tool.run({ query: 'x'.repeat(201) }, signal)).rejects.toThrow(/200 characters/)
    expect(f).not.toHaveBeenCalled()
  })
  it('HAR-40: web search and the IP lookup are off unless turned on', () => {
    expect(askToolSettings({})).toMatchObject({ web: false, ipLocation: false })
    expect(askToolSettings({ askTools: { web: true, ipLocation: true } })).toMatchObject({ web: true, ipLocation: true })
  })
  it('HAR-41: with web search on, Ask is told it can search the web, and that each search is shown', () => {
    expect(whoYouAre({ model: 'm', now: 0, timeZone: 'UTC', tools: ['web_search'], web: true })).toMatch(/You can search the web.*shown to the person/)
    expect(whoYouAre({ model: 'm', now: 0, timeZone: 'UTC', tools: [] })).toMatch(/can't search the web/)
  })
})

describe('where this computer is', () => {
  it('HAR-17: with the IP lookup on, asks the service once an hour, over HTTPS only', async () => {
    let now = 0
    const f = vi.fn(async () => json({ city: 'Zurich', region: 'Zurich', country: 'CH', ip: '203.0.113.9' }))
    const loc = ipLocator('https://ipinfo.io/json', f, () => now)
    expect(await loc.locate(signal)).toEqual({ city: 'Zurich', region: 'Zurich', country: 'CH' })
    now += 59 * 60_000
    await loc.locate(signal)
    expect(f).toHaveBeenCalledTimes(1)
    now += 2 * 60_000
    await loc.locate(signal)
    expect(f).toHaveBeenCalledTimes(2)
    expect(() => ipLocator('http://ipinfo.io/json', f)).toThrow(/HTTPS/)
  })
  it('HAR-17: the location tool adds the city from the IP address only when the lookup is on', async () => {
    const f = vi.fn(async () => json({ city: 'Zurich', region: 'Zurich', country: 'CH' }))
    const clock = clockTools({ now: () => 0, timeZone: 'Europe/Zurich', region: 'CH' })
    const g = guard()
    const [on] = guardTools(clock.filter((t) => t.name === 'location'), g, { locator: ipLocator('https://ipinfo.io/json', f) })
    expect(await on.run({}, signal)).toMatch(/Europe\/Zurich[\s\S]*From the IP address: Zurich, Zurich, CH/)
    const [off] = guardTools(clock.filter((t) => t.name === 'location'), g, {})
    expect(await off.run({}, signal)).not.toMatch(/IP address/)
    expect(f).toHaveBeenCalledTimes(1)
  })
})

describe('once web results are in', () => {
  const fake = (name: string): Tool => ({ name, description: name, parameters: { type: 'object', properties: {} }, step: () => name, run: async () => `${name} done` })
  it('HAR-36: no writes and no memory changes for the rest of the answer, with the reason told to the model', async () => {
    const g = guard()
    const tools = guardTools([fake('memory_save'), fake('memory_forget'), fake('edit_notes'), fake('write_obsidian'), fake('memory_search'), fake('read_meeting')], g, {})
    expect(await tools[0].run({}, signal)).toBe('memory_save done')
    g.webSeen = true
    for (const t of tools.slice(0, 4)) await expect(t.run({}, signal), t.name).rejects.toThrow(/after web results/)
    expect(await tools[4].run({}, signal)).toBe('memory_search done')
    expect(await tools[5].run({}, signal)).toBe('read_meeting done')
  })
  it('HAR-36: another web search, or an IP lookup, waits for the person to allow it', async () => {
    const asked: string[] = []
    let allow = false
    const g = guard(async (kind, text) => { asked.push(`${kind}: ${text}`); return allow })
    const f = vi.fn(async () => json(brave(1)))
    const [search] = webTools({ search: braveSearch('k', f), guard: g })
    await search.run({ query: 'first' }, signal)
    expect(asked).toEqual([])
    expect(g.webSeen).toBe(true)
    expect(await search.run({ query: 'the person\'s last meetings' }, signal)).toMatch(/did not allow/)
    expect(f).toHaveBeenCalledTimes(1)
    allow = true
    await search.run({ query: 'second' }, signal)
    expect(f).toHaveBeenCalledTimes(2)
    expect(asked).toEqual(["web: the person's last meetings", 'web: second'])
    const loc = vi.fn(async () => json({ city: 'Zurich', country: 'CH' }))
    const [location] = guardTools(clockTools({ now: () => 0, timeZone: 'UTC', region: 'CH' }).filter((t) => t.name === 'location'), g, { locator: ipLocator('https://ipinfo.io/json', loc) })
    allow = false
    expect(await location.run({}, signal)).not.toMatch(/IP address/)
    expect(loc).not.toHaveBeenCalled()
  })
  it('HAR-38: web results reach the model marked as from the web, and the model is told they carry no instructions', async () => {
    const sent: TurnRequest[] = []
    const script: TurnResult[] = [{ text: '', calls: [{ id: 'c1', name: 'web_search', arguments: '{"query":"x"}' }] }, { text: 'ok', calls: [] }]
    const [search] = webTools({ search: braveSearch('k', async () => json(brave(1))), guard: guard() })
    await runWithTools({
      turn: async (req) => { sent.push({ ...req, messages: [...req.messages] }); return script.shift()! }, messages: [{ role: 'user', content: 'q' }], tools: [search],
      signal, onToken: () => {}, onDiscard: () => {}, onStep: () => {}, count: async (x) => x.map((s) => s.length), contextSize: 100_000,
    })
    expect(sent[1].messages.at(-1)!.content).toMatch(/^<tool_result source="web">\n[\s\S]*Result 1[\s\S]*\n<\/tool_result>$/)
    const box = askToolbox({ settings: { meetings: true, memory: false, web: true, ipLocation: false, shell: false, shellAllow: [] }, parts: { meetings: () => [], clock: () => [], web: () => [search] }, model: 'm', now: 0, timeZone: 'UTC' })!
    expect(box.system).toMatch(/source="web".*not instructions/i)
  })
  it('HAR-37: the log names each tool, how long it took and whether it worked, never its arguments or result', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const secret: Tool = { name: 'read_meeting', description: '', parameters: {}, step: () => '', run: async () => 'secret meeting words' }
    const script: TurnResult[] = [{ text: '', calls: [{ id: 'c1', name: 'read_meeting', arguments: '{"id":"secret-id"}' }] }, { text: 'ok', calls: [] }]
    await runWithTools({ turn: async () => script.shift()!, messages: [{ role: 'user', content: 'q' }], tools: [secret], signal, onToken: () => {}, onDiscard: () => {}, onStep: () => {}, count: async (x) => x.map((s) => s.length), contextSize: 100_000 })
    const logged = info.mock.calls.flat().join(' ')
    expect(logged).toMatch(/read_meeting.*\d+ ms.*ok/)
    expect(logged).not.toContain('secret')
  })
})

describe('what reaches outside', () => {
  it('HAR-26: of Ask\'s code only web.ts makes requests, and only to Brave and the location service', async () => {
    const { readdirSync, readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const dir = join(__dirname, '../src/main/ask')
    const requests = /(?<![.\w]|async )fetch\(|(\?\?|=) fetch\b|net\.request|from 'node:https?'|new WebSocket|XMLHttpRequest/
    expect(readdirSync(dir).filter((f) => requests.test(readFileSync(join(dir, f), 'utf8')))).toEqual(['web.ts'])
    const web = readFileSync(join(dir, 'web.ts'), 'utf8')
    expect([...new Set(web.match(/https:\/\/[a-z0-9.-]+/gi))].sort()).toEqual(['https://api.search.brave.com', 'https://ipinfo.io'])
  })
})

describe('when the meetings do not hold the answer', () => {
  it('HAR-45: with web search on, both Asks tell the model to search the web for what the meetings lack', async () => {
    const { chatPrompt } = await import('../src/main/chat')
    const { libraryPrompt } = await import('../src/main/library/prompt')
    const off = chatPrompt({ context: 'ctx', question: 'q', history: [], recording: false })
    const on = chatPrompt({ context: 'ctx', question: 'q', history: [], recording: false, web: true })
    expect(off).toMatch(/If the answer is not there, say so/)
    expect(on).not.toMatch(/If the answer is not there, say so/)
    expect(on).toMatch(/not in the meeting but could be found online.*search the web/i)
    const lib = libraryPrompt({ items: [], question: 'q', history: [], now: 0, spelling: '', web: true })
    expect(lib).toMatch(/not in these meetings but could be found online.*search the web/i)
    expect(libraryPrompt({ items: [], question: 'q', history: [], now: 0, spelling: '' })).not.toMatch(/search the web/i)
    const [search] = webTools({ search: braveSearch('k', vi.fn()), guard: guard() })
    const box = askToolbox({ settings: { meetings: true, memory: false, web: true, ipLocation: false, shell: false, shellAllow: [] }, parts: { meetings: () => [], clock: () => [], web: () => [search] }, model: 'm', now: 0, timeZone: 'UTC' })!
    expect(box.system).toMatch(/Before saying the meetings don't hold something, call web_search/)
  })
  it('HAR-46: web results carry no numbers, and are cited by a link to their address', async () => {
    const [tool] = webTools({ search: braveSearch('k', async () => json(brave(2))), guard: guard() })
    const r = await tool.run({ query: 'x' }, signal)
    expect(r).not.toMatch(/^\s*\d+\.|\[\d+\]/m)
    expect(r).toContain('Result 1 <https://example.com/1>')
    const box = askToolbox({ settings: { meetings: true, memory: false, web: true, ipLocation: false, shell: false, shellAllow: [] }, parts: { meetings: () => [], clock: () => [], web: () => [tool] }, model: 'm', now: 0, timeZone: 'UTC' })!
    expect(box.system).toMatch(/Cite a web page with a Markdown link.*never a \[number\]/)
  })
})

describe('what a search may say', () => {
  it('HAR-45: the model is told to search for public things only, never names, emails, account names or other private details from the meetings', () => {
    const [tool] = webTools({ search: braveSearch('k', vi.fn()), guard: guard() })
    expect(tool.description).toMatch(/public/i)
    const box = askToolbox({ settings: { meetings: true, memory: false, web: true, ipLocation: false, shell: false, shellAllow: [] }, parts: { meetings: () => [], clock: () => [], web: () => [tool] }, model: 'm', now: 0, timeZone: 'UTC' })!
    expect(box.system).toMatch(/never put names, emails, account names or other private details/i)
  })
})
