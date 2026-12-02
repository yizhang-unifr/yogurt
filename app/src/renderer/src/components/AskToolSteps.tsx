import { t } from '../../../shared/i18n'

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
