import { describe, expect, it } from 'vitest'
import { corpusWer, normalizeWords, wordErrors } from '../eval/asr/wer'

describe('normalizeWords', () => {
  it('ASR-06: lowercases, drops punctuation and keeps apostrophes inside words', () => {
    expect(normalizeWords("Well, we'll ship it on Monday — OK?")).toEqual(['well', "we'll", 'ship', 'it', 'on', 'monday', 'ok'])
  })
  it('ASR-06: treats curly apostrophes like straight ones', () => {
    expect(normalizeWords('It’s fine')).toEqual(["it's", 'fine'])
  })
  it('ASR-06: gives no words for empty or punctuation-only text', () => {
    expect(normalizeWords('  ... ')).toEqual([])
  })
})

describe('wordErrors', () => {
  it('ASR-06: counts nothing when the words match after normalising', () => {
    expect(wordErrors('Hello, world.', 'hello world')).toEqual({ substitutions: 0, deletions: 0, insertions: 0, refWords: 2 })
  })
  it('ASR-06: counts a substitution, a deletion and an insertion', () => {
    expect(wordErrors('the cat sat down', 'the bat sat')).toMatchObject({ substitutions: 1, deletions: 1, insertions: 0, refWords: 4 })
    expect(wordErrors('the cat', 'the cat sat')).toMatchObject({ substitutions: 0, deletions: 0, insertions: 1, refWords: 2 })
  })
  it('ASR-06: counts every heard word as an insertion when the reference is empty', () => {
    expect(wordErrors('', 'uh hm')).toEqual({ substitutions: 0, deletions: 0, insertions: 2, refWords: 0 })
  })
})

describe('corpusWer', () => {
  const clips = [
    { accent: 'greek', reference: 'a b c d', hypothesis: 'a x c d' }, // 1 error / 4
    { accent: 'greek', reference: 'e f', hypothesis: 'e f' }, // 0 / 2
    { accent: 'italian', reference: 'g h i j', hypothesis: 'g' }, // 3 / 4
  ]
  it('ASR-06: pools errors over reference words, not the mean of each clip', () => {
    expect(corpusWer(clips).all.wer).toBeCloseTo(4 / 10)
  })
  it('ASR-06: groups by accent', () => {
    const r = corpusWer(clips)
    expect(r.byAccent.greek.wer).toBeCloseTo(1 / 6)
    expect(r.byAccent.italian.wer).toBeCloseTo(3 / 4)
    expect(r.byAccent.greek.clips).toBe(2)
  })
})
