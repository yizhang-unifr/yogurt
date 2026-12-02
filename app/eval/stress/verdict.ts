/**
 * Whether a stress run passed (specs/001-local-llm, LLM-14): swap stayed put during the meeting, speech kept up
 * with the audio, and every request worked. The summary after the meeting may use all the memory it likes.
 */

export type MemorySample = { phase: 'meeting' | 'after'; swapMB: number; freePct: number }
export const SWAP_LIMIT_MB = 1024

/** how long after its audio was there each chunk came back (seconds of wall time) */
export const chunkLags = (chunks: Array<{ doneSec: number }>, chunkSec: number, speed: number): number[] =>
  chunks.map((c, i) => Math.round((c.doneSec - (chunkSec / speed) * (i + 1)) * 100) / 100)

export function verdict(r: { memory: MemorySample[]; lagsSec: number[]; chunkWallSec: number; failures: string[] }): { pass: boolean; reasons: string[] } {
  const reasons: string[] = []
  const meeting = r.memory.filter((m) => m.phase === 'meeting')
  const grew = meeting.length ? Math.round(meeting.at(-1)!.swapMB - meeting[0].swapMB) : 0
  if (grew > SWAP_LIMIT_MB) reasons.push(`swap grew ${grew} MB during the meeting (limit ${SWAP_LIMIT_MB} MB)`)
  const worst = Math.max(0, ...r.lagsSec)
  if (worst > r.chunkWallSec) reasons.push(`speech fell ${worst} s behind (limit ${r.chunkWallSec} s, one chunk)`)
  reasons.push(...r.failures)
  return { pass: !reasons.length, reasons }
}
