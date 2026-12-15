import { expect, test } from 'bun:test'
import { createRebuildScheduler } from '../rebuild-scheduler'
import { MAX_PRESSURE_DEFER_MS } from './rebuild-pressure'

function harness(maxDeferMs: number | undefined) {
  let clock = 0, builds = 0
  let timer: { f: () => void; at: number } | null = null
  const scheduler = createRebuildScheduler({ build: async () => { builds++ }, onRebuilt: () => {}, debounceMs: 1, minGapMs: 0,
    deferMs: () => 30_000, ...(maxDeferMs !== undefined ? { maxDeferMs } : {}), now: () => clock,
    setTimer: (f, ms) => { timer = { f, at: clock + ms }; return timer }, clearTimer: () => { timer = null } })
  /** Advance to the armed timer and let it run. */
  const tick = async () => { const t = timer; timer = null; if (!t) return false; clock = Math.max(clock, t.at); t.f(); for (let i = 0; i < 10; i++) await Promise.resolve(); return true }
  return { scheduler, builds: () => builds, tick, clock: () => clock }
}

test('the ceiling is minutes, not hours', () => {
  expect(MAX_PRESSURE_DEFER_MS).toBeGreaterThan(0); expect(MAX_PRESSURE_DEFER_MS).toBeLessThanOrEqual(10 * 60_000)
})

test('sustained memory pressure postpones a rebuild only up to the ceiling, then it builds anyway', async () => {
  const h = harness(120_000)
  h.scheduler.changed()
  for (let i = 0; i < 10 && h.builds() === 0; i++) await h.tick()
  expect(h.builds()).toBe(1)
  expect(h.clock()).toBeGreaterThanOrEqual(120_000)
  expect(h.clock()).toBeLessThanOrEqual(120_000 + 1000) // not a whole extra deferral step late
})

test('without a ceiling the pressure postpones forever (the old behaviour this ceiling replaces)', async () => {
  const h = harness(undefined)
  h.scheduler.changed()
  for (let i = 0; i < 50; i++) await h.tick()
  expect(h.builds()).toBe(0)
})

test('after a forced build the next postponement window starts over', async () => {
  const h = harness(60_000)
  h.scheduler.changed()
  for (let i = 0; i < 10 && h.builds() === 0; i++) await h.tick()
  expect(h.builds()).toBe(1)
  const at = h.clock()
  h.scheduler.changed()
  for (let i = 0; i < 10 && h.builds() === 1; i++) await h.tick()
  expect(h.builds()).toBe(2)
  expect(h.clock() - at).toBeGreaterThanOrEqual(60_000)
})
