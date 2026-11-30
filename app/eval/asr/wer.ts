/**
 * Word error rate for the accented-English evaluation (specs/002-accented-english, ASR-06).
 * Words are compared lowercased, without punctuation; an apostrophe inside a word stays (we'll, it's).
 */

export type WordErrors = { substitutions: number; deletions: number; insertions: number; refWords: number }
export type Clip = { accent: string; reference: string; hypothesis: string }
export type Score = WordErrors & { clips: number; wer: number }

export function normalizeWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[^\p{L}\p{N}']+/gu, ' ')
    // an apostrophe counts only between letters
    .replace(/(^|\s)'+|'+(?=\s|$)/g, '$1')
    .split(/\s+/)
    .filter(Boolean)
}

/** Levenshtein over words, keeping which kind of edit each step was */
export function wordErrors(reference: string, hypothesis: string): WordErrors {
  const r = normalizeWords(reference), h = normalizeWords(hypothesis)
  type Cell = { cost: number; s: number; d: number; i: number }
  let prev: Cell[] = Array.from({ length: h.length + 1 }, (_, j) => ({ cost: j, s: 0, d: 0, i: j }))
  for (let a = 1; a <= r.length; a++) {
    const row: Cell[] = [{ cost: a, s: 0, d: a, i: 0 }]
    for (let b = 1; b <= h.length; b++) {
      const same = r[a - 1] === h[b - 1]
      const diag = prev[b - 1], up = prev[b], left = row[b - 1]
      const options: Cell[] = [
        { cost: diag.cost + (same ? 0 : 1), s: diag.s + (same ? 0 : 1), d: diag.d, i: diag.i },
        { cost: up.cost + 1, s: up.s, d: up.d + 1, i: up.i },
        { cost: left.cost + 1, s: left.s, d: left.d, i: left.i + 1 },
      ]
      row.push(options.reduce((best, c) => (c.cost < best.cost ? c : best)))
    }
    prev = row
  }
  const end = prev[h.length]
  return { substitutions: end.s, deletions: end.d, insertions: end.i, refWords: r.length }
}

const score = (e: WordErrors, clips: number): Score => ({
  ...e,
  clips,
  wer: e.refWords ? (e.substitutions + e.deletions + e.insertions) / e.refWords : 0,
})

/** Pooled over the corpus (errors / reference words), overall and per accent */
export function corpusWer(clips: Clip[]): { all: Score; byAccent: Record<string, Score> } {
  const sum = (xs: WordErrors[]): WordErrors => xs.reduce((t, e) => ({
    substitutions: t.substitutions + e.substitutions, deletions: t.deletions + e.deletions,
    insertions: t.insertions + e.insertions, refWords: t.refWords + e.refWords,
  }), { substitutions: 0, deletions: 0, insertions: 0, refWords: 0 })
  const scored = clips.map((c) => ({ accent: c.accent, e: wordErrors(c.reference, c.hypothesis) }))
  const byAccent: Record<string, Score> = {}
  for (const accent of new Set(scored.map((c) => c.accent))) {
    const mine = scored.filter((c) => c.accent === accent)
    byAccent[accent] = score(sum(mine.map((c) => c.e)), mine.length)
  }
  return { all: score(sum(scored.map((c) => c.e)), clips.length), byAccent }
}
