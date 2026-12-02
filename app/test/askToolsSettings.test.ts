import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hookExternalLlm } from '../src/main/externalLlmIpc'
import { loadSettings } from '../src/main/settings'
import { ToolSteps } from '../src/renderer/src/components/AskToolSteps'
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
    expect(((await call('external-llm:get')) as ExternalLlmView).askTools).toEqual({ meetings: true })
    const off = await call('external-llm:ask-tools', { meetings: false }) as ExternalLlmView
    expect(off.askTools).toEqual({ meetings: false })
    expect(off.restartNeeded).toBe(false)
    expect(loadSettings(file).askTools).toEqual({ meetings: false })
    await call('external-llm:ask-tools', { meetings: 'no', shell: true })
    expect(loadSettings(file).askTools).toEqual({ meetings: false })
    await call('external-llm:ask-tools', { meetings: true })
    expect(loadSettings(file).askTools).toEqual({ meetings: true })
  })
})

describe('the form', () => {
  const view: ExternalLlmView = { enabled: true, baseUrl: 'http://127.0.0.1:1234/v1', liveModel: 'small', afterModel: '', hasKey: true, keyFromEnv: false, restartNeeded: false, lastError: null, askTools: { meetings: true } }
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
    const offed = html(createElement(ExternalLlmForm, props({ view: { ...view, askTools: { meetings: false } } })))
    expect(offed).toMatch(/data-testid="ask-tools-meetings"[^>]*aria-checked="false"|aria-checked="false"[^>]*data-testid="ask-tools-meetings"/)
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
})
