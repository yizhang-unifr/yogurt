import { describe, expect, it } from 'vitest'
import { askToolbox, askToolSettings, whoYouAre, TOOLBOX_TOKENS } from '../src/main/ask/toolbox'
import type { Tool } from '../src/main/ask/harness'

// specs/004-ask-tools: which tools Ask gets, and what it is told about itself
const fake = (name: string): Tool => ({ name, description: `${name} does one thing.`, parameters: { type: 'object', properties: {} }, step: () => name, run: async () => '' })
const parts = { meetings: () => [fake('search_meetings'), fake('list_meetings'), fake('read_meeting')], clock: () => [fake('now'), fake('location')] }
const now = Date.UTC(2026, 11, 2, 13, 5)

describe('the toolbox', () => {
  it('HAR-40: reading meetings is on unless turned off; with every tool off there is no toolbox', () => {
    expect(askToolSettings({})).toEqual({ meetings: true })
    expect(askToolSettings({ askTools: { meetings: false } })).toEqual({ meetings: false })
    expect(askToolSettings({ askTools: { meetings: 'yes' as unknown as boolean } })).toEqual({ meetings: true })
    const on = askToolbox({ settings: { meetings: true }, parts, model: 'Qwen3.8-27B', now, timeZone: 'Europe/Zurich' })!
    expect(on.tools.map((t) => t.name)).toEqual(['search_meetings', 'list_meetings', 'read_meeting', 'now', 'location'])
    expect(askToolbox({ settings: { meetings: false }, parts, model: 'Qwen3.8-27B', now, timeZone: 'Europe/Zurich' })).toBeUndefined()
  })
  it('HAR-41: Ask is told its model, today, its tools exactly, and what it cannot do', () => {
    const box = askToolbox({ settings: { meetings: true }, parts, model: 'Qwen3.8-27B', now, timeZone: 'Europe/Zurich' })!
    expect(box.system).toContain('Qwen3.8-27B')
    expect(box.system).toContain('Wednesday, December 2, 2026')
    expect(box.system).toContain('Europe/Zurich')
    expect(box.system).toContain('search_meetings, list_meetings, read_meeting, now, location')
    expect(box.system).toMatch(/can't search the web/)
    expect(box.system).toMatch(/can't run commands/)
    expect(box.system).toMatch(/files outside Yogurt/)
  })
  it('HAR-41: with the tools off, Ask still knows its model and the day, and that it has no tools', () => {
    const line = whoYouAre({ model: 'Qwen3.8-Flash-Next', now, timeZone: 'Europe/Zurich', tools: [] })
    expect(line).toContain('Qwen3.8-Flash-Next')
    expect(line).toContain('December 2, 2026')
    expect(line).toMatch(/no tools/)
    expect(line).toMatch(/can't search the web/)
  })
  it('HAR-10: the instructions and every tool\'s definition stay under the token budget', async () => {
    const { meetingTools, clockTools } = await import('../src/main/ask/tools')
    const real = { meetings: () => meetingTools({ store: {} as never, library: {} as never, indexer: {} as never, embedder: {} as never, now: () => now, timeZone: 'Europe/Zurich' }), clock: () => clockTools({ now: () => now, timeZone: 'Europe/Zurich', region: 'CH' }) }
    const box = askToolbox({ settings: { meetings: true }, parts: real, model: 'Qwen3.8-27B', now, timeZone: 'Europe/Zurich' })!
    const chars = box.system.length + JSON.stringify(box.tools.map(({ name, description, parameters }) => ({ type: 'function', function: { name, description, parameters } }))).length
    // the same estimate the external engine uses: about 3.5 characters a token
    expect(Math.ceil(chars / 3.5)).toBeLessThanOrEqual(TOOLBOX_TOKENS)
    expect(TOOLBOX_TOKENS).toBe(1500)
  })
})
