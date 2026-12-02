import type { Meeting, Segment } from './store'

/**
 * What an auto-exported meeting carries for an Obsidian vault (specs/003-obsidian-export): its properties as YAML front
 * matter, the people as links, and names that never break a [[link]].
 */

/** what a file name (any system) or an Obsidian link cannot hold */
const LINK_UNSAFE = /[\\/:*?"<>|#^[\]\u0000-\u001f\u007f]/g

/** a name usable as an Obsidian link and as the file it would make */
export const linkSafe = (name: string): string =>
  name.normalize('NFC').replace(LINK_UNSAFE, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+|[. ]+$/g, '').trim()

/** the call app, lowercased (teams, zoom, chrome for Meet); manual for a recording started by hand */
export function sourceOf(m: Pick<Meeting, 'app' | 'source'>): string {
  if (m.app) return m.app.trim().toLowerCase().replace(/\s+/g, '-')
  return m.source === 'audio-file' ? 'audio-file' : 'manual'
}

/**
 * Everyone known to have been in the meeting, once each (case aside), in the order first seen: its people (calendar,
 * call names and the person's own edits all land there), then anyone the transcript names on the other side.
 */
export function meetingPeople(m: Pick<Meeting, 'attendees'>, segments: Segment[]): string[] {
  const seen = new Set<string>(), out: string[] = []
  const add = (name: string | null | undefined) => {
    const n = name?.replace(/\s+/g, ' ').trim()
    if (!n || seen.has(n.toLocaleLowerCase())) return
    seen.add(n.toLocaleLowerCase())
    out.push(n)
  }
  for (const a of m.attendees) add(a.name)
  for (const s of segments) if (s.track === 'them') add(s.speaker)
  return out
}

const pad = (n: number) => String(n).padStart(2, '0')
/** local time as Obsidian's date & time property reads it */
const localIso = (ms: number) => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}
/** a double-quoted YAML string: JSON's escaping is valid YAML */
const q = (s: string) => JSON.stringify(s)
const list = (key: string, items: string[]) => (items.length ? `${key}:\n${items.map((i) => `  - ${q(i)}`).join('\n')}` : `${key}: []`)

/** minutes recorded (pauses left out when known), or undefined while it is still going */
function minutes(m: Pick<Meeting, 'startedAt' | 'endedAt' | 'durationMs'>): number | undefined {
  const ms = m.durationMs ?? (m.endedAt != null ? m.endedAt - m.startedAt : undefined)
  return ms === undefined ? undefined : Math.max(0, Math.round(ms / 60_000))
}

/** The front matter, yogurt-id on its first line (idInFile reads it there) */
export function obsidianFrontMatter(m: Meeting, segments: Segment[], o: { folders?: string[]; tags?: string[]; /** which of the meeting's files (OBS-12) */ part?: string } = {}): string {
  const people = meetingPeople(m, segments).map(linkSafe).filter(Boolean).map((n) => `[[${n}]]`)
  const length = minutes(m)
  const lines = [
    `yogurt-id: ${m.id}`,
    `title: ${q(m.title)}`,
    `date: ${localIso(m.startedAt)}`,
    ...(length === undefined ? [] : [`duration: ${length}`]),
    list('attendees', people),
    `source: ${q(sourceOf(m))}`,
    ...(o.folders?.length ? [list('folders', o.folders)] : []),
    list('tags', o.tags ?? ['meeting']),
    ...(o.part ? [`part: ${o.part}`] : []),
  ]
  return `---\n${lines.join('\n')}\n---\n`
}
