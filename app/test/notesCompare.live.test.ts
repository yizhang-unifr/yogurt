import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Engine } from '../src/main/engine'
import { enhancePrompt, NOTES_TOKENS, tidyNotes } from '../src/main/notes/enhance'
import { RemoteEngine } from '../src/main/remoteEngine'
import type { Person } from '../src/main/store'
import { scoreNotes, type Expectations, type NotesScore } from '../eval/notes/score'

/**
 * specs/001-local-llm, LLM-23: the same meetings summarised by each model, with the app's own prompt. Run by hand:
 *   YOGURT_LIVE_LLM_URL=http://127.0.0.1:<port>/v1 YOGURT_LLM_API_KEY=<key> YOGURT_COMPARE_MODELS=<a>,<b> \
 *   YOGURT_COMPARE_OUT=<folder> corepack pnpm exec vitest run test/notesCompare.live.test.ts
 * Samples: eval/notes/samples/*.json, or YOGURT_COMPARE_SAMPLES=<folder> for real meetings kept out of git.
 */
const url = process.env.YOGURT_LIVE_LLM_URL
const models = (process.env.YOGURT_COMPARE_MODELS ?? '').split(',').map((m) => m.trim()).filter(Boolean)
const out = process.env.YOGURT_COMPARE_OUT
const samplesDir = process.env.YOGURT_COMPARE_SAMPLES ?? join(__dirname, '../eval/notes/samples')

type Sample = { title: string; attendees: Person[]; minutes?: number; mine?: string; transcript: string[]; expect: Expectations }
type Run = { model: string; sample: string; loadSec: number; firstSec: number; totalSec: number; chars: number; notes: string; score: NotesScore }

const sec = (ms: number) => Math.round(ms / 100) / 10
const pct = (t: { found: number; total: number }) => `${t.found}/${t.total}`

describe.skipIf(!url || !models.length || !out)('notes from each model (live)', () => {
  it('LLM-23: summarises every sample with every model and writes the report', async () => {
    const local = { onExit: () => {}, dispose: () => {} } as unknown as Engine
    const samples = readdirSync(samplesDir).filter((f) => f.endsWith('.json')).sort().map((f) => ({ id: f.replace(/\.json$/, ''), s: JSON.parse(readFileSync(join(samplesDir, f), 'utf8')) as Sample }))
    const runs: Run[] = []
    // one model at a time: the server switches models on demand, and switching is the slow part
    for (const model of models) {
      const e = new RemoteEngine({ baseUrl: url!, apiKey: process.env.YOGURT_LLM_API_KEY ?? '', local, firstTokenMs: 900_000 })
      await e.load(model)
      const t0 = performance.now()
      await e.chat({ messages: [{ role: 'user', content: 'Reply with: ok' }], maxTokens: 5 }, () => {})
      const loadSec = sec(performance.now() - t0)
      for (const { id, s } of samples) {
        const prompt = enhancePrompt({ title: s.title, attendees: s.attendees, mine: s.mine ?? '', transcript: s.transcript.join('\n'), language: 'English', minutes: s.minutes })
        const start = performance.now()
        let first = 0
        const raw = await e.chat({ messages: [{ role: 'user', content: prompt }], maxTokens: NOTES_TOKENS }, () => { first ||= performance.now() - start })
        const notes = tidyNotes(raw)
        runs.push({ model, sample: id, loadSec, firstSec: sec(first), totalSec: sec(performance.now() - start), chars: notes.length, notes, score: scoreNotes(notes, s.expect) })
      }
    }
    mkdirSync(out!, { recursive: true })
    const table = ['| Sample | Model | Switch in (s) | First word (s) | Total (s) | Facts | Next steps | Should not be there |', '|---|---|---|---|---|---|---|---|',
      ...runs.map((r) => `| ${r.sample} | ${r.model} | ${r.loadSec} | ${r.firstSec} | ${r.totalSec} | ${pct(r.score.facts)} | ${pct(r.score.actions)} | ${r.score.forbidden.join(', ') || '–'} |`)]
    const details = runs.map((r) => [`## ${r.sample} · ${r.model}`, '',
      `Missing facts: ${r.score.facts.missing.join(', ') || 'none'} · Missing next steps: ${r.score.actions.missing.join(', ') || 'none'}`, '', r.notes].join('\n'))
    writeFileSync(join(out!, 'report.md'), [`# Notes by model`, '', `Run ${new Date().toISOString()}`, '', ...table, '', ...details].join('\n'))
    writeFileSync(join(out!, 'runs.json'), JSON.stringify(runs, null, 2))
    console.info(table.join('\n'))
    expect(runs).toHaveLength(models.length * samples.length)
  }, 3_600_000)
})
