/**
 * A meeting's load, for real (specs/001-local-llm, LLM-14): parakeet-server reads the audio 15 s at a time as it
 * "arrives", the live model is asked a question now and then, and after the meeting (speech server gone) the
 * after-call model writes the notes. Swap and free memory are read every 5 s.
 *
 *   node eval/stress/run.ts --server resources/bin/parakeet-server --model <parakeet.bin> --audio <16 kHz mono wav> \
 *     --llm http://127.0.0.1:<port>/v1 --live <model> --after <model> --out <folder> [--minutes 60] [--speed 4]
 * The key comes from YOGURT_LLM_API_KEY. The audio is looped to fill the minutes.
 */
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { chunkLags, verdict, type MemorySample } from './verdict.ts'

const { values: a } = parseArgs({ options: {
  server: { type: 'string' }, model: { type: 'string' }, audio: { type: 'string' }, llm: { type: 'string' },
  live: { type: 'string' }, after: { type: 'string' }, out: { type: 'string' },
  minutes: { type: 'string', default: '60' }, speed: { type: 'string', default: '1' }, 'ask-every': { type: 'string', default: '10' },
} })
for (const k of ['server', 'model', 'audio', 'llm', 'live', 'after', 'out'] as const) if (!a[k]) { console.error(`--${k} is needed`); process.exit(2) }
const minutes = Number(a.minutes), speed = Number(a.speed), askEvery = Number(a['ask-every'])
const CHUNK_SEC = 15, RATE = 16000
const key = process.env.YOGURT_LLM_API_KEY ?? ''
const t0 = performance.now()
const now = () => (performance.now() - t0) / 1000
const log = (s: string) => console.log(`[${now().toFixed(0).padStart(5)} s] ${s}`)

// ---- audio: 16-bit mono PCM, looped to the meeting's length ----
function pcmOf(file: string): Int16Array {
  const b = readFileSync(file)
  let at = 12
  while (at + 8 <= b.length) {
    const id = b.toString('ascii', at, at + 4), size = b.readUInt32LE(at + 4)
    if (id === 'data') return new Int16Array(b.buffer.slice(b.byteOffset + at + 8, b.byteOffset + at + 8 + size))
    at += 8 + size + (size % 2)
  }
  throw new Error('no data chunk')
}
function wav(pcm: Int16Array): Blob {
  const h = Buffer.alloc(44), n = pcm.length * 2
  h.write('RIFF', 0, 'ascii'); h.writeUInt32LE(36 + n, 4); h.write('WAVE', 8, 'ascii'); h.write('fmt ', 12, 'ascii')
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * 2, 28)
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36, 'ascii'); h.writeUInt32LE(n, 40)
  const bytes = new Uint8Array(new ArrayBuffer(44 + n))
  bytes.set(h, 0)
  bytes.set(new Uint8Array(pcm.buffer, pcm.byteOffset, n), 44)
  return new Blob([bytes], { type: 'audio/wav' })
}
const source = pcmOf(a.audio!)
const chunkOf = (i: number) => {
  const len = CHUNK_SEC * RATE, out = new Int16Array(len)
  for (let k = 0; k < len; k++) out[k] = source[(i * len + k) % source.length]
  return wav(out)
}

// ---- memory, every 5 s ----
let phase: MemorySample['phase'] = 'meeting'
const memory: Array<MemorySample & { t: number }> = []
const readMemory = () => {
  const swap = execFileSync('sysctl', ['-n', 'vm.swapusage'], { encoding: 'utf8' })
  const free = execFileSync('memory_pressure', { encoding: 'utf8' })
  memory.push({ t: Math.round(now()), phase, swapMB: Number(/used = ([\d.]+)M/.exec(swap)?.[1] ?? NaN), freePct: Number(/free percentage: (\d+)%/.exec(free)?.[1] ?? NaN) })
}
readMemory()
const sampler = setInterval(readMemory, 5000)

// ---- the speech server ----
const freePort = () => new Promise<number>((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => r(p)) }) })
const port = await freePort()
const speech = spawn(a.server!, ['-m', a.model!, '--host', '127.0.0.1', '--port', String(port), '-t', '4'], { stdio: ['ignore', 'ignore', 'ignore'] })
const exited = new Promise<void>((r) => speech.once('exit', () => r()))
const transcribe = async (audio: Blob) => {
  const form = new FormData()
  form.append('file', audio, 'chunk.wav'); form.append('response_format', 'json'); form.append('language', 'en'); form.append('temperature', '0.0')
  const res = await fetch(`http://127.0.0.1:${port}/inference`, { method: 'POST', body: form })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return String(((await res.json()) as { text?: string }).text ?? '').trim()
}
for (let tries = 0; ; tries++) {
  try { await transcribe(wav(new Int16Array(RATE))); break } catch (e) { if (tries > 120) throw e; await new Promise((r) => setTimeout(r, 1000)) }
}
log(`parakeet-server is up on port ${port}`)

// ---- the external model ----
const failures: string[] = []
const requests: Array<{ what: string; model: string; sec: number; ok: boolean }> = []
async function ask(what: string, model: string, prompt: string, maxTokens: number) {
  const start = now()
  try {
    const res = await fetch(`${a.llm}/chat/completions`, { method: 'POST', signal: AbortSignal.timeout(20 * 60_000),
      headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], max_tokens: maxTokens, stream: false, chat_template_kwargs: { enable_thinking: false } }) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    await res.json()
    requests.push({ what, model, sec: Math.round(now() - start), ok: true })
  } catch (e) {
    requests.push({ what, model, sec: Math.round(now() - start), ok: false })
    failures.push(`${what}: ${(e as Error).message}`)
  }
  log(`${what} (${model}): ${requests.at(-1)!.ok ? 'ok' : 'failed'} after ${requests.at(-1)!.sec} s`)
}

// ---- the meeting ----
const chunks = Math.round((minutes * 60) / CHUNK_SEC)
const done: Array<{ doneSec: number }> = []
const lines: string[] = []
const pending: Promise<void>[] = []
const meetingStart = now()
for (let i = 0; i < chunks; i++) {
  // chunk i's audio has all arrived (chunkSec / speed) * (i + 1) after the start
  const due = meetingStart + (CHUNK_SEC / speed) * (i + 1)
  if (now() < due) await new Promise((r) => setTimeout(r, (due - now()) * 1000))
  try { lines.push(`Them: ${await transcribe(chunkOf(i))}`) } catch (e) { failures.push(`chunk ${i}: ${(e as Error).message}`) }
  done.push({ doneSec: now() - meetingStart })
  const meetingMin = ((i + 1) * CHUNK_SEC) / 60
  if (askEvery > 0 && meetingMin % askEvery === 0 && i < chunks - 1) {
    // asked during the meeting, as someone using Ask would: it runs beside the transcription
    pending.push(ask(`live question at ${meetingMin} min`, a.live!, `${lines.join('\n')}\n\nWhat has been decided so far? Answer in three bullets.`, 300))
  }
  if ((i + 1) % 20 === 0) log(`meeting ${meetingMin} min, last chunk came back ${(done.at(-1)!.doneSec - (CHUNK_SEC / speed) * (i + 1)).toFixed(1)} s after its audio`)
}
await Promise.all(pending)

// ---- after the meeting: the speech server goes, then the notes ----
phase = 'after'
speech.kill('SIGTERM')
await exited
log('parakeet-server stopped; the after-call model writes the notes')
await ask('notes after the meeting', a.after!, `Here is the transcript of a meeting.\n<transcript>\n${lines.join('\n')}\n</transcript>\n\nWrite the notes for this meeting in Markdown.`, 2048)
readMemory()
clearInterval(sampler)

const lags = chunkLags(done, CHUNK_SEC, speed)
const result = verdict({ memory, lagsSec: lags, chunkWallSec: CHUNK_SEC / speed, failures })
const meetingMem = memory.filter((m) => m.phase === 'meeting')
const summary = {
  when: new Date().toISOString(), minutes, speed, chunks, live: a.live, after: a.after, ...result,
  worstLagSec: Math.max(...lags), swapMB: { start: meetingMem[0]?.swapMB, endOfMeeting: meetingMem.at(-1)?.swapMB, max: Math.max(...memory.map((m) => m.swapMB)) },
  minFreePct: { meeting: Math.min(...meetingMem.map((m) => m.freePct)), after: Math.min(...memory.filter((m) => m.phase === 'after').map((m) => m.freePct)) },
  requests,
}
mkdirSync(a.out!, { recursive: true })
writeFileSync(join(a.out!, 'stress.json'), JSON.stringify({ ...summary, memory, lags }, null, 2))
console.log(JSON.stringify(summary, null, 2))
process.exit(result.pass ? 0 : 1)
