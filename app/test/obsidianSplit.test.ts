import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
import { createAutoExporter, exportParts, idInFile, pickBase } from '../src/main/autoExport'
import { openStore, type Meeting, type Notes, type Segment, type Store } from '../src/main/store'

// specs/003-obsidian-export, OBS-11 to OBS-16: each meeting as a summary, my notes and a transcript file
const at = new Date(2026, 2, 7, 9, 5).getTime()
const meeting = (over: Partial<Meeting> = {}): Meeting => ({ id: 'm1', title: 'Roadmap', startedAt: at, endedAt: at + 45 * 60_000, eventId: null, app: 'Teams',
  attendees: [{ name: 'Ada Lovelace', email: null }], state: 'done', language: null, titleSource: 'manual', ...over } as Meeting)
const seg = (startMs: number, track: 'me' | 'them', text: string, speaker: string | null = null): Segment => ({ id: startMs, meetingId: 'm1', track, startMs, endMs: startMs + 1000, text, speaker })
const notes: Notes = { mine: 'call the bank', enhanced: '## Summary\n- ship it', edited: false }
const segments = [seg(0, 'me', 'Hello there.', 'me'), seg(65_000, 'them', 'Hi!', 'Ada Lovelace')]
const frontMatter = (md: string) => parse(/^---\n([\s\S]*?)\n---\n/.exec(md)![1])
const BASE = '2026-03-07 0905 Roadmap'

describe('the three parts', () => {
  it('OBS-11: a summary, my notes and the transcript, each on its own; my notes and the transcript only with something in them', () => {
    const parts = exportParts(meeting(), notes, segments, { base: BASE })
    expect(parts.map((p) => p.name)).toEqual([`${BASE}_summary.md`, `${BASE}_my_notes.md`, `${BASE}_transcript.md`])
    const [summary, mine, transcript] = parts.map((p) => p.text)
    expect(summary).toContain('- ship it')
    expect(summary).not.toContain('call the bank')
    expect(summary).not.toContain('Hello there.')
    expect(mine).toContain('call the bank')
    expect(mine).not.toContain('ship it')
    expect(transcript).toContain('**You** (0:00)')
    expect(transcript).toContain('**Ada Lovelace** (1:05)')
    expect(transcript).not.toContain('ship it')
    expect(exportParts(meeting(), { mine: '  ', enhanced: null, edited: false }, [], { base: BASE }).map((p) => p.name)).toEqual([`${BASE}_summary.md`])
  })
  it('OBS-12: each part has the whole front matter, yogurt-id first, and says which part it is', () => {
    for (const p of exportParts(meeting(), notes, segments, { base: BASE, folders: ['Clients'] })) {
      expect(idInFile(p.text)).toBe('m1')
      const fm = frontMatter(p.text)
      expect(fm).toMatchObject({ 'yogurt-id': 'm1', title: 'Roadmap', duration: 45, attendees: ['[[Ada Lovelace]]'], source: 'teams', folders: ['Clients'], tags: ['meeting'] })
      expect(fm.part).toBe(p.part)
    }
  })
  it('OBS-12: each part ends linking the other parts there are', () => {
    const [summary, mine, transcript] = exportParts(meeting(), notes, segments, { base: BASE }).map((p) => p.text)
    expect(summary.trimEnd().split('\n').at(-1)).toBe(`[[${BASE}_my_notes]] · [[${BASE}_transcript]]`)
    expect(mine.trimEnd().split('\n').at(-1)).toBe(`[[${BASE}_summary]] · [[${BASE}_transcript]]`)
    expect(transcript.trimEnd().split('\n').at(-1)).toBe(`[[${BASE}_summary]] · [[${BASE}_my_notes]]`)
    const alone = exportParts(meeting(), { mine: '', enhanced: 'x', edited: false }, [], { base: BASE })[0].text
    expect(alone).not.toContain('[[2026')
  })
  it('OBS-13: one name for all three, free for every part', () => {
    const none = () => undefined
    expect(pickBase('2026 A', 'm1', new Set(), none)).toBe('2026 A')
    expect(pickBase('2026 A', 'm1', new Set(['2026 a_transcript.md']), none)).toBe('2026 A (2)')
    expect(pickBase('2026 A', 'm1', new Set(), (n) => (n === '2026 A_my_notes.md' ? null : undefined))).toBe('2026 A (2)')
    expect(pickBase('2026 A', 'm1', new Set(), (n) => (n === '2026 A_summary.md' ? 'm1' : undefined))).toBe('2026 A')
  })
})

describe('the parts in the folder', () => {
  let store: Store, root: string, folder: string, now: number
  const make = () => createAutoExporter({ store, indexFile: join(root, 'auto-export.json'), folder: () => folder, busy: () => false, now: () => now, quietMs: 1000, maxWaitMs: 5000 })
  const files = () => readdirSync(folder).sort()
  const settle = async (x: ReturnType<typeof make>) => { await x.tick(); now += 2000; await x.tick() }
  const add = (title: string) => {
    const m = store.createMeeting({ title, startedAt: at, endedAt: at + 1000, eventId: null, app: null, attendees: [], state: 'done' })
    store.addSegments([{ meetingId: m.id, track: 'them', startMs: 0, endMs: 900, text: 'We ship Tuesday.', speaker: 'Bo' }])
    store.setNotes(m.id, { mine: 'my line', enhanced: '- Ship Tuesday' })
    return m
  }
  beforeEach(() => {
    store = openStore(':memory:')
    root = mkdtempSync(join(tmpdir(), 'yogurt-split-'))
    folder = join(root, 'Vault'); mkdirSync(folder)
    now = 0
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => { vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }) })

  it('OBS-11: writes the three files, and leaves them alone when nothing changed (OBS-07)', async () => {
    const x = make(); x.start()
    const m = add('Plan'); await settle(x)
    expect(files()).toEqual(['2026-03-07 0905 Plan_my_notes.md', '2026-03-07 0905 Plan_summary.md', '2026-03-07 0905 Plan_transcript.md'])
    const before = files().map((f) => statSync(join(folder, f)).mtimeMs)
    store.updateMeeting(m.id, { title: 'Plan' }); await settle(x)
    expect(files().map((f) => statSync(join(folder, f)).mtimeMs)).toEqual(before)
  })
  it('OBS-14: a new title moves all three files', async () => {
    const x = make(); x.start()
    const m = add('Plan'); await settle(x)
    store.updateMeeting(m.id, { title: 'Roadmap' }); await settle(x)
    expect(files()).toEqual(['2026-03-07 0905 Roadmap_my_notes.md', '2026-03-07 0905 Roadmap_summary.md', '2026-03-07 0905 Roadmap_transcript.md'])
    expect(readFileSync(join(folder, '2026-03-07 0905 Roadmap_summary.md'), 'utf8')).toContain('[[2026-03-07 0905 Roadmap_transcript]]')
  })
  it('OBS-15: a part that empties goes, unless it was changed by hand', async () => {
    const x = make(); x.start()
    const m = add('Plan'); await settle(x)
    store.setNotes(m.id, { mine: '' }); await settle(x)
    expect(files()).not.toContain('2026-03-07 0905 Plan_my_notes.md')
    store.setNotes(m.id, { mine: 'back again' }); await settle(x)
    writeFileSync(join(folder, '2026-03-07 0905 Plan_my_notes.md'), readFileSync(join(folder, '2026-03-07 0905 Plan_my_notes.md'), 'utf8') + '\nmy own addition\n')
    store.setNotes(m.id, { mine: '' }); await settle(x)
    expect(readFileSync(join(folder, '2026-03-07 0905 Plan_my_notes.md'), 'utf8')).toContain('my own addition')
  })
  it('OBS-16: the single file of before goes once the parts are there, unless it was changed by hand', async () => {
    // an index and files as the one-file exporter left them
    const x0 = make(); x0.start()
    const a = add('Alpha'), b = add('Beta')
    const old = (title: string) => `2026-03-07 0905 ${title}.md`
    const write = (id: string, title: string, extra = '') => {
      const text = `---\nyogurt-id: ${id}\ntitle: ${title}\n---\n\n# ${title}\n${extra}`
      writeFileSync(join(folder, old(title)), text)
      return { name: old(title), stem: `2026-03-07 0905 ${title}`, hash: createHash('sha256').update(`---\nyogurt-id: ${id}\ntitle: ${title}\n---\n\n# ${title}\n`).digest('hex') }
    }
    writeFileSync(join(root, 'auto-export.json'), JSON.stringify({ folder, cursor: 0, files: { [a.id]: write(a.id, 'Alpha'), [b.id]: write(b.id, 'Beta', 'changed by hand\n') } }))
    const x = make()
    await x.saveEarlier()
    expect(files()).not.toContain(old('Alpha'))
    expect(files()).toContain(old('Beta'))
    expect(files()).toEqual(expect.arrayContaining(['2026-03-07 0905 Alpha_summary.md', '2026-03-07 0905 Beta_summary.md']))
    // the old name is not taken by anyone any more
    expect(files().filter((f) => f.includes('(2)'))).toEqual([])
  })
  it('OBS-16: meetings still in a single file move to parts on the next tick, without waiting for a change', async () => {
    const x0 = make(); x0.start()
    const a = add('Alpha')
    const text = `---\nyogurt-id: ${a.id}\ntitle: Alpha\n---\n\n# Alpha\n`
    writeFileSync(join(folder, '2026-03-07 0905 Alpha.md'), text)
    writeFileSync(join(root, 'auto-export.json'), JSON.stringify({ folder, cursor: 1e9, files: { [a.id]: { name: '2026-03-07 0905 Alpha.md', stem: '2026-03-07 0905 Alpha', hash: createHash('sha256').update(text).digest('hex') } } }))
    const x = make()
    await x.tick()
    expect(files()).toEqual(['2026-03-07 0905 Alpha_my_notes.md', '2026-03-07 0905 Alpha_summary.md', '2026-03-07 0905 Alpha_transcript.md'])
  })
})
