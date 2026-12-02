import { folderNames } from '../autoExport'
import { retrieve, type Item } from '../library/retrieve'
import type { Library } from '../library/store'
import type { Indexer } from '../library/indexer'
import type { Embedder } from '../library/embedder'
import type { Store } from '../store'
import { t } from '../../shared/i18n'
import { ToolError, type Tool } from './harness'

/**
 * Ask's read-only tools (specs/004-ask-tools): meetings (search, list, read: pi's grep, ls and read, for meetings
 * instead of files) and this computer (the clock, where it is). They read Yogurt's own data only: no files, no
 * network, no other programs (HAR-06).
 */

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/
/** a day like 2026-11-24 in the local time zone: from its start, or to its end (HAR-14) */
export function parseDay(v: unknown, which: 'from' | 'to'): number {
  const m = typeof v === 'string' ? DAY.exec(v.trim()) : null
  const [y, mo, d] = m ? [Number(m[1]), Number(m[2]) - 1, Number(m[3])] : [0, 0, 0]
  const at = new Date(y, mo, d)
  if (!m || at.getFullYear() !== y || at.getMonth() !== mo || at.getDate() !== d) throw new ToolError(`${which} must be a date like 2026-11-24`)
  return which === 'from' ? at.getTime() : new Date(y, mo, d + 1).getTime()
}

const text = (v: unknown, name: string, required = false): string | undefined => {
  if (v === undefined || v === null || v === '') { if (required) throw new ToolError(`${name} is needed`); return undefined }
  if (typeof v !== 'string') throw new ToolError(`${name} must be text`)
  return v.trim() || undefined
}
const whole = (v: unknown, name: string, dflt: number, min: number, max: number): number => {
  if (v === undefined || v === null) return dflt
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new ToolError(`${name} must be a whole number from ${min} to ${max}`)
  return v
}
const clock = (ms: number) => {
  const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60
  const two = (n: number) => String(n).padStart(2, '0')
  return h ? `${h}:${two(m)}:${two(sec)}` : `${two(m)}:${two(sec)}`
}

export type MeetingToolDeps = {
  store: Pick<Store, 'meeting' | 'notes' | 'segments' | 'db'>
  library: Library
  indexer: Pick<Indexer, 'ensure' | 'vectors'>
  embedder: Pick<Embedder, 'query' | 'ready'>
  now(): number
  timeZone: string
  /** the number an answer cites a found meeting by (HAR-15); none in Ask about one meeting */
  cite?(item: Item): number
}

export function meetingTools(d: MeetingToolDeps): Tool[] {
  const day = (ms: number) => new Intl.DateTimeFormat('en-CA', { timeZone: d.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms)
  const numbers = new Map<string, number>()
  const numberOf = (i: Item) => {
    if (!d.cite) return undefined
    let n = numbers.get(i.meetingId)
    if (n === undefined) { n = d.cite(i); numbers.set(i.meetingId, n) }
    return n
  }
  /** the finished meetings, narrowed by dates and a person (attendees, and everyone who spoke) */
  const narrowed = (a: Record<string, unknown>) => {
    const from = a.from === undefined ? undefined : parseDay(a.from, 'from')
    const to = a.to === undefined ? undefined : parseDay(a.to, 'to')
    const person = text(a.person, 'person')?.toLowerCase()
    const spoke = person ? new Map(d.library.people().map((p) => [p.meetingId, p.people])) : undefined
    return d.library.finished().filter((m) => (from === undefined || m.startedAt >= from) && (to === undefined || m.startedAt < to)
      && (!person || [...m.attendees, ...(spoke!.get(m.id) ?? [])].some((p) => p.toLowerCase() === person)))
  }
  const titleOf = (id: unknown) => (typeof id === 'string' && d.store.meeting(id)?.title) || t('a meeting')
  const qualifiers = (a: Record<string, unknown>) => [
    ...(typeof a.from === 'string' ? [t('since {date}', { date: a.from })] : []),
    ...(typeof a.to === 'string' ? [t('until {date}', { date: a.to })] : []),
    ...(typeof a.person === 'string' ? [t('with {person}', { person: a.person })] : []),
  ]
  const dates = {
    from: { type: 'string', description: 'Only meetings on or after this day, like 2026-11-24' },
    to: { type: 'string', description: 'Only meetings on or before this day, like 2026-11-30' },
    person: { type: 'string', description: 'Only meetings this person was in (full name)' },
  }

  const search: Tool = {
    name: 'search_meetings',
    description: 'Search what was said and written in the person\'s meetings. Returns the best passages, each with its meeting, date and id. Cite a passage by its [number].',
    parameters: { type: 'object', properties: { query: { type: 'string', description: 'What to look for, in words' }, ...dates, limit: { type: 'integer', minimum: 1, maximum: 20, description: 'At most this many passages (8 when left out)' } }, required: ['query'] },
    step: (a) => t('Searching meetings: {what}', { what: [String(a.query ?? ''), ...qualifiers(a)].join(', ') }),
    async run(a) {
      const query = text(a.query, 'query', true)!
      const limit = whole(a.limit, 'limit', 8, 1, 20)
      const scope = narrowed(a).map((m) => m.id)
      if (!scope.length) return 'No meetings match those dates and people.'
      const { items } = await retrieve(d, query, { now: d.now(), scope })
      if (!items.length) return 'Nothing found.'
      return items.slice(0, limit).map((i) => {
        const n = numberOf(i)
        const at = i.atMs === null ? '' : ` · at ${clock(i.atMs)}`
        return `${n === undefined ? '' : `[${n}] `}${i.title} · ${day(i.startedAt)}${at} (id: ${i.meetingId})\n${i.text.trim().slice(0, 1200)}`
      }).join('\n\n')
    },
  }

  const list: Tool = {
    name: 'list_meetings',
    description: 'List the person\'s meetings, newest first: id, title, date, length and people.',
    parameters: { type: 'object', properties: { ...dates, folder: { type: 'string', description: 'Only meetings in this folder' }, limit: { type: 'integer', minimum: 1, maximum: 100, description: 'At most this many (30 when left out)' } } },
    step: (a) => { const q = qualifiers(a); return q.length ? t('Listing meetings: {what}', { what: q.join(', ') }) : t('Listing meetings') },
    async run(a) {
      const folder = text(a.folder, 'folder')?.toLowerCase()
      const limit = whole(a.limit, 'limit', 30, 1, 100)
      const found = narrowed(a).filter((m) => !folder || folderNames(d.store.db, m.id).some((f) => f.toLowerCase() === folder)).slice(0, limit)
      if (!found.length) return 'No meetings match.'
      return found.map((m) => {
        const full = d.store.meeting(m.id)
        const ms = full?.durationMs ?? (full?.endedAt ? full.endedAt - full.startedAt : undefined)
        return [m.title, day(m.startedAt), ...(ms ? [`${Math.max(1, Math.round(ms / 60_000))} min`] : []), m.attendees.join(', ') || 'no one listed', `id: ${m.id}`].join(' · ')
      }).join('\n')
    },
  }

  const PAGE = 200
  const read: Tool = {
    name: 'read_meeting',
    description: `Read one meeting: its notes, or its transcript ${PAGE} numbered lines at a time (use offset to go on).`,
    parameters: { type: 'object', properties: { id: { type: 'string', description: 'The meeting\'s id' }, part: { type: 'string', enum: ['notes', 'transcript'] }, offset: { type: 'integer', minimum: 1, description: 'The first transcript line to read (1 when left out)' }, limit: { type: 'integer', minimum: 1, maximum: 500, description: `How many transcript lines (${PAGE} when left out)` } }, required: ['id', 'part'] },
    step: (a) => {
      if (a.part !== 'transcript') return t('Reading {title}, notes', { title: titleOf(a.id) })
      const from = typeof a.offset === 'number' ? a.offset : 1, n = typeof a.limit === 'number' ? a.limit : PAGE
      return t('Reading {title}, transcript {from}–{to}', { title: titleOf(a.id), from, to: from + n - 1 })
    },
    async run(a) {
      const id = text(a.id, 'id', true)!
      const m = d.store.meeting(id)
      if (!m) throw new ToolError(`there is no meeting with id ${id}; list_meetings or search_meetings give the ids`)
      if (a.part !== 'notes' && a.part !== 'transcript') throw new ToolError('part must be "notes" or "transcript"')
      const head = `${m.title} · ${day(m.startedAt)}`
      if (a.part === 'notes') {
        const notes = d.store.notes(id)
        const body = notes.enhanced?.trim() || notes.mine?.trim()
        return body ? `${head}\n${body}` : `${head}\nThis meeting has no notes yet. Read its transcript instead.`
      }
      const lines = d.store.segments(id)
      const offset = whole(a.offset, 'offset', 1, 1, Math.max(1, lines.length))
      const limit = whole(a.limit, 'limit', PAGE, 1, 500)
      const page = lines.slice(offset - 1, offset - 1 + limit)
      const last = offset - 1 + page.length
      const body = page.map((s, k) => `${offset + k}. [${clock(s.startMs)}] ${s.speaker || (s.track === 'me' ? 'You' : 'Them')}: ${s.text}`)
      const more = last < lines.length ? `; to read on, call read_meeting with offset ${last + 1}` : ''
      return [head, ...body, `(lines ${offset}–${last} of ${lines.length}${more})`].join('\n')
    },
  }
  return [search, list, read]
}

/** the clock and where this computer is, from the system settings: no shell, no network (HAR-16, HAR-17) */
export function clockTools(d: { now(): number; timeZone: string; region: string }): Tool[] {
  const none = { type: 'object', properties: {} }
  const offset = (at: number) => {
    const name = new Intl.DateTimeFormat('en-US', { timeZone: d.timeZone, timeZoneName: 'longOffset' }).formatToParts(at).find((p) => p.type === 'timeZoneName')?.value ?? 'GMT'
    return name === 'GMT' ? 'UTC+00:00' : name.replace('GMT', 'UTC')
  }
  return [{
    name: 'now',
    description: 'The date, time, weekday and time zone right now on this computer.',
    parameters: none,
    step: () => t('Checking the time'),
    async run() {
      const at = d.now()
      const part = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-CA', { timeZone: d.timeZone, ...o }).format(at)
      const weekday = new Intl.DateTimeFormat('en-US', { timeZone: d.timeZone, weekday: 'long' }).format(at)
      return `${weekday} ${part({ year: 'numeric', month: '2-digit', day: '2-digit' })}, ${part({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}, time zone ${d.timeZone} (${offset(at)})`
    },
  }, {
    name: 'location',
    description: 'Roughly where this computer is: its time zone and region from the system settings.',
    parameters: none,
    step: () => t('Checking the location'),
    async run() {
      let country = d.region
      try { country = new Intl.DisplayNames(['en'], { type: 'region' }).of(d.region) ?? d.region } catch { /* an unknown code stays as it is */ }
      return `From the system settings (not a precise location): time zone ${d.timeZone}, region ${country} (${d.region}).`
    },
  }]
}
