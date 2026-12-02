import type { Tool } from './harness'
import { clockTools, meetingTools, type MeetingToolDeps } from './tools'
import { memoryTools, type AskMemory, type MemoryWrite } from './memory'
import type { ProposalView } from './writes'

/**
 * Which of Ask's tools are on (Settings, HAR-40) and what Ask is told about itself (HAR-41): its model, today, its
 * tools exactly, and what it can't do, so it stops claiming a web search or a code runner it never had. Prompts go
 * to the model and are never translated.
 */

/** as kept in settings.json; a missing switch is its default */
export type AskToolSettings = { meetings: boolean; memory: boolean }
export const askToolSettings = (s: { askTools?: Partial<Record<keyof AskToolSettings, unknown>> }): AskToolSettings => ({
  meetings: s.askTools?.meetings !== false,
  memory: s.askTools?.memory !== false,
})

/** the instructions and every tool's definition together, at most (HAR-10; pi's four tools take under 1000) */
export const TOOLBOX_TOKENS = 1500

const today = (now: number, timeZone: string) => new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }).format(now)

/** what Ask can't do, whatever is on (until web search and the shell are there) */
const CANNOT = "You can't search the web, you can't run commands, and you can't read or change files outside Yogurt."

/** the model, the day and the tools: a line for any prompt */
export function whoYouAre(o: { model: string; now: number; timeZone: string; tools: string[] }): string {
  return [
    `You run on the model ${o.model}, on a server on this computer. Today is ${today(o.now, o.timeZone)} (time zone ${o.timeZone}).`,
    o.tools.length ? `Your tools: ${o.tools.join(', ')}. You have no others.` : 'You have no tools.',
    CANNOT,
    'Asked what model you are or what you can do, answer from this.',
  ].join(' ')
}

export type ToolParts = { meetings(): Tool[]; clock(): Tool[]; memory?(): Tool[]; /** edit_notes, write_obsidian: proposals the person applies (HAR-31 to HAR-35) */ writes?(): Tool[] }

/** the tools that are on and the system message that goes with them; undefined when every tool is off */
export function askToolbox(o: { settings: AskToolSettings; parts: ToolParts; model: string; now: number; timeZone: string }): { tools: Tool[]; system: string } | undefined {
  const memory = o.settings.memory && o.parts.memory ? o.parts.memory() : []
  if (!o.settings.meetings && !memory.length) return undefined
  const writes = o.settings.meetings && o.parts.writes ? o.parts.writes() : []
  const tools = [...(o.settings.meetings ? o.parts.meetings() : []), ...writes, ...memory, ...o.parts.clock()]
  const system = [
    whoYouAre({ model: o.model, now: o.now, timeZone: o.timeZone, tools: tools.map((t) => t.name) }),
    '',
    'Using the tools:',
    '- If what you were given answers the question, answer without tools; otherwise use them until you can.',
    '- Dates are days like 2026-11-24; work out "last week" from today.',
    ...(writes.length ? ['- Changes to notes or Obsidian are only proposed; the person applies them. Propose one only when asked, and say so.'] : []),
    ...(memory.length ? ['- Search memory when a person or project may have come up before. Save a fact only when told one worth keeping. Never save passwords, keys or codes.'] : []),
    '- A result starting "Error:" says what to fix.',
    '- Cite what you found by its [number]; never a number you were not given.',
  ].join('\n')
  return { tools, system }
}

/** what Ask needs to know to give its model tools: only an external model has a name (built in, Ask is as it was) */
export type AskToolDeps = { settings(): AskToolSettings; model(): string | undefined; region(): string; timeZone(): string
  /** Ask's memory and its undo (HAR-18 to HAR-21) */
  memory?: { store: AskMemory; record(w: MemoryWrite): string }
  /** the write tools, proposing through onPropose (HAR-31 to HAR-35) */
  writes?: (onPropose: (p: ProposalView) => void) => Tool[] }
/** a memory write as Ask shows it under the answer: the key undoes it */
export type MemoryLine = { key: string; kind: MemoryWrite['kind']; text: string }

/**
 * For one question: the toolbox (undefined with every tool off) and, for a prompt without tools, the line saying who
 * Ask is. Nothing at all for the built-in model.
 */
export function forQuestion(d: Omit<MeetingToolDeps, 'now' | 'timeZone' | 'cite'>, t: AskToolDeps | undefined, now: number, cite?: MeetingToolDeps['cite'],
  o: { source?: string; onMemory?: (line: MemoryLine) => void; onPropose?: (p: ProposalView) => void } = {}): { box?: { tools: Tool[]; system: string }; about?: string } {
  const model = t?.model()
  if (!t || !model) return {}
  const timeZone = t.timeZone()
  const box = askToolbox({
    settings: t.settings(), model, now, timeZone,
    parts: {
      meetings: () => meetingTools({ ...d, now: () => now, timeZone, cite }), clock: () => clockTools({ now: () => now, timeZone, region: t.region() }),
      ...(t.writes ? { writes: () => t.writes!((p) => o.onPropose?.(p)) } : {}),
      ...(t.memory ? { memory: () => memoryTools(t.memory!.store, (w) => o.onMemory?.({ key: t.memory!.record(w), kind: w.kind, text: w.entry.text }), o.source ?? 'Ask') } : {}),
    },
  })
  return { box, about: whoYouAre({ model, now, timeZone, tools: [] }) }
}
