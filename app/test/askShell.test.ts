import { describe, expect, it, vi } from 'vitest'
import { dockerArgs, posixZone, shellTools, simpleCommand, SHELL_ALLOW, SHELL_IMAGE, type Runner } from '../src/main/ask/shell'
import { guardTools, type Guard } from '../src/main/ask/toolbox'

// specs/004-ask-tools, HAR-27 to HAR-30: a shell in a Docker container, allowlisted commands without asking
const signal = new AbortController().signal
const guard = (approve: Guard['approve'] = async () => true): Guard => ({ webSeen: false, approve })
const ok = (stdout = 'Wed Dec  2 14:05:00 CET 2026\n'): Runner => vi.fn(async () => ({ code: 0, stdout, stderr: '', timedOut: false }))

describe('which commands run without asking', () => {
  it('HAR-28: one plain command from the list runs as is', () => {
    expect(SHELL_ALLOW).toEqual(['date', 'cal', 'bc', 'expr', 'uptime', 'uname', 'echo'])
    expect(simpleCommand('date')).toEqual(['date'])
    expect(simpleCommand('cal 12 2026')).toEqual(['cal', '12', '2026'])
    expect(simpleCommand('  echo  hello   world ')).toEqual(['echo', 'hello', 'world'])
    expect(simpleCommand('date +%Y-%m-%d')).toEqual(['date', '+%Y-%m-%d'])
  })
  it('HAR-28: anything that could be more than one plain command is not plain, whatever it starts with', () => {
    for (const c of ['date;id', 'date && id', 'date || id', 'date | sh', 'date > /tmp/x', 'date < x', 'date &', 'date `id`', 'date $(id)', 'echo $HOME', 'date\nid', "echo 'x'", 'echo "x"', 'echo *', 'echo ?', 'cat ~/x', 'echo {a,b}', 'echo \\x', 'date#x', '!date', 'echo [a]'])
      expect(simpleCommand(c), JSON.stringify(c)).toBeNull()
  })
})

describe('the shell tool', () => {
  it('HAR-27: runs the command and returns its exit code, output and errors', async () => {
    const run: Runner = vi.fn(async () => ({ code: 1, stdout: 'out\n', stderr: 'err\n', timedOut: false }))
    const [shell] = shellTools({ run, guard: guard(), allow: SHELL_ALLOW, timeZone: 'Europe/Zurich' })
    const r = await shell.run({ command: 'uname -a' }, signal)
    expect(r).toMatch(/exit code 1/)
    expect(r).toContain('out')
    expect(r).toContain('err')
  })
  it('HAR-28: an allowlisted command runs without asking, and the step says what ran', async () => {
    const approve = vi.fn(async () => true)
    const run = ok()
    const [shell] = shellTools({ run, guard: guard(approve), allow: SHELL_ALLOW, timeZone: 'Europe/Zurich' })
    expect(shell.step({ command: 'date' })).toBe('Ran: date')
    expect(await shell.run({ command: 'date' }, signal)).toContain('2026')
    expect(approve).not.toHaveBeenCalled()
  })
  it('HAR-29: any other command waits for Run; Deny tells the model the person refused', async () => {
    let allow = false
    const approve = vi.fn(async () => allow)
    const run = ok('4\n')
    const [shell] = shellTools({ run, guard: guard(approve), allow: SHELL_ALLOW, timeZone: 'UTC' })
    expect(await shell.run({ command: 'echo 2+2 | bc' }, signal)).toMatch(/person refused/)
    expect(run).not.toHaveBeenCalled()
    expect(approve).toHaveBeenCalledWith('shell', 'echo 2+2 | bc', signal)
    allow = true
    expect(await shell.run({ command: 'echo 2+2 | bc' }, signal)).toContain('4')
  })
  it('HAR-36: after web results only allowlisted commands run; others are refused, not asked', async () => {
    const g = guard(vi.fn(async () => true))
    g.webSeen = true
    const run = ok()
    const [shell] = guardTools(shellTools({ run, guard: g, allow: SHELL_ALLOW, timeZone: 'UTC' }), g, {})
    expect(await shell.run({ command: 'date' }, signal)).toContain('2026')
    await expect(shell.run({ command: 'echo 1 | sh' }, signal)).rejects.toThrow(/after web results/)
    expect(g.approve).not.toHaveBeenCalled()
  })
})

describe('the container', () => {
  it('HAR-30: no network, read-only, nothing of this computer mounted, no Docker socket, no capabilities, nobody, limits, only TZ and LANG', () => {
    const a = dockerArgs('yogurt-shell-1', 'date', 'CET-1')
    expect(a.slice(0, 2)).toEqual(['run', '--rm'])
    for (const f of [['--name', 'yogurt-shell-1'], ['--network', 'none'], ['--read-only'], ['--tmpfs', '/tmp:rw,size=64m'], ['--cap-drop', 'ALL'], ['--security-opt', 'no-new-privileges'], ['--user', '65534:65534'], ['--memory', '256m'], ['--pids-limit', '64'], ['-e', 'TZ=CET-1'], ['-e', 'LANG=C.UTF-8']])
      expect(a.join(' ')).toContain(f.join(' '))
    expect(a.some((x) => x === '-v' || x === '--volume' || x === '--mount' || x.includes('docker.sock') || x === '--privileged')).toBe(false)
    expect(a.filter((x) => x === '-e')).toHaveLength(2)
    expect(a.slice(-4)).toEqual([SHELL_IMAGE, '/bin/sh', '-c', 'date'])
    expect(SHELL_IMAGE).toMatch(/^busybox@sha256:[0-9a-f]{64}$/)
  })
  it('HAR-30: the container gets this computer\'s time zone in the form busybox reads', () => {
    expect(posixZone('Europe/Zurich', Date.UTC(2026, 11, 2))).toBe('<+0100>-1')
    expect(posixZone('Europe/Zurich', Date.UTC(2026, 6, 2))).toBe('<+0200>-2')
    expect(posixZone('Asia/Kolkata', Date.UTC(2026, 11, 2))).toBe('<+0530>-5:30')
    expect(posixZone('America/New_York', Date.UTC(2026, 11, 2))).toBe('EST5')
    expect(posixZone('UTC', Date.UTC(2026, 11, 2))).toBe('UTC0')
  })
  it('HAR-30: a command that runs too long is stopped, and the model is told', async () => {
    const run: Runner = vi.fn(async () => ({ code: 137, stdout: '', stderr: '', timedOut: true }))
    const [shell] = shellTools({ run, guard: guard(), allow: SHELL_ALLOW, timeZone: 'UTC' })
    expect(await shell.run({ command: 'date' }, signal)).toMatch(/stopped after 10 seconds/)
  })
})

describe('Ask with a shell', () => {
  it('HAR-40: the shell is on by default, with the allowlist; a changed list is kept, anything malformed is not', async () => {
    const { askToolSettings } = await import('../src/main/ask/toolbox')
    expect(askToolSettings({})).toMatchObject({ shell: true, shellAllow: SHELL_ALLOW })
    expect(askToolSettings({ askTools: { shell: false, shellAllow: ['date', 'ls'] } })).toMatchObject({ shell: false, shellAllow: ['date', 'ls'] })
    expect(askToolSettings({ askTools: { shellAllow: ['date; id', 'ls'] } }).shellAllow).toEqual(['ls'])
  })
  it('HAR-30: without Docker there is no shell tool, and Ask is told it cannot run commands', async () => {
    const { askToolbox } = await import('../src/main/ask/toolbox')
    const settings = { meetings: true, memory: false, web: false, ipLocation: false, shell: true, shellAllow: SHELL_ALLOW }
    const shell = shellTools({ run: ok(), guard: guard(), allow: SHELL_ALLOW, timeZone: 'UTC' })
    const none = askToolbox({ settings, parts: { meetings: () => [], clock: () => [] }, model: 'm', now: 0, timeZone: 'UTC' })!
    expect(none.tools.map((t) => t.name)).not.toContain('shell')
    expect(none.system).toMatch(/can't run commands/)
    const withShell = askToolbox({ settings, parts: { meetings: () => [], clock: () => [], shell: () => shell }, model: 'm', now: 0, timeZone: 'UTC' })!
    expect(withShell.tools.map((t) => t.name)).toContain('shell')
    expect(withShell.system).toMatch(/You can run commands with shell in an isolated container/)
    const off = askToolbox({ settings: { ...settings, shell: false }, parts: { meetings: () => [], clock: () => [], shell: () => shell }, model: 'm', now: 0, timeZone: 'UTC' })!
    expect(off.tools.map((t) => t.name)).not.toContain('shell')
  })
})
