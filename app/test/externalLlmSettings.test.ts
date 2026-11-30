import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyExternalLlm, externalLlmView, hookExternalLlm, testExternalLlm } from '../src/main/externalLlmIpc'
import { RemoteEngine } from '../src/main/remoteEngine'
import { loadSettings, updateSettings } from '../src/main/settings'
import type { Engine } from '../src/main/engine'

// specs/001-local-llm, LLM-16 to LLM-20: the settings behind Settings → Local AI server. Keys here are made up.

const models = (ids: string[]) => new Response(JSON.stringify({ data: ids.map((id) => ({ id })) }), { status: 200 })
const saved = { enabled: true, baseUrl: 'http://127.0.0.1:1234/v1', apiKey: 'saved-key', liveModel: 'small', afterModel: 'big' }

describe('the view', () => {
  it('LLM-18: says a key is saved, or comes from the environment, never what it is', () => {
    const v = externalLlmView({ externalLlm: saved }, {}, undefined, null)
    expect(v).toMatchObject({ enabled: true, baseUrl: saved.baseUrl, liveModel: 'small', afterModel: 'big', hasKey: true, keyFromEnv: false })
    expect(JSON.stringify(v)).not.toContain('saved-key')
    expect(externalLlmView({ externalLlm: { ...saved, apiKey: undefined } }, { YOGURT_LLM_API_KEY: 'env-key' }, undefined, null)).toMatchObject({ hasKey: true, keyFromEnv: true })
    expect(JSON.stringify(externalLlmView({}, { YOGURT_LLM_API_KEY: 'env-key' }, undefined, null))).not.toContain('env-key')
  })
  it('LLM-19: asks for a restart only while what is saved differs from what is in use', () => {
    const inUse = { baseUrl: saved.baseUrl, apiKey: 'saved-key', liveModel: 'small', afterModel: 'big', contextSize: 65536 }
    expect(externalLlmView({ externalLlm: saved }, {}, inUse, null).restartNeeded).toBe(false)
    expect(externalLlmView({ externalLlm: { ...saved, liveModel: 'other' } }, {}, inUse, null).restartNeeded).toBe(true)
    expect(externalLlmView({ externalLlm: { ...saved, enabled: false } }, {}, inUse, null).restartNeeded).toBe(true)
    expect(externalLlmView({}, {}, undefined, null).restartNeeded).toBe(false)
  })
  it('LLM-20: carries the last failure', () => {
    expect(externalLlmView({}, {}, undefined, { kind: 'unreachable', at: 5 }).lastError).toEqual({ kind: 'unreachable', at: 5 })
  })
})

describe('saving', () => {
  const input = { enabled: true, baseUrl: 'http://localhost:1234/v1', liveModel: 'small', afterModel: '' }
  it('LLM-19: keeps a server on this computer with a model while recording', () => {
    expect(applyExternalLlm(undefined, { ...input, key: 'new-key' })).toEqual({ ok: true, next: { enabled: true, baseUrl: 'http://localhost:1234/v1', apiKey: 'new-key', liveModel: 'small', afterModel: undefined } })
  })
  it('LLM-19: refuses another computer, a missing model and anything malformed', () => {
    expect(applyExternalLlm(undefined, { ...input, baseUrl: 'http://10.0.0.5:1234/v1' })).toEqual({ ok: false, problem: 'not-local' })
    expect(applyExternalLlm(undefined, { ...input, liveModel: ' ' })).toEqual({ ok: false, problem: 'no-model' })
    expect(applyExternalLlm(undefined, null)).toEqual({ ok: false, problem: 'invalid' })
    expect(applyExternalLlm(undefined, { ...input, enabled: 'yes' })).toEqual({ ok: false, problem: 'invalid' })
  })
  it('LLM-19: turning it off needs no model, and keeps what was filled in', () => {
    expect(applyExternalLlm(saved, { ...input, enabled: false, liveModel: '' })).toMatchObject({ ok: true, next: { enabled: false, apiKey: 'saved-key' } })
  })
  it('LLM-18: an empty key field keeps the saved key; Remove takes it away', () => {
    expect(applyExternalLlm(saved, { ...input, key: '' })).toMatchObject({ ok: true, next: { apiKey: 'saved-key' } })
    expect(applyExternalLlm(saved, input)).toMatchObject({ ok: true, next: { apiKey: 'saved-key' } })
    const removed = applyExternalLlm(saved, { ...input, removeKey: true })
    expect(removed.ok && 'apiKey' in removed.next).toBe(false)
  })
})

describe('testing the connection', () => {
  it('LLM-17: lists the server’s models with the key', async () => {
    const f = vi.fn(async () => models(['b', 'a']))
    expect(await testExternalLlm('http://127.0.0.1:1234/v1/', 'k', f)).toEqual({ ok: true, models: ['a', 'b'] })
    expect(f).toHaveBeenCalledWith('http://127.0.0.1:1234/v1/models', expect.objectContaining({ headers: { authorization: 'Bearer k' } }))
  })
  it('LLM-17: names what went wrong', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await testExternalLlm('http://127.0.0.1:1/v1', '', async () => { throw new TypeError('fetch failed') })).toEqual({ ok: false, problem: 'unreachable' })
    expect(await testExternalLlm('http://127.0.0.1:1/v1', '', async () => new Response('', { status: 401 }))).toEqual({ ok: false, problem: 'unauthorized' })
    expect(await testExternalLlm('http://127.0.0.1:1/v1', '', async () => new Response('', { status: 500 }))).toEqual({ ok: false, problem: 'server' })
    const never = vi.fn()
    expect(await testExternalLlm('https://api.example.com/v1', '', never)).toEqual({ ok: false, problem: 'not-local' })
    expect(never).not.toHaveBeenCalled()
  })
})

describe('the IPC handlers', () => {
  let dir: string, file: string, handlers: Map<string, (e: unknown, ...a: unknown[]) => unknown>
  const ipc = { handle: (ch: string, f: (e: unknown, ...a: unknown[]) => unknown) => { handlers.set(ch, f) } }
  const call = (ch: string, ...a: unknown[]) => handlers.get(ch)!({}, ...a)
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'yogurt-llm-')); file = join(dir, 'settings.json'); handlers = new Map() })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); vi.restoreAllMocks() })

  it('LLM-17: a test without a new key uses the saved one', async () => {
    updateSettings(file, { externalLlm: saved })
    const f = vi.fn(async () => models(['small']))
    hookExternalLlm({ file, env: {}, inUse: undefined, lastError: () => null, relaunch: () => true, ipc, fetch: f })
    await call('external-llm:test', { baseUrl: saved.baseUrl, key: '' })
    expect(f).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ headers: { authorization: 'Bearer saved-key' } }))
  })
  it('LLM-19: saves to settings.json and answers with the view, never the key', async () => {
    hookExternalLlm({ file, env: {}, inUse: undefined, lastError: () => null, relaunch: () => true, ipc })
    const r = await call('external-llm:save', { enabled: true, baseUrl: 'http://127.0.0.1:1234/v1', liveModel: 'small', afterModel: 'big', key: 'typed-key' }) as { ok: boolean; view: unknown }
    expect(r.ok).toBe(true)
    expect(JSON.stringify(r)).not.toContain('typed-key')
    expect(loadSettings(file).externalLlm).toMatchObject({ apiKey: 'typed-key', liveModel: 'small' })
    expect(r.view).toMatchObject({ restartNeeded: true, hasKey: true })
  })
  it('LLM-19: a refused save leaves settings.json alone', async () => {
    updateSettings(file, { externalLlm: saved })
    hookExternalLlm({ file, env: {}, inUse: undefined, lastError: () => null, relaunch: () => true, ipc })
    expect(await call('external-llm:save', { enabled: true, baseUrl: 'http://example.com/v1', liveModel: 'x', afterModel: '' })).toEqual({ ok: false, problem: 'not-local' })
    expect(JSON.parse(readFileSync(file, 'utf8')).externalLlm).toEqual(saved)
  })
  it('LLM-19: restarts when it can, and says so when recording', async () => {
    const relaunch = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false)
    hookExternalLlm({ file, env: {}, inUse: undefined, lastError: () => null, relaunch, ipc })
    expect(await call('external-llm:restart')).toBe(true)
    expect(await call('external-llm:restart')).toBe(false)
  })
})

describe('the last failure', () => {
  it('LLM-20: the engine reports a failure and clears it after a success', async () => {
    const reports: unknown[] = []
    const local = { onExit: () => {}, dispose: () => {} } as unknown as Engine
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    let fail = true
    const f = vi.fn(async (url: string) => {
      if (url.endsWith('/models')) return models(['m'])
      if (fail) return new Response('', { status: 500 })
      return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }) as unknown as typeof fetch
    const e = new RemoteEngine({ baseUrl: 'http://127.0.0.1:1/v1', apiKey: '', local, fetch: f, report: (r) => reports.push(r) })
    await e.load('m')
    await e.chat({ messages: [{ role: 'user', content: 'hi' }] }, () => {}).catch(() => {})
    fail = false
    await e.chat({ messages: [{ role: 'user', content: 'hi' }] }, () => {})
    expect(reports).toEqual([{ ok: false, kind: 'server' }, { ok: true }])
  })
})
