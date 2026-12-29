import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { stripComments } from './stripComments'

/**
 * The "i" popovers on the Overview cards say HOW a figure is calculated, in plain words. They must
 * never say where a file lives, what a field is called, which endpoint answers, or list harnesses
 * by hand (a hand-written list is always one harness behind). Read from the SOURCE, comments
 * stripped, so the rule binds the text a person actually reads.
 */
const root = join(import.meta.dir, '..')

const FORBIDDEN: Array<[string, RegExp]> = [
  ['a disk path (~/)', /~\//],
  ['a json file', /\.json/],
  ['stats-cache', /stats-cache/i],
  ['an API route', /\/api\//],
  ['git log', /git log/],
  ['a *_count field', /_count/],
  ['tool_counts', /tool_counts/],
  ['HARNESS_LABELS', /HARNESS_LABELS/],
]
const HARNESS_NAMES = /\b(Claude|Codex|Gemini|Copilot|Antigravity|Kimi|OpenCode|Hermes)\b/g

/** The `infoItems` memo in App.tsx, with line and block comments removed. */
function infoItemsSource(): string {
  const src = readFileSync(join(root, 'App.tsx'), 'utf8')
  const start = src.indexOf('const infoItems = useMemo(')
  const end = src.indexOf('}, [costBasis, lang])', start)
  expect(start).toBeGreaterThan(-1)
  expect(end).toBeGreaterThan(start)
  return stripComments(src.slice(start, end))
}

test('no "i" text names a path, a file, a field, a route or a command', () => {
  const text = infoItemsSource()
  for (const [what, re] of FORBIDDEN) {
    expect({ what, found: re.test(text) }).toEqual({ what, found: false })
  }
})

test('no "i" text lists harnesses by name', () => {
  const names = new Set((infoItemsSource().match(HARNESS_NAMES) ?? []))
  // One name in passing is not a list; two or more is.
  expect([...names].length).toBeLessThan(2)
})

test('the modal has no "source" section any more', () => {
  const modal = readFileSync(join(root, 'components/InfoModal.tsx'), 'utf8')
  expect(modal).not.toMatch(/item\.source|Fonte dos dados|Data source/)
  const twoPaths = infoItemsSource()
  expect(twoPaths).not.toMatch(/twoPaths|SESSION_SOURCES|CLAUDE_ONLY|\bsource:/)
})

test('every item has a "how", in both languages', () => {
  const text = infoItemsSource()
  expect((text.match(/\bhow:/g) ?? []).length).toBe(10)
  expect(text).not.toMatch(/\bformula:/)
})
