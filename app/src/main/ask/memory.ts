import type { DatabaseSync } from 'node:sqlite'
import { ipcMain } from 'electron'
import { t } from '../../shared/i18n'
import { ToolError, type Tool } from './harness'

/**
 * Ask's memory (specs/004-ask-tools, HAR-18 to HAR-21): short facts the model keeps between conversations, in
 * Yogurt's own database on this computer. The model reads them only through memory_search, never all at once, and
 * every write can be undone; Settings → Memory lists, edits and clears them.
 */

export type MemoryEntry = { id: number; text: string; about: string | null; createdAt: number; updatedAt: number; source: string | null }
/** a change the model made: the entry as it is now (or was, when forgotten), and what it replaced */
export type MemoryWrite = { kind: 'saved' | 'replaced' | 'forgot'; entry: MemoryEntry; before?: MemoryEntry }

export const MEMORY_CHARS = 500
export const MEMORY_MAX = 2000
const FOUND = 10

type Row = Record<string, unknown>
const entryOf = (r: Row): MemoryEntry => ({ id: Number(r.id), text: String(r.text), about: r.about == null ? null : String(r.about), createdAt: Number(r.created_at), updatedAt: Number(r.updated_at), source: r.source == null ? null : String(r.source) })
const wordsOf = (s: string) => [...new Set(s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2))]

export class AskMemory {
  constructor(private db: DatabaseSync, private now: () => number = Date.now, private max = MEMORY_MAX) {
    db.exec(`CREATE TABLE IF NOT EXISTS ask_memory (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, about TEXT,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, source TEXT)`)
  }

  private clean(text: string): string {
    const s = text.replace(/\s+/g, ' ').trim()
    if (!s) throw new ToolError('the text is empty')
    if (s.length > MEMORY_CHARS) throw new ToolError(`the text is ${s.length} characters; keep it under ${MEMORY_CHARS} characters`)
    return s
  }
  private aboutOf = (about?: string | null) => about?.replace(/\s+/g, ' ').trim().slice(0, 200) || null

  get(id: number): MemoryEntry | undefined {
    const r = this.db.prepare('SELECT * FROM ask_memory WHERE id = ?').get(id) as Row | undefined
    return r && entryOf(r)
  }
  count(): number { return Number((this.db.prepare('SELECT count(*) AS n FROM ask_memory').get() as Row).n) }

  /** everything, newest change first; with a query only what matches it */
  list(query = ''): MemoryEntry[] {
    const all = (this.db.prepare('SELECT * FROM ask_memory ORDER BY updated_at DESC, id DESC').all() as Row[]).map(entryOf)
    const q = query.trim().toLowerCase()
    return q ? all.filter((e) => e.text.toLowerCase().includes(q) || e.about?.toLowerCase().includes(q)) : all
  }

  /** the best FOUND for some words and whom they are about: more words found first, then the newest */
  search(query: string, about?: string): MemoryEntry[] {
    const words = wordsOf(query), who = about?.trim().toLowerCase()
    const scored = this.list().map((e) => {
      const hay = `${e.text} ${e.about ?? ''}`.toLowerCase()
      return { e, score: words.filter((w) => hay.includes(w)).length + (who && e.about?.toLowerCase() === who ? 10 : 0) }
    }).filter((x) => (words.length || who ? x.score > 0 : true))
    return scored.sort((a, b) => b.score - a.score || b.e.updatedAt - a.e.updatedAt).slice(0, FOUND).map((x) => x.e)
  }

  save(text: string, about?: string | null, source?: string | null): MemoryEntry {
    const s = this.clean(text)
    if (this.count() >= this.max) throw new ToolError(`the memory is full (${this.max} entries): forget old entries with memory_forget first`)
    const at = this.now()
    const r = this.db.prepare('INSERT INTO ask_memory (text, about, created_at, updated_at, source) VALUES (?, ?, ?, ?, ?)').run(s, this.aboutOf(about), at, at, source ?? null)
    return this.get(Number(r.lastInsertRowid))!
  }

  replace(id: number, text: string, about?: string | null): { before: MemoryEntry; after: MemoryEntry } {
    const before = this.get(id)
    if (!before) throw new ToolError(`there is no memory with id ${id}`)
    const s = this.clean(text)
    this.db.prepare('UPDATE ask_memory SET text = ?, about = ?, updated_at = ? WHERE id = ?').run(s, about === undefined ? before.about : this.aboutOf(about), this.now(), id)
    return { before, after: this.get(id)! }
  }

  forget(id: number): MemoryEntry | undefined {
    const e = this.get(id)
    if (e) this.db.prepare('DELETE FROM ask_memory WHERE id = ?').run(id)
    return e
  }

  /** puts an entry back exactly as it was (undo) */
  restore(e: MemoryEntry): void {
    this.db.prepare('INSERT OR REPLACE INTO ask_memory (id, text, about, created_at, updated_at, source) VALUES (?, ?, ?, ?, ?, ?)').run(e.id, e.text, e.about, e.createdAt, e.updatedAt, e.source)
  }

  clear(): number { return Number(this.db.prepare('DELETE FROM ask_memory').run().changes) }
}

const idOf = (v: unknown, name = 'id'): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) throw new ToolError(`${name} must be a memory id, a whole number`)
  return v
}
const line = (e: MemoryEntry) => `id ${e.id}${e.about ? ` · about ${e.about}` : ''}: ${e.text}`

/** memory_search, memory_save and memory_forget; onWrite hears each change (Ask shows it, with undo) */
export function memoryTools(mem: AskMemory, onWrite: (w: MemoryWrite) => void, source: string): Tool[] {
  return [{
    name: 'memory_search',
    description: 'Search what you remembered from earlier conversations (facts about people, projects, preferences). Your memory is not shown to you otherwise.',
    parameters: { type: 'object', properties: { query: { type: 'string', description: 'Words to look for' }, about: { type: 'string', description: 'Only entries about this person or thing' } } },
    step: (a) => t('Searching memory: {what}', { what: String(a.query ?? a.about ?? '') }),
    async run(a) {
      const found = mem.search(typeof a.query === 'string' ? a.query : '', typeof a.about === 'string' ? a.about : undefined)
      return found.length ? found.map(line).join('\n') : 'Nothing remembered about that.'
    },
  }, {
    name: 'memory_save',
    description: `Remember one short fact for later conversations (under ${MEMORY_CHARS} characters), or replace an entry by its id. The person sees each one and can undo it.`,
    parameters: { type: 'object', properties: { text: { type: 'string' }, about: { type: 'string', description: 'Who or what it is about' }, replaces: { type: 'integer', description: 'The id of an entry this one replaces' } }, required: ['text'] },
    step: () => t('Remembering'),
    async run(a) {
      if (typeof a.text !== 'string') throw new ToolError('text must be text')
      const about = typeof a.about === 'string' ? a.about : undefined
      if (a.replaces !== undefined) {
        const { before, after } = mem.replace(idOf(a.replaces, 'replaces'), a.text, about)
        onWrite({ kind: 'replaced', entry: after, before })
        return `Updated (id ${after.id}): ${after.text}`
      }
      const e = mem.save(a.text, about, source)
      onWrite({ kind: 'saved', entry: e })
      return `Remembered (id ${e.id}): ${e.text}`
    },
  }, {
    name: 'memory_forget',
    description: 'Forget an entry by its id.',
    parameters: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] },
    step: () => t('Forgetting'),
    async run(a) {
      const e = mem.forget(idOf(a.id))
      if (!e) throw new ToolError(`there is no memory with id ${String(a.id)}`)
      onWrite({ kind: 'forgot', entry: e })
      return `Forgot (id ${e.id}): ${e.text}`
    },
  }]
}

/** what registers the handlers: ipcMain, or a stand-in in tests */
type Ipc = { handle(channel: string, listener: (event: unknown, ...args: any[]) => unknown): void }

/**
 * Undo for each write (the line under an answer) and Settings → Memory. The undo keys live while Yogurt runs.
 */
export function hookAskMemory(d: { memory: AskMemory; ipc?: Ipc }) {
  const ipc: Ipc = d.ipc ?? ipcMain
  const undos = new Map<string, MemoryWrite>()
  let next = 0
  const undo = (w: MemoryWrite) => {
    if (w.kind === 'saved') d.memory.forget(w.entry.id)
    else if (w.kind === 'replaced' && w.before) d.memory.restore(w.before)
    else if (w.kind === 'forgot') d.memory.restore(w.entry)
  }
  ipc.handle('ask-memory:undo', (_e, key: unknown) => {
    const w = typeof key === 'string' ? undos.get(key) : undefined
    if (!w) return false
    undos.delete(key as string)
    undo(w)
    return true
  })
  ipc.handle('ask-memory:list', (_e, query: unknown) => d.memory.list(typeof query === 'string' ? query.slice(0, 200) : ''))
  ipc.handle('ask-memory:update', (_e, id: unknown, text: unknown) => {
    if (typeof id !== 'number' || typeof text !== 'string' || !d.memory.get(id)) return false
    try { d.memory.replace(id, text); return true } catch { return false }
  })
  ipc.handle('ask-memory:remove', (_e, id: unknown) => typeof id === 'number' && !!d.memory.forget(id))
  ipc.handle('ask-memory:clear', () => d.memory.clear())
  return {
    /** keeps a write for undo; the key goes with the line Ask shows */
    record(w: MemoryWrite): string { const key = `m${++next}`; undos.set(key, w); return key },
  }
}
