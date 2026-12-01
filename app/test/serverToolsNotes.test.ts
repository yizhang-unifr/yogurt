import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Engine } from '../src/main/engine'
import { hookNotes } from '../src/main/notes'
import type { Llm } from '../src/main/notes/enhance'
import { createQueue } from '../src/main/notes/queue'
import { RemoteEngine } from '../src/main/remoteEngine'
import { openStore, type Store } from '../src/main/store'

// specs/004-ask-tools, HAR-03: notes from a server whose model calls one of the server's own tools instead of writing
let server: Server | undefined
const dirs: string[] = []
const stores: Store[] = []
afterEach(async () => {
  if (server) { server.closeAllConnections(); await new Promise((r) => server!.close(r)); server = undefined }
  stores.splice(0).forEach((s) => s.close())
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }))
  vi.restoreAllMocks()
})

/** a server that answers with a tool call until `writes` is set, then with notes */
async function serverThat(state: { writes: boolean }): Promise<string> {
  server = createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      if (req.url === '/v1/models') { res.end(JSON.stringify({ data: [{ id: 'm' }] })); return }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const delta = state.writes ? { content: '## Plan\n- We ship Tuesday' } : { tool_calls: [{ index: 0, id: 'c', type: 'function', function: { name: 'memory__search_nodes', arguments: '{}' } }] }
      res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`)
      res.end('data: [DONE]\n\n')
    })
  })
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
}

describe('notes when the model calls a tool instead of writing', () => {
  it('HAR-03: the notes fail (no empty notes are kept) and writing them again works', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const state = { writes: false }
    const engine = new RemoteEngine({ baseUrl: await serverThat(state), apiKey: '', local: {} as Engine })
    await engine.load('m')
    const llm: Llm = { contextSize: 32_000, count: async (xs) => xs.map((x) => x.length), chat: (prompt, onToken) => engine.chat({ messages: [{ role: 'user', content: prompt }] }, onToken) }

    const d = mkdtempSync(join(tmpdir(), 'yogurt-har03-')); dirs.push(d)
    const store = openStore(join(d, 'yogurt.db')); stores.push(store)
    const m = store.createMeeting({ title: 'Sync', startedAt: 1, endedAt: 2, eventId: null, app: null, attendees: [], state: 'stopped' })
    store.addSegments([{ meetingId: m.id, track: 'them', startMs: 0, endMs: 1000, text: 'We ship Tuesday.', speaker: 'Priya Nair' }])
    const notes = hookNotes({
      store, queue: createQueue({ recording: () => false, smallMac: false }), model: { llm: async () => llm, needsLoad: () => false },
      transcribed: async () => {}, language: () => 'english', onStop: () => {}, send: () => {}, changed: () => {}, me: () => '',
    })

    await notes.writeAgain(m.id)
    expect(notes.view(m.id)).toMatchObject({ status: 'failed', enhanced: null })
    expect(store.notes(m.id)?.enhanced ?? null).toBeNull()

    state.writes = true
    await notes.writeAgain(m.id)
    expect(notes.view(m.id).status).toBe('done')
    expect(notes.view(m.id).enhanced).toContain('We ship Tuesday')
  })
})
