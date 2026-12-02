import { describe, expect, it } from 'vitest'
import { dockerArgs, dockerFinder, dockerRunner, posixZone } from '../src/main/ask/shell'

/**
 * specs/004-ask-tools, HAR-30 against the real Docker, run by hand: YOGURT_LIVE_DOCKER=1 corepack pnpm exec vitest run test/askShell.live.test.ts
 */
describe.skipIf(!process.env.YOGURT_LIVE_DOCKER)('the shell container (live)', () => {
  const sh = async (command: string) => {
    const docker = await dockerFinder()()
    if (!docker) throw new Error('no Docker')
    const name = `yogurt-shell-test-${Date.now()}`
    const t0 = Date.now()
    const r = await dockerRunner(docker)(dockerArgs(name, command, posixZone('Europe/Zurich')), { name, timeoutMs: 10_000, signal: new AbortController().signal })
    return { ...r, ms: Date.now() - t0 }
  }
  it('HAR-30: runs a command; no network, no files of this computer, read-only root, nothing of Yogurt\'s environment, killed after 10 s', async () => {
    const date = await sh('date +%H:%M')
    expect(date.code).toBe(0)
    // the container's clock reads this computer's local time
    const local = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Zurich', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(Date.now())
    expect(Math.abs(Number(date.stdout.trim().replace(':', '')) - Number(local.replace(':', '')))).toBeLessThanOrEqual(1)
    expect((await sh('wget -q -T 3 -O- http://example.com')).code).not.toBe(0)
    expect((await sh('ls /Users')).code).not.toBe(0)
    expect((await sh('touch /x')).code).not.toBe(0)
    expect((await sh('touch /tmp/x && echo ok')).stdout.trim()).toBe('ok')
    expect((await sh('id -u')).stdout.trim()).toBe('65534')
    const env = (await sh('env')).stdout
    expect(env).not.toMatch(/YOGURT|API_KEY|HOME=\/Users/)
    const slow = await sh('sleep 20')
    expect(slow.timedOut).toBe(true)
    expect(slow.ms).toBeLessThan(15_000)
    console.info(`date took ${date.ms} ms`)
  }, 120_000)
})
