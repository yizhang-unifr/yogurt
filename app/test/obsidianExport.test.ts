import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { createAutoExporter, exportParts, exportStem, idInFile } from '../src/main/autoExport'
import { linkSafe, meetingPeople, sourceOf } from '../src/main/obsidian'
import { openStore, type Meeting, type Notes, type Segment, type Store } from '../src/main/store'

// specs/003-obsidian-export: what the auto-exported files look like for an Obsidian vault

const at = new Date(2026, 2, 7, 9, 5).getTime()
const meeting = (over: Partial<Meeting> = {}): Meeting => ({ id: 'm1', title: 'Roadmap', startedAt: at, endedAt: at + 45 * 60_000, eventId: null, app: 'Teams',
  attendees: [{ name: 'Ada Lovelace', email: 'ada@example.com' }, { name: 'Lin', email: null }], state: 'done', language: null, titleSource: 'manual', ...over } as Meeting)
const seg = (startMs: number, track: 'me' | 'them', text: string, speaker: string | null = null): Segment => ({ id: startMs, meetingId: 'm1', track, startMs, endMs: startMs + 1000, text, speaker })
const notes: Notes = { mine: 'call the bank', enhanced: '## Summary\n- ship it', edited: false }
const segments = [seg(0, 'me', 'Hello there.', 'me'), seg(65_000, 'them', 'Hi!', 'Ada Lovelace')]

/** the YAML between the first two --- lines */
const frontMatter = (md: string) => parse(/^---\n([\s\S]*?)\n---\n/.exec(md)![1])
/** a meeting's files (OBS-11), the summary first: every part carries the same front matter */
const parts = (m = meeting(), n = notes, s = segments, o: { folders?: string[] } = {}) => exportParts(m, n, s, { base: 'B', ...o })
const file = (m = meeting(), n = notes, s = segments, o: { folders?: string[] } = {}) => parts(m, n, s, o)[0].text

describe('Obsidian file names', () => {
  it('OBS-02: takes out the characters that break an Obsidian link', () => {
    expect(exportStem('Q3 #plan [draft] ^v2 | final', at)).toBe('2026-03-07 0905 Q3 plan draft v2 final')
  })
  it('OBS-02: a title of only link characters is called Meeting', () => {
    expect(exportStem('#[]^|', at)).toBe('2026-03-07 0905 Meeting')
  })
})

describe('Obsidian front matter', () => {
  it('OBS-01: is YAML a standard parser reads, with yogurt-id on its first line', () => {
    const md = file()
    expect(md.startsWith('---\nyogurt-id: m1\n')).toBe(true)
    expect(idInFile(md)).toBe('m1')
    expect(frontMatter(md)['yogurt-id']).toBe('m1')
  })
  it('OBS-03: has the date, the length in minutes, the people and the tags', () => {
    const fm = frontMatter(file())
    expect(fm.date).toBe('2026-03-07T09:05:00')
    expect(fm.duration).toBe(45)
    expect(fm.attendees).toEqual(['[[Ada Lovelace]]', '[[Lin]]'])
    expect(fm.tags).toEqual(['meeting'])
  })
  it('OBS-03: takes the recorded length over the wall-clock one, and leaves it out while unknown', () => {
    expect(frontMatter(file(meeting({ durationMs: 30 * 60_000 }))).duration).toBe(30)
    expect(frontMatter(file(meeting({ endedAt: null }))).duration).toBeUndefined()
  })
  it('OBS-04: keeps titles and names with YAML characters exactly as they were', () => {
    const tricky = 'Q3: "go/no-go" # plan\nnext - ok'
    const md = file(meeting({ title: tricky, attendees: [{ name: '- Dana: "D" O\'Neil', email: null }] }), notes, [])
    const fm = frontMatter(md)
    expect(fm.title).toBe(tricky)
    expect(fm.attendees).toEqual(['[[- Dana D O\'Neil]]'])
  })
  it('OBS-09: writes each person as a link Obsidian reads inside a property, without link-breaking characters', () => {
    const md = file(meeting({ attendees: [{ name: 'Ana [ext] #1', email: null }] }))
    expect(md).toContain('  - "[[Ana ext 1]]"')
  })
  it('OBS-10: names the call app as the source, manual without one, and an uploaded file as audio-file', () => {
    expect(frontMatter(file()).source).toBe('teams')
    expect(frontMatter(file(meeting({ app: 'Chrome' }))).source).toBe('chrome')
    expect(frontMatter(file(meeting({ app: null }))).source).toBe('manual')
    expect(frontMatter(file(meeting({ app: null, source: 'audio-file' }))).source).toBe('audio-file')
  })
  it('OBS-10: lists the Yogurt folders the meeting is in, and leaves the field out when there are none', () => {
    expect(frontMatter(file(meeting(), notes, segments, { folders: ['Clients', 'Q3: launch'] })).folders).toEqual(['Clients', 'Q3: launch'])
    expect(frontMatter(file()).folders).toBeUndefined()
  })
})

describe('Obsidian body', () => {
  it('OBS-05: never carries the Recorded with Yogurt credit (the exporter has no setting for it)', () => {
    expect(file()).not.toContain('Recorded with')
    expect(file()).not.toContain('yogurt.so')
  })
  it('OBS-06: the summary, the person’s notes and the whole transcript (names and times) are each in their own file', () => {
    const [summary, mine, transcript] = parts().map((p) => p.text)
    expect(summary).toContain('## Summary')
    expect(mine).toContain('call the bank')
    expect(transcript).toContain('**You** (0:00)')
    expect(transcript).toContain('**Ada Lovelace** (1:05)')
    // names in the transcript stay plain text: the only links are to the other parts
    expect(transcript.replace(/^---\n[\s\S]*?\n---\n/, '').replace(/\[\[B_\w+\]\]/g, '')).not.toContain('[[')
  })
  it('OBS-06: without a summary the summary file has the meeting’s details only, and no empty parts', () => {
    const p = parts(meeting(), { mine: 'just mine', enhanced: null, edited: false }, [])
    expect(p.map((x) => x.part)).toEqual(['summary', 'my_notes'])
    expect(p[0].text).not.toContain('just mine')
    expect(p[1].text).toContain('just mine')
  })
})

describe('meetingPeople', () => {
  it('OBS-08: joins the calendar, the call and the person’s own list, once each whatever the case', () => {
    const m = meeting({ attendees: [{ name: 'Ada Lovelace', email: 'ada@example.com' }, { name: 'lin', email: null }] })
    const s = [seg(0, 'them', 'a', 'Lin'), seg(1, 'them', 'b', 'Giorgos'), seg(2, 'me', 'c', 'me'), seg(3, 'them', 'd', null)]
    expect(meetingPeople(m, s)).toEqual(['Ada Lovelace', 'lin', 'Giorgos'])
  })
  it('OBS-08: is empty when nobody is known, and the front matter says so', () => {
    expect(meetingPeople(meeting({ attendees: [] }), [])).toEqual([])
    expect(frontMatter(file(meeting({ attendees: [] }), notes, [])).attendees).toEqual([])
  })
})

describe('helpers', () => {
  it('OBS-09: linkSafe drops what a link or a file name cannot hold', () => {
    expect(linkSafe('a/b\\c:d*e?f"g<h>i|j#k^l[m]n')).toBe('a b c d e f g h i j k l m n')
  })
  it('OBS-10: sourceOf lowercases the app and joins words', () => {
    expect(sourceOf(meeting({ app: 'Google Meet' }))).toBe('google-meet')
  })
})

describe('exporting into a vault', () => {
  let store: Store, root: string, vault: string, now: number
  beforeEach(() => {
    store = openStore(':memory:')
    root = mkdtempSync(join(tmpdir(), 'yogurt-obsidian-'))
    vault = join(root, 'Vault', 'Yogurt'); mkdirSync(vault, { recursive: true })
    now = 0
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('OBS-07: writes a file Obsidian can read, and leaves it untouched when nothing changed', async () => {
    const x = createAutoExporter({ store, indexFile: join(root, 'auto-export.json'), folder: () => vault, busy: () => false, now: () => now, quietMs: 1000, maxWaitMs: 5000 })
    x.start()
    const f = store.createFolder('Clients')
    const m = store.createMeeting({ title: 'Kickoff #1 [Acme]', startedAt: at, endedAt: at + 30 * 60_000, eventId: null, app: 'Teams', attendees: [{ name: 'Giorgos', email: null }], state: 'done' })
    store.addToFolder(f.id, m.id)
    store.setNotes(m.id, { mine: 'agenda' })
    await x.tick(); now += 2000; await x.tick()

    const names = readdirSync(vault)
    expect(names.sort()).toEqual(['2026-03-07 0905 Kickoff 1 Acme_my_notes.md', '2026-03-07 0905 Kickoff 1 Acme_summary.md'])
    const path = join(vault, '2026-03-07 0905 Kickoff 1 Acme_summary.md')
    const fm = frontMatter(readFileSync(path, 'utf8'))
    expect(fm).toMatchObject({ 'yogurt-id': m.id, title: 'Kickoff #1 [Acme]', duration: 30, attendees: ['[[Giorgos]]'], source: 'teams', folders: ['Clients'], tags: ['meeting'] })

    const before = statSync(path).mtimeMs
    await new Promise((r) => setTimeout(r, 20))
    // a change that leaves the file the same, then everything saved again
    store.setNotes(m.id, { mine: 'agenda' })
    now += 2000; await x.tick(); now += 2000; await x.tick()
    await x.saveEarlier()
    expect(statSync(path).mtimeMs).toBe(before)
  })
})
