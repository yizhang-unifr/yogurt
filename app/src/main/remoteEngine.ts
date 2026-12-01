import { streamCleaner } from '../engine/control'
import type { EngineMessage } from '../shared/engine-protocol'
import type { RemoteLlmErrorKind } from '../shared/externalLlm'
import type { ChatRequest, Engine } from './engine'

/**
 * The notes model behind an OpenAI-compatible server on this computer (specs/001-local-llm), in place of the one
 * node-llama-cpp runs. Summaries, titles and answers go to the server; embeddings for search stay with the local
 * engine. The server may switch models on demand, so the first word can take a while.
 */

export type ExternalLlm = { baseUrl: string; apiKey: string; liveModel: string; afterModel?: string; contextSize: number }
/** as kept in settings.json, only on this computer */
export type ExternalLlmSettings = { enabled?: boolean; baseUrl?: string; apiKey?: string; liveModel?: string; afterModel?: string; contextSize?: number }

export const DEFAULT_REMOTE_CONTEXT = 65536

/** the server to use, or undefined when it is off or not filled in. YOGURT_LLM_API_KEY wins over the saved key. */
export function externalLlmSetting(s: { externalLlm?: ExternalLlmSettings }, env: Record<string, string | undefined>): ExternalLlm | undefined {
  const x = s.externalLlm
  if (!x?.enabled || !x.baseUrl?.trim() || !x.liveModel?.trim()) return undefined
  const baseUrl = x.baseUrl.trim().replace(/\/+$/, '')
  if (!onThisComputer(baseUrl)) { console.warn('external LLM: off, only a server on this computer is used (127.0.0.1, localhost or ::1)'); return undefined }
  return {
    baseUrl,
    apiKey: env.YOGURT_LLM_API_KEY ?? x.apiKey ?? '',
    liveModel: x.liveModel.trim(),
    afterModel: x.afterModel?.trim() || undefined,
    contextSize: x.contextSize && x.contextSize > 0 ? x.contextSize : DEFAULT_REMOTE_CONTEXT,
  }
}

/** meeting text never leaves the computer: only a loopback address is accepted (LLM-15) */
export function onThisComputer(baseUrl: string): boolean {
  let u: URL
  try { u = new URL(baseUrl) } catch { return false }
  return (u.protocol === 'http:' || u.protocol === 'https:') && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)
}

/** while recording the live model; after the call the after-call one, or the live one when none is set */
export const modelForPhase = (x: ExternalLlm, recording: boolean): string => (recording ? x.liveModel : x.afterModel ?? x.liveModel)

/** idle whisper and parakeet servers go before a model is (re)loaded: always with an external model (LLM-13), else on a small Mac */
export const releasesSpeechBeforeLoad = (external: boolean, smallMacReleases: boolean): boolean => external || smallMacReleases

export type { RemoteLlmErrorKind }
export class RemoteLlmError extends Error {
  name = 'RemoteLlmError'
  constructor(public kind: RemoteLlmErrorKind, detail: string) { super(`external LLM: ${kind} (${detail})`) }
}

/** never the key, the prompt or what the server said: only what went wrong */
const fail = (kind: RemoteLlmErrorKind, detail: string): RemoteLlmError => {
  const e = new RemoteLlmError(kind, detail)
  console.warn(e.message)
  return e
}
const kindOf = (status: number): RemoteLlmErrorKind => (status === 401 || status === 403 ? 'unauthorized' : 'server')
const aborted = () => new DOMException('The notes job was stopped', 'AbortError')

const auth = (key: string): Record<string, string> => (key ? { authorization: `Bearer ${key}` } : {})

/** the models the server offers; a RemoteLlmError when it can't say */
export async function listModels(baseUrl: string, apiKey: string, fetchFn: typeof fetch = fetch): Promise<string[]> {
  let res: Response
  try { res = await fetchFn(`${baseUrl.replace(/\/+$/, '')}/models`, { headers: auth(apiKey), signal: AbortSignal.timeout(15_000) }) }
  catch (e) { throw fail('unreachable', (e as Error).name) }
  if (!res.ok) throw fail(kindOf(res.status), `HTTP ${res.status} listing models`)
  const data = ((await res.json().catch(() => ({}))) as { data?: Array<{ id?: unknown }> }).data
  return (Array.isArray(data) ? data : []).map((m) => m.id).filter((id): id is string => typeof id === 'string')
}

export class RemoteEngine implements Engine {
  readonly limits: { firstTokenMs: number; idleMs: number }
  private model: string | undefined
  private contextSize: number

  constructor(private o: { baseUrl: string; apiKey: string; local: Engine; contextSize?: number
    /** how long the first word may take (the server may be loading another model) */
    firstTokenMs?: number
    /** how long a reply may stall after that */
    idleMs?: number
    fetch?: typeof fetch
    /** each reply's outcome (a stopped job is neither): the last failure shows in Settings (LLM-20) */
    report?: (r: { ok: true } | { ok: false; kind: RemoteLlmErrorKind }) => void }) {
    this.limits = { firstTokenMs: o.firstTokenMs ?? 180_000, idleMs: o.idleMs ?? 60_000 }
    this.contextSize = o.contextSize ?? DEFAULT_REMOTE_CONTEXT
  }

  private get fetch() { return this.o.fetch ?? fetch }
  private headers(json = false): Record<string, string> {
    return { ...auth(this.o.apiKey), ...(json ? { 'content-type': 'application/json' } : {}) }
  }

  /** checks the server offers this model; the server loads it itself on the first request. The context is the configured one. */
  async load(model: string, _contextSize?: number, _minContext?: number): Promise<{ contextSize: number }> {
    const ids = await listModels(this.o.baseUrl, this.o.apiKey, this.fetch)
    if (!ids.includes(model)) throw fail('model-missing', `the server does not offer ${model}`)
    this.model = model
    return { contextSize: this.contextSize }
  }

  async unload(): Promise<void> { this.model = undefined }

  /** an estimate, only for splitting long meetings: about 3.5 characters a token, rounded up */
  async count(texts: string[]): Promise<number[]> { return texts.map((t) => Math.ceil(t.length / 3.5)) }

  /** nothing to read ahead into over HTTP */
  async preload(_messages: EngineMessage[]): Promise<number> { return 0 }

  async chat(req: ChatRequest, onToken: (text: string) => void, signal?: AbortSignal): Promise<string> {
    try {
      const text = await this.reply(req, onToken, signal)
      this.o.report?.({ ok: true })
      return text
    } catch (e) {
      if (e instanceof RemoteLlmError) this.o.report?.({ ok: false, kind: e.kind })
      throw e
    }
  }

  private async reply(req: ChatRequest, onToken: (text: string) => void, signal?: AbortSignal): Promise<string> {
    if (!this.model) throw new Error('No notes model loaded')
    if (signal?.aborted) throw aborted()
    const ctl = new AbortController()
    let timedOut = false
    let timer: NodeJS.Timeout | undefined
    const wait = (ms: number) => { clearTimeout(timer); timer = setTimeout(() => { timedOut = true; ctl.abort() }, ms) }
    const stop = () => ctl.abort()
    signal?.addEventListener('abort', stop, { once: true })
    const why = (e: unknown, what: string) => (signal?.aborted ? aborted() : timedOut ? fail('timeout', what) : e instanceof RemoteLlmError ? e : fail('unreachable', (e as Error).name))
    wait(this.limits.firstTokenMs)
    try {
      let res: Response
      try {
        res = await this.fetch(`${this.o.baseUrl}/chat/completions`, {
          method: 'POST', headers: this.headers(true), signal: ctl.signal,
          body: JSON.stringify({
            model: this.model, messages: req.messages, stream: true,
            ...(req.maxTokens ? { max_tokens: req.maxTokens } : {}),
            ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
            chat_template_kwargs: { enable_thinking: false },
            // a server may add tools of its own to every request (vMLX adds its MCP servers'): none (HAR-01)
            tool_choice: 'none',
          }),
        })
      } catch (e) { throw why(e, 'no reply') }
      if (!res.ok || !res.body) throw fail(kindOf(res.status), `HTTP ${res.status}`)

      const clean = streamCleaner()
      let text = ''
      const show = (s: string) => { if (s) { text += s; onToken(s) } }
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let pending = '', heard = false, done = false
      // tools the model called anyway: only their names, never their arguments (HAR-02)
      const called = new Set<string>()
      const note = (calls: unknown) => {
        if (Array.isArray(calls)) for (const c of calls as Array<{ function?: { name?: unknown } }>) if (typeof c?.function?.name === 'string' && c.function.name) called.add(c.function.name)
      }
      try {
        while (!done) {
          const { value, done: end } = await reader.read()
          if (end) break
          // anything at all, thinking included, shows the server is alive
          if (!heard) heard = true
          wait(this.limits.idleMs)
          pending += decoder.decode(value, { stream: true })
          const lines = pending.split('\n')
          pending = lines.pop()!
          for (const line of lines) {
            const data = line.startsWith('data:') ? line.slice(5).trim() : ''
            if (!data) continue
            if (data === '[DONE]') { done = true; break }
            let chunk: { choices?: Array<{ delta?: { content?: string | null; tool_calls?: unknown }; message?: { content?: string | null; tool_calls?: unknown } }> }
            try { chunk = JSON.parse(data) } catch { continue }
            const choice = chunk.choices?.[0]
            note(choice?.delta?.tool_calls); note(choice?.message?.tool_calls)
            // reasoning_content (thinking) is never shown
            const piece = choice?.delta?.content ?? choice?.message?.content
            if (piece) show(clean.push(piece))
          }
        }
      } catch (e) { throw why(e, heard ? 'the reply stalled' : 'no first word') }
      show(clean.end())
      // Yogurt offered no tools: a call is never run, and a reply that is only a call is no answer (HAR-02)
      if (called.size && !text.trim()) throw fail('unexpected-tool-call', `the model called ${[...called].join(', ')} instead of answering`)
      return text
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', stop)
    }
  }

  embed(modelPath: string, texts: string[]): Promise<number[][]> { return this.o.local.embed(modelPath, texts) }
  unloadEmbed(): Promise<void> { return this.o.local.unloadEmbed() }
  onExit(cb: () => void): void { this.o.local.onExit(cb) }
  dispose(): void { this.o.local.dispose() }
}
