import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hookAskWrites, writeTools, type ProposalView } from '../src/main/ask/writes'
import { createAutoExporter, exportStem } from '../src/main/autoExport'
import { openStore, type Store } from '../src/main/store'

// specs/004-ask-tools, HAR-31 to HAR-35: Ask writes only notes and the Obsidian folder, and only once the person applies it
let root: string, vault: string, store: Store, handlers: Map<string, (e: unknown, ...a: unknown[]) => unknown>
const ipc = { handle: (ch: string, f: (e: unknown, ...a: unknown[]) => unknown) => { handlers.set(ch, f) } }
const call = (ch: string, ...a: unknown[]) => handlers.get(ch)!({}, ...a)
const signal = new AbortController().signal
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'yogurt-writes-'))
  vault = join(root, 'Obsidian', 'Yogurt'); mkdirSync(vault, { recursive: true })
  store = openStore(join(root, 'yogurt.db'))
  handlers = new Map()
})
afterEach(() => { store.close(); rmSync(root, { recursive: true, force: true }) })

function rig(o: { folder?: string | undefined; busy?: boolean } = {}) {
  const m = store.createMeeting({ title: 'Q1 logistics pilot', startedAt: 1, endedAt: 2, eventId: null, app: null, attendees: [], state: 'done' })
  store.setNotes(m.id, { enhanced: '## Decisions\n- Pilot starts 17 March\n- Helix for the pilot\n## Next steps\n- Giulia: update the deck' })
  const notes = {
    read: (id: string) => store.notes(id),
    title: (id: string) => store.meeting(id)?.title,
    replace: (id: string, side: 'mine' | 'enhanced', md: string) => { if (o.busy) return 'busy' as const; store.setNotes(id, side === 'mine' ? { mine: md } : { enhanced: md, edited: true }); return 'saved' as const },
  }
  const folder = 'folder' in o ? o.folder : vault
  const hook = hookAskWrites({ notes, ipc })
  const proposals: ProposalView[] = []
  const tools = writeTools({ notes, folder: () => folder, propose: (p) => { const v = hook.propose(p); proposals.push(v); return v } })
  const use = (n: string, a: Record<string, unknown>) => tools.find((t) => t.name === n)!.run(a, signal)
  return { m, tools, use, proposals, enhanced: () => store.notes(m.id).enhanced }
}

describe('editing notes', () => {
  it('HAR-32: the old text must be there exactly once; otherwise the model is told which it was', async () => {
    const t = rig()
    await expect(t.use('edit_notes', { id: t.m.id, notes: 'summary', old_text: 'Pilot starts 3 March', new_text: 'x' })).rejects.toThrow(/not found/)
    await expect(t.use('edit_notes', { id: t.m.id, notes: 'summary', old_text: '- ', new_text: 'x' })).rejects.toThrow(/found 3 times/)
    await expect(t.use('edit_notes', { id: 'nope', notes: 'summary', old_text: 'a', new_text: 'b' })).rejects.toThrow(/no meeting/)
  })
  it('HAR-34: nothing is written until Apply; Apply writes it, Undo puts it back, Discard drops it', async () => {
    const t = rig()
    const r = await t.use('edit_notes', { id: t.m.id, notes: 'summary', old_text: 'Pilot starts 17 March', new_text: 'Pilot starts 24 March' })
    expect(r).toMatch(/not written yet/i)
    expect(t.enhanced()).toContain('17 March')
    expect(t.proposals).toEqual([expect.objectContaining({ kind: 'notes', title: 'Q1 logistics pilot', before: expect.stringContaining('17 March'), after: expect.stringContaining('24 March') })])
    const key = t.proposals[0].key
    expect(await call('ask-writes:apply', key)).toEqual({ ok: true })
    expect(t.enhanced()).toContain('24 March')
    expect(await call('ask-writes:undo', key)).toBe(true)
    expect(t.enhanced()).toContain('17 March')
    await t.use('edit_notes', { id: t.m.id, notes: 'summary', old_text: 'Helix for the pilot', new_text: 'Northwind for the pilot' })
    expect(await call('ask-writes:discard', t.proposals[1].key)).toBe(true)
    expect(await call('ask-writes:apply', t.proposals[1].key)).toEqual({ ok: false, problem: 'gone' })
    expect(t.enhanced()).toContain('Helix for the pilot')
  })
  it('HAR-34: notes changed since the proposal, or being written, are not overwritten', async () => {
    const t = rig()
    await t.use('edit_notes', { id: t.m.id, notes: 'summary', old_text: 'Pilot starts 17 March', new_text: 'Pilot starts 24 March' })
    store.setNotes(t.m.id, { enhanced: '## Decisions\n- Changed by hand' })
    expect(await call('ask-writes:apply', t.proposals[0].key)).toEqual({ ok: false, problem: 'changed' })
    expect(t.enhanced()).toBe('## Decisions\n- Changed by hand')
    const busy = rig({ busy: true })
    await busy.use('edit_notes', { id: busy.m.id, notes: 'summary', old_text: 'Pilot starts 17 March', new_text: 'x' })
    expect(await call('ask-writes:apply', busy.proposals[0].key)).toEqual({ ok: false, problem: 'busy' })
  })
  it('HAR-35: an applied edit reaches the Obsidian copy when saving to a folder is on', async () => {
    const t = rig()
    let now = 0
    const exporter = createAutoExporter({ store, indexFile: join(root, 'auto-export.json'), folder: () => vault, busy: () => false, now: () => now, quietMs: 1000, maxWaitMs: 5000, status: () => {} })
    exporter.start()
    await t.use('edit_notes', { id: t.m.id, notes: 'summary', old_text: 'Pilot starts 17 March', new_text: 'Pilot starts 24 March' })
    await call('ask-writes:apply', t.proposals[0].key)
    await exporter.tick(); now += 2000; await exporter.tick()
    expect(readFileSync(join(vault, `${exportStem(t.m.title, t.m.startedAt)}_summary.md`), 'utf8')).toContain('Pilot starts 24 March')
  })
})

describe('which notes, and adding to them', () => {
  const mine = (t: ReturnType<typeof rig>) => store.notes(t.m.id).mine
  it('HAR-49: the model says which notes to change: my_notes changes the person\'s own, even when there is a summary', async () => {
    const t = rig()
    store.setNotes(t.m.id, { mine: 'call the bank' })
    await expect(t.use('edit_notes', { id: t.m.id, old_text: 'call the bank', new_text: 'x' })).rejects.toThrow(/notes must be "my_notes" or "summary"/)
    await t.use('edit_notes', { id: t.m.id, notes: 'my_notes', old_text: 'call the bank', new_text: 'call the bank on Monday' })
    expect(t.proposals[0]).toMatchObject({ kind: 'notes', side: 'mine', before: 'call the bank', after: 'call the bank on Monday' })
    await call('ask-writes:apply', t.proposals[0].key)
    expect(mine(t)).toBe('call the bank on Monday')
    expect(t.enhanced()).toContain('Pilot starts 17 March')
  })
  it('HAR-50: with no old_text the new text goes at the end, so empty notes can be written', async () => {
    const t = rig()
    await t.use('edit_notes', { id: t.m.id, notes: 'my_notes', old_text: '', new_text: '## 决定\n- 试点 3 月 17 日开始' })
    await call('ask-writes:apply', t.proposals[0].key)
    expect(mine(t)).toBe('## 决定\n- 试点 3 月 17 日开始')
    await t.use('edit_notes', { id: t.m.id, notes: 'my_notes', new_text: '- 下一步：更新幻灯片' })
    await call('ask-writes:apply', t.proposals[1].key)
    expect(mine(t)).toBe('## 决定\n- 试点 3 月 17 日开始\n\n- 下一步：更新幻灯片')
    expect(await call('ask-writes:undo', t.proposals[1].key)).toBe(true)
    expect(mine(t)).toBe('## 决定\n- 试点 3 月 17 日开始')
    await t.use('edit_notes', { id: t.m.id, notes: 'summary', new_text: '- Added' })
    expect(t.proposals[2].after).toBe('## Decisions\n- Pilot starts 17 March\n- Helix for the pilot\n## Next steps\n- Giulia: update the deck\n\n- Added')
  })
  it('HAR-51: the model is told where the change would go: which notes of which meeting, or a file that is not the meeting\'s notes', async () => {
    const t = rig()
    expect(await t.use('edit_notes', { id: t.m.id, notes: 'my_notes', new_text: 'x' })).toMatch(/My notes of Q1 logistics pilot/)
    expect(await t.use('edit_notes', { id: t.m.id, notes: 'summary', new_text: 'x' })).toMatch(/summary of Q1 logistics pilot/)
    expect(await t.use('write_obsidian', { name: 'Translation', content: 'x' })).toMatch(/Translation\.md in the Obsidian folder.*not .*meeting's notes/)
    expect(t.tools.find((x) => x.name === 'write_obsidian')!.description).toMatch(/not a meeting's notes/)
  })
})

describe('writing to Obsidian', () => {
  it('HAR-33: writes a new .md in the Yogurt folder once applied, and Undo removes it', async () => {
    const t = rig()
    expect(await t.use('write_obsidian', { name: 'Helix follow-up', content: '# Helix follow-up\n- Ask about the rate limit' })).toMatch(/not written yet/i)
    const file = join(vault, 'Helix follow-up.md')
    expect(existsSync(file)).toBe(false)
    expect(t.proposals[0]).toMatchObject({ kind: 'obsidian', title: 'Helix follow-up.md', before: null, after: expect.stringContaining('rate limit') })
    expect(await call('ask-writes:apply', t.proposals[0].key)).toEqual({ ok: true })
    expect(readFileSync(file, 'utf8')).toBe('# Helix follow-up\n- Ask about the rate limit')
    expect(await call('ask-writes:undo', t.proposals[0].key)).toBe(true)
    expect(existsSync(file)).toBe(false)
  })
  it('HAR-33: replaces a file of its own, keeping what was there for Undo', async () => {
    const t = rig()
    writeFileSync(join(vault, 'Plan.md'), 'old plan')
    await t.use('write_obsidian', { name: 'Plan.md', content: 'new plan' })
    expect(t.proposals[0].before).toBe('old plan')
    await call('ask-writes:apply', t.proposals[0].key)
    expect(readFileSync(join(vault, 'Plan.md'), 'utf8')).toBe('new plan')
    await call('ask-writes:undo', t.proposals[0].key)
    expect(readFileSync(join(vault, 'Plan.md'), 'utf8')).toBe('old plan')
  })
  it('HAR-33: no way out of the folder: no slashes, no dots in front, no links leading elsewhere', async () => {
    const t = rig()
    for (const name of ['../escape', 'sub/x', 'a\\b', '.hidden', '..', '', 'x\u0000y']) await expect(t.use('write_obsidian', { name, content: 'x' }), name).rejects.toThrow(/name/)
    const outside = join(root, 'outside.md'); writeFileSync(outside, 'secret')
    symlinkSync(outside, join(vault, 'link.md'))
    await expect(t.use('write_obsidian', { name: 'link', content: 'x' })).rejects.toThrow(/link/)
    expect(readFileSync(outside, 'utf8')).toBe('secret')
  })
  it('HAR-33: never replaces a meeting Yogurt exports there', async () => {
    const t = rig()
    writeFileSync(join(vault, 'Q1 logistics pilot.md'), '---\nyogurt-id: abc\ntitle: Q1 logistics pilot\n---\n\nnotes')
    await expect(t.use('write_obsidian', { name: 'Q1 logistics pilot', content: 'x' })).rejects.toThrow(/exports/)
  })
  it('HAR-31: with no Obsidian folder set there is no write_obsidian; the only writes are notes, the folder and memory', () => {
    expect(rig({ folder: undefined }).tools.map((x) => x.name)).toEqual(['edit_notes'])
    expect(rig().tools.map((x) => x.name)).toEqual(['edit_notes', 'write_obsidian'])
  })
  it('HAR-33: a file changed or put there since the proposal is not overwritten', async () => {
    const t = rig()
    await t.use('write_obsidian', { name: 'New', content: 'mine' })
    writeFileSync(join(vault, 'New.md'), 'someone else')
    expect(await call('ask-writes:apply', t.proposals[0].key)).toEqual({ ok: false, problem: 'changed' })
    expect(readFileSync(join(vault, 'New.md'), 'utf8')).toBe('someone else')
  })
})
