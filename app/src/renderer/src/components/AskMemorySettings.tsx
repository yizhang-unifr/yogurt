import { useEffect, useState } from 'react'
import { t } from '../../../shared/i18n'

/**
 * Settings → Local AI server → Memory (specs/004-ask-tools, HAR-20): what Ask remembered, to search, edit, delete or
 * clear. MemoryList only draws; AskMemorySettings talks to main.
 */

export type MemoryEntryView = { id: number; text: string; about: string | null; createdAt: number; updatedAt: number; source: string | null }

export function MemoryList(p: {
  entries: MemoryEntryView[]; query: string; editing: number | null; draft: string; busy: boolean
  onQuery(q: string): void; onEdit(id: number): void; onDraft(text: string): void; onSave(): void; onCancel(): void; onRemove(id: number): void; onClear(): void
}) {
  return <div data-testid="ask-memory" className="settings-row ask-memory">
    <div className="settings-row-copy ask-memory-body">
      <label htmlFor="ask-memory-search" className="settings-label">{t('Memory')}</label>
      <input id="ask-memory-search" data-testid="ask-memory-search" type="search" value={p.query} placeholder={t('Search memory')} spellCheck={false}
        onChange={(e) => p.onQuery(e.target.value)} className="settings-name-field" />
      {p.entries.length ? <ul className="ask-memory-list">
        {p.entries.map((e) => <li key={e.id} data-testid="ask-memory-entry">
          {p.editing === e.id
            ? <><input data-testid="ask-memory-draft" value={p.draft} maxLength={500} onChange={(x) => p.onDraft(x.target.value)} className="settings-name-field" aria-label={t('Edit')} />
              <button type="button" data-testid="ask-memory-save" disabled={p.busy || !p.draft.trim()} onClick={p.onSave} className="workspace-button settings-action">{t('Save')}</button>
              <button type="button" onClick={p.onCancel} className="workspace-button settings-action">{t('Cancel')}</button></>
            : <><span className="ask-memory-text">{e.text}</span>{e.about && <span className="settings-description"> · {e.about}</span>}
              <button type="button" data-testid="ask-memory-edit" disabled={p.busy} onClick={() => p.onEdit(e.id)} className="text-action">{t('Edit')}</button>
              <button type="button" data-testid="ask-memory-remove" disabled={p.busy} onClick={() => p.onRemove(e.id)} className="text-action">{t('Delete')}</button></>}
        </li>)}
      </ul> : <p className="settings-description">{t('Nothing remembered yet.')}</p>}
      {p.entries.length > 0 && !p.query && <button type="button" data-testid="ask-memory-clear" disabled={p.busy} onClick={p.onClear} className="workspace-button settings-action">{t('Clear all')}</button>}
    </div>
  </div>
}

export function AskMemorySettings() {
  const [entries, setEntries] = useState<MemoryEntryView[]>([])
  const [query, setQuery] = useState('')
  const [editing, setEditing] = useState<number | null>(null)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const load = (q = query) => window.yogurt.askMemory.list(q).then(setEntries)
  useEffect(() => { void load(query) }, [query])
  const run = async (f: () => Promise<unknown>) => { setBusy(true); try { await f(); await load() } finally { setBusy(false) } }
  return <MemoryList entries={entries} query={query} editing={editing} draft={draft} busy={busy}
    onQuery={setQuery} onDraft={setDraft}
    onEdit={(id) => { setEditing(id); setDraft(entries.find((e) => e.id === id)?.text ?? '') }}
    onCancel={() => setEditing(null)}
    onSave={() => run(async () => { if (editing !== null && await window.yogurt.askMemory.update(editing, draft)) setEditing(null) })}
    onRemove={(id) => run(() => window.yogurt.askMemory.remove(id))}
    onClear={() => run(() => window.yogurt.askMemory.clear())} />
}
