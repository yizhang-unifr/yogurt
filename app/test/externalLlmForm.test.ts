import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { ExternalLlmForm, type ExternalLlmFormProps } from '../src/renderer/src/components/ExternalLlm'
import { problemText, type ExternalLlmView } from '../src/shared/externalLlm'
import { setLanguage } from '../src/shared/i18n'

// specs/001-local-llm, LLM-16 to LLM-20: Settings → Local AI server, rendered without a browser

const view: ExternalLlmView = { enabled: true, baseUrl: 'http://127.0.0.1:1234/v1', liveModel: 'small', afterModel: '', hasKey: true, keyFromEnv: false, restartNeeded: false, lastError: null, askTools: { meetings: true, memory: false, web: false, ipLocation: false, webKey: false, shell: false, shellAllow: [], docker: false } }
const noop = () => {}
const props = (over: Partial<ExternalLlmFormProps> = {}): ExternalLlmFormProps => ({
  view, form: { enabled: true, baseUrl: view.baseUrl, key: '', liveModel: 'small', afterModel: '' }, models: [], busy: false, test: null, problem: null, restartRefused: false,
  onChange: noop, onTest: noop, onSave: noop, onRemoveKey: noop, onRestart: noop, onAskTools: noop, ...over,
})
const html = (p: ExternalLlmFormProps) => renderToStaticMarkup(createElement(ExternalLlmForm, p)).replace(/<!-- -->/g, '').replace(/&#x27;/g, "'").replace(/&amp;/g, '&')
afterEach(() => setLanguage('en'))

describe('Local AI server', () => {
  it('LLM-16: has the switch, the address, the key, both models, Test connection and Save', () => {
    const out = html(props())
    for (const id of ['external-llm-toggle', 'external-llm-url', 'external-llm-key', 'external-llm-live', 'external-llm-after', 'external-llm-test', 'external-llm-save']) expect(out).toContain(`data-testid="${id}"`)
    expect(out).toContain('Local AI server')
    expect(out).toContain('type="password"')
    expect(out).toContain('Same as while recording')
  })
  it('LLM-16: offers the server’s models, and the saved ones before a test', () => {
    expect(html(props())).toContain('<option value="small" selected="">small</option>')
    const out = html(props({ models: ['big', 'small'], form: { ...props().form, afterModel: 'big' } }))
    expect(out).toContain('<option value="big"')
    expect(out).toMatch(/<option value="big" selected="">big<\/option>/)
  })
  it('LLM-17: says what a test found', () => {
    expect(html(props({ test: { ok: true, models: ['a'] } }))).toContain('Connected')
    expect(html(props({ test: { ok: false, problem: 'unauthorized' } }))).toContain(problemText('unauthorized'))
  })
  it('LLM-18: shows that a key is saved, or where it comes from, never the key', () => {
    const out = html(props())
    expect(out).toContain('A key is saved. Type a new one to replace it.')
    expect(out).toContain('data-testid="external-llm-remove-key"')
    expect(out).toMatch(/data-testid="external-llm-key"[^>]*value=""/)
    expect(html(props({ view: { ...view, keyFromEnv: true } }))).toContain('The key comes from YOGURT_LLM_API_KEY.')
    expect(html(props({ view: { ...view, hasKey: false } }))).not.toContain('external-llm-remove-key')
  })
  it('LLM-19: says why a save was refused, and offers a restart when one is needed', () => {
    expect(html(props({ problem: 'not-local' }))).toContain(problemText('not-local'))
    const restart = html(props({ view: { ...view, restartNeeded: true } }))
    expect(restart).toContain('Restart Yogurt to use the new settings.')
    expect(restart).toContain('data-testid="external-llm-restart"')
    expect(html(props({ view: { ...view, restartNeeded: true }, restartRefused: true }))).toContain('Yogurt can’t restart while recording.')
    expect(html(props())).not.toContain('external-llm-restart')
  })
  it('LLM-20: shows the last failure and when it was', () => {
    const at = new Date(2026, 11, 1, 9, 30).getTime()
    const out = html(props({ view: { ...view, lastError: { kind: 'unreachable', at } } }))
    expect(out).toContain(problemText('unreachable'))
    expect(out).toContain(new Date(at).toLocaleTimeString('en', { hour: 'numeric', minute: '2-digit' }))
  })
  it('LLM-16: hides the details while it is off', () => {
    const out = html(props({ form: { ...props().form, enabled: false } }))
    expect(out).toContain('data-testid="external-llm-toggle"')
    expect(out).not.toContain('data-testid="external-llm-url"')
    expect(out).toContain('data-testid="external-llm-save"')
  })
  it('LLM-16: shows in the interface language', () => {
    setLanguage('zh-CN')
    expect(html(props())).not.toContain('Local AI server')
  })
})
