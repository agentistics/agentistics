import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// Q13: both schedulers in sse.ts must be given the ceiling, or the pressure deferral is unbounded again.
test('every createRebuildScheduler call in sse.ts passes maxDeferMs', () => {
  const source = readFileSync(join(import.meta.dir, 'sse.ts'), 'utf8')
  const calls = source.match(/createRebuildScheduler\(\{/g) ?? []
  const ceilings = source.match(/maxDeferMs: MAX_PRESSURE_DEFER_MS/g) ?? []
  expect(calls.length).toBeGreaterThanOrEqual(2)
  expect(ceilings.length).toBe(calls.length)
})
