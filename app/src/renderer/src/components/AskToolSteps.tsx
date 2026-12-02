import { useState } from 'react'
import { t } from '../../../shared/i18n'
import type { ConversationTurn } from '../../../shared/types'

/**
 * The tools Ask used for an answer (specs/004-ask-tools, HAR-39): folded under the answer, opened to see each step.
 */
export function ToolSteps({ steps }: { steps: string[] }) {
  if (!steps.length) return null
  return <details data-testid="chat-tool-steps" className="chat-tool-steps text-xs text-muted">
    <summary>{t('{count} steps', { count: steps.length })}</summary>
    <ul>{steps.map((s, k) => <li key={k}>{s}</li>)}</ul>
  </details>
}

type Line = NonNullable<ConversationTurn['memoryWrites']>[number]
const wording = (l: Line) => l.kind === 'saved' ? t('Remembered: {text}', { text: l.text }) : l.kind === 'replaced' ? t('Updated memory: {text}', { text: l.text }) : t('Forgot: {text}', { text: l.text })

/** What Ask remembered or forgot for an answer, each with Undo (specs/004-ask-tools, HAR-19) */
export function MemoryLines({ lines, undone, onUndo }: { lines: Line[]; undone: Set<string>; onUndo(key: string): void }) {
  if (!lines.length) return null
  return <ul data-testid="chat-memory" className="chat-memory text-xs text-muted">
    {lines.map((l) => <li key={l.key}>{wording(l)} {undone.has(l.key)
      ? <span className="chat-memory-undone">{t('Undone')}</span>
      : <button type="button" data-testid="memory-undo" className="text-action" onClick={() => onUndo(l.key)}>{t('Undo')}</button>}</li>)}
  </ul>
}

/** MemoryLines wired to main: an undo that worked shows as Undone */
export function TurnMemory({ lines }: { lines: Line[] }) {
  const [undone, setUndone] = useState<Set<string>>(new Set())
  return <MemoryLines lines={lines} undone={undone} onUndo={(key) => { void window.yogurt.askMemory.undo(key).then((ok) => { if (ok) setUndone((u) => new Set([...u, key])) }) }} />
}
