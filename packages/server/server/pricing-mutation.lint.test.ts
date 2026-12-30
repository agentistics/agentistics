import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

/**
 * pricing-mutation.lint — nobody edits the price table at runtime.
 *
 * The dashboard used to download `/api/rates` and write each row into the SHARED `MODEL_PRICING` object, and
 * to invent the 1h cache-write rate as `input * 2` for every vendor. Server, MCP, CLI and Benchmark kept
 * the bundled table, so one number had two values depending on which response had arrived. Prices now travel
 * as an immutable snapshot (`PricingSnapshot`) and the bundled table is read-only everywhere outside the
 * module that defines it (`packages/core/src/types.ts`).
 *
 * Refused outside that module (aliases included):
 *   MODEL_PRICING[x] = …      MODEL_PRICING.x = …      delete MODEL_PRICING[x]
 *   Object.assign / defineProperty / setPrototypeOf on it      const P = MODEL_PRICING; P[x] = …
 *   `cacheWrite1h: <something>.input * 2` — a derived 1h rate that no vendor published.
 * The same holds for `BASE_MODEL_PRICING`.
 */

const ROOT = join(import.meta.dir, '..', '..', '..')
const SCAN = ['packages/core/src', 'packages/server', 'packages/web/src', 'packages/tui/src', 'packages/mcp', 'packages/vscode/src']
const OWNER = 'packages/core/src/types.ts'
const TABLES = String.raw`(?:BASE_)?MODEL_PRICING`

interface Violation { rule: string; text: string }

const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/[^\n]*/gm, '$1')

/** Pure: the shapes of a mutation of the table, including through an alias. */
export function findMutations(source: string): Violation[] {
  const code = stripComments(source)
  const out: Violation[] = []
  const add = (rule: string, re: RegExp) => { for (const m of code.matchAll(re)) out.push({ rule, text: m[0].trim().slice(0, 90) }) }
  const names = [TABLES]
  // Aliases: `const P = MODEL_PRICING` (a spread copy is a different object and is fine).
  for (const m of code.matchAll(new RegExp(String.raw`\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:${TABLES})\s*(?:as\b[^;\n]*)?(?:;|\n|$)`, 'g'))) names.push(m[1]!)
  for (const n of names) {
    add('assign', new RegExp(String.raw`\b${n}\s*(?:\[[^\]]*\]|\.[A-Za-z_$][\w$]*)(?:\s*(?:\[[^\]]*\]|\.[A-Za-z_$][\w$]*))*\s*(?:[-+*/|&?]{0,2}=|\+\+|--)(?!=)`, 'g'))
    add('delete', new RegExp(String.raw`\bdelete\s+${n}\b`, 'g'))
    add('mutator', new RegExp(String.raw`\bObject\.(?:assign|defineProperty|defineProperties|setPrototypeOf)\s*\(\s*${n}\b`, 'g'))
  }
  add('assign', new RegExp(String.raw`\b${TABLES}\s*(?:[-+*/|&]|\?\?|\|\||&&)?=(?!=)`, 'g'))
  add('derived-1h', /\bcacheWrite1h\s*:\s*[\w$.?]+\.input\s*\*\s*2\b/g)
  return out
}

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  const walk = (d: string) => {
    let entries: string[]
    try { entries = readdirSync(d) } catch { return }
    for (const name of entries) {
      const p = join(d, name)
      if (statSync(p).isDirectory()) { if (name === 'node_modules' || name === 'dist' || name === '.worktrees') continue; walk(p); continue }
      if (!/\.(ts|tsx)$/.test(name) || /\.test\.tsx?$/.test(name) || name.endsWith('.generated.ts')) continue
      out.push(p)
    }
  }
  walk(join(ROOT, dir))
  return out
}

describe('the bundled price table is read-only outside core', () => {
  test('the sweep covers real files (an empty one would pass vacuously)', () => {
    const files = SCAN.flatMap(sourceFiles)
    expect(files.length).toBeGreaterThan(500)
    expect(files.map(f => relative(ROOT, f))).toContain('packages/web/src/App.tsx')
  })

  test('no product file mutates MODEL_PRICING or derives a 1h rate', () => {
    const found = SCAN.flatMap(sourceFiles)
      .filter(f => relative(ROOT, f) !== OWNER)
      .flatMap(f => findMutations(readFileSync(f, 'utf8')).map(v => `${relative(ROOT, f)}: ${v.rule}: ${v.text}`))
    expect(found).toEqual([])
  })

  test('the web no longer fetches prices to put them in a table', () => {
    const app = readFileSync(join(ROOT, 'packages/web/src/App.tsx'), 'utf8')
    expect(app).not.toMatch(/MODEL_PRICING/)
  })
})

describe('negative fixtures: the lint catches the known bypasses', () => {
  const caught = (src: string, rule: string) => expect(findMutations(src).map(v => v.rule)).toContain(rule)

  test('the bug that shipped: an indexed write fed by a response, with a derived 1h rate', () => {
    caught("MODEL_PRICING[id] = { ...price, cacheWrite1h: price.input * 2 }", 'assign')
    caught("MODEL_PRICING[id] = { ...price, cacheWrite1h: price.input * 2 }", 'derived-1h')
  })
  test('property writes, compound writes and delete', () => {
    caught("MODEL_PRICING['claude-x'].input = 1", 'assign')
    caught("MODEL_PRICING.foo = bar", 'assign')
    caught("MODEL_PRICING[id].output += 1", 'assign')
    caught("delete MODEL_PRICING[id]", 'delete')
    caught("MODEL_PRICING = {}", 'assign')
  })
  test('mutator functions', () => {
    caught("Object.assign(MODEL_PRICING, fetched)", 'mutator')
    caught("Object.defineProperty(MODEL_PRICING, 'x', { value: 1 })", 'mutator')
  })
  test('through an alias, a typed alias or a cast', () => {
    caught("const P = MODEL_PRICING\nP[id] = row", 'assign')
    caught("const table: Record<string, X> = MODEL_PRICING;\ntable[id].input = 2", 'assign')
    caught("const t = MODEL_PRICING as Record<string, X>\nObject.assign(t, rows)", 'mutator')
  })
  test('the base table too', () => {
    caught("BASE_MODEL_PRICING[id] = row", 'assign')
  })
  test('what is legitimate passes: reads, comparisons, spreads, a comment', () => {
    expect(findMutations("const p = MODEL_PRICING[id]; if (MODEL_PRICING[id] === undefined) return")).toEqual([])
    expect(findMutations("const copy = { ...MODEL_PRICING }\ncopy[id] = row")).toEqual([])
    expect(findMutations("for (const [id, p] of Object.entries(MODEL_PRICING)) out[id] = p")).toEqual([])
    expect(findMutations("// MODEL_PRICING[id] = row would be a bug")).toEqual([])
    expect(findMutations("const price = { input: 1, cacheWrite1h: 2 }")).toEqual([])
  })
})
