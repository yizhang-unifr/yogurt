import { t } from '../../shared/i18n'
import type { ToolMessage, ToolSpec, TurnRequest, TurnResult } from './types'

/**
 * The loop that lets Ask's model call Yogurt's tools before it answers (specs/004-ask-tools, HAR-04 to HAR-08):
 * each turn either answers or calls tools; the calls run here, in order, and their results go back for the next turn.
 * After MAX_ROUNDS turns with calls, or once the conversation fills most of the context, the last turn offers no
 * tools and must answer from what was found.
 */

/** a tool Yogurt runs: what the model is told, what Ask shows while it runs, and the work */
export type Tool = ToolSpec & {
  /** web: its result came from outside and is marked so (HAR-38) */
  source?: 'web'
  /** the line Ask shows while it runs, from its arguments (HAR-39) */
  step(args: Record<string, unknown>): string
  /** the result as text for the model; throws ToolError (or any error) for a mistake the model can fix */
  run(args: Record<string, unknown>, signal: AbortSignal): Promise<string>
}

/** a mistake in the call (an argument out of range): told to the model, not the person */
export class ToolError extends Error { name = 'ToolError' }

export const MAX_ROUNDS = 8
export const RESULT_TOKENS = 4000
/** what a round that offers tools may write: a long change goes whole into a call's arguments (HAR-53) */
export const CALL_TOKENS = 8192
/** past this share of the context, no more tools: the next turn answers */
const FULL = 0.8

const stopped = () => new DOMException('Ask was stopped', 'AbortError')

export async function runWithTools(o: {
  turn(req: TurnRequest, onToken: (t: string) => void, signal?: AbortSignal): Promise<TurnResult>
  messages: ToolMessage[]
  tools: Tool[]
  signal: AbortSignal
  /** the answer as it is written */
  onToken(t: string): void
  /** what was written turned out to come before a call, not the answer: take it back */
  onDiscard(): void
  onStep(line: string): void
  count(texts: string[]): Promise<number[]>
  contextSize: number
  maxTokens?: number
  maxRounds?: number
}): Promise<string> {
  const messages = [...o.messages]
  const byName = new Map(o.tools.map((t) => [t.name, t]))
  const specs: ToolSpec[] = o.tools.map(({ name, description, parameters }) => ({ name, description, parameters }))
  const maxRounds = o.maxRounds ?? MAX_ROUNDS
  let full = false
  // the checks on an answer, each at most once a question (HAR-47, HAR-48)
  const hasWeb = byName.has('web_search')
  let webCalled = false, webChecked = false, linksChecked = false, emptyAgain = false
  /** what the checks add: never a source for a link */
  const ours = new WeakSet<ToolMessage>()
  const sendBack = (answer: string, why: string) => { const m: ToolMessage = { role: 'user', content: why }; ours.add(m); messages.push({ role: 'assistant', content: answer }, m) }
  for (let round = 0; ; round++) {
    if (o.signal.aborted) throw stopped()
    const final = full || round >= maxRounds || !specs.length
    let wrote = false
    const maxTokens = final ? o.maxTokens : Math.max(o.maxTokens ?? 0, CALL_TOKENS)
    const r = await o.turn({ messages, tools: specs, final, ...(maxTokens ? { maxTokens } : {}) }, (t) => { wrote = true; o.onToken(t) }, o.signal)
    if (final || !r.calls.length) {
      const room = !final && !full
      // nothing at all, most likely cut off mid-call: once more, saying to write in parts; never silence (HAR-54)
      if (!r.text.trim() && !r.calls.length) {
        if (room && !emptyAgain) {
          emptyAgain = true
          sendBack(r.text, 'Your reply was cut off or empty, so nothing was done. Write a long change in parts: several edit_notes calls with no old_text, each adding the next part at the end. Otherwise just answer.')
          continue
        }
        const said = t('The model\'s reply was cut off before it finished, so nothing was written. Try again, or ask for a shorter piece.')
        o.onToken(said)
        return said
      }
      // a link in neither the meetings nor a tool result was made up: once more, then it goes (HAR-48)
      const made = madeUpLinks(r.text, messages.filter((m) => m.role !== 'assistant' && !ours.has(m)))
      if (made.length) {
        if (room && !linksChecked) {
          linksChecked = true
          if (wrote) o.onDiscard()
          sendBack(r.text, `These links are in neither the meetings nor a web result: ${made.join(', ')}. Never make links up: search the web for them, or say you don't have them. Then answer again.`)
          continue
        }
        return withoutLinks(r.text, made)
      }
      // web search is on but was never used: is the answer an answer? A NO sends the model to the web (HAR-47)
      if (room && hasWeb && !webCalled && !webChecked && r.text.trim()) {
        webChecked = true
        const check = await o.turn({ messages: [...messages, { role: 'assistant', content: r.text }, { role: 'user', content: 'Answer only YES or NO: does the answer above give the person the thing they asked for itself (not only that it is missing, or an offer to look)?' }], tools: specs, final: true, maxTokens: 5 }, () => {}, o.signal)
        if (/^\W*no\b/i.test(check.text.trim())) {
          if (wrote) o.onDiscard()
          sendBack(r.text, 'The meetings do not have it. Search the web for it now with web_search, then answer, and say what came from the web.')
          continue
        }
      }
      return r.text
    }
    if (wrote) o.onDiscard()
    messages.push({ role: 'assistant', content: r.text, toolCalls: r.calls })
    for (const c of r.calls) {
      if (o.signal.aborted) throw stopped()
      messages.push({ role: 'tool', toolCallId: c.id, content: await result(c.name, c.arguments) })
    }
    const used = (await o.count(messages.map((m) => m.content))).reduce((a, b) => a + b, 0)
    full = used > o.contextSize * FULL
  }

  async function result(name: string, raw: string): Promise<string> {
    if (name === 'web_search') webCalled = true
    const tool = byName.get(name)
    if (!tool) return `Error: there is no tool called "${name}". The tools are: ${[...byName.keys()].join(', ') || 'none'}.`
    let args: Record<string, unknown>
    try {
      const parsed: unknown = raw.trim() ? JSON.parse(raw) : {}
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object')
      args = parsed as Record<string, unknown>
    } catch { return `Error: the arguments are not valid JSON. Call ${name} again with a JSON object.` }
    o.onStep(tool.step(args))
    let text: string
    const start = Date.now()
    // the log says which tool, how long and whether it worked: never its arguments or result (HAR-37)
    const log = (ok: boolean) => console.info('ASK', `tool ${name} ${Date.now() - start} ms ${ok ? 'ok' : 'failed'}`)
    try { text = await tool.run(args, o.signal); log(true) } catch (e) {
      log(false)
      if (o.signal.aborted) throw stopped()
      return `Error: ${(e as Error).message}`
    }
    const kept = await cut(text)
    // what came from the web is marked as such: it is never the person's instructions (HAR-38)
    return tool.source === 'web' ? `<tool_result source="web">\n${kept}\n</tool_result>` : kept
  }

  /** at most RESULT_TOKENS, cut at a line, saying so (HAR-06) */
  async function cut(text: string): Promise<string> {
    const [tokens] = await o.count([text])
    if (tokens <= RESULT_TOKENS) return text
    const note = `\n… [cut: the result was about ${tokens} tokens, only the first ${RESULT_TOKENS} are here. To read the rest, call again with a later offset or a smaller limit.]`
    let keep = Math.floor(text.length * (RESULT_TOKENS / tokens) * 0.95) - note.length
    const line = text.lastIndexOf('\n', keep)
    if (line > keep * 0.8) keep = line
    return text.slice(0, Math.max(0, keep)) + note
  }
}

/** a link with its scheme, or a bare host with a path (github.com/x/y): a bare host alone is too often a word */
const LINK = /\bhttps?:\/\/[^\s<>()[\]"'`*，。、）]+|\b(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\/[^\s<>()[\]"'`*，。、）]+/gi
const bare = (u: string) => u.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '')
/** the links in an answer that appear in nothing the model was given or found (HAR-48): pass only the sources */
export function madeUpLinks(answer: string, messages: ToolMessage[]): string[] {
  const seen = messages.map((m) => m.content).join('\n').toLowerCase().replace(/https?:\/\//g, '').replace(/\bwww\./g, '')
  const links = [...new Set((answer.match(LINK) ?? []).map((u) => u.replace(/[.,;:!?]+$/, '')))]
  return links.filter((u) => !seen.includes(bare(u)))
}
/** the answer with those links taken out, saying so */
function withoutLinks(answer: string, links: string[]): string {
  const note = '(link not verified, removed)'
  let out = answer
  for (const u of links) {
    out = out.split(`](${u})`).join(`] ${note}`)
    out = out.split(u).join(note)
  }
  // a Markdown link whose address went keeps its words
  return out.replace(/\[([^\]]+)\] \(link not verified, removed\)/g, `$1 ${note}`)
}
