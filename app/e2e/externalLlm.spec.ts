import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtempSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// specs/001-local-llm, LLM-16 to LLM-19: Settings → Local AI server against a stand-in server on this computer.
// The key is made up; the window never gets it back.
test('turns on a local AI server: test, pick models, save, restart', async ({}, info) => {
  const seenAuth: string[] = []
  const server = createServer((req, res) => {
    seenAuth.push(String(req.headers.authorization))
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ data: [{ id: 'fast-model' }, { id: 'large-model' }] }))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
  const root = mkdtempSync(join(tmpdir(), 'yogurt-external-llm-'))
  const app = await electron.launch({ args: [join(import.meta.dirname, '../out/main/index.js')], env: { ...process.env, YOGURT_FAKE: '1', YOGURT_USER_DATA: root } })
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId('home')).toBeVisible()
    await page.evaluate(() => window.yogurt.nav.go('/settings/recording'))
    const section = page.getByTestId('external-llm')
    await section.scrollIntoViewIfNeeded()
    await expect(page.getByTestId('external-llm-url')).toHaveCount(0)

    await page.getByTestId('external-llm-toggle').click()
    await page.getByTestId('external-llm-url').fill(base)
    await page.getByTestId('external-llm-key').fill('e2e-key')
    await page.getByTestId('external-llm-test').click()
    await expect(page.getByTestId('external-llm-test-result')).toHaveText('Connected')
    expect(seenAuth.at(-1)).toBe('Bearer e2e-key')

    await page.getByTestId('external-llm-live').selectOption('fast-model')
    await page.getByTestId('external-llm-after').selectOption('large-model')
    await section.screenshot({ path: info.outputPath('external-llm-filled.png') })
    await page.getByTestId('external-llm-save').click()

    await expect(page.getByTestId('external-llm-restart')).toBeVisible()
    await expect(page.getByText('A key is saved. Type a new one to replace it.')).toBeVisible()
    await expect(page.getByTestId('external-llm-key')).toHaveValue('')
    await section.screenshot({ path: info.outputPath('external-llm-saved.png') })
    const saved = JSON.parse(readFileSync(join(root, 'settings.json'), 'utf8')).externalLlm
    expect(saved).toEqual({ enabled: true, baseUrl: base, apiKey: 'e2e-key', liveModel: 'fast-model', afterModel: 'large-model' })
    expect(JSON.stringify(await page.evaluate(() => window.yogurt.externalLlm.get()))).not.toContain('e2e-key')

    // a server on another computer is refused, and nothing is written
    await page.getByTestId('external-llm-url').fill('http://192.168.1.20:8080/v1')
    await page.getByTestId('external-llm-save').click()
    await expect(page.getByTestId('external-llm-problem')).toHaveText('Only a server on this computer can be used.')
    expect(JSON.parse(readFileSync(join(root, 'settings.json'), 'utf8')).externalLlm.baseUrl).toBe(base)
  } finally {
    await app.close()
    server.close()
  }
})

// specs/004-ask-tools, HAR-40: the switch for Ask's tools saves at once, without a restart
test("turns Ask's tools off and on", async ({}, info) => {
  const root = mkdtempSync(join(tmpdir(), 'yogurt-ask-tools-'))
  const app = await electron.launch({ args: [join(import.meta.dirname, '../out/main/index.js')], env: { ...process.env, YOGURT_FAKE: '1', YOGURT_USER_DATA: root } })
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId('home')).toBeVisible()
    await page.evaluate(() => window.yogurt.nav.go('/settings/recording'))
    await page.getByTestId('external-llm').scrollIntoViewIfNeeded()
    await expect(page.getByTestId('ask-tools-meetings')).toHaveCount(0)
    await page.getByTestId('external-llm-toggle').click()
    const sw = page.getByTestId('ask-tools-meetings')
    await expect(sw).toHaveAttribute('aria-checked', 'true')
    await sw.click()
    await expect(sw).toHaveAttribute('aria-checked', 'false')
    expect(JSON.parse(readFileSync(join(root, 'settings.json'), 'utf8')).askTools).toEqual({ meetings: false })
    await expect(page.getByTestId('external-llm-restart')).toHaveCount(0)
    await page.getByTestId('external-llm').screenshot({ path: info.outputPath('ask-tools-off.png') })
    await sw.click()
    await expect(sw).toHaveAttribute('aria-checked', 'true')
    expect(JSON.parse(readFileSync(join(root, 'settings.json'), 'utf8')).askTools).toEqual({ meetings: true })
    // memory (HAR-20): on by default, with its list; off hides the list
    const memory = page.getByTestId('ask-tools-memory')
    await expect(memory).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByTestId('ask-memory')).toContainText('Nothing remembered yet.')
    await page.getByTestId('external-llm').screenshot({ path: info.outputPath('ask-memory.png') })
    await memory.click()
    await expect(memory).toHaveAttribute('aria-checked', 'false')
    await expect(page.getByTestId('ask-memory')).toHaveCount(0)
    expect(JSON.parse(readFileSync(join(root, 'settings.json'), 'utf8')).askTools).toEqual({ meetings: true, memory: false })
    // web search (HAR-23, HAR-40): off; turned on it asks for the key, which never comes back to the window
    const web = page.getByTestId('ask-tools-web')
    await expect(web).toHaveAttribute('aria-checked', 'false')
    await web.click()
    await expect(web).toHaveAttribute('aria-checked', 'true')
    await page.getByTestId('ask-tools-web-key').fill('e2e-brave-key')
    await page.getByTestId('ask-tools-web-key-save').click()
    await expect(page.getByTestId('ask-tools-web-key-remove')).toBeVisible()
    await expect(page.getByTestId('ask-tools-web-key')).toHaveValue('')
    expect(JSON.stringify(await page.evaluate(() => window.yogurt.externalLlm.get()))).not.toContain('e2e-brave-key')
    expect(JSON.parse(readFileSync(join(root, 'settings.json'), 'utf8')).webSearch).toEqual({ apiKey: 'e2e-brave-key' })
    await expect(page.getByTestId('ask-tools-ip')).toHaveAttribute('aria-checked', 'false')
    await page.getByTestId('external-llm').screenshot({ path: info.outputPath('ask-web.png') })
  } finally {
    await app.close()
  }
})
