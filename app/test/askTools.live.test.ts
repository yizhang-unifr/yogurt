import { describe, expect, it } from 'vitest'
import type { Engine } from '../src/main/engine'
import { runWithTools, type Tool } from '../src/main/ask/harness'
import { askToolbox } from '../src/main/ask/toolbox'
import { clockTools } from '../src/main/ask/tools'
import { RemoteEngine } from '../src/main/remoteEngine'
import { chatPrompt } from '../src/main/chat'
import { webTools } from '../src/main/ask/web'

/**
 * specs/004-ask-tools against a real server, run by hand, one model per run:
 *   YOGURT_LIVE_LLM_URL=http://127.0.0.1:<port>/v1 YOGURT_LIVE_LLM_MODEL=<model> YOGURT_LLM_API_KEY=<key> \
 *     corepack pnpm exec vitest run test/askTools.live.test.ts
 * The meeting search here is a stand-in with one made-up meeting; the clock is real.
 */
const url = process.env.YOGURT_LIVE_LLM_URL, model = process.env.YOGURT_LIVE_LLM_MODEL

describe.skipIf(!url || !model)('Ask with tools (live)', () => {
  it('HAR-04: the model searches, then answers from what it found, citing it', async () => {
    const local = { onExit: () => {}, dispose: () => {} } as unknown as Engine
    const e = new RemoteEngine({ baseUrl: url!, apiKey: process.env.YOGURT_LLM_API_KEY ?? '', local, firstTokenMs: 900_000 })
    await e.load(model!)
    const searched: unknown[] = []
    const search: Tool = {
      name: 'search_meetings', description: 'Search what was said and written in the person\'s meetings. Cite a passage by its [number].',
      parameters: { type: 'object', properties: { query: { type: 'string' }, from: { type: 'string' } }, required: ['query'] },
      step: (a) => `Searching meetings: ${a.query}`,
      run: async (a) => { searched.push(a); return '[1] Q1 logistics pilot · 2026-11-24 (id: m1)\nGiulia Conti: I will update the onboarding deck with the Helix process before Wednesday.' },
    }
    const box = askToolbox({ settings: { meetings: true, memory: false, web: false, ipLocation: false, shell: false, shellAllow: [] }, model: model!, now: Date.now(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      parts: { meetings: () => [search], clock: () => clockTools({ now: () => Date.now(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, region: 'CH' }) } })!
    const steps: string[] = []
    const t0 = performance.now()
    const answer = await runWithTools({
      turn: (req, onToken) => e.turn(req, onToken), tools: box.tools, signal: new AbortController().signal,
      messages: [{ role: 'system', content: box.system }, { role: 'user', content: 'What did Giulia promise to do in last week\'s logistics meeting?' }],
      onToken: () => {}, onDiscard: () => {}, onStep: (s) => steps.push(s), count: (x) => e.count(x), contextSize: 65536, maxTokens: 600,
    })
    console.info(`${((performance.now() - t0) / 1000).toFixed(1)} s, steps: ${JSON.stringify(steps)}, searched: ${JSON.stringify(searched)}\n${answer}`)
    expect(searched.length).toBeGreaterThan(0)
    expect(answer.toLowerCase()).toContain('deck')
    expect(answer).toContain('[1]')
  }, 1_200_000)
  it('HAR-45: what the meeting lacks about the outside world is searched for on the web, and cited by its link (HAR-46)', async () => {
    const local = { onExit: () => {}, dispose: () => {} } as unknown as Engine
    const e = new RemoteEngine({ baseUrl: url!, apiKey: process.env.YOGURT_LLM_API_KEY ?? '', local, firstTokenMs: 900_000 })
    await e.load(model!)
    const queries: string[] = []
    const search = { search: async (q: string) => { queries.push(q); return [{ title: 'FrigadeHQ/yogurt: local AI meeting notes', url: 'https://github.com/FrigadeHQ/yogurt', snippet: 'Open source meeting notes that run on your computer.' }] } }
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
    const box = askToolbox({ settings: { meetings: true, memory: false, web: true, ipLocation: false, shell: false, shellAllow: [] }, model: model!, now: Date.now(), timeZone,
      parts: { meetings: () => [], clock: () => [], web: () => webTools({ search, guard: { webSeen: false, approve: async () => false } }) } })!
    const context = 'Meeting: Yogurt test\n<transcript>\nYou: We are testing the Yogurt app today: recording, telling speakers apart, action items, and the Markdown export to Obsidian.\nThem: The Yogurt project is open source, I think it is on GitHub.\n</transcript>'
    const prompt = chatPrompt({ context, question: '我们会议上说的项目的github地址是哪个？', history: [], recording: false, web: true })
    const answer = await runWithTools({
      turn: (req, onToken) => e.turn(req, onToken), tools: box.tools, signal: new AbortController().signal,
      messages: [{ role: 'system', content: box.system }, { role: 'user', content: prompt }],
      onToken: () => {}, onDiscard: () => {}, onStep: () => {}, count: (x) => e.count(x), contextSize: 65536, maxTokens: 400,
    })
    console.info(`queries: ${JSON.stringify(queries)}\n${answer}`)
    expect(queries.length).toBeGreaterThan(0)
    expect(answer).toContain('github.com/FrigadeHQ/yogurt')
    expect(answer).not.toMatch(/\[\d+\]/)
  }, 1_200_000)
})

