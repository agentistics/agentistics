import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const css = readFileSync(join(import.meta.dir, '..', 'index.css'), 'utf8')

test('the status band\'s painted ground never covers what the composer draws below it (notices, buttons)', () => {
  // The band's 100vmax shadow is clipped into its own stacking context, so it paints above any in-flow
  // sibling that follows it: every one of them has to be positioned above it (OPENCODE.PERGUNTA-PRESA).
  expect(css).toMatch(/:where\(\.ag-composer-status ~ \*\)\s*\{\s*position:\s*relative;\s*z-index:\s*1;?\s*\}/)
})

test('390px footer: the character count is never clipped, the left group (model, mode) gives way instead', () => {
  const rules = [...css.matchAll(/\.ag-composer-status-count\s*\{([^}]*)\}/g)].map(m => m[1]!)
  expect(rules.length).toBeGreaterThan(0)
  for (const body of rules) {
    expect(body).not.toMatch(/max-width/)
    expect(body).not.toMatch(/text-overflow:\s*ellipsis/)
  }
  expect(css).toMatch(/\.ag-composer-status-right\s*\{\s*flex-shrink:\s*0;?\s*\}/)
  expect(css).toMatch(/\.ag-composer-status-left\s*\{[^}]*overflow:\s*hidden/)
})
