import { describe, expect, it } from 'vitest'
import type { Engine } from '../src/main/engine'
import { runWithTools, type Tool } from '../src/main/ask/harness'
import { askToolbox } from '../src/main/ask/toolbox'
import { clockTools } from '../src/main/ask/tools'
import { RemoteEngine } from '../src/main/remoteEngine'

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
    const box = askToolbox({ settings: { meetings: true, memory: false, web: false, ipLocation: false }, model: model!, now: Date.now(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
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
})
