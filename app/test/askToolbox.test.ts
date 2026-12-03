import { describe, expect, it } from 'vitest'
import { askToolbox, askToolSettings, whoYouAre, TOOLBOX_TOKENS } from '../src/main/ask/toolbox'
import type { Tool } from '../src/main/ask/harness'

// specs/004-ask-tools: which tools Ask gets, and what it is told about itself
const fake = (name: string): Tool => ({ name, description: `${name} does one thing.`, parameters: { type: 'object', properties: {} }, step: () => name, run: async () => '' })
const parts = { meetings: () => [fake('search_meetings'), fake('list_meetings'), fake('read_meeting')], clock: () => [fake('now'), fake('location')] }
const now = Date.UTC(2026, 11, 2, 13, 5)

describe('the toolbox', () => {
  it('HAR-40: reading meetings is on unless turned off; with every tool off there is no toolbox', () => {
    expect(askToolSettings({})).toEqual({ meetings: true, memory: true, web: false, ipLocation: false, shell: true, shellAllow: ['date', 'cal', 'bc', 'expr', 'uptime', 'uname', 'echo'] })
    expect(askToolSettings({ askTools: { meetings: false } })).toEqual({ meetings: false, memory: true, web: false, ipLocation: false, shell: true, shellAllow: ['date', 'cal', 'bc', 'expr', 'uptime', 'uname', 'echo'] })
    expect(askToolSettings({ askTools: { meetings: 'yes' as unknown as boolean, memory: false } })).toEqual({ meetings: true, memory: false, web: false, ipLocation: false, shell: true, shellAllow: ['date', 'cal', 'bc', 'expr', 'uptime', 'uname', 'echo'] })
    const on = askToolbox({ settings: { meetings: true, memory: false, web: false, ipLocation: false, shell: false, shellAllow: [] }, parts, model: 'Qwen3.8-27B', now, timeZone: 'Europe/Zurich' })!
    expect(on.tools.map((t) => t.name)).toEqual(['search_meetings', 'list_meetings', 'read_meeting', 'now', 'location'])
    expect(askToolbox({ settings: { meetings: false, memory: false, web: false, ipLocation: false, shell: false, shellAllow: [] }, parts, model: 'Qwen3.8-27B', now, timeZone: 'Europe/Zurich' })).toBeUndefined()
  })
  it('HAR-40: memory has its own switch; with it on, its tools come after the meetings\'', () => {
    const withMemory = { ...parts, memory: () => [fake('memory_search'), fake('memory_save'), fake('memory_forget')] }
    const both = askToolbox({ settings: { meetings: true, memory: true, web: false, ipLocation: false, shell: false, shellAllow: [] }, parts: withMemory, model: 'm', now, timeZone: 'Europe/Zurich' })!
    expect(both.tools.map((t) => t.name)).toEqual(['search_meetings', 'list_meetings', 'read_meeting', 'memory_search', 'memory_save', 'memory_forget', 'now', 'location'])
    expect(both.system).toMatch(/Never save passwords/)
    const only = askToolbox({ settings: { meetings: false, memory: true, web: false, ipLocation: false, shell: false, shellAllow: [] }, parts: withMemory, model: 'm', now, timeZone: 'Europe/Zurich' })!
    expect(only.tools.map((t) => t.name)).toEqual(['memory_search', 'memory_save', 'memory_forget', 'now', 'location'])
  })
  it('HAR-41: Ask is told its model, today, its tools exactly, and what it cannot do', () => {
    const box = askToolbox({ settings: { meetings: true, memory: true, web: false, ipLocation: false, shell: false, shellAllow: [] }, parts, model: 'Qwen3.8-27B', now, timeZone: 'Europe/Zurich' })!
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
    const { memoryTools } = await import('../src/main/ask/memory')
    const { writeTools } = await import('../src/main/ask/writes')
    const { webTools } = await import('../src/main/ask/web')
    const { shellTools, SHELL_ALLOW } = await import('../src/main/ask/shell')
    const real = { meetings: () => meetingTools({ store: {} as never, library: {} as never, indexer: {} as never, embedder: {} as never, now: () => now, timeZone: 'Europe/Zurich' }), clock: () => clockTools({ now: () => now, timeZone: 'Europe/Zurich', region: 'CH' }), memory: () => memoryTools({} as never, () => {}, 'x'), writes: () => writeTools({ notes: {} as never, folder: () => '/vault', propose: () => ({}) as never }), web: () => webTools({ search: {} as never, guard: {} as never }), shell: () => shellTools({ run: {} as never, guard: {} as never, allow: SHELL_ALLOW, timeZone: 'UTC' }) }
    const box = askToolbox({ settings: { meetings: true, memory: true, web: true, ipLocation: false, shell: true, shellAllow: SHELL_ALLOW }, parts: real, model: 'Qwen3.8-27B', now, timeZone: 'Europe/Zurich' })!
    expect(box.tools).toHaveLength(12)
    const chars = box.system.length + JSON.stringify(box.tools.map(({ name, description, parameters }) => ({ type: 'function', function: { name, description, parameters } }))).length
    // the same estimate the external engine uses: about 3.5 characters a token
    console.info(`toolbox: ${Math.ceil(chars / 3.5)} tokens`)
    expect(Math.ceil(chars / 3.5)).toBeLessThanOrEqual(TOOLBOX_TOKENS)
    expect(TOOLBOX_TOKENS).toBe(1500)
    // HAR-51: the answer says where a proposed change would go
    expect(box.system).toMatch(/propose.*say where/)
  })
})
