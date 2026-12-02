import type { Tool } from './harness'
import { clockTools, meetingTools, type MeetingToolDeps } from './tools'

/**
 * Which of Ask's tools are on (Settings, HAR-40) and what Ask is told about itself (HAR-41): its model, today, its
 * tools exactly, and what it can't do, so it stops claiming a web search or a code runner it never had. Prompts go
 * to the model and are never translated.
 */

/** as kept in settings.json; a missing switch is its default */
export type AskToolSettings = { meetings: boolean }
export const askToolSettings = (s: { askTools?: Partial<Record<keyof AskToolSettings, unknown>> }): AskToolSettings => ({
  meetings: s.askTools?.meetings !== false,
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

export type ToolParts = { meetings(): Tool[]; clock(): Tool[] }

/** the tools that are on and the system message that goes with them; undefined when every tool is off */
export function askToolbox(o: { settings: AskToolSettings; parts: ToolParts; model: string; now: number; timeZone: string }): { tools: Tool[]; system: string } | undefined {
  if (!o.settings.meetings) return undefined
  const tools = [...o.parts.meetings(), ...o.parts.clock()]
  const system = [
    whoYouAre({ model: o.model, now: o.now, timeZone: o.timeZone, tools: tools.map((t) => t.name) }),
    '',
    'Using the tools:',
    '- What you were given may already answer the question: then answer without tools.',
    '- Otherwise search, list or read meetings until you can answer, then answer. Dates are days like 2026-11-24; work out "last week" from today.',
    '- A tool result that starts with "Error:" says what to fix: fix it and call again, or answer from what you have.',
    '- Cite what you found by its [number], as with the parts you were given. Never cite a number you were not given.',
  ].join('\n')
  return { tools, system }
}

/** what Ask needs to know to give its model tools: only an external model has a name (built in, Ask is as it was) */
export type AskToolDeps = { settings(): AskToolSettings; model(): string | undefined; region(): string; timeZone(): string }

/**
 * For one question: the toolbox (undefined with every tool off) and, for a prompt without tools, the line saying who
 * Ask is. Nothing at all for the built-in model.
 */
export function forQuestion(d: Omit<MeetingToolDeps, 'now' | 'timeZone' | 'cite'>, t: AskToolDeps | undefined, now: number, cite?: MeetingToolDeps['cite']): { box?: { tools: Tool[]; system: string }; about?: string } {
  const model = t?.model()
  if (!t || !model) return {}
  const timeZone = t.timeZone()
  const box = askToolbox({
    settings: t.settings(), model, now, timeZone,
    parts: { meetings: () => meetingTools({ ...d, now: () => now, timeZone, cite }), clock: () => clockTools({ now: () => now, timeZone, region: t.region() }) },
  })
  return { box, about: whoYouAre({ model, now, timeZone, tools: [] }) }
}
