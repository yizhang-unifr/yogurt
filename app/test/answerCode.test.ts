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
    const code = /<pre[^>]*data-testid="answer-code"[^>]*><code[^>]*>([\s\S]*?)<\/code><\/pre>/.exec(html)![1]
    expect(code.replace(/<[^>]+>/g, '')).toBe('def f(x):\n    # the start\n\n    return x * 2  # [1] not a citation')
    expect(html).toContain('python')
    expect(html).toContain('data-testid="answer-code-copy"')
  })
  it('CODE-05: without the option nothing changes', () => {
    expect(mdToDoc(answer)).toEqual(mdToDoc(answer, { codeBlocks: false }))
    expect(code(mdToDoc(answer))).toEqual([])
  })
})

const html = (md: string, live = false) => renderToStaticMarkup(createElement(AnswerText, { md, live, sources: [], onSource: () => {} }))
const textOf = (h: string) => h.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, '&')

describe('highlighting', () => {
  it('CODE-06: code is coloured by its language, and its text is unchanged', () => {
    const src = 'def f(x):\n    return x * 2  # "twice" <ok>'
    const out = html('```python\n' + src + '\n```')
    expect(out).toMatch(/<span class="hljs-keyword">def<\/span>/)
    expect(out).toMatch(/class="hljs-comment"/)
    const code = /<code[^>]*>([\s\S]*?)<\/code>/.exec(out)![1]
    expect(textOf(code)).toBe(src)
  })
  it('CODE-06: no language: guessed when clear; plain when not', () => {
    expect(html('```\nfunc main() {\n    fmt.Println("hi")\n}\n```')).toMatch(/hljs-/)
    expect(html('```\nhello there\n```')).not.toMatch(/hljs-/)
    expect(html('```nosuchlang\nx = 1\n```')).toMatch(/<code[^>]*>x = 1<\/code>/)
  })
})

describe('math', () => {
  it('CODE-07: inline $…$ and \\(…\\) are typeset; $$…$$ and \\[…\\] on their own lines too', () => {
    const out = html('Newton: $x_{n+1} = x_n - \\frac{f(x_n)}{f\'(x_n)}$ and \\(a^2\\).\n\n$$\n\\sqrt{2} \\approx 1.414\n$$\n\n\\[ e^{i\\pi} + 1 = 0 \\]')
    expect(out.match(/class="katex"/g)!.length).toBeGreaterThanOrEqual(4)
    expect(out.match(/class="katex-display"/g)).toHaveLength(2)
    expect(out).not.toContain('$x_')
  })
  it('CODE-07: money, code and a formula still being written stay as text', () => {
    expect(html('It costs $5 and $10 a seat.')).not.toContain('katex')
    expect(html('Run `echo $HOME $PATH` now.')).not.toContain('katex')
    expect(html('```bash\necho "$a and $b"\n```')).not.toContain('katex')
    expect(html('So $x_{n+1', true)).not.toContain('katex')
  })
  it('CODE-07: a broken formula shows as written, without an error', () => {
    const out = html('Bad: $\\frac{1}{$ end.')
    expect(out).not.toContain('katex-error')
    expect(textOf(out)).toContain('\\frac{1}{')
  })
  it('CODE-07: without the option the parser leaves $ alone', () => {
    expect(JSON.stringify(mdToDoc('a $x$ b'))).not.toContain('math')
  })
})

describe('what the model is told', () => {
  it('CODE-08: both Asks ask for Markdown, fenced code with its language, and LaTeX math', async () => {
    const { chatPrompt } = await import('../src/main/chat')
    const { libraryHead } = await import('../src/main/library/prompt')
    for (const p of [chatPrompt({ context: 'c', question: 'q', history: [], recording: false }), libraryHead]) {
      expect(p).toMatch(/Write in Markdown/)
      expect(p).toMatch(/fenced code block with its language/)
      expect(p).toMatch(/LaTeX: \$…\$ inline, \$\$…\$\$ on its own line/)
    }
  })
})
