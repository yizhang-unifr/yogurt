import { existsSync, lstatSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ipcMain } from 'electron'
import { t } from '../../shared/i18n'
import { ToolError, type Tool } from './harness'

/**
 * What Ask may write (specs/004-ask-tools, HAR-31 to HAR-35): a meeting's notes and Markdown files in the Obsidian
 * folder meetings are saved to, nowhere else (memory is in memory.ts). A tool only proposes: the person sees the change
 * under the answer and applies or discards it; an applied change can be undone. Before writing, everything is checked
 * again, so nothing changed in the meantime is overwritten.
 */

export type Proposal =
  | { kind: 'notes'; meetingId: string; side: 'mine' | 'enhanced'; title: string; before: string; after: string }
  | { kind: 'obsidian'; file: string; title: string; before: string | null; after: string }
/** what the window shows: never the file's full path */
export type ProposalView = { key: string; kind: Proposal['kind']; side?: 'mine' | 'enhanced'; title: string; before: string | null; after: string }
export type ApplyResult = { ok: true } | { ok: false; problem: 'gone' | 'changed' | 'busy' | 'unsafe' | 'failed' }

type Notes = {
  read(id: string): { mine: string; enhanced: string | null }
  title(id: string): string | undefined
  replace(id: string, side: 'mine' | 'enhanced', md: string): 'saved' | 'busy' | 'too-long' | 'failed'
}

const CONTENT_MAX = 200_000
const MEETING_EXPORT = /^---\r?\n[\s\S]*?^yogurt-id:/m

/** the .md file a name points at in the folder, refusing anything that could lead out of it */
function fileIn(folder: string, raw: unknown): string {
  if (typeof raw !== 'string') throw new ToolError('name must be text')
  let name = raw.trim()
  if (!name || name.length > 120 || /[/\\:\u0000-\u001f]/.test(name) || name.startsWith('.')) throw new ToolError('name must be a plain file name, like "Helix follow-up", with no folders and not starting with a dot')
  if (!/\.md$/i.test(name)) name += '.md'
  const base = realpathSync(folder)
  const file = join(base, name)
  if (dirname(file) !== base) throw new ToolError('name must be a plain file name in the folder')
  if (existsSync(file) || isLink(file)) {
    if (isLink(file)) throw new ToolError(`${name} is a link to somewhere else; choose another name`)
    if (!lstatSync(file).isFile()) throw new ToolError(`${name} is not a file; choose another name`)
  }
  return file
}
const isLink = (file: string) => { try { return lstatSync(file).isSymbolicLink() } catch { return false } }
const readOr = (file: string): string | null => (existsSync(file) ? readFileSync(file, 'utf8') : null)

export function writeTools(d: { notes: Notes; folder(): string | undefined; propose(p: Proposal): ProposalView }): Tool[] {
  const said = 'It is not written yet: the person sees the change and chooses Apply or Discard.'
  const edit: Tool = {
    name: 'edit_notes',
    description: 'Propose changing a meeting\'s notes: old_text (found once) becomes new_text; no old_text appends.',
    parameters: { type: 'object', properties: { id: { type: 'string' }, notes: { type: 'string', enum: ['my_notes', 'summary'] }, old_text: { type: 'string' }, new_text: { type: 'string' } }, required: ['id', 'notes', 'new_text'] },
    step: (a) => t('Suggesting a change to {title}', { title: (typeof a.id === 'string' && d.notes.title(a.id)) || t('a meeting') }),
    async run(a) {
      const old = a.old_text ?? ''
      if (typeof a.id !== 'string' || typeof old !== 'string' || typeof a.new_text !== 'string') throw new ToolError('id, old_text and new_text must be text')
      if (a.notes !== 'my_notes' && a.notes !== 'summary') throw new ToolError('notes must be "my_notes" or "summary"')
      const title = d.notes.title(a.id)
      if (title === undefined) throw new ToolError(`there is no meeting with id ${a.id}`)
      const n = d.notes.read(a.id)
      const side = a.notes === 'summary' ? 'enhanced' : 'mine'
      const before = (side === 'enhanced' ? n.enhanced : n.mine) ?? ''
      let after: string
      if (!old) after = before.trim() ? `${before.replace(/\s+$/, '')}\n\n${a.new_text}` : a.new_text
      else {
        const count = before.split(old).length - 1
        if (count === 0) throw new ToolError('old_text was not found in those notes; read them with read_meeting and copy the text exactly')
        if (count > 1) throw new ToolError(`old_text was found ${count} times; include more of the text around it so it is found once`)
        after = before.replace(old, () => a.new_text as string)
      }
      d.propose({ kind: 'notes', meetingId: a.id, side, title, before, after })
      return `Proposed a change to the ${side === 'mine' ? 'My notes' : 'summary'} of ${title}. ${said}`
    },
  }
  const write: Tool = {
    name: 'write_obsidian',
    description: 'Propose a Markdown file in the Obsidian folder (not a meeting\'s notes).',
    parameters: { type: 'object', properties: { name: { type: 'string', description: 'File name' }, content: { type: 'string', description: 'Markdown' } }, required: ['name', 'content'] },
    step: (a) => t('Suggesting a note: {name}', { name: String(a.name ?? '') }),
    async run(a) {
      const folder = d.folder()
      if (!folder) throw new ToolError('there is no Obsidian folder; the person can turn on saving meetings to a folder in Settings')
      if (typeof a.content !== 'string' || a.content.length > CONTENT_MAX) throw new ToolError(`content must be text, at most ${CONTENT_MAX} characters`)
      const file = fileIn(folder, a.name)
      const before = readOr(file)
      if (before !== null && MEETING_EXPORT.test(before)) throw new ToolError('that file is a meeting Yogurt exports there; choose another name')
      const title = file.slice(dirname(file).length + 1)
      d.propose({ kind: 'obsidian', file, title, before, after: a.content })
      return `Proposed ${before === null ? 'a new file' : 'replacing the file'} ${title} in the Obsidian folder (a file of its own, not a meeting's notes). ${said}`
    },
  }
  // the folder is checked when the tools are made: no folder, no write_obsidian
  return d.folder() ? [edit, write] : [edit]
}

/** what registers the handlers: ipcMain, or a stand-in in tests */
type Ipc = { handle(channel: string, listener: (event: unknown, ...args: any[]) => unknown): void }

/** Apply, Discard and Undo for what Ask proposed; proposals live while Yogurt runs */
export function hookAskWrites(d: { notes: Notes; ipc?: Ipc }) {
  const ipc: Ipc = d.ipc ?? ipcMain
  const proposals = new Map<string, { p: Proposal; state: 'proposed' | 'applied' }>()
  let next = 0
  const current = (p: Proposal): string | null => p.kind === 'notes' ? ((p.side === 'enhanced' ? d.notes.read(p.meetingId).enhanced : d.notes.read(p.meetingId).mine) ?? '') : readOr(p.file)
  /** writes `to` where `from` still is; the same checks for Apply and Undo */
  const put = (p: Proposal, from: string | null, to: string | null): ApplyResult => {
    if (p.kind === 'notes') {
      if (d.notes.title(p.meetingId) === undefined) return { ok: false, problem: 'gone' }
      if (current(p) !== from) return { ok: false, problem: 'changed' }
      const r = d.notes.replace(p.meetingId, p.side, to ?? '')
      return r === 'saved' ? { ok: true } : { ok: false, problem: r === 'busy' ? 'busy' : 'failed' }
    }
    if (isLink(p.file) || dirname(p.file) !== realpathSync(dirname(p.file))) return { ok: false, problem: 'unsafe' }
    if (current(p) !== from) return { ok: false, problem: 'changed' }
    try {
      if (to === null) unlinkSync(p.file)
      else writeFileSync(p.file, to, from === null ? { flag: 'wx' } : {})
      return { ok: true }
    } catch { return { ok: false, problem: 'failed' } }
  }
  ipc.handle('ask-writes:apply', (_e, key: unknown): ApplyResult => {
    const x = typeof key === 'string' ? proposals.get(key) : undefined
    if (!x || x.state !== 'proposed') return { ok: false, problem: 'gone' }
    const r = put(x.p, x.p.before, x.p.after)
    if (r.ok) x.state = 'applied'
    return r
  })
  ipc.handle('ask-writes:discard', (_e, key: unknown) => typeof key === 'string' && proposals.get(key)?.state === 'proposed' && proposals.delete(key))
  ipc.handle('ask-writes:undo', (_e, key: unknown) => {
    const x = typeof key === 'string' ? proposals.get(key) : undefined
    if (!x || x.state !== 'applied') return false
    const r = put(x.p, x.p.after, x.p.before)
    if (r.ok) proposals.delete(key as string)
    return r.ok
  })
  return {
    propose(p: Proposal): ProposalView {
      const key = `w${++next}`
      proposals.set(key, { p, state: 'proposed' })
      return { key, kind: p.kind, ...(p.kind === 'notes' ? { side: p.side } : {}), title: p.title, before: p.before, after: p.after }
    },
  }
}
