import hljs from 'highlight.js/lib/core'
import bash from 'highlight.js/lib/languages/bash'
import c from 'highlight.js/lib/languages/c'
import cpp from 'highlight.js/lib/languages/cpp'
import csharp from 'highlight.js/lib/languages/csharp'
import css from 'highlight.js/lib/languages/css'
import go from 'highlight.js/lib/languages/go'
import java from 'highlight.js/lib/languages/java'
import javascript from 'highlight.js/lib/languages/javascript'
import json from 'highlight.js/lib/languages/json'
import kotlin from 'highlight.js/lib/languages/kotlin'
import markdown from 'highlight.js/lib/languages/markdown'
import python from 'highlight.js/lib/languages/python'
import rust from 'highlight.js/lib/languages/rust'
import sql from 'highlight.js/lib/languages/sql'
import swift from 'highlight.js/lib/languages/swift'
import typescript from 'highlight.js/lib/languages/typescript'
import xml from 'highlight.js/lib/languages/xml'
import yaml from 'highlight.js/lib/languages/yaml'
import katex from 'katex'

/**
 * Code and formulas in Ask's answers (specs/005-answer-code): highlight.js colours code by its language (CODE-06), KaTeX
 * typesets LaTeX (CODE-07). Both give HTML: highlight.js escapes the code and only adds spans; KaTeX runs untrusted
 * (no links, no HTML from the formula).
 */
for (const [name, lang] of Object.entries({ bash, c, cpp, csharp, css, go, java, javascript, json, kotlin, markdown, python, rust, sql, swift, typescript, xml, yaml })) hljs.registerLanguage(name, lang)

/** below this an automatic guess is not trusted: the code shows plain */
const SURE = 3

/** the code as highlighted HTML, or undefined to show it plain */
export function highlightCode(code: string, language: string): string | undefined {
  const lang = language.trim().toLowerCase()
  try {
    if (lang) return hljs.getLanguage(lang) ? hljs.highlight(code, { language: lang, ignoreIllegals: true }).value : undefined
    const guess = hljs.highlightAuto(code)
    return guess.relevance >= SURE ? guess.value : undefined
  } catch { return undefined }
}

/** the formula as HTML, or undefined when it does not parse (shown as written) */
export function typeset(tex: string, display: boolean): string | undefined {
  try { return katex.renderToString(tex, { displayMode: display, throwOnError: true, trust: false, output: 'html' }) } catch { return undefined }
}
