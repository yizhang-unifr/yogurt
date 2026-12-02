import { useEffect, useState } from 'react'
import { language, t } from '../../../shared/i18n'
import { problemText, type ExternalLlmProblem, type ExternalLlmTest, type ExternalLlmView } from '../../../shared/externalLlm'
import { ChevronDown } from './Icons'
import { LoadingContent } from './LoadingContent'
import { SettingsToggle } from './SettingsToggle'
import { AskMemorySettings } from './AskMemorySettings'

/**
 * Settings → Recording & notes → Local AI server (specs/001-local-llm, LLM-16 to LLM-20): summaries and answers from a
 * model on an OpenAI-compatible server on this computer. The key field only ever sends a new key; the saved one stays in main.
 */

export type ExternalLlmFields = { enabled: boolean; baseUrl: string; key: string; liveModel: string; afterModel: string }
export type ExternalLlmFormProps = {
  view: ExternalLlmView; form: ExternalLlmFields
  /** from the last successful test */
  models: string[]
  busy: boolean
  test: ExternalLlmTest | null
  /** why the last save was refused */
  problem: ExternalLlmProblem | null
  restartRefused: boolean
  onChange(next: ExternalLlmFields): void
  onTest(): void; onSave(): void; onRemoveKey(): void; onRestart(): void
  /** Ask's tools on or off: saved at once (specs/004-ask-tools, HAR-40) */
  onAskTools(patch: Parameters<Window['yogurt']['externalLlm']['askTools']>[0]): void
}

const fieldsOf = (v: ExternalLlmView): ExternalLlmFields => ({ enabled: v.enabled, baseUrl: v.baseUrl, key: '', liveModel: v.liveModel, afterModel: v.afterModel })

export function ExternalLlm() {
  const [view, setView] = useState<ExternalLlmView>()
  const [form, setForm] = useState<ExternalLlmFields>()
  const [models, setModels] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [test, setTest] = useState<ExternalLlmTest | null>(null)
  const [problem, setProblem] = useState<ExternalLlmProblem | null>(null)
  const [restartRefused, setRestartRefused] = useState(false)
  useEffect(() => { void window.yogurt.externalLlm.get().then((v) => { setView(v); setForm(fieldsOf(v)) }) }, [])

  const run = async (f: () => Promise<void>) => {
    setBusy(true)
    try { await f() } catch { setProblem('invalid') } finally { setBusy(false) }
  }
  const save = (removeKey = false) => form && run(async () => {
    const r = await window.yogurt.externalLlm.save({ enabled: form.enabled, baseUrl: form.baseUrl, liveModel: form.liveModel, afterModel: form.afterModel, ...(form.key.trim() ? { key: form.key } : {}), ...(removeKey ? { removeKey } : {}) })
    if (!r.ok) { setProblem(r.problem); return }
    setProblem(null); setView(r.view); setForm({ ...form, key: '' })
  })
  return (
    <LoadingContent pending={!view || !form}>
      {view && form && <ExternalLlmForm view={view} form={form} models={models} busy={busy} test={test} problem={problem} restartRefused={restartRefused}
        onChange={(next) => { setForm(next); setProblem(null) }}
        onTest={() => run(async () => {
          const r = await window.yogurt.externalLlm.test({ baseUrl: form.baseUrl, ...(form.key.trim() ? { key: form.key } : {}) })
          setTest(r)
          if (r.ok) setModels(r.models)
        })}
        onSave={() => save()}
        onRemoveKey={() => save(true)}
        onRestart={() => run(async () => setRestartRefused(!(await window.yogurt.externalLlm.restart())))}
        onAskTools={(patch) => run(async () => setView(await window.yogurt.externalLlm.askTools(patch)))} />}
    </LoadingContent>
  )
}

/** the models to offer: the server's, and whatever is saved even before a test */
const choices = (models: string[], ...saved: string[]) => [...new Set([...models, ...saved.filter(Boolean)])]

export function ExternalLlmForm(p: ExternalLlmFormProps) {
  const { view, form } = p
  const set = (patch: Partial<ExternalLlmFields>) => p.onChange({ ...form, ...patch })
  const options = choices(p.models, form.liveModel, form.afterModel)
  const lastAt = view.lastError && new Date(view.lastError.at).toLocaleTimeString(language(), { hour: 'numeric', minute: '2-digit' })
  return (
    <div data-testid="external-llm" className="settings-group">
      <div className="settings-row">
        <div className="settings-row-copy">
          <label htmlFor="external-llm-toggle" className="settings-label">{t('Local AI server')}</label>
          <p id="external-llm-description" className="settings-description">{t('Write summaries and answers with a model on an OpenAI-compatible server on this computer.')}</p>
        </div>
        <SettingsToggle id="external-llm-toggle" data-testid="external-llm-toggle" role="switch" aria-checked={form.enabled} aria-describedby="external-llm-description"
          disabled={p.busy} className="settings-toggle" onClick={() => set({ enabled: !form.enabled })}><span className="settings-toggle-knob" /></SettingsToggle>
      </div>
      {form.enabled && <>
        <div className="settings-row">
          <div className="settings-row-copy"><label htmlFor="external-llm-url" className="settings-label">{t('Server address')}</label></div>
          <input id="external-llm-url" data-testid="external-llm-url" value={form.baseUrl} placeholder="http://127.0.0.1:8080/v1" spellCheck={false} autoComplete="off"
            onChange={(e) => set({ baseUrl: e.target.value })} className="settings-name-field" />
        </div>
        <div className="settings-row">
          <div className="settings-row-copy">
            <label htmlFor="external-llm-key" className="settings-label">{t('API key')}</label>
            {view.keyFromEnv ? <p className="settings-description">{t('The key comes from YOGURT_LLM_API_KEY.')}</p>
              : view.hasKey && <p className="settings-description">{t('A key is saved. Type a new one to replace it.')}</p>}
          </div>
          <input id="external-llm-key" data-testid="external-llm-key" type="password" value={form.key} spellCheck={false} autoComplete="off"
            onChange={(e) => set({ key: e.target.value })} className="settings-name-field" />
          {view.hasKey && !view.keyFromEnv && <button type="button" data-testid="external-llm-remove-key" disabled={p.busy} onClick={p.onRemoveKey} className="workspace-button settings-action">{t('Remove')}</button>}
        </div>
        {([['external-llm-live', t('Model while recording'), form.liveModel, (v: string) => set({ liveModel: v }), null],
          ['external-llm-after', t('Model after the call'), form.afterModel, (v: string) => set({ afterModel: v }), t('Same as while recording')]] as const).map(([id, label, value, change, same]) => (
          <div key={id} className="settings-row">
            <div className="settings-row-copy"><label htmlFor={id} className="settings-label">{label}</label></div>
            <span className="settings-select-wrap">
              <select id={id} data-testid={id} value={value} disabled={p.busy} onChange={(e) => change(e.target.value)} className="settings-select">
                {same !== null ? <option value="">{same}</option> : !value && <option value="" />}
                {options.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
              <ChevronDown size={14} aria-hidden="true" />
            </span>
          </div>
        ))}
      </>}
      <div className="settings-row">
        <div className="settings-row-copy" role="status">
          {p.test && <p data-testid="external-llm-test-result" className="settings-description">{p.test.ok ? t('Connected') : problemText(p.test.problem)}</p>}
          {p.problem && <p data-testid="external-llm-problem" role="alert" className="settings-description">{problemText(p.problem)}</p>}
          {view.lastError && <p data-testid="external-llm-last-error" className="settings-description">{t('Last error at {time}: {problem}', { time: lastAt!, problem: problemText(view.lastError.kind) })}</p>}
          {view.restartNeeded && <p className="settings-description">{p.restartRefused ? t('Yogurt can’t restart while recording.') : t('Restart Yogurt to use the new settings.')}</p>}
        </div>
        {form.enabled && <button type="button" data-testid="external-llm-test" disabled={p.busy || !form.baseUrl.trim()} onClick={p.onTest} className="workspace-button settings-action">{t('Test connection')}</button>}
        <button type="button" data-testid="external-llm-save" disabled={p.busy} onClick={p.onSave} className="workspace-button settings-action">{t('Save')}</button>
        {view.restartNeeded && <button type="button" data-testid="external-llm-restart" disabled={p.busy} onClick={p.onRestart} className="workspace-button settings-action primary">{t('Restart Yogurt')}</button>}
      </div>
      {form.enabled && <div className="settings-row">
        <div className="settings-row-copy">
          <label htmlFor="ask-tools-meetings" className="settings-label">{t("Ask's tools")}</label>
          <p id="ask-tools-meetings-description" className="settings-description">{t('Let Ask search and read your meetings, and check the date and time, before it answers. Nothing leaves this computer.')}</p>
        </div>
        <SettingsToggle id="ask-tools-meetings" data-testid="ask-tools-meetings" role="switch" aria-checked={view.askTools.meetings} aria-describedby="ask-tools-meetings-description"
          aria-label={t('Let Ask search and read your meetings')} disabled={p.busy} className="settings-toggle" onClick={() => p.onAskTools({ meetings: !view.askTools.meetings })}><span className="settings-toggle-knob" /></SettingsToggle>
      </div>}
      {form.enabled && <div className="settings-row">
        <div className="settings-row-copy">
          <label htmlFor="ask-tools-memory" className="settings-label">{t('Let Ask remember facts between conversations')}</label>
          <p id="ask-tools-memory-description" className="settings-description">{t('Ask keeps short facts you tell it, on this computer. Each one shows under the answer, with Undo.')}</p>
        </div>
        <SettingsToggle id="ask-tools-memory" data-testid="ask-tools-memory" role="switch" aria-checked={view.askTools.memory} aria-describedby="ask-tools-memory-description"
          disabled={p.busy} className="settings-toggle" onClick={() => p.onAskTools({ memory: !view.askTools.memory })}><span className="settings-toggle-knob" /></SettingsToggle>
      </div>}
      {form.enabled && view.askTools.memory && <AskMemorySettings />}
      {form.enabled && <div className="settings-row">
        <div className="settings-row-copy">
          <label htmlFor="ask-tools-web" className="settings-label">{t('Let Ask search the web')}</label>
          <p id="ask-tools-web-description" className="settings-description">{t('Uses the Brave Search API with your key. Only the search words leave this computer, and Ask shows each search.')}</p>
        </div>
        <SettingsToggle id="ask-tools-web" data-testid="ask-tools-web" role="switch" aria-checked={view.askTools.web} aria-describedby="ask-tools-web-description"
          disabled={p.busy} className="settings-toggle" onClick={() => p.onAskTools({ web: !view.askTools.web })}><span className="settings-toggle-knob" /></SettingsToggle>
      </div>}
      {form.enabled && view.askTools.web && <WebKeyRow hasKey={view.askTools.webKey} busy={p.busy} onSave={(webKey) => p.onAskTools({ webKey })} onRemove={() => p.onAskTools({ removeWebKey: true })} />}
      {form.enabled && <div className="settings-row">
        <div className="settings-row-copy">
          <label htmlFor="ask-tools-shell" className="settings-label">{t('Let Ask run commands')}</label>
          <p id="ask-tools-shell-description" className="settings-description">{view.askTools.docker
            ? t('In a Docker container with no network and none of your files. Commands on the list run at once; Ask asks before any other.')
            : t('The shell needs Docker, which isn’t running on this computer.')}</p>
        </div>
        <SettingsToggle id="ask-tools-shell" data-testid="ask-tools-shell" role="switch" aria-checked={view.askTools.shell} aria-describedby="ask-tools-shell-description"
          disabled={p.busy} className="settings-toggle" onClick={() => p.onAskTools({ shell: !view.askTools.shell })}><span className="settings-toggle-knob" /></SettingsToggle>
      </div>}
      {form.enabled && view.askTools.shell && <ShellAllowRow allow={view.askTools.shellAllow} busy={p.busy} onSave={(shellAllow) => p.onAskTools({ shellAllow })} />}
      {form.enabled && <div className="settings-row">
        <div className="settings-row-copy">
          <label htmlFor="ask-tools-ip" className="settings-label">{t('Look up location from IP address')}</label>
          <p id="ask-tools-ip-description" className="settings-description">{t('For questions like the weather: sends your IP address to ipinfo.io, at most once an hour.')}</p>
        </div>
        <SettingsToggle id="ask-tools-ip" data-testid="ask-tools-ip" role="switch" aria-checked={view.askTools.ipLocation} aria-describedby="ask-tools-ip-description"
          disabled={p.busy} className="settings-toggle" onClick={() => p.onAskTools({ ipLocation: !view.askTools.ipLocation })}><span className="settings-toggle-knob" /></SettingsToggle>
      </div>}
    </div>
  )
}

/** the Brave Search key: typed in and sent once, never shown again (HAR-23) */
function WebKeyRow({ hasKey, busy, onSave, onRemove }: { hasKey: boolean; busy: boolean; onSave(key: string): void; onRemove(): void }) {
  const [key, setKey] = useState('')
  return <div className="settings-row">
    <div className="settings-row-copy">
      <label htmlFor="ask-tools-web-key" className="settings-label">{t('Brave Search API key')}</label>
      {hasKey && <p className="settings-description">{t('A key is saved. Type a new one to replace it.')}</p>}
    </div>
    <input id="ask-tools-web-key" data-testid="ask-tools-web-key" type="password" value={key} spellCheck={false} autoComplete="off" onChange={(e) => setKey(e.target.value)} className="settings-name-field" />
    <button type="button" data-testid="ask-tools-web-key-save" disabled={busy || !key.trim()} onClick={() => { onSave(key); setKey('') }} className="workspace-button settings-action">{t('Save')}</button>
    {hasKey && <button type="button" data-testid="ask-tools-web-key-remove" disabled={busy} onClick={onRemove} className="workspace-button settings-action">{t('Remove')}</button>}
  </div>
}

/** the commands that run without asking: plain names, separated by spaces (HAR-28) */
function ShellAllowRow({ allow, busy, onSave }: { allow: string[]; busy: boolean; onSave(list: string): void }) {
  const [text, setText] = useState(allow.join(' '))
  return <div className="settings-row">
    <div className="settings-row-copy"><label htmlFor="ask-tools-shell-allow" className="settings-label">{t('Commands that run without asking')}</label></div>
    <input id="ask-tools-shell-allow" data-testid="ask-tools-shell-allow" value={text} spellCheck={false} autoComplete="off" onChange={(e) => setText(e.target.value)} className="settings-name-field" />
    <button type="button" data-testid="ask-tools-shell-allow-save" disabled={busy || text.trim() === allow.join(' ')} onClick={() => onSave(text)} className="workspace-button settings-action">{t('Save')}</button>
  </div>
}
