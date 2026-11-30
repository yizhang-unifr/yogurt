/**
 * Accented-English evaluation (specs/002-accented-english, ASR-06): sends every clip to each speech server and
 * prints WER per accent and how much faster than real time each one reads.
 *
 *   node eval/asr/run.ts --data eval/asr/data \
 *     --engine parakeet=http://127.0.0.1:8180 --engine turbo=http://127.0.0.1:8181 --engine large-v3=http://127.0.0.1:8182
 *
 * The servers are whisper-server / parakeet-server, started by hand: <server> -m <model> --host 127.0.0.1 --port <port>
 * Results go to <data>/results-<date>.json. Clip text is meeting content: the data folder stays out of git.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { corpusWer, type Clip } from './wer.ts'

type Entry = { id: string; audio: string; accent: string; reference: string }

const { values } = parseArgs({ options: { data: { type: 'string', default: 'eval/asr/data' }, engine: { type: 'string', multiple: true }, prompt: { type: 'string', default: '' } } })
const dataDir = values.data!
const engines = (values.engine ?? []).map((e) => { const at = e.indexOf('='); return { name: e.slice(0, at), url: e.slice(at + 1).replace(/\/$/, '') } })
if (!engines.length || engines.some((e) => !e.name || !e.url)) {
  console.error('give at least one --engine name=http://host:port')
  process.exit(2)
}

const entries: Entry[] = readFileSync(join(dataDir, 'clips.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l))

/** seconds of audio in a 16-bit PCM wav (the data chunk's size / byte rate) */
function wavSeconds(buf: Buffer): number {
  const byteRate = buf.readUInt32LE(28)
  let at = 12
  while (at + 8 <= buf.length) {
    const id = buf.toString('ascii', at, at + 4), size = buf.readUInt32LE(at + 4)
    if (id === 'data') return size / byteRate
    at += 8 + size + (size % 2)
  }
  throw new Error('no data chunk')
}

async function transcribe(url: string, audio: Buffer): Promise<string> {
  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(audio)], { type: 'audio/wav' }), 'clip.wav')
  form.append('response_format', 'json')
  form.append('language', 'en') // ASR-01: English, never detected
  form.append('temperature', '0.0')
  if (values.prompt) form.append('prompt', values.prompt)
  const res = await fetch(`${url}/inference`, { method: 'POST', body: form })
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status} ${await res.text()}`)
  const j = await res.json() as { text?: string }
  return (j.text ?? '').trim()
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`
const results: Record<string, unknown> = {}
for (const engine of engines) {
  const clips: Array<Clip & { id: string }> = []
  let audioSec = 0, tookSec = 0
  for (const e of entries) {
    const audio = readFileSync(join(dataDir, e.audio))
    const t0 = performance.now()
    const hypothesis = await transcribe(engine.url, audio)
    tookSec += (performance.now() - t0) / 1000
    audioSec += wavSeconds(audio)
    clips.push({ id: e.id, accent: e.accent, reference: e.reference, hypothesis })
  }
  const wer = corpusWer(clips)
  results[engine.name] = { ...wer, realTimeFactor: audioSec / tookSec, clips }
  console.log(`\n${engine.name}  WER ${pct(wer.all.wer)}  (${wer.all.refWords} words, ${(audioSec / tookSec).toFixed(1)}x real time)`)
  for (const [accent, s] of Object.entries(wer.byAccent).sort()) console.log(`  ${accent.padEnd(12)} ${pct(s.wer).padStart(6)}  ${s.clips} clips, ${s.refWords} words`)
}

const out = join(dataDir, `results-${new Date().toISOString().slice(0, 19).replace(/:/g, '')}.json`)
writeFileSync(out, JSON.stringify(results, null, 2))
console.log(`\nsaved ${out}`)
