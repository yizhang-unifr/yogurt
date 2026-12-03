import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { clockTools, meetingTools, parseDay } from '../src/main/ask/tools'
import type { Tool } from '../src/main/ask/harness'
import { createEmbedder } from '../src/main/library/embedder'
import { createIndexer } from '../src/main/library/indexer'
import type { Item } from '../src/main/library/retrieve'
import { Library } from '../src/main/library/store'
import { createQueue } from '../src/main/notes/queue'
import { openStore, type Store } from '../src/main/store'

// specs/004-ask-tools: the tools that read meetings, the clock and where this computer is. Everything here is made up.
const dirs: string[] = []
const stores: Store[] = []
afterEach(() => {
  stores.splice(0).forEach((s) => s.close())
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }))
})

// Wednesday 4 November 2026, 15:30 local time
const now = new Date(2026, 10, 4, 15, 30).getTime()
const daysAgo = (n: number) => now - n * 86_400_000
const signal = new AbortController().signal
const meaning = (t: string) => /pric|cost|dollar/i.test(t) ? [1, 0, 0] : /launch|live|ship/i.test(t) ? [0, 1, 0] : [0, 0, 1]

async function rig() {
  const d = mkdtempSync(join(tmpdir(), 'yogurt-asktools-')); dirs.push(d)
  const store = openStore(join(d, 'yogurt.db')); stores.push(store)
  const library = new Library(store.db)
  const embedder = createEmbedder({ engine: { embed: async (_p, texts) => texts.map(meaning), unloadEmbed: async () => {} }, modelPath: () => '/m/e.gguf', id: 'test', dims: 3 })
  const indexer = createIndexer({ store, library, embedder, queue: createQueue({ recording: () => false, smallMac: false }) })
  const add = (title: string, startedAt: number, people: string[], lines: Array<[string | null, string]>, notes?: string) => {
    const m = store.createMeeting({ title, startedAt, endedAt: startedAt + 45 * 60_000, eventId: null, app: null, attendees: people.map((name) => ({ name, email: null })), state: 'done' })
    store.addSegments(lines.map(([who, text], i) => ({ meetingId: m.id, track: who ? 'them' as const : 'me' as const, startMs: i * 60_000, endMs: i * 60_000 + 50_000, text, speaker: who })))
    if (notes) store.setNotes(m.id, { enhanced: notes })
    return m
  }
  const pricing = add('Pricing call', daysAgo(1), ['Tarun Shah'], [[null, 'Thanks for joining.'], ['Tarun Shah', 'Twenty dollars a seat is what we can do.']], '## Pricing\n- Twenty dollars a seat.')
  const launch = add('Weekly sync', daysAgo(9), ['Bo Park'], [[null, 'Where are we?'], ['Bo Park', 'The site goes live on Tuesday.']], '## Launch\n- Live on Tuesday.')
  const long = add('Design review', daysAgo(3), ['Ann Lee'], Array.from({ length: 450 }, (_, i) => ['Ann Lee', `Point number ${i + 1}.`] as [string, string]))
  const folder = store.createFolder('Clients')
  store.addMeetingsToFolder(folder.id, [pricing.id])
  await indexer.schedule()
  const cited: Item[] = []
  const tools = meetingTools({ store, library, indexer, embedder, now: () => now, timeZone: 'Europe/Zurich', cite: (i) => { cited.push(i); return cited.length } })
  const byName = (n: string) => tools.find((t) => t.name === n)!
  const use = (n: string, args: Record<string, unknown>) => byName(n).run(args, signal)
  return { store, tools, byName, use, cited, pricing, launch, long }
}

describe('reading meetings', () => {
  it('HAR-11: search finds what was said, with the meeting, its date, and a number to cite', async () => {
    const t = await rig()
    const r = await t.use('search_meetings', { query: 'how much per seat' })
    expect(r).toContain('Pricing call')
    expect(r).toContain('2026-11-03')
    expect(r).toMatch(/Twenty dollars a seat/)
    expect(r).toContain(`id: ${t.pricing.id}`)
    expect(r).toMatch(/\[1\]/)
    expect(t.cited[0].meetingId).toBe(t.pricing.id)
  })
  it('HAR-11: search keeps to the dates and the person asked for, and to the limit (at most 20)', async () => {
    const t = await rig()
    expect(await t.use('search_meetings', { query: 'live on Tuesday', from: '2026-11-01' })).not.toContain('Weekly sync')
    expect(await t.use('search_meetings', { query: 'what was said', person: 'Bo Park' })).not.toContain('Pricing call')
    expect(t.byName('search_meetings').parameters).toMatchObject({ properties: { limit: { maximum: 20 } } })
    await expect(t.use('search_meetings', { query: 'x', limit: 50 })).rejects.toThrow(/limit.*20/)
    await expect(t.use('search_meetings', {})).rejects.toThrow(/query/)
  })
  it('HAR-12: lists meetings newest first, with their date, length and people, filtered by date, person and folder', async () => {
    const t = await rig()
    const all = await t.use('list_meetings', {})
    expect(all.indexOf('Pricing call')).toBeLessThan(all.indexOf('Design review'))
    expect(all.indexOf('Design review')).toBeLessThan(all.indexOf('Weekly sync'))
    expect(all).toMatch(/Pricing call.*2026-11-03.*45 min.*Tarun Shah/)
    expect(await t.use('list_meetings', { from: '2026-10-30', to: '2026-11-02' })).toMatch(/^(?!.*Pricing call)(?!.*Weekly sync)[\s\S]*Design review/)
    expect(await t.use('list_meetings', { person: 'bo park' })).toMatch(/^(?![\s\S]*Pricing)[\s\S]*Weekly sync/)
    const clients = await t.use('list_meetings', { folder: 'clients' })
    expect(clients).toContain('Pricing call')
    expect(clients).not.toContain('Weekly sync')
    expect(await t.use('list_meetings', { limit: 1 })).not.toContain('Design review')
  })
  it('HAR-13: reads a meeting\'s notes, or its transcript 200 lines at a time, saying where to go on', async () => {
    const t = await rig()
    expect(await t.use('read_meeting', { id: t.pricing.id, part: 'notes' })).toContain('Twenty dollars a seat.')
    const first = await t.use('read_meeting', { id: t.long.id, part: 'transcript' })
    expect(first).toContain('1. [00:00] Ann Lee: Point number 1.')
    expect(first).toContain('200. [3:19:00] Ann Lee: Point number 200.')
    expect(first).not.toContain('Point number 201.')
    expect(first).toMatch(/1–200 of 450.*offset 201/)
    const last = await t.use('read_meeting', { id: t.long.id, part: 'transcript', offset: 401 })
    expect(last).toContain('450. [7:29:00] Ann Lee: Point number 450.')
    expect(last).not.toMatch(/offset \d+/)
    expect(await t.use('read_meeting', { id: t.pricing.id, part: 'transcript' })).toContain('1. [00:00] You: Thanks for joining.')
    await expect(t.use('read_meeting', { id: 'nope', part: 'notes' })).rejects.toThrow(/no meeting/i)
    // HAR-49: both parts of the notes, each under its name, the empty one said to be empty
    const both = await t.use('read_meeting', { id: t.pricing.id, part: 'notes' })
    expect(both).toMatch(/## Summary\n## Pricing\n- Twenty dollars a seat\.[\s\S]*## My notes\n\(empty\)/)
    await expect(t.use('read_meeting', { id: t.pricing.id, part: 'audio' })).rejects.toThrow(/notes.*transcript/)
  })
  it('HAR-14: dates are days in the local time zone; anything else is explained to the model', () => {
    expect(parseDay('2026-11-24', 'from')).toBe(new Date(2026, 10, 24).getTime())
    expect(parseDay('2026-11-24', 'to')).toBe(new Date(2026, 10, 25).getTime())
    expect(() => parseDay('last week', 'from')).toThrow('from must be a date like 2026-11-24')
    expect(() => parseDay('2026-02-30', 'to')).toThrow('to must be a date like 2026-11-24')
  })
  it('HAR-15: each meeting found gets one number to cite, the same each time it is found again', async () => {
    const t = await rig()
    await t.use('search_meetings', { query: 'how much per seat' })
    const again = await t.use('search_meetings', { query: 'twenty dollars' })
    expect(again).toMatch(/\[1\] Pricing call/)
    expect(t.cited.filter((i) => i.meetingId === t.pricing.id)).toHaveLength(1)
  })
  it('HAR-11: each step line says what is being looked for', async () => {
    const t = await rig()
    expect(t.byName('search_meetings').step({ query: 'logistics', from: '2026-11-24' })).toBe('Searching meetings: logistics, since 2026-11-24')
    expect(t.byName('read_meeting').step({ id: t.long.id, part: 'transcript', offset: 201 })).toBe('Reading Design review, transcript 201–400')
    expect(t.byName('list_meetings').step({})).toBe('Listing meetings')
  })
})

describe('this computer', () => {
  const tools = (o: Partial<Parameters<typeof clockTools>[0]> = {}) => clockTools({ now: () => Date.UTC(2026, 11, 2, 13, 5), timeZone: 'Europe/Zurich', region: 'CH', ...o })
  const use = (ts: Tool[], n: string) => ts.find((t) => t.name === n)!.run({}, signal)
  it('HAR-16: now gives the date, time, weekday and time zone, from the clock', async () => {
    const r = await use(tools(), 'now')
    expect(r).toContain('Wednesday')
    expect(r).toContain('2026-12-02')
    expect(r).toContain('14:05')
    expect(r).toContain('Europe/Zurich')
    expect(r).toContain('UTC+01:00')
  })
  it('HAR-17: location says the time zone and region from the system settings, without the network', async () => {
    const r = await use(tools(), 'location')
    expect(r).toContain('Europe/Zurich')
    expect(r).toContain('Switzerland')
    expect(r).toMatch(/system settings/i)
  })
})

describe('what the tools can reach', () => {
  it('HAR-06: the tools and their loop read Yogurt\'s data only: no files, network or other programs', async () => {
    const { readFileSync } = await import('node:fs')
    for (const f of ['tools.ts', 'harness.ts', 'types.ts']) {
      const src = readFileSync(join(__dirname, '../src/main/ask', f), 'utf8')
      expect(src, f).not.toMatch(/from ['"](node:)?(fs|fs\/promises|net|http|https|child_process|dgram|tls)['"]/)
      expect(src, f).not.toMatch(/\bfetch\(|\bXMLHttpRequest\b|\brequire\(/)
    }
  })
})
