import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Catalog, Hardware } from '@yogurt/picker'
import bundled from '../../catalog/catalog.json'
import { SetupController, type SetupDeps } from '../src/main/setup'
import { fakeDownloadDeps } from '../src/main/fake'
import type { DownloadDeps } from '../src/main/downloader'
import type { SetupState } from '../src/shared/types'

// specs/001-local-llm, LLM-21 and LLM-22: with an external model, setup leaves the bundled notes models alone

const catalog = bundled as unknown as Catalog
const mac: Hardware = { os: 'darwin', arch: 'arm64', cpuModel: 'Apple M4 Max', totalRamGB: 128, freeDiskGB: 500, gpu: { kind: 'unified', name: 'Apple M4 Max', vramGB: 96 } }
const notesUrls = new Set(catalog.models.flatMap((m) => m.builds.map((b) => b.url)))

function setup(over: Partial<SetupDeps> = {}, freeDiskGB = 1000) {
  const asked: string[] = []
  const inner = fakeDownloadDeps({ stepMs: 0, freeDiskGB })
  const download: DownloadDeps = { ...inner, download: async (url, dir, file, onProgress, signal) => { asked.push(url); return inner.download(url, dir, file, onProgress, signal) } }
  const c = new SetupController({ getHardware: async () => mac, getCatalog: async () => catalog, modelsDir: mkdtempSync(join(tmpdir(), 'yogurt-setup-ext-')), download, sha256Override: 'FAKE', retryDelaysMs: [0, 0], ...over })
  const states: SetupState[] = []
  c.onState((s) => states.push(s))
  return { c, states, asked }
}

describe('setup with an external model', () => {
  it('LLM-21: downloads speech and search models but no notes model, and never shows one', async () => {
    const { c, states, asked } = setup({ externalNotes: true })
    await c.start(); await c.idle()
    expect(c.state.phase).toBe('ready')
    expect(asked.filter((u) => notesUrls.has(u))).toEqual([])
    expect(asked).toContain(catalog.embedding.url)
    expect(c.installed()?.asr).toBeTruthy()
    expect(c.installed()?.embed).toBeTruthy()
    expect(states.some((s) => s.notesDownloading || s.notesUpgradePending || s.notesUpgradeDownloading || s.notesUpgradeBytes)).toBe(false)
  })
  it('LLM-21: needs no disk room for a notes model', async () => {
    // room for speech and search with the 10 GB to spare, not for the 5 GB starter notes model on top
    const local = setup({}, 13)
    const ext = setup({ externalNotes: true }, 13)
    await local.c.start(); await ext.c.start(); await ext.c.idle()
    expect(local.c.state.phase).toBe('error')
    expect(ext.c.state.phase).toBe('ready')
  })
  it('LLM-22: says the notes model is there as soon as setup is ready', async () => {
    const { c } = setup({ externalNotes: true })
    let told = 0
    c.onNotesModel(() => { told++ })
    await c.start(); await c.idle()
    expect(told).toBe(1)
  })
  it('LLM-22: without it, the bundled notes model downloads as before', async () => {
    const { c, asked } = setup()
    await c.start(); await c.idle()
    expect(asked.some((u) => notesUrls.has(u))).toBe(true)
    expect(c.notesPath()).toBeTruthy()
  })
})
