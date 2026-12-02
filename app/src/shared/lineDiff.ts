/**
 * A line-by-line diff of a change Ask proposes (specs/004-ask-tools, HAR-34): removed and added lines, with CONTEXT
 * unchanged lines around each change and a gap where more were left out. Notes are short: a plain LCS is enough.
 */
export type DiffLine = { kind: 'same' | 'removed' | 'added'; text: string } | { kind: 'gap' }

const CONTEXT = 2

export function lineDiff(before: string | null, after: string): DiffLine[] {
  const a = before === null ? [] : before.split('\n'), b = after.split('\n')
  // longest common subsequence, from the end
  const n = a.length, m = b.length
  const L: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1])
  const all: Array<{ kind: 'same' | 'removed' | 'added'; text: string }> = []
  let i = 0, j = 0
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { all.push({ kind: 'same', text: a[i] }); i++; j++ }
    // on a tie what went comes before what came
    else if (i < n && (j >= m || L[i + 1][j] >= L[i][j + 1])) all.push({ kind: 'removed', text: a[i++] })
    else all.push({ kind: 'added', text: b[j++] })
  }
  // keep only the lines near a change
  const near = all.map((_, k) => all.slice(Math.max(0, k - CONTEXT), k + CONTEXT + 1).some((x) => x.kind !== 'same'))
  const out: DiffLine[] = []
  all.forEach((x, k) => {
    if (near[k]) out.push(x)
    else if (out.at(-1)?.kind !== 'gap') out.push({ kind: 'gap' })
  })
  return out
}
