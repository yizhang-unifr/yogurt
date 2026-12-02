import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * No credential or private detail may land in this repository. Checks every file git would commit (tracked, plus
 * new files not ignored) against:
 * - a home folder path of a real account (tests use made-up ones such as /Users/sam)
 * - each regular expression in <repo>/.private-patterns, one per line: a local, git-ignored list of this computer's
 *   keys, names and paths, so the list itself never enters the repository
 */
const root = join(import.meta.dirname, '..', '..')
const MADE_UP_HOMES = new Set(['sam', 'runner', 'me', 'you', 'name', 'user', 'username', 'alice', 'bob', 'private-person'])

const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8' })
  .split('\0').filter(Boolean)
  .filter((f) => f !== '.private-patterns' && existsSync(join(root, f)))

const localPatterns = (() => {
  const file = join(root, '.private-patterns')
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => new RegExp(l, 'i'))
})()

function textOf(f: string): string | null {
  const buf = readFileSync(join(root, f))
  if (buf.length > 2_000_000 || buf.includes(0)) return null
  return buf.toString('utf8')
}

describe('repository privacy', () => {
  it('git ignores the local pattern list', () => {
    // check-ignore exits 1 (throws) when the file would be committed
    expect(() => execFileSync('git', ['check-ignore', '-q', '.private-patterns'], { cwd: root, stdio: 'ignore' })).not.toThrow()
  })

  it('has no real home folder paths', () => {
    const hits: string[] = []
    for (const f of files) {
      const text = textOf(f)
      if (!text) continue
      for (const m of text.matchAll(/\/Users\/([A-Za-z][\w.-]*)\//g)) if (!MADE_UP_HOMES.has(m[1].toLowerCase())) hits.push(`${f}: ${m[0]}`)
    }
    expect(hits).toEqual([])
  })

  it('has nothing from the local private pattern list', () => {
    const hits: string[] = []
    for (const f of files) {
      const text = textOf(f)
      if (!text) continue
      for (const re of localPatterns) if (re.test(text)) hits.push(`${f}: matches pattern #${localPatterns.indexOf(re) + 1}`)
    }
    expect(hits).toEqual([])
  })
})
