import { useState } from 'react'
import { t } from '../../../shared/i18n'
import type { ConversationTurn } from '../../../shared/types'
import { lineDiff } from '../../../shared/lineDiff'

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

type Proposal = NonNullable<ConversationTurn['proposals']>[number]
type ProposalState = 'proposed' | 'applied' | 'discarded' | 'undone'
const problemWords = (p: string) => p === 'changed' ? t('It changed since Ask suggested this, so nothing was written.')
  : p === 'busy' ? t('The notes are being written. Try again in a moment.') : t('Yogurt couldn’t write this.')

/** A change Ask proposes, line by line, with Apply and Discard; applied, it can be undone (specs/004-ask-tools, HAR-34) */
export function ProposalCard({ p, state, problem, onApply, onDiscard, onUndo }: { p: Proposal; state: ProposalState; problem?: string; onApply(): void; onDiscard(): void; onUndo(): void }) {
  return <div data-testid="chat-proposal" data-state={state} className="chat-proposal">
    <p className="chat-proposal-title text-xs">{p.kind === 'notes' ? (p.side === 'mine' ? t('Suggested change to My notes of {title}', { title: p.title }) : p.side === 'enhanced' ? t('Suggested change to the summary of {title}', { title: p.title }) : t('Suggested change to {title}', { title: p.title })) : p.before === null ? t('Suggested new note: {title}', { title: p.title }) : t('Suggested change to {title}', { title: p.title })}</p>
    {state === 'proposed' && <pre className="chat-proposal-diff">{lineDiff(p.before, p.after).map((l, k) => l.kind === 'gap'
      ? <span key={k} data-kind="gap">…{'\n'}</span>
      : <span key={k} data-kind={l.kind}>{l.text}{'\n'}</span>)}</pre>}
    {problem && <p role="alert" className="text-xs text-danger">{problemWords(problem)}</p>}
    <div className="chat-proposal-actions">
      {state === 'proposed' && <><button type="button" data-testid="proposal-apply" className="workspace-button" onClick={onApply}>{t('Apply')}</button>
        <button type="button" data-testid="proposal-discard" className="text-action" onClick={onDiscard}>{t('Discard')}</button></>}
      {state === 'applied' && <><span className="text-xs text-muted">{t('Applied')}</span> <button type="button" data-testid="proposal-undo" className="text-action" onClick={onUndo}>{t('Undo')}</button></>}
      {state === 'discarded' && <span className="text-xs text-muted">{t('Discarded')}</span>}
      {state === 'undone' && <span className="text-xs text-muted">{t('Undone')}</span>}
    </div>
  </div>
}

/** ProposalCards wired to main */
export function TurnProposals({ proposals }: { proposals: Proposal[] }) {
  const [states, setStates] = useState<Record<string, { state: ProposalState; problem?: string }>>({})
  const set = (key: string, state: ProposalState, problem?: string) => setStates((s) => ({ ...s, [key]: { state, problem } }))
  return <>{proposals.map((p) => {
    const s = states[p.key] ?? { state: 'proposed' as const }
    return <ProposalCard key={p.key} p={p} state={s.state} problem={s.problem}
      onApply={() => { void window.yogurt.askWrites.apply(p.key).then((r) => r.ok ? set(p.key, 'applied') : set(p.key, r.problem === 'gone' ? 'discarded' : 'proposed', r.problem === 'gone' ? undefined : r.problem)) }}
      onDiscard={() => { void window.yogurt.askWrites.discard(p.key).then(() => set(p.key, 'discarded')) }}
      onUndo={() => { void window.yogurt.askWrites.undo(p.key).then((ok) => set(p.key, ok ? 'undone' : 'applied', ok ? undefined : 'changed')) }} />
  })}</>
}

type Approval = NonNullable<ConversationTurn['approvals']>[number]

/** What Ask asks the person to allow, with Allow and Don't allow (specs/004-ask-tools, HAR-36) */
export function ApprovalCard({ a, onAnswer }: { a: Approval; onAnswer(allow: boolean): void }) {
  return <div data-testid="chat-approval" data-state={a.state} className="chat-proposal">
    <p className="text-xs">{a.kind === 'web' ? t('Ask wants to search the web again: {query}', { query: a.text }) : a.kind === 'location' ? t('Ask wants to look up where this computer is from its IP address.') : t('Ask wants to run: {command}', { command: a.text })}</p>
    <div className="chat-proposal-actions">
      {a.state === 'pending' && <><button type="button" data-testid="approval-allow" className="workspace-button" onClick={() => onAnswer(true)}>{a.kind === 'shell' ? t('Run') : t('Allow')}</button>
        <button type="button" data-testid="approval-deny" className="text-action" onClick={() => onAnswer(false)}>{a.kind === 'shell' ? t('Don’t run') : t('Don’t allow')}</button></>}
      {a.state === 'allowed' && <span className="text-xs text-muted">{t('Allowed')}</span>}
      {a.state === 'denied' && <span className="text-xs text-muted">{t('Not allowed')}</span>}
    </div>
  </div>
}

export function TurnApprovals({ approvals }: { approvals: Approval[] }) {
  return <>{approvals.map((a) => <ApprovalCard key={a.key} a={a} onAnswer={(allow) => { void window.yogurt.askApprovals.answer(a.key, allow) }} />)}</>
}
