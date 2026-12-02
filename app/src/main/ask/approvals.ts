import { ipcMain } from 'electron'

/**
 * Something Ask may do only once the person allows it (specs/004-ask-tools, HAR-36): another web search or an IP
 * lookup once web results are in an answer. Shown under the answer with Allow and Don't allow; a stop, or no answer
 * within timeoutMs, is a no, so a forgotten question never holds the model queue.
 */
export type ApprovalKind = 'web' | 'location' | 'shell'
export type ApprovalView = { key: string; kind: ApprovalKind; text: string; state: 'pending' | 'allowed' | 'denied' }

type Ipc = { handle(channel: string, listener: (event: unknown, ...args: any[]) => unknown): void }
const WAIT_MS = 5 * 60_000

export function hookAskApprovals(d: { ipc?: Ipc; timeoutMs?: number } = {}) {
  const ipc: Ipc = d.ipc ?? ipcMain
  const pending = new Map<string, (allow: boolean) => void>()
  let next = 0
  ipc.handle('ask-approvals:answer', (_e, key: unknown, allow: unknown) => {
    const done = typeof key === 'string' && typeof allow === 'boolean' ? pending.get(key) : undefined
    if (!done) return false
    done(allow as boolean)
    return true
  })
  return {
    /** show: the request appears under the answer; settle: it was answered (or not) */
    request(ui: { show(v: ApprovalView): void; settle(key: string, state: 'allowed' | 'denied'): void }, kind: ApprovalKind, text: string, signal?: AbortSignal): Promise<boolean> {
      const key = `a${++next}`
      ui.show({ key, kind, text, state: 'pending' })
      return new Promise<boolean>((resolve) => {
        const finish = (allow: boolean) => {
          if (!pending.has(key)) return
          pending.delete(key); clearTimeout(timer); signal?.removeEventListener('abort', no)
          ui.settle(key, allow ? 'allowed' : 'denied')
          resolve(allow)
        }
        const no = () => finish(false)
        const timer = setTimeout(no, d.timeoutMs ?? WAIT_MS)
        pending.set(key, finish)
        if (signal?.aborted) no(); else signal?.addEventListener('abort', no, { once: true })
      })
    },
  }
}
export type AskApprovals = ReturnType<typeof hookAskApprovals>
