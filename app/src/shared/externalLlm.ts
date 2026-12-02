import { t } from './i18n'

/**
 * Settings → Local AI server (specs/001-local-llm, LLM-16 to LLM-20): what main and the window say to each other.
 * The key itself never reaches the window: only whether one is saved.
 */

export type RemoteLlmErrorKind = 'unreachable' | 'unauthorized' | 'server' | 'model-missing' | 'timeout' | 'unexpected-tool-call'
export type ExternalLlmProblem = RemoteLlmErrorKind | 'not-local' | 'no-model' | 'invalid'

export type ExternalLlmView = {
  enabled: boolean; baseUrl: string; liveModel: string; afterModel: string
  /** a key is saved, or given by YOGURT_LLM_API_KEY (keyFromEnv) */
  hasKey: boolean; keyFromEnv: boolean
  /** what is saved is not what this run uses */
  restartNeeded: boolean
  lastError: { kind: RemoteLlmErrorKind; at: number } | null
  /** Ask's own tools, each on or off (specs/004-ask-tools, HAR-40): saved at once, no restart */
  askTools: { meetings: boolean; memory: boolean; web: boolean; ipLocation: boolean; /** a web search key is saved, or given by YOGURT_BRAVE_API_KEY; never the key */ webKey: boolean
    shell: boolean; shellAllow: string[]; /** Docker is there and answers: without it there is no shell (HAR-30) */ docker: boolean }
}
/** key: a new one; empty or left out keeps the saved one. removeKey: forget the saved one */
export type ExternalLlmInput = { enabled: boolean; baseUrl: string; liveModel: string; afterModel: string; key?: string; removeKey?: boolean }
export type ExternalLlmTest = { ok: true; models: string[] } | { ok: false; problem: ExternalLlmProblem }
export type ExternalLlmSave = { ok: true; view: ExternalLlmView } | { ok: false; problem: ExternalLlmProblem }

/** what to tell the person */
export function problemText(p: ExternalLlmProblem): string {
  switch (p) {
    case 'unreachable': return t('Couldn’t reach the server. Is it running?')
    case 'unauthorized': return t('The server refused the API key.')
    case 'server': return t('The server had a problem. Try again in a moment.')
    case 'model-missing': return t('The server doesn’t offer this model.')
    case 'timeout': return t('The server stopped answering.')
    case 'unexpected-tool-call': return t('The model tried to use a tool instead of answering. Try again.')
    case 'not-local': return t('Only a server on this computer can be used.')
    case 'no-model': return t('Pick a model to use while recording.')
    case 'invalid': return t('Something went wrong. Try again.')
  }
}
