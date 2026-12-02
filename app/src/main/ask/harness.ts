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
  for (let round = 0; ; round++) {
    if (o.signal.aborted) throw stopped()
    const final = full || round >= maxRounds || !specs.length
    let wrote = false
    const r = await o.turn({ messages, tools: specs, final, ...(o.maxTokens ? { maxTokens: o.maxTokens } : {}) }, (t) => { wrote = true; o.onToken(t) }, o.signal)
    if (final || !r.calls.length) return r.text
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
