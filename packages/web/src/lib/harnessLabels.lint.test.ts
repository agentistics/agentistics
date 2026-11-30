import { expect, test } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { HARNESS_CATALOG, HARNESS_LABELS, HARNESS_ORDER } from '@agentistics/core'

/**
 * ONE name per assistant. Settings said "Claude / Codex / Gemini / Copilot" while Accounts said "Claude Code / Codex CLI /
 * Gemini CLI / Copilot CLI": two sources for one name. The display name lives in `HARNESS_CATALOG[id].label`
 * (`HARNESS_LABELS` is derived from it), and a screen reads it from there. This fails on a string literal, `case` or JSX
 * text that IS an assistant's name (or a former alias of it) in production code of the web, server, MCP and TUI packages.
 * A genuine exception (a model family, a vendor) takes `@harness-label-intentional` plus a reason on the same or the previous line.
 */
const ROOT = join(import.meta.dir, '..', '..', '..')
const PACKAGES = ['web/src', 'server/server', 'mcp', 'tui/src']
const ALIASES = ['Claude', 'Codex CLI', 'Gemini', 'Copilot CLI', 'Kimi Code', 'Antigravity CLI']
const NAMES = new Set<string>([...HARNESS_ORDER.map(id => HARNESS_CATALOG[id].label), ...ALIASES])

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) files(p, out)
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.|\.generated\.|\.d\.ts$/.test(name)) out.push(p)
  }
  return out
}

/** The source with comments blanked, line by line (line numbers are preserved). A `/*` glued to text (`'src/*'`) is not one. */
function codeLines(lines: string[]): string[] {
  let inBlock = false
  return lines.map(raw => {
    let line = raw
    if (inBlock) { const end = line.indexOf('*/'); if (end < 0) return ''; line = line.slice(end + 2); inBlock = false }
    line = line.replace(/(^|[\s{(;,])\/\*.*?\*\//g, '$1')
    const open = line.search(/(?<=^|[\s{(;,])\/\*/)
    if (open >= 0) { line = line.slice(0, open); inBlock = true }
    return line.replace(/\/\/.*$/, (m, off) => (/['"`]/.test(line.slice(0, off)) ? m : ''))
  })
}

/**
 * Where an assistant's name is written by hand: a string literal that is exactly the name (as a value, an argument or a
 * `case`), or — in `.tsx` — JSX text that is exactly the name (`<b>Name</b>`, on one line or several). Comments are not code.
 */
export function hardCodedNames(src: string, jsx = false): { line: number; name: string }[] {
  const hits: { line: number; name: string }[] = []
  const lines = src.split('\n')
  const code = codeLines(lines)
  const hit = (index: number, name: string) => {
    if (!NAMES.has(name)) return
    if ([lines[index], lines[index - 1]].some(l => /@harness-label-intentional\s+\S/.test(l ?? ''))) return
    hits.push({ line: index + 1, name })
  }
  code.forEach((line, i) => {
    for (const m of line.matchAll(/(?<=(?:^|[:(,=\[?&|{]|=>|\breturn|\bcase|\+)\s*)(['"`])([^'"`\n]{3,24})\1/g)) hit(i, m[2]!)
  })
  if (jsx) {
    const text = code.join('\n')
    // Text between a tag's `>` and the next tag. `=>` is an arrow, not the end of a tag.
    for (const m of text.matchAll(/(?<!=)>(\s*)([^<>{}\n]{3,40}?)\s*<[/A-Za-z>]/g)) {
      hit(text.slice(0, m.index + 1 + m[1]!.length).split('\n').length - 1, m[2]!)
    }
  }
  return hits
}

test('the catalog is where every display name lives', () => {
  for (const id of HARNESS_ORDER) expect(HARNESS_LABELS[id]).toBe(HARNESS_CATALOG[id].label)
})

test('no screen hard-codes an assistant display name instead of reading the catalog', () => {
  const found: string[] = []
  for (const pkg of PACKAGES) {
    for (const f of files(join(ROOT, pkg))) {
      const rel = relative(ROOT, f)
      // The whats-new copy is dated prose about a release; the catalog itself is the source.
      if (rel.includes('whatsNew/')) continue
      for (const h of hardCodedNames(readFileSync(f, 'utf8'), f.endsWith('.tsx'))) found.push(`${rel}:${h.line}  '${h.name}'`)
    }
  }
  expect(found).toEqual([])
})

test('the scanner catches a hard-coded label and ignores comments and prose', () => {
  expect(hardCodedNames("const a = 'Codex CLI'")).toHaveLength(1)
  expect(hardCodedNames("x: { label: 'Claude Code' }")).toHaveLength(1)
  expect(hardCodedNames("// 'Claude Code'\nconst a = 1")).toHaveLength(0)
  expect(hardCodedNames("const a = 'Claude Code usage dashboard'")).toHaveLength(0)
  expect(hardCodedNames("// @harness-label-intentional model family\nconst a = 'Gemini'")).toHaveLength(0)
})

test('the scanner catches case literals and JSX text', () => {
  expect(hardCodedNames("switch (x) { case 'Claude': return 1 }")).toHaveLength(1)
  expect(hardCodedNames('const a = <b>Copilot CLI</b>', true)).toHaveLength(1)
  expect(hardCodedNames('<td>\n  Gemini CLI\n</td>', true)).toEqual([{ line: 2, name: 'Gemini CLI' }])
  expect(hardCodedNames('<b>Copilot reports tokens only at shutdown</b>', true)).toHaveLength(0)
  expect(hardCodedNames('{/* <b>Codex</b> */}', true)).toHaveLength(0)
  expect(hardCodedNames('{/* @harness-label-intentional model family */}\n<b>Gemini</b>', true)).toHaveLength(0)
  expect(hardCodedNames("const glob = 'src/*'\nconst a = 'Codex'")).toHaveLength(1)
})
