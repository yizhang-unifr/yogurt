/**
 * How a summary does against what a sample meeting is known to contain (specs/001-local-llm, LLM-23). A rough,
 * objective check beside reading the notes: a fact counts when any of its spellings appears; an action only when the
 * "## Next steps" section has a line naming the person and the task.
 */

export type Expectations = {
  /** each fact as the spellings that count for it; the first names it in the report */
  facts: string[][]
  actions: Array<{ who: string; what: string[] }>
  /** what must not be there: small talk, made-up names */
  forbid: string[]
}
type Tally = { found: number; total: number; missing: string[] }
export type NotesScore = { facts: Tally; actions: Tally; forbidden: string[] }

const has = (text: string, s: string) => text.includes(s.toLowerCase())

/** the lines under "## Next steps", up to the next heading */
function nextSteps(md: string): string[] {
  const lines = md.split('\n')
  const at = lines.findIndex((l) => /^##\s+next steps\s*$/i.test(l.trim()))
  if (at < 0) return []
  const rest = lines.slice(at + 1)
  const end = rest.findIndex((l) => /^#{1,6}\s/.test(l.trim()))
  return (end < 0 ? rest : rest.slice(0, end)).map((l) => l.toLowerCase())
}

export function scoreNotes(md: string, e: Expectations): NotesScore {
  const text = md.toLowerCase()
  const missingFacts = e.facts.filter((spellings) => !spellings.some((s) => has(text, s))).map((s) => s[0])
  const steps = nextSteps(md)
  const missingActions = e.actions.filter((a) => !steps.some((l) => has(l, a.who) && a.what.some((w) => has(l, w)))).map((a) => `${a.who}: ${a.what[0]}`)
  return {
    facts: { found: e.facts.length - missingFacts.length, total: e.facts.length, missing: missingFacts },
    actions: { found: e.actions.length - missingActions.length, total: e.actions.length, missing: missingActions },
    forbidden: e.forbid.filter((f) => has(text, f)),
  }
}
