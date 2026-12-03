import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hookExternalLlm } from '../src/main/externalLlmIpc'
import { loadSettings } from '../src/main/settings'
import { ApprovalCard, MemoryLines, ProposalCard, ToolSteps } from '../src/renderer/src/components/AskToolSteps'
import { MemoryList } from '../src/renderer/src/components/AskMemorySettings'
import { ExternalLlmForm, type ExternalLlmFormProps } from '../src/renderer/src/components/ExternalLlm'
import type { ExternalLlmView } from '../src/shared/externalLlm'
import { stepText } from '../src/shared/askStep'

// specs/004-ask-tools: Settings → Local AI server → Ask's tools, and the steps Ask shows
const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(el).replace(/<!-- -->/g, '').replace(/&#x27;/g, "'").replace(/&amp;/g, '&')

describe('the switch', () => {
  let dir: string, file: string, handlers: Map<string, (e: unknown, ...a: unknown[]) => unknown>
  const ipc = { handle: (ch: string, f: (e: unknown, ...a: unknown[]) => unknown) => { handlers.set(ch, f) } }
  const call = (ch: string, ...a: unknown[]) => handlers.get(ch)!({}, ...a)
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'yogurt-asktools-s-')); file = join(dir, 'settings.json'); handlers = new Map() })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('HAR-40: reading meetings is on by default, turns off and on at once (no restart), and ignores anything malformed', async () => {
    hookExternalLlm({ file, env: {}, inUse: undefined, lastError: () => null, relaunch: () => true, ipc })
    expect(((await call('external-llm:get')) as ExternalLlmView).askTools).toEqual({ meetings: true, memory: true, web: false, ipLocation: false, webKey: false, shell: true, shellAllow: ['date', 'cal', 'bc', 'expr', 'uptime', 'uname', 'echo'], docker: false })
    const off = await call('external-llm:ask-tools', { meetings: false }) as ExternalLlmView
    expect(off.askTools).toMatchObject({ meetings: false, memory: true })
    expect(off.restartNeeded).toBe(false)
    expect(loadSettings(file).askTools).toEqual({ meetings: false })
    await call('external-llm:ask-tools', { meetings: 'no', wizard: true })
    expect(loadSettings(file).askTools).toEqual({ meetings: false })
    await call('external-llm:ask-tools', { meetings: true, memory: false })
    expect(loadSettings(file).askTools).toEqual({ meetings: true, memory: false })
  })
  it('HAR-23: the web search key is saved on this computer and never sent back to the window; the environment can give it instead', async () => {
    hookExternalLlm({ file, env: {}, inUse: undefined, lastError: () => null, relaunch: () => true, ipc })
    const v = await call('external-llm:ask-tools', { web: true, webKey: 'typed-brave-key' }) as ExternalLlmView
    expect(v.askTools).toMatchObject({ web: true, webKey: true })
    expect(JSON.stringify(v)).not.toContain('typed-brave-key')
    expect(loadSettings(file).webSearch).toEqual({ apiKey: 'typed-brave-key' })
    expect((await call('external-llm:ask-tools', { removeWebKey: true }) as ExternalLlmView).askTools.webKey).toBe(false)
    handlers = new Map()
    hookExternalLlm({ file, env: { YOGURT_BRAVE_API_KEY: 'from-env' }, inUse: undefined, lastError: () => null, relaunch: () => true, ipc })
    expect(((await call('external-llm:get')) as ExternalLlmView).askTools.webKey).toBe(true)
  })
  it('HAR-28: the shell and its allowlist are saved; a list with anything but plain command names is refused', async () => {
    const pulls: string[] = []
    hookExternalLlm({ file, env: {}, inUse: undefined, lastError: () => null, relaunch: () => true, ipc, docker: { ready: () => true, pull: () => { pulls.push('pull') } } })
    expect(((await call('external-llm:get')) as ExternalLlmView).askTools.docker).toBe(true)
    await call('external-llm:ask-tools', { shell: false })
    expect(loadSettings(file).askTools).toEqual({ shell: false })
    await call('external-llm:ask-tools', { shell: true })
    expect(pulls).toEqual(['pull'])
    await call('external-llm:ask-tools', { shellAllow: 'date, cal ls' })
    expect(loadSettings(file).askTools?.shellAllow).toEqual(['date', 'cal', 'ls'])
    await call('external-llm:ask-tools', { shellAllow: 'date; rm' })
    expect(loadSettings(file).askTools?.shellAllow).toEqual(['date', 'cal', 'ls'])
  })
  it('HAR-17: the IP lookup turns on and off like the others', async () => {
    hookExternalLlm({ file, env: {}, inUse: undefined, lastError: () => null, relaunch: () => true, ipc })
    expect(((await call('external-llm:ask-tools', { ipLocation: true })) as ExternalLlmView).askTools.ipLocation).toBe(true)
    expect(loadSettings(file).askTools).toEqual({ ipLocation: true })
  })
})

describe('the form', () => {
  const view: ExternalLlmView = { enabled: true, baseUrl: 'http://127.0.0.1:1234/v1', liveModel: 'small', afterModel: '', hasKey: true, keyFromEnv: false, restartNeeded: false, lastError: null, askTools: { meetings: true, memory: true, web: false, ipLocation: false, webKey: false, shell: true, shellAllow: ['date', 'cal', 'bc', 'expr', 'uptime', 'uname', 'echo'], docker: true } }
  const noop = () => {}
  const props = (over: Partial<ExternalLlmFormProps> = {}): ExternalLlmFormProps => ({
    view, form: { enabled: true, baseUrl: view.baseUrl, key: '', liveModel: 'small', afterModel: '' }, models: [], busy: false, test: null, problem: null, restartRefused: false,
    onChange: noop, onTest: noop, onSave: noop, onRemoveKey: noop, onRestart: noop, onAskTools: noop, ...over,
  })
  it('HAR-40: has the switch for reading meetings, showing what is saved', () => {
    const out = html(createElement(ExternalLlmForm, props()))
    expect(out).toContain("Ask's tools")
    expect(out).toMatch(/data-testid="ask-tools-meetings"[^>]*aria-checked="true"|aria-checked="true"[^>]*data-testid="ask-tools-meetings"/)
    expect(out).toContain('Let Ask search and read your meetings')
    const offed = html(createElement(ExternalLlmForm, props({ view: { ...view, askTools: { ...view.askTools, meetings: false } } })))
    expect(offed).toMatch(/data-testid="ask-tools-meetings"[^>]*aria-checked="false"|aria-checked="false"[^>]*data-testid="ask-tools-meetings"/)
  })
  it('HAR-40: memory has its own switch, and its list shows while it is on', () => {
    const out = html(createElement(ExternalLlmForm, props()))
    expect(out).toMatch(/data-testid="ask-tools-memory"[^>]*aria-checked="true"|aria-checked="true"[^>]*data-testid="ask-tools-memory"/)
    expect(out).toContain('Let Ask remember facts between conversations')
    expect(out).toContain('data-testid="ask-memory"')
    expect(html(createElement(ExternalLlmForm, props({ view: { ...view, askTools: { ...view.askTools, memory: false } } })))).not.toContain('data-testid="ask-memory"')
  })
  it('HAR-40: web search is off, and with it on asks for the Brave key without showing a saved one', () => {
    const out = html(createElement(ExternalLlmForm, props()))
    expect(out).toMatch(/data-testid="ask-tools-web"[^>]*aria-checked="false"|aria-checked="false"[^>]*data-testid="ask-tools-web"/)
    expect(out).not.toContain('data-testid="ask-tools-web-key"')
    const on = html(createElement(ExternalLlmForm, props({ view: { ...view, askTools: { ...view.askTools, web: true, webKey: true } } })))
    expect(on).toContain('data-testid="ask-tools-web-key"')
    expect(on).toContain('type="password"')
    expect(on).toContain('Only the search words leave this computer')
  })
  it('HAR-29: the shell switch, its allowlist, and a word when Docker is missing', () => {
    const out = html(createElement(ExternalLlmForm, props()))
    expect(out).toMatch(/data-testid="ask-tools-shell"[^>]*aria-checked="true"|aria-checked="true"[^>]*data-testid="ask-tools-shell"/)
    expect(out).toContain('value="date cal bc expr uptime uname echo"')
    expect(out).not.toContain('needs Docker')
    expect(html(createElement(ExternalLlmForm, props({ view: { ...view, askTools: { ...view.askTools, docker: false } } })))).toContain('needs Docker')
  })
  it('HAR-17: the IP lookup switch says it sends the IP address to a service', () => {
    const out = html(createElement(ExternalLlmForm, props()))
    expect(out).toMatch(/data-testid="ask-tools-ip"[^>]*aria-checked="false"|aria-checked="false"[^>]*data-testid="ask-tools-ip"/)
    expect(out).toContain('sends your IP address to ipinfo.io')
  })
  it('HAR-40: with the server off there are no tool switches', () => {
    expect(html(createElement(ExternalLlmForm, props({ form: { ...props().form, enabled: false } })))).not.toContain('ask-tools-meetings')
  })
})

describe('the steps', () => {
  it('HAR-39: a tool step shows its own line while it runs', () => {
    expect(stepText({ kind: 'tool', label: 'Searching meetings: logistics' }, 0)).toBe('Searching meetings: logistics')
    expect(stepText({ kind: 'tool', label: 'Searching meetings: logistics' }, 5)).toBe('Searching meetings: logistics')
  })
  it('HAR-39: after the answer the steps fold away, and open to show each one', () => {
    const out = html(createElement(ToolSteps, { steps: ['Searching meetings: logistics', 'Checking the time'] }))
    expect(out).toMatch(/^<details[^>]*data-testid="chat-tool-steps"/)
    expect(out).not.toMatch(/<details[^>]* open/)
    expect(out).toContain('2 steps')
    expect(out).toContain('<li>Searching meetings: logistics</li>')
    expect(out).toContain('<li>Checking the time</li>')
    expect(html(createElement(ToolSteps, { steps: [] }))).toBe('')
  })
  it('HAR-19: each memory write shows under the answer with Undo, and says when it was undone', () => {
    const out = html(createElement(MemoryLines, { lines: [{ key: 'm1', kind: 'saved', text: 'Giulia prefers email' }, { key: 'm2', kind: 'forgot', text: 'Old fact' }], undone: new Set(['m2']), onUndo: () => {} }))
    expect(out).toContain('Remembered: Giulia prefers email')
    expect(out).toContain('Forgot: Old fact')
    expect(out).toMatch(/data-testid="memory-undo"[^>]*>Undo</)
    expect(out).toContain('Undone')
    expect(out.match(/data-testid="memory-undo"/g)).toHaveLength(1)
  })
})

describe('Settings → Memory', () => {
  const entries = [
    { id: 2, text: 'Helix renews in March', about: 'Helix', createdAt: 1, updatedAt: 2, source: null },
    { id: 1, text: 'Giulia prefers email', about: 'Giulia Conti', createdAt: 1, updatedAt: 1, source: null },
  ]
  const noop = () => {}
  const list = (over: Partial<Parameters<typeof MemoryList>[0]> = {}) => html(createElement(MemoryList, { entries, query: '', editing: null, draft: '', busy: false, onQuery: noop, onEdit: noop, onDraft: noop, onSave: noop, onCancel: noop, onRemove: noop, onClear: noop, ...over }))
  it('HAR-20: lists every entry with whom it is about, with search, edit, delete and clear all', () => {
    const out = list()
    expect(out).toContain('Helix renews in March')
    expect(out).toContain('Giulia Conti')
    for (const id of ['ask-memory-search', 'ask-memory-edit', 'ask-memory-remove', 'ask-memory-clear']) expect(out).toContain(`data-testid="${id}"`)
    expect(out.match(/data-testid="ask-memory-entry"/g)).toHaveLength(2)
  })
  it('HAR-20: editing an entry shows its text in a field with Save and Cancel', () => {
    const out = list({ editing: 1, draft: 'Giulia prefers email, never calls' })
    expect(out).toContain('value="Giulia prefers email, never calls"')
    expect(out).toContain('data-testid="ask-memory-save"')
  })
  it('HAR-20: says when nothing is remembered', () => {
    const out = list({ entries: [] })
    expect(out).toContain('Nothing remembered yet.')
    expect(out).not.toContain('data-testid="ask-memory-clear"')
  })
})

describe('a proposed change', () => {
  const p = { key: 'w1', kind: 'notes' as const, title: 'Q1 logistics pilot', before: '## Decisions\n- Pilot starts 17 March', after: '## Decisions\n- Pilot starts 24 March' }
  const card = (state: 'proposed' | 'applied' | 'discarded' | 'undone', problem?: string) => html(createElement(ProposalCard, { p, state, problem, onApply: () => {}, onDiscard: () => {}, onUndo: () => {} }))
  it('HAR-34: shows what changes, line by line, with Apply and Discard', () => {
    const out = card('proposed')
    expect(out).toContain('Q1 logistics pilot')
    expect(out).toMatch(/data-kind="removed"[^>]*>- Pilot starts 17 March/)
    expect(out).toMatch(/data-kind="added"[^>]*>- Pilot starts 24 March/)
    expect(out).toContain('data-testid="proposal-apply"')
    expect(out).toContain('data-testid="proposal-discard"')
    expect(out).not.toContain('data-testid="proposal-undo"')
  })
  it('HAR-51: the title says which notes of which meeting', () => {
    const titled = (side: 'mine' | 'enhanced') => html(createElement(ProposalCard, { p: { ...p, side }, state: 'proposed', onApply: () => {}, onDiscard: () => {}, onUndo: () => {} }))
    expect(titled('mine')).toContain('Suggested change to My notes of Q1 logistics pilot')
    expect(titled('enhanced')).toContain('Suggested change to the summary of Q1 logistics pilot')
  })
  it('HAR-34: once applied it can be undone; discarded or undone it says so', () => {
    expect(card('applied')).toContain('data-testid="proposal-undo"')
    expect(card('applied')).not.toContain('data-testid="proposal-apply"')
    expect(card('discarded')).toContain('Discarded')
    expect(card('undone')).toContain('Undone')
  })
  it('HAR-34: says why an apply did not happen', () => {
    expect(card('proposed', 'changed')).toContain('changed since')
  })
})

describe('asking to run a command', () => {
  it('HAR-29: shows the whole command with Run and Don\'t run', () => {
    const out = html(createElement(ApprovalCard, { a: { key: 'a1', kind: 'shell', text: 'echo 2+2 | bc', state: 'pending' }, onAnswer: () => {} }))
    expect(out).toContain('Ask wants to run: echo 2+2 | bc')
    expect(out).toMatch(/data-testid="approval-allow"[^>]*>Run</)
    expect(out).toMatch(/data-testid="approval-deny"[^>]*>Don’t run</)
  })
})
