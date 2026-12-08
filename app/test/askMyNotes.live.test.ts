import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Engine } from '../src/main/engine'
import { runWithTools } from '../src/main/ask/harness'
import { askToolbox } from '../src/main/ask/toolbox'
import { meetingTools } from '../src/main/ask/tools'
import { hookAskWrites, writeTools, type ProposalView } from '../src/main/ask/writes'
import { RemoteEngine } from '../src/main/remoteEngine'
import { chatPrompt, contextTail } from '../src/main/chat'
import { openStore } from '../src/main/store'

/**
 * specs/004-ask-tools, HAR-49 to HAR-52 against a real server, run by hand:
 *   YOGURT_LIVE_LLM_URL=http://127.0.0.1:<port>/v1 YOGURT_LIVE_LLM_MODEL=<model> YOGURT_LLM_API_KEY=<key> \
 *     corepack pnpm exec vitest run test/askMyNotes.live.test.ts
 * One made-up meeting; asked in a single meeting's Ask to put a Chinese translation of the summary into My notes.
 */
const url = process.env.YOGURT_LIVE_LLM_URL, model = process.env.YOGURT_LIVE_LLM_MODEL
const SUMMARY = '## Decisions\n- The pilot starts on 17 March with Helix.\n## Next steps\n- Giulia updates the onboarding deck by Wednesday.'

describe.skipIf(!url || !model)('Ask writes My notes (live)', () => {
  for (const mine of ['', '- call the bank']) {
    it(`HAR-49, HAR-50, HAR-52: the translation is proposed for My notes${mine ? ', after what is there' : ', empty until now'}`, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'yogurt-live-notes-'))
      const store = openStore(join(dir, 'yogurt.db'))
      try {
        const m = store.createMeeting({ title: 'Q1 logistics pilot', startedAt: Date.now() - 3_600_000, endedAt: Date.now() - 1_800_000, eventId: null, app: null, attendees: [{ name: 'Giulia Conti', email: null }], state: 'done' })
        store.addSegments([{ meetingId: m.id, track: 'them', startMs: 0, endMs: 4000, text: 'We start the pilot with Helix on 17 March, and I will update the deck by Wednesday.', speaker: 'Giulia Conti' }])
        store.setNotes(m.id, { enhanced: SUMMARY, mine })
        const notes = { read: (id: string) => store.notes(id), title: (id: string) => store.meeting(id)?.title, replace: () => 'saved' as const }
        const hook = hookAskWrites({ notes, ipc: { handle: () => {} } })
        const proposals: ProposalView[] = []
        const local = { onExit: () => {}, dispose: () => {} } as unknown as Engine
        const e = new RemoteEngine({ baseUrl: url!, apiKey: process.env.YOGURT_LLM_API_KEY ?? '', local, firstTokenMs: 900_000 })
        await e.load(model!)
        const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
        const box = askToolbox({ settings: { meetings: true, memory: false, web: false, ipLocation: false, shell: false, shellAllow: [] }, model: model!, now: Date.now(), timeZone,
          parts: {
            meetings: () => meetingTools({ store, library: {} as never, indexer: {} as never, embedder: {} as never, now: () => Date.now(), timeZone }),
            clock: () => [],
            writes: () => writeTools({ notes, folder: () => undefined, propose: (p) => { const v = hook.propose(p); proposals.push(v); return v } }),
          } })!
        const context = `<transcript>\nGiulia Conti: We start the pilot with Helix on 17 March, and I will update the deck by Wednesday.\n${contextTail(m, store.notes(m.id))}`
        const prompt = chatPrompt({ context, question: '把summary翻译成中文存进my notes', history: [], recording: false, meetingId: m.id })
        const steps: string[] = []
        const answer = await runWithTools({
          turn: (req, onToken) => e.turn(req, onToken), tools: box.tools, signal: new AbortController().signal,
          messages: [{ role: 'system', content: box.system }, { role: 'user', content: prompt }],
          onToken: () => {}, onDiscard: () => {}, onStep: (s) => steps.push(s), count: (x) => e.count(x), contextSize: 65536, maxTokens: 1500,
        })
        console.info(`steps: ${JSON.stringify(steps)}\nproposals: ${JSON.stringify(proposals, null, 1)}\n${answer}`)
        expect(proposals).toHaveLength(1)
        expect(proposals[0]).toMatchObject({ kind: 'notes', side: 'mine' })
        expect(proposals[0].after).toMatch(/[一-鿿]/)
        expect(proposals[0].after).toMatch(/17|Helix/)
        if (mine) expect(proposals[0].after.startsWith(`${mine}\n\n`)).toBe(true)
        expect(answer).toMatch(/My notes|我的笔记|my notes/i)
      } finally { store.close(); rmSync(dir, { recursive: true, force: true }) }
    }, 1_200_000)
  }
})
