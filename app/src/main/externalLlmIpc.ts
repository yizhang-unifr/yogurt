import { ipcMain } from 'electron'
import type { ExternalLlmInput, ExternalLlmProblem, ExternalLlmSave, ExternalLlmTest, ExternalLlmView, RemoteLlmErrorKind } from '../shared/externalLlm'
import { externalLlmSetting, listModels, onThisComputer, RemoteLlmError, type ExternalLlm, type ExternalLlmSettings } from './remoteEngine'
import { loadSettings, updateSettings, type Settings } from './settings'
import { askToolSettings, COMMAND_NAME } from './ask/toolbox'

/**
 * Settings → Local AI server (specs/001-local-llm, LLM-16 to LLM-20). Main checks everything the window sends, and the
 * key goes one way only: in from the window, out to the server, never back.
 */

/** what registers the handlers: ipcMain, or a stand-in in tests */
type Ipc = { handle(channel: string, listener: (event: unknown, ...args: any[]) => unknown): void }

export type LastLlmError = { kind: RemoteLlmErrorKind; at: number } | null

const same = (a: ExternalLlm | undefined, b: ExternalLlm | undefined) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

export function externalLlmView(s: Pick<Settings, 'externalLlm' | 'askTools' | 'webSearch'>, env: Record<string, string | undefined>, inUse: ExternalLlm | undefined, lastError: LastLlmError, docker = false): ExternalLlmView {
  const x = s.externalLlm ?? {}
  const keyFromEnv = !!env.YOGURT_LLM_API_KEY
  return {
    enabled: !!x.enabled, baseUrl: x.baseUrl ?? '', liveModel: x.liveModel ?? '', afterModel: x.afterModel ?? '',
    hasKey: keyFromEnv || !!x.apiKey, keyFromEnv,
    restartNeeded: !same(externalLlmSetting(s, env), inUse),
    lastError,
    askTools: { ...askToolSettings(s), webKey: !!env.YOGURT_BRAVE_API_KEY || !!s.webSearch?.apiKey, docker },
  }
}

const str = (v: unknown): v is string => typeof v === 'string'

/** what to save, or why not */
export function applyExternalLlm(current: ExternalLlmSettings | undefined, input: unknown): { ok: true; next: ExternalLlmSettings } | { ok: false; problem: ExternalLlmProblem } {
  const i = input as Partial<ExternalLlmInput> | null
  if (!i || typeof i !== 'object' || typeof i.enabled !== 'boolean' || !str(i.baseUrl) || !str(i.liveModel) || !str(i.afterModel)
    || (i.key !== undefined && !str(i.key)) || (i.removeKey !== undefined && typeof i.removeKey !== 'boolean')) return { ok: false, problem: 'invalid' }
  const baseUrl = i.baseUrl.trim().replace(/\/+$/, '')
  if (baseUrl && !onThisComputer(baseUrl)) return { ok: false, problem: 'not-local' }
  if (i.enabled && !baseUrl) return { ok: false, problem: 'not-local' }
  if (i.enabled && !i.liveModel.trim()) return { ok: false, problem: 'no-model' }
  const key = i.key?.trim() ? i.key.trim() : i.removeKey ? undefined : current?.apiKey
  const next: ExternalLlmSettings = { ...current, enabled: i.enabled, baseUrl, liveModel: i.liveModel.trim(), afterModel: i.afterModel.trim() || undefined }
  if (key) next.apiKey = key
  else delete next.apiKey
  return { ok: true, next }
}

/** the server's models, sorted, or what went wrong; nothing is sent to an address off this computer */
export async function testExternalLlm(baseUrl: unknown, apiKey: string, fetchFn?: typeof fetch): Promise<ExternalLlmTest> {
  if (!str(baseUrl) || !onThisComputer(baseUrl.trim())) return { ok: false, problem: 'not-local' }
  try {
    return { ok: true, models: (await listModels(baseUrl.trim(), apiKey, fetchFn)).sort((a, b) => a.localeCompare(b)) }
  } catch (e) {
    return { ok: false, problem: e instanceof RemoteLlmError ? e.kind : 'unreachable' }
  }
}

export function hookExternalLlm(d: { file: string; env: Record<string, string | undefined>
  /** what this run uses (read at launch) */
  inUse: ExternalLlm | undefined
  lastError: () => LastLlmError
  /** false when Yogurt can't restart now (recording) */
  relaunch: () => boolean
  ipc?: Ipc; fetch?: typeof fetch
  /** whether Docker answers (for the shell, HAR-30), and fetching the shell's image once it is turned on */
  docker?: { ready(): boolean; pull(): void } }) {
  const ipc: Ipc = d.ipc ?? ipcMain
  const view = () => externalLlmView(loadSettings(d.file), d.env, d.inUse, d.lastError(), d.docker?.ready() ?? false)
  ipc.handle('external-llm:get', () => view())
  ipc.handle('external-llm:test', (_e, input: unknown) => {
    const i = (input ?? {}) as { baseUrl?: unknown; key?: unknown }
    const typed = str(i.key) ? i.key.trim() : ''
    return testExternalLlm(i.baseUrl, typed || d.env.YOGURT_LLM_API_KEY || loadSettings(d.file).externalLlm?.apiKey || '', d.fetch)
  })
  ipc.handle('external-llm:save', (_e, input: unknown): ExternalLlmSave => {
    const r = applyExternalLlm(loadSettings(d.file).externalLlm, input)
    if (!r.ok) return r
    updateSettings(d.file, { externalLlm: r.next })
    return { ok: true, view: view() }
  })
  ipc.handle('external-llm:restart', () => d.relaunch())
  // Ask's tools (specs/004-ask-tools, HAR-40): read for each question, so saved at once; only known switches, only true or false
  ipc.handle('external-llm:ask-tools', (_e, input: unknown) => {
    const i = (input ?? {}) as Record<string, unknown>
    for (const k of ['meetings', 'memory', 'web', 'ipLocation', 'shell'] as const) if (typeof i[k] === 'boolean') updateSettings(d.file, { askTools: { ...loadSettings(d.file).askTools, [k]: i[k] } })
    if (i.shell === true) d.docker?.pull()
    // the allowlist: plain command names only, or nothing changes (HAR-28)
    if (typeof i.shellAllow === 'string') {
      const names = i.shellAllow.split(/[\s,]+/).filter(Boolean)
      if (names.length <= 40 && names.every((n) => COMMAND_NAME.test(n))) updateSettings(d.file, { askTools: { ...loadSettings(d.file).askTools, shellAllow: names } })
    }
    // the web search key goes one way: in from the window, never back (HAR-23)
    if (typeof i.webKey === 'string' && i.webKey.trim()) updateSettings(d.file, { webSearch: { apiKey: i.webKey.trim().slice(0, 500) } })
    if (i.removeWebKey === true) updateSettings(d.file, { webSearch: undefined })
    return view()
  })
}
