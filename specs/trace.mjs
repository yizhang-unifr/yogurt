#!/usr/bin/env node
// Lists every acceptance criterion in specs/*/spec.md and the tests that name it ("LLM-03: ..." in a test title).
// Exits 1 when an approved spec has a criterion no test names. Usage: node specs/trace.mjs
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const root = join(import.meta.dirname, '..')
const walk = (dir) => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n)
  if (n === 'node_modules' || n === 'data') return []
  return statSync(p).isDirectory() ? walk(p) : [p]
})

const specs = readdirSync(join(root, 'specs')).filter((d) => statSync(join(root, 'specs', d)).isDirectory()).map((d) => {
  const text = readFileSync(join(root, 'specs', d, 'spec.md'), 'utf8')
  const status = /^状态：\s*(\S+)/m.exec(text)?.[1] ?? 'draft'
  const ids = [...text.matchAll(/^- \*\*([A-Z]+-\d+)/gm)].map((m) => m[1])
  return { d, status, ids }
})

const testFiles = [...walk(join(root, 'app', 'test')), ...walk(join(root, 'app', 'eval'))].filter((f) => /\.test\.ts$/.test(f))
const refs = new Map()
for (const f of testFiles) {
  for (const m of readFileSync(f, 'utf8').matchAll(/['"`]([A-Z]+-\d+):/g)) {
    if (!refs.has(m[1])) refs.set(m[1], new Set())
    refs.get(m[1]).add(relative(root, f))
  }
}

let missing = 0
for (const s of specs) {
  console.log(`\n${s.d} (${s.status})`)
  for (const id of s.ids) {
    const files = [...(refs.get(id) ?? [])]
    if (!files.length && s.status !== 'draft') missing++
    console.log(`  ${files.length ? '✓' : '·'} ${id}${files.length ? `  ${files.join(', ')}` : ''}`)
  }
}
if (missing) { console.error(`\n${missing} criteria in approved specs have no test`); process.exit(1) }
