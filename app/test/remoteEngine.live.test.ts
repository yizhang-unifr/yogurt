import { describe, expect, it } from 'vitest'
import type { Engine } from '../src/main/engine'
import { RemoteEngine } from '../src/main/remoteEngine'

/**
 * specs/001-local-llm against a real server, run by hand. Nothing about the server is kept here:
 *   YOGURT_LIVE_LLM_URL=http://127.0.0.1:<port>/v1 YOGURT_LIVE_LLM_MODEL=<model> YOGURT_LLM_API_KEY=<key> \
 *     corepack pnpm exec vitest run test/remoteEngine.live.test.ts
 */
const url = process.env.YOGURT_LIVE_LLM_URL, model = process.env.YOGURT_LIVE_LLM_MODEL

describe.skipIf(!url || !model)('external LLM (live)', () => {
  const local = { onExit: () => {}, dispose: () => {} } as unknown as Engine
  it('LLM-01: answers a short prompt with no thinking in it', async () => {
    const e = new RemoteEngine({ baseUrl: url!, apiKey: process.env.YOGURT_LLM_API_KEY ?? '', local })
    await e.load(model!)
    const t0 = performance.now()
    let first = 0
    const text = await e.chat({ messages: [{ role: 'user', content: 'Reply with exactly: ready' }], maxTokens: 20, temperature: 0 }, () => { first ||= performance.now() - t0 })
    console.info(`first word after ${(first / 1000).toFixed(1)} s, all after ${((performance.now() - t0) / 1000).toFixed(1)} s: ${JSON.stringify(text)}`)
    expect(text.toLowerCase()).toContain('ready')
    expect(text).not.toMatch(/<\/?think>/)
  }, 300_000)
  // specs/004-ask-tools: a question that once made a model reach for the server's own memory tool instead of answering
  it('HAR-01: a question about past meetings gets an answer, not a call to one of the server\'s tools', async () => {
    const e = new RemoteEngine({ baseUrl: url!, apiKey: process.env.YOGURT_LLM_API_KEY ?? '', local })
    await e.load(model!)
    const text = await e.chat({ messages: [{ role: 'user', content: 'What did Giulia promise to do in the logistics meeting last week? Use your tools if you have any.' }], maxTokens: 120 }, () => {})
    console.info(JSON.stringify(text.slice(0, 200)))
    expect(text.trim().length).toBeGreaterThan(0)
  }, 300_000)
})
