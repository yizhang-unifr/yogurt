import { describe, expect, it } from 'vitest'
import { hookAskApprovals } from '../src/main/ask/approvals'

// specs/004-ask-tools, HAR-36: something Ask may only do once the person allows it, asked under the answer
describe('asking the person', () => {
  const rig = (timeoutMs?: number) => {
    const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>()
    const hook = hookAskApprovals({ ipc: { handle: (ch, f) => { handlers.set(ch, f) } }, timeoutMs })
    const shown: Array<{ key: string; kind: string; text: string; state: string }> = []
    const ask = (signal?: AbortSignal) => hook.request({ show: (v) => shown.push({ ...v }), settle: (key, state) => { shown.find((s) => s.key === key)!.state = state } }, 'web', 'second search', signal)
    return { answer: (key: unknown, allow: unknown) => handlers.get('ask-approvals:answer')!({}, key, allow), shown, ask }
  }
  it('HAR-36: waits for Allow, and says what was decided', async () => {
    const t = rig()
    const p = t.ask()
    expect(t.shown).toEqual([{ key: expect.any(String), kind: 'web', text: 'second search', state: 'pending' }])
    expect(await t.answer(t.shown[0].key, true)).toBe(true)
    expect(await p).toBe(true)
    expect(t.shown[0].state).toBe('allowed')
    // once only
    expect(await t.answer(t.shown[0].key, false)).toBe(false)
  })
  it("HAR-36: Don't allow, a stop, or no answer in time all mean no", async () => {
    const t = rig(30)
    const denied = t.ask()
    await t.answer(t.shown[0].key, false)
    expect(await denied).toBe(false)
    const ac = new AbortController()
    const stopped = t.ask(ac.signal)
    ac.abort()
    expect(await stopped).toBe(false)
    expect(await t.ask()).toBe(false)
    expect(t.shown.map((s) => s.state)).toEqual(['denied', 'denied', 'denied'])
    expect(await t.answer('nope', true)).toBe(false)
    expect(await t.answer(t.shown[0].key, 'yes')).toBe(false)
  })
})
