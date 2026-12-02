import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AskMemory, hookAskMemory, MEMORY_CHARS, MEMORY_MAX, memoryTools, type MemoryWrite } from '../src/main/ask/memory'
import { openStore, type Store } from '../src/main/store'

// specs/004-ask-tools, HAR-18 to HAR-21: Ask's memory, kept in Yogurt's database on this computer. All made up.
let dir: string, store: Store, mem: AskMemory, clock: number
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'yogurt-memory-'))
  store = openStore(join(dir, 'yogurt.db'))
  clock = 1_000
  mem = new AskMemory(store.db, () => clock++)
})
afterEach(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
const signal = new AbortController().signal

describe('the memory', () => {
  it('HAR-18: keeps each entry with its text, who or what it is about, when, and which answer wrote it', () => {
    const e = mem.save('Giulia prefers email over calls', 'Giulia Conti', 'turn 7')
    expect(e).toEqual({ id: expect.any(Number), text: 'Giulia prefers email over calls', about: 'Giulia Conti', createdAt: 1000, updatedAt: 1000, source: 'turn 7' })
    // it survives Yogurt starting again
    expect(new AskMemory(store.db).list()).toEqual([e])
    expect(() => mem.save('x'.repeat(MEMORY_CHARS + 1))).toThrow(/500 characters/)
    expect(() => mem.save('   ')).toThrow(/empty/)
  })
  it('HAR-19: search finds entries by their words and by whom they are about, best first, at most 10', () => {
    mem.save('Giulia prefers email over calls', 'Giulia Conti')
    mem.save('The Helix contract renews in March', 'Helix')
    mem.save('Marco is the API owner at Helix', 'Marco Bianchi')
    expect(mem.search('helix api').map((e) => e.text)).toEqual(['Marco is the API owner at Helix', 'The Helix contract renews in March'])
    expect(mem.search('', 'giulia conti').map((e) => e.text)).toEqual(['Giulia prefers email over calls'])
    for (let i = 0; i < 15; i++) mem.save(`Note ${i} about planning`)
    expect(mem.search('planning')).toHaveLength(10)
  })
  it('HAR-20: holds at most 2000 entries; then saving says to forget old ones first', () => {
    expect(MEMORY_MAX).toBe(2000)
    const small = new AskMemory(store.db, () => clock++, 3)
    small.save('a'); small.save('b'); small.save('c')
    expect(() => small.save('d')).toThrow(/full.*forget/i)
  })
})

describe('the memory tools', () => {
  const tools = (writes: MemoryWrite[] = []) => memoryTools(mem, (w) => writes.push(w), 'turn 1')
  const use = (n: string, a: Record<string, unknown>, writes?: MemoryWrite[]) => tools(writes).find((t) => t.name === n)!.run(a, signal)
  it('HAR-19: memory_save adds an entry, or replaces one, and says what was kept', async () => {
    const writes: MemoryWrite[] = []
    expect(await use('memory_save', { text: 'Giulia prefers email', about: 'Giulia Conti' }, writes)).toMatch(/Remembered \(id \d+\)/)
    const id = mem.list()[0].id
    expect(await use('memory_save', { text: 'Giulia prefers email, never calls', replaces: id }, writes)).toMatch(/Updated/)
    expect(mem.list()).toEqual([expect.objectContaining({ id, text: 'Giulia prefers email, never calls', about: 'Giulia Conti' })])
    expect(writes.map((w) => w.kind)).toEqual(['saved', 'replaced'])
    await expect(use('memory_save', { text: 'x', replaces: 9999 })).rejects.toThrow(/no memory with id 9999/)
  })
  it('HAR-19: memory_search returns entries with their ids; memory_forget removes one', async () => {
    mem.save('The Helix contract renews in March', 'Helix')
    const found = await use('memory_search', { query: 'helix' })
    const id = Number(/id (\d+)/.exec(found)![1])
    expect(found).toContain('The Helix contract renews in March')
    const writes: MemoryWrite[] = []
    expect(await use('memory_forget', { id }, writes)).toMatch(/Forgot/)
    expect(mem.list()).toEqual([])
    expect(writes).toEqual([expect.objectContaining({ kind: 'forgot', entry: expect.objectContaining({ text: 'The Helix contract renews in March' }) })])
    expect(await use('memory_search', { query: 'helix' })).toMatch(/nothing/i)
  })
  it('HAR-21: memory is read only through memory_search: the tools say so, and nothing else hands it out', () => {
    const names = tools().map((t) => t.name)
    expect(names).toEqual(['memory_search', 'memory_save', 'memory_forget'])
    expect(tools()[0].description).toMatch(/search/i)
  })
})

describe('undo and Settings → Memory', () => {
  let handlers: Map<string, (e: unknown, ...a: unknown[]) => unknown>
  const ipc = { handle: (ch: string, f: (e: unknown, ...a: unknown[]) => unknown) => { handlers.set(ch, f) } }
  const call = (ch: string, ...a: unknown[]) => handlers.get(ch)!({}, ...a)
  beforeEach(() => { handlers = new Map() })
  it('HAR-19: each write can be undone: a new entry goes, a replaced one comes back, a forgotten one returns', async () => {
    const hook = hookAskMemory({ memory: mem, ipc })
    const keys: string[] = []
    const ts = memoryTools(mem, (w) => keys.push(hook.record(w)), 'turn 1')
    const run = (n: string, a: Record<string, unknown>) => ts.find((t) => t.name === n)!.run(a, signal)
    await run('memory_save', { text: 'first' })
    const id = mem.list()[0].id
    await run('memory_save', { text: 'second', replaces: id })
    expect(await call('ask-memory:undo', keys[1])).toBe(true)
    expect(mem.list().map((e) => e.text)).toEqual(['first'])
    await run('memory_forget', { id })
    expect(await call('ask-memory:undo', keys[2])).toBe(true)
    expect(mem.list().map((e) => e.text)).toEqual(['first'])
    expect(await call('ask-memory:undo', keys[0])).toBe(true)
    expect(mem.list()).toEqual([])
    // once only, and nothing for a key that was never given
    expect(await call('ask-memory:undo', keys[0])).toBe(false)
    expect(await call('ask-memory:undo', 'nope')).toBe(false)
  })
  it('HAR-20: Settings lists, searches, edits, deletes and clears the memory', async () => {
    hookAskMemory({ memory: mem, ipc })
    mem.save('Giulia prefers email', 'Giulia Conti'); mem.save('Helix renews in March', 'Helix')
    expect((await call('ask-memory:list') as Array<{ text: string }>).map((e) => e.text)).toEqual(['Helix renews in March', 'Giulia prefers email'])
    expect((await call('ask-memory:list', 'giulia') as unknown[])).toHaveLength(1)
    const id = mem.list()[0].id
    expect(await call('ask-memory:update', id, 'Helix renews in April')).toBe(true)
    expect(await call('ask-memory:update', id, 'x'.repeat(MEMORY_CHARS + 1))).toBe(false)
    expect(mem.list()[0].text).toBe('Helix renews in April')
    expect(await call('ask-memory:remove', id)).toBe(true)
    expect(mem.list()).toHaveLength(1)
    expect(await call('ask-memory:clear')).toBe(1)
    expect(mem.list()).toEqual([])
    expect(await call('ask-memory:update', 'not a number', 'x')).toBe(false)
  })
})
