import { createHash, randomUUID } from 'node:crypto'
import { closeSync, openSync, readFileSync, readSync, renameSync, writeFileSync } from 'node:fs'
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { toMarkdownFile } from '../shared/exportNotes'
import { t } from '../shared/i18n'
import { obsidianFrontMatter } from './obsidian'
import type { Meeting, Notes, Segment, Store } from './store'

/**
 * A copy of each meeting in a folder the person picked (Obsidian, Dropbox, Google Drive), written again when it changes:
 * its summary, its notes and its transcript, each in its own Markdown file (specs/003-obsidian-export, OBS-11). One way
 * only, so the database never sits in a synced folder. Changes are read from the phone's change log (store.ts), so
 * every write path counts. A file is the person's copy: only one Yogurt wrote and nobody changed since is ever removed
 * (a part that emptied, OBS-15, or the single file of before, OBS-16).
 */

const pad = (n: number) => String(n).padStart(2, '0')
/** under ext4's 255 bytes with " (99).md" and a temp prefix to spare */
const STEM_BYTES = 200
const TITLE_CHARS = 100

/** "YYYY-MM-DD HHmm Title": the date first, so no title can make a reserved Windows name (CON, NUL…) */
export function exportStem(title: string, startedAt: number): string {
  const d = new Date(startedAt)
  const when = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}${pad(d.getMinutes())}`
  // # ^ [ ] | also break an Obsidian [[link]] to the file (specs/003-obsidian-export)
  const clean = title.normalize('NFC').replace(/[\\/:*?"<>|#^[\]\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()
  let short = Array.from(clean).slice(0, TITLE_CHARS)
  while (short.length && Buffer.byteLength(`${when} ${short.join('')}`) > STEM_BYTES) short.pop()
  // Windows drops trailing dots and spaces, which would make two names one
  const name = short.join('').replace(/[. ]+$/, '').replace(/^\.+/, '').trim()
  return `${when} ${name || t('Meeting')}`
}

/** a meeting's files: the summary always, the others when they hold something (OBS-11) */
export const PARTS = ['summary', 'my_notes', 'transcript'] as const
export type Part = typeof PARTS[number]
export const partName = (base: string, part: Part) => `${base}_${part}.md`

/** the first free name for all of a meeting's files at once (OBS-13), as pickName for one */
export function pickBase(stem: string, id: string, taken: Set<string>, onDisk: (name: string) => string | null | undefined): string {
  for (let i = 1; ; i++) {
    const base = i === 1 ? stem : `${stem} (${i})`
    const ok = PARTS.every((p) => { const n = partName(base, p); if (taken.has(n.toLowerCase())) return false; const o = onDisk(n); return o === undefined || o === id })
    if (ok) return base
  }
}

/**
 * The first free name for this meeting: past names other meetings have (any case, as Mac and Windows ignore it) and
 * files someone else put there. onDisk: undefined when no file, else the meeting id in its front matter (null: not ours).
 */
export function pickName(stem: string, id: string, taken: Set<string>, onDisk: (name: string) => string | null | undefined): string {
  for (let i = 1; ; i++) {
    const name = i === 1 ? `${stem}.md` : `${stem} (${i}).md`
    if (taken.has(name.toLowerCase())) continue
    const owner = onDisk(name)
    if (owner === undefined || owner === id) return name
  }
}

/** the meeting id a file of ours carries in its front matter */
export function idInFile(head: string): string | null {
  return /^---\r?\nyogurt-id: ([\w-]+)\r?\n/.exec(head)?.[1] ?? null
}

/**
 * The whole meeting as one file: properties up front (yogurt-id first), then the summary, the person's own notes and
 * the whole transcript, never the Recorded with Yogurt credit. The exporter now writes exportParts instead (OBS-11);
 * this stays as upstream has it, so merges stay simple.
 */
export function exportMarkdown(m: Meeting, notes: Notes, segments: Segment[], o: { folders?: string[]; tags?: string[] } = {}): string {
  const summary = notes.enhanced != null
  const body = toMarkdownFile(m, summary ? notes.enhanced! : notes.mine, segments, false, summary ? notes.mine : '')
  return `${obsidianFrontMatter(m, segments, o)}\n${body}`
}

/**
 * The meeting's files for an Obsidian vault (OBS-11, OBS-12): each with the whole front matter (yogurt-id first) and
 * which part it is, the title, date and people, its own content, and links to the other parts there are.
 */
export function exportParts(m: Meeting, notes: Notes, segments: Segment[], o: { base: string; folders?: string[]; tags?: string[] }): Array<{ part: Part; name: string; text: string }> {
  const bodies: Partial<Record<Part, string>> = {
    summary: toMarkdownFile(m, notes.enhanced ?? '', [], false),
    ...(notes.mine.trim() ? { my_notes: toMarkdownFile(m, notes.mine, [], false) } : {}),
    ...(segments.length ? { transcript: toMarkdownFile(m, '', segments, false) } : {}),
  }
  const present = PARTS.filter((p) => bodies[p] !== undefined)
  return present.map((part) => {
    const others = present.filter((p) => p !== part).map((p) => `[[${o.base}_${p}]]`)
    const text = `${obsidianFrontMatter(m, segments, { folders: o.folders, tags: o.tags, part })}\n${bodies[part]!.trimEnd()}\n${others.length ? `\n${others.join(' · ')}\n` : ''}`
    return { part, name: partName(o.base, part), text }
  })
}

/** the names of the Yogurt folders a meeting is in */
export const folderNames = (db: DatabaseSync, id: string): string[] =>
  db.prepare('SELECT f.name FROM folders f JOIN folder_meetings fm ON fm.folder_id = f.id WHERE fm.meeting_id = ? ORDER BY f.name COLLATE NOCASE, f.created_at').all(id).map((r) => String(r.name))

/** Write once a meeting has been quiet for quietMs, but at least every maxMs while it keeps changing */
export class Debounce {
  private first = new Map<string, number>()
  private last = new Map<string, number>()
  constructor(private quietMs: number, private maxMs: number) {}
  touch(id: string, now: number) {
    if (!this.first.has(id)) this.first.set(id, now)
    this.last.set(id, now)
  }
  due(now: number): string[] {
    const out = [...this.last].filter(([id, last]) => now - last >= this.quietMs || now - this.first.get(id)! >= this.maxMs).map(([id]) => id)
    for (const id of out) { this.first.delete(id); this.last.delete(id) }
    return out
  }
}

type PartEntry = { name: string; hash: string }
/** a meeting's files: its parts under one base name; name and hash: the single file of before (OBS-16) */
type Entry = { stem: string; base?: string; parts?: Partial<Record<Part, PartEntry>>; name?: string; hash?: string }
const namesOf = (e: Entry): string[] => [...(e.name ? [e.name] : []), ...Object.values(e.parts ?? {}).map((p) => p!.name)]
const sha = (text: string) => createHash('sha256').update(text).digest('hex')
type Index = { folder?: string; cursor: number; files: Record<string, Entry> }
export type AutoExportStatus = { failed: boolean }

const ENTITIES = new Set(['meeting', 'notes', 'segments'])

export function createAutoExporter(d: {
  store: Pick<Store, 'meeting' | 'notes' | 'segments'> & { db: DatabaseSync }
  /** in app data, never in the folder */
  indexFile: string
  /** the chosen folder while turned on */
  folder: () => string | undefined
  /** its notes are being written: wait for them */
  busy: (id: string) => boolean
  now?: () => number
  quietMs?: number
  maxWaitMs?: number
  status?: (s: AutoExportStatus) => void
}) {
  const now = d.now ?? Date.now
  const debounce = new Debounce(d.quietMs ?? 4000, d.maxWaitMs ?? 60_000)
  /** recording, or notes being written: looked at again each tick */
  const waiting = new Set<string>()
  /** the folder failed: tried again on the next change */
  const retry = new Set<string>()
  let failed = false
  let running: Promise<unknown> = Promise.resolve()

  const load = (): Index => {
    try {
      const j = JSON.parse(readFileSync(d.indexFile, 'utf8'))
      return { folder: typeof j.folder === 'string' ? j.folder : undefined, cursor: Number(j.cursor) || 0, files: j.files && typeof j.files === 'object' ? j.files : {} }
    } catch { return { cursor: 0, files: {} } }
  }
  let index = load()
  const save = () => {
    const tmp = `${d.indexFile}.${randomUUID()}.tmp`
    writeFileSync(tmp, JSON.stringify(index))
    renameSync(tmp, d.indexFile)
  }
  const head = () => Number(d.store.db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM companion_changes').get()?.seq ?? 0)
  const setFailed = (on: boolean, err?: unknown) => {
    if (on && !failed) console.error('auto export: could not save to the folder', err)
    if (on !== failed) { failed = on; d.status?.({ failed }) }
  }
  /** a new folder starts with no files of ours */
  const forFolder = (folder: string) => {
    if (index.folder !== folder) { index = { folder, cursor: index.cursor, files: {} }; save() }
  }

  /** whose file this is: undefined when there is none, null when it isn't one of ours (or can't be read) */
  const owner = (folder: string, name: string): string | null | undefined => {
    let fd: number
    try { fd = openSync(join(folder, name), 'r') } catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : null }
    try {
      const buf = Buffer.alloc(200)
      return idInFile(buf.subarray(0, readSync(fd, buf, 0, 200, 0)).toString('utf8'))
    } catch { return null } finally { closeSync(fd) }
  }

  /** the hash of what is in a file now, or undefined when it can't be read */
  const onDiskHash = async (folder: string, name: string) => { try { return sha(await readFile(join(folder, name), 'utf8')) } catch { return undefined } }
  /** removed only when it is ours and nobody changed it since it was written (OBS-15, OBS-16) */
  const removeIfUntouched = async (folder: string, id: string, f: PartEntry) => {
    if (owner(folder, f.name) === id && await onDiskHash(folder, f.name) === f.hash) await rm(join(folder, f.name), { force: true })
  }
  /** a whole file or none: a syncing app never sees half of one */
  const writeWhole = async (file: string, text: string, folder: string) => {
    const tmp = join(folder, `.${randomUUID()}.yogurt-tmp`)
    try {
      await writeFile(tmp, text, 'utf8')
      await rename(tmp, file)
    } catch (e) { await rm(tmp, { force: true }).catch(() => {}); throw e }
  }

  /** false: not ready yet (or gone); throws when the folder can't be written */
  async function write(folder: string, id: string): Promise<boolean> {
    const m = d.store.meeting(id)
    if (!m || m.trashedAt != null || m.state === 'prepared') return false
    if (m.state === 'recording' || d.busy(id)) { waiting.add(id); return false }
    waiting.delete(id)
    if (!(await stat(folder)).isDirectory()) throw new Error('not a folder')
    const stem = exportStem(m.title, m.startedAt)
    const was = index.files[id]
    // the same title keeps its base name (and its " (2)"), unless someone else's file has taken one of its names since
    let base = was?.base && was.stem === stem && PARTS.every((p) => { const o = owner(folder, partName(was.base!, p)); return o === undefined || o === id }) ? was.base : undefined
    if (!base) {
      const taken = new Set(Object.entries(index.files).filter(([k]) => k !== id).flatMap(([, e]) => namesOf(e)).map((n) => n.toLowerCase()))
      base = pickBase(stem, id, taken, (n) => owner(folder, n))
    }
    if (basename(base) !== base) throw new Error('bad name')
    const next: Entry = { stem, base, parts: {} }
    for (const p of exportParts(m, d.store.notes(id), d.store.segments(id), { base, folders: folderNames(d.store.db, id) })) {
      const file = join(folder, p.name), hash = sha(p.text), prev = was?.parts?.[p.part]
      if (prev?.name === p.name && prev.hash === hash && owner(folder, p.name) === id) { next.parts![p.part] = prev; continue }
      // a new title: move the old file, so links and sync history follow it (OBS-14)
      if (prev && prev.name !== p.name && owner(folder, prev.name) === id && owner(folder, p.name) === undefined) await rename(join(folder, prev.name), file).catch(() => {})
      await writeWhole(file, p.text, folder)
      next.parts![p.part] = { name: p.name, hash }
    }
    // a part that emptied (OBS-15), and the single file of before (OBS-16)
    for (const part of PARTS) { const prev = was?.parts?.[part]; if (prev && !next.parts![part]) await removeIfUntouched(folder, id, prev) }
    if (was?.name && was.hash) await removeIfUntouched(folder, id, { name: was.name, hash: was.hash })
    index.files[id] = next
    save()
    return true
  }

  async function run(folder: string, ids: string[], progress?: (done: number, total: number) => void) {
    let saved = 0
    for (const [i, id] of ids.entries()) {
      try {
        const wrote = await write(folder, id)
        retry.delete(id)
        if (wrote) { saved++; setFailed(false) }
      } catch (e) {
        for (const rest of ids.slice(i)) retry.add(rest)
        setFailed(true, e)
        return { saved, failed: true }
      }
      progress?.(i + 1, ids.length)
    }
    return { saved, failed: false }
  }

  const serial = <T>(f: () => Promise<T>): Promise<T> => {
    const p = running.then(f, f)
    running = p.catch(() => {})
    return p
  }

  return {
    /** turned on, or a new folder: only changes from now on (earlier meetings come with saveEarlier) */
    start() {
      const folder = d.folder()
      if (!folder) return
      forFolder(folder)
      index.cursor = head()
      waiting.clear(); retry.clear()
      save()
      setFailed(false)
    },
    /** read new changes and write what is due; called every couple of seconds */
    tick: () => serial(async () => {
      const folder = d.folder()
      if (!folder) return
      forFolder(folder)
      const top = head()
      // a log made again from scratch numbers from 1: take it from here
      if (top < index.cursor) { index.cursor = top; save() }
      let moved = false
      if (top > index.cursor) {
        const rows = d.store.db.prepare('SELECT entity, entity_id FROM companion_changes WHERE seq > ? AND seq <= ?').all(index.cursor, top)
        for (const r of rows) if (ENTITIES.has(String(r.entity))) { debounce.touch(String(r.entity_id), now()); moved = true }
        index.cursor = top
        save()
      }
      // meetings still in the single file of before move to parts now, not at their next change (OBS-16)
      const single = Object.entries(index.files).filter(([, e]) => e.name && !e.base).map(([id]) => id)
      const due = new Set([...debounce.due(now()), ...waiting, ...(moved ? retry : []), ...single])
      if (due.size) await run(folder, [...due])
    }),
    /** every meeting outside the Trash, oldest first */
    saveEarlier: (progress?: (done: number, total: number) => void) => serial(async () => {
      const folder = d.folder()
      if (!folder) return { saved: 0, failed: false }
      forFolder(folder)
      const ids = d.store.db.prepare("SELECT id FROM meetings WHERE trashed_at IS NULL AND state != 'prepared' ORDER BY started_at, rowid").all().map((r) => String(r.id))
      return run(folder, ids, progress)
    }),
    status: (): AutoExportStatus => ({ failed }),
  }
}
