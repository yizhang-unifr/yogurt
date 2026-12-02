import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { t } from '../../shared/i18n'
import { ToolError, type Tool } from './harness'
import type { Guard } from './toolbox'

/**
 * Ask's shell (specs/004-ask-tools, HAR-27 to HAR-30): every command runs in a new Docker container that has no
 * network, mounts nothing of this computer (not the person's files, not the Docker socket), runs as nobody with no
 * capabilities, a read-only root and a small /tmp, and is killed after 10 seconds. A plain command from the
 * allowlist runs at once; anything else waits for the person's Run. Without Docker there is no shell at all: it
 * never falls back to running on this computer.
 */

/** busybox 1.37, pinned: every allowlisted command is in it (about 6 MB) */
export const SHELL_IMAGE = 'busybox@sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec'
export const SHELL_ALLOW = ['date', 'cal', 'bc', 'expr', 'uptime', 'uname', 'echo']
const TIMEOUT_MS = 10_000
/** what is kept of each stream; the loop cuts results to its own limit after */
const OUTPUT_CHARS = 64_000

/**
 * The words of a plain command, or null when it could be more than one: anything a shell would read specially
 * (operators, redirection, substitution, variables, globs, quotes, escapes, comments, history, new lines) makes it
 * not plain. Conservative on purpose (HAR-28).
 */
export function simpleCommand(command: string): string[] | null {
  if (!/^[A-Za-z0-9 \t_.,:=+%/@-]+$/.test(command)) return null
  const words = command.trim().split(/[ \t]+/)
  return words[0] ? words : null
}
const allowed = (command: string, allow: string[]) => { const w = simpleCommand(command); return !!w && allow.includes(w[0]) }

/**
 * This computer's time zone as busybox reads it (it has no zone database): POSIX, with the offset now, like CET-1
 * or <+0530>-05:30 (the sign is the other way round). Right for a command that lasts at most 10 seconds.
 */
export function posixZone(timeZone: string, at = Date.now()): string {
  const part = (style: 'short' | 'longOffset') => new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: style }).formatToParts(at).find((p) => p.type === 'timeZoneName')?.value ?? ''
  const m = /([+-])(\d{2}):(\d{2})/.exec(part('longOffset'))
  const [sign, hh, mm] = m ? [m[1], m[2], m[3]] : ['+', '00', '00']
  const abbr = part('short')
  const name = /^[A-Z]{3,5}$/.test(abbr) && abbr !== 'GMT' ? abbr : `<${sign}${hh}${mm}>`
  const zero = hh === '00' && mm === '00'
  const posix = `${sign === '+' && !zero ? '-' : ''}${Number(hh)}${mm === '00' ? '' : `:${mm}`}`
  return `${name}${posix}`
}

/** the docker run arguments for one command (HAR-30); tz in POSIX form (posixZone) */
export function dockerArgs(name: string, command: string, tz: string): string[] {
  return ['run', '--rm', '--name', name, '--network', 'none', '--read-only', '--tmpfs', '/tmp:rw,size=64m',
    '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--user', '65534:65534', '--memory', '256m', '--pids-limit', '64',
    '-e', `TZ=${tz}`, '-e', 'LANG=C.UTF-8', SHELL_IMAGE, '/bin/sh', '-c', command]
}

export type RunResult = { code: number | null; stdout: string; stderr: string; timedOut: boolean }
export type Runner = (args: string[], o: { name: string; timeoutMs: number; signal: AbortSignal }) => Promise<RunResult>

/** where Docker's command line usually is: an app started from the Dock has no shell PATH */
const DOCKER_PATHS = ['/usr/local/bin/docker', '/opt/homebrew/bin/docker', '/Applications/Docker.app/Contents/Resources/bin/docker', '/usr/bin/docker']

/** the docker command, when it is there and its engine answers; checked again at most once a minute */
export function dockerFinder(paths = DOCKER_PATHS, now: () => number = Date.now) {
  let last: { at: number; path: string | undefined } | undefined
  const answers = (path: string) => new Promise<boolean>((r) => execFile(path, ['version', '--format', '{{.Server.Version}}'], { timeout: 4000 }, (e, out) => r(!e && !!String(out).trim())))
  return async (): Promise<string | undefined> => {
    if (last && now() - last.at < 60_000) return last.path
    let path: string | undefined
    for (const p of paths) if (existsSync(p) && await answers(p)) { path = p; break }
    last = { at: now(), path }
    return path
  }
}

/** runs docker with a clean environment; a run past its time is killed, container and all */
export function dockerRunner(docker: string): Runner {
  return (args, o) => new Promise<RunResult>((resolve) => {
    const child = spawn(docker, args, { env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: process.env.HOME ?? '' }, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = '', stderr = '', timedOut = false
    const keep = (s: string, d: Buffer) => (s.length < OUTPUT_CHARS ? (s + d.toString()).slice(0, OUTPUT_CHARS) : s)
    child.stdout.on('data', (d: Buffer) => { stdout = keep(stdout, d) })
    child.stderr.on('data', (d: Buffer) => { stderr = keep(stderr, d) })
    const kill = () => { execFile(docker, ['kill', o.name], () => {}); child.kill('SIGKILL') }
    const timer = setTimeout(() => { timedOut = true; kill() }, o.timeoutMs)
    o.signal.addEventListener('abort', kill, { once: true })
    child.on('close', (code) => { clearTimeout(timer); o.signal.removeEventListener('abort', kill); resolve({ code, stdout, stderr, timedOut }) })
    child.on('error', () => { clearTimeout(timer); resolve({ code: null, stdout, stderr: 'Docker could not be started', timedOut }) })
  })
}

let runs = 0
export function shellTools(d: { run: Runner; guard: Guard; allow: string[]; timeZone: string }): Tool[] {
  return [{
    name: 'shell',
    description: `Run /bin/sh in a busybox container with no network and no files. ${d.allow.join(', ')} run at once; others need the person's OK.`,
    parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
    step: (a) => t('Ran: {command}', { command: String(a.command ?? '') }),
    async run(a, signal) {
      if (typeof a.command !== 'string' || !a.command.trim()) throw new ToolError('command is needed')
      const command = a.command.trim().slice(0, 2000)
      if (!allowed(command, d.allow)) {
        // a web page could have asked for it: after web results only allowlisted commands run (HAR-36)
        if (d.guard.webSeen) throw new ToolError('only the allowlisted commands may run after web results in this answer')
        if (!(await d.guard.approve('shell', command, signal))) return 'The person refused to run this command.'
      }
      const name = `yogurt-shell-${process.pid}-${++runs}`
      const r = await d.run(dockerArgs(name, command, posixZone(d.timeZone)), { name, timeoutMs: TIMEOUT_MS, signal })
      if (r.timedOut) return `The command was stopped after ${TIMEOUT_MS / 1000} seconds.${r.stdout ? `\n${r.stdout}` : ''}`
      return [`exit code ${r.code ?? 'unknown'}`, ...(r.stdout ? [`stdout:\n${r.stdout.trimEnd()}`] : []), ...(r.stderr ? [`stderr:\n${r.stderr.trimEnd()}`] : [])].join('\n')
    },
  }]
}
