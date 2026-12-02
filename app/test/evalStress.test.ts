import { describe, expect, it } from 'vitest'
import { chunkLags, verdict } from '../eval/stress/verdict'

describe('stress test verdict', () => {
  const quiet = [{ phase: 'meeting' as const, swapMB: 30_000, freePct: 60 }, { phase: 'meeting' as const, swapMB: 30_500, freePct: 55 }, { phase: 'after' as const, swapMB: 40_000, freePct: 20 }]
  it('LLM-14: a chunk lags by how long after its audio was there it came back', () => {
    // 15 s chunks at 4x: the audio of chunk i is there 3.75 s * (i + 1) after the start
    expect(chunkLags([{ doneSec: 4 }, { doneSec: 9 }], 15, 4)).toEqual([0.25, 1.5])
  })
  it('LLM-14: passes when swap stays put in the meeting, speech keeps up and nothing failed', () => {
    expect(verdict({ memory: quiet, lagsSec: [0.5, 1], chunkWallSec: 3.75, failures: [] })).toEqual({ pass: true, reasons: [] })
  })
  it('LLM-14: swap growing more than 1 GB during the meeting fails; after it does not count', () => {
    const grew = [quiet[0], { ...quiet[1], swapMB: 31_200 }, quiet[2]]
    expect(verdict({ memory: grew, lagsSec: [1], chunkWallSec: 3.75, failures: [] })).toEqual({ pass: false, reasons: ['swap grew 1200 MB during the meeting (limit 1024 MB)'] })
  })
  it('LLM-14: speech falling a chunk behind fails, and so does any failed request', () => {
    const r = verdict({ memory: quiet, lagsSec: [1, 4.2], chunkWallSec: 3.75, failures: ['live question 2: timeout'] })
    expect(r.pass).toBe(false)
    expect(r.reasons).toEqual(['speech fell 4.2 s behind (limit 3.75 s, one chunk)', 'live question 2: timeout'])
  })
})
