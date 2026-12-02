import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { mdToDoc, type PMNode } from '../src/shared/markdown'
import { citationDoc } from '../src/shared/citations'
import { AnswerText } from '../src/renderer/src/components/AnswerText'

// specs/005-answer-code: code blocks in Ask's answers
const answer = ['Python:', '', '```python', 'def f(x):', '    # the start', '', '    return x * 2  # [1] not a citation', '```', '', 'Done [1].'].join('\n')
const code = (doc: PMNode) => doc.content!.filter((n) => n.type === 'codeBlock')

describe('code blocks', () => {
  it('CODE-01: a fenced block is kept line for line, with its language; nothing inside is read as Markdown', () => {
    const blocks = code(mdToDoc(answer, { codeBlocks: true }))
    expect(blocks).toEqual([{ type: 'codeBlock', attrs: { language: 'python' }, content: [{ type: 'text', text: 'def f(x):\n    # the start\n\n    return x * 2  # [1] not a citation' }] }])
    expect(code(mdToDoc('~~~\na *b* _c_\n~~~', { codeBlocks: true }))).toEqual([{ type: 'codeBlock', attrs: { language: '' }, content: [{ type: 'text', text: 'a *b* _c_' }] }])
  })
  it('CODE-02: citations skip the code, and its blank lines stay; outside it they work as before', () => {
    const doc = citationDoc(answer, [{ n: 1, meetingId: 'm1' }], false)
    expect(code(doc)[0].content![0].text).toBe('def f(x):\n    # the start\n\n    return x * 2  # [1] not a citation')
    expect(JSON.stringify(doc.content!.at(-1))).toContain('citation')
  })
  it('CODE-03: a block still being written shows as code, growing as it comes', () => {
    const doc = mdToDoc('Go:\n```go\nfunc f() {\n    x := 1', { codeBlocks: true, streaming: true })
    expect(code(doc)).toEqual([{ type: 'codeBlock', attrs: { language: 'go' }, content: [{ type: 'text', text: 'func f() {\n    x := 1' }] }])
    // an opening fence with nothing yet waits, like an empty list item
    expect(code(mdToDoc('Go:\n```go', { codeBlocks: true, streaming: true }))).toEqual([])
  })
  it('CODE-04: shows as a pre block with its language and a Copy button, keeping the spaces', () => {
    const html = renderToStaticMarkup(createElement(AnswerText, { md: answer, live: false, sources: [], onSource: () => {} }))
    expect(html).toMatch(/<pre[^>]*data-testid="answer-code"[^>]*><code[^>]*>def f\(x\):\n    # the start\n\n    return x \* 2  # \[1\] not a citation<\/code><\/pre>/)
    expect(html).toContain('python')
    expect(html).toContain('data-testid="answer-code-copy"')
  })
  it('CODE-05: without the option nothing changes', () => {
    expect(mdToDoc(answer)).toEqual(mdToDoc(answer, { codeBlocks: false }))
    expect(code(mdToDoc(answer))).toEqual([])
  })
})
