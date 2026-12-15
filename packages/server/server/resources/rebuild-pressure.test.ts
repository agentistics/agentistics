import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendResourceDiagnostic, parsePressure, pressureDelay } from './rebuild-pressure'
import { createRebuildScheduler } from '../rebuild-scheduler'

test('available RAM and PSI defer background allocations; unknown probes are not false zeroes', () => {
  expect(parsePressure('', '')).toEqual({ available: null, free: null, swapFree: null, some: null, full: null, contiguous512KBlocks: null })
  const sample = parsePressure('MemAvailable: 8388608 kB\nSwapFree: 4000000 kB', 'some avg10=0.21 avg60=0.10\nfull avg10=0.00 avg60=0.00')
  expect(sample.available).toBe(8 * 1024 ** 3); expect(pressureDelay(sample)).toBe(0)
  expect(pressureDelay({ ...sample, available: 3 * 1024 ** 3 })).toBe(30_000)
  expect(pressureDelay({ ...sample, full: 5 })).toBe(30_000)
  expect(pressureDelay({ ...sample, some: 20 })).toBe(30_000)
  const fragmented = parsePressure('MemAvailable: 8388608 kB', '', 'Node 0, zone Normal 10 20 30 40 50 60 70 0 0 0 0\nNode 0, zone DMA 0 0 0 0 0 0 0 4 2 1 0')
  expect(fragmented.contiguous512KBlocks).toBe(0)
  expect(pressureDelay(fragmented)).toBe(30_000) // the observed allocation failure can precede low MemAvailable
  expect(pressureDelay(parsePressure('MemAvailable: 8388608 kB', '', 'Node 0, zone Normal 0 0 0 0 0 0 0 1 0 0 0'))).toBe(0)
})

test('pressure preserves/coalesces pending changes; recovery starts exactly one build', async () => {
  let pressure = true, builds = 0, notified = 0
  let timer: (() => void) | null = null
  const scheduler = createRebuildScheduler({ build: async () => { builds++ }, onRebuilt: () => { notified++ },
    debounceMs: 1, minGapMs: 0, deferMs: () => pressure ? 30_000 : 0,
    setTimer: f => { timer = f; return f }, clearTimer: () => { timer = null } })
  const fire = async () => { const f = timer; timer = null; f?.(); for (let i = 0; i < 10; i++) await Promise.resolve() }
  scheduler.changed(); await fire()
  expect(builds).toBe(0); expect(scheduler.state().pending).toBe(true)
  scheduler.changed(); scheduler.changed(); await fire()
  expect(builds).toBe(0)
  pressure = false; await fire()
  expect(builds).toBe(1); expect(notified).toBe(1); expect(scheduler.state()).toEqual({ running: false, pending: false })
})

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
test('resource diagnostics rotate within two small files and contain no prompt payload', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pressure-log-')); dirs.push(dir)
  for (let i = 0; i < 30; i++) appendResourceDiagnostic(dir, { rss: i, available: 5000 }, 150)
  expect(readdirSync(dir).sort()).toEqual(['resources.jsonl', 'resources.jsonl.1'])
  for (const f of readdirSync(dir)) {
    const raw = readFileSync(join(dir, f), 'utf8')
    expect(Buffer.byteLength(raw)).toBeLessThanOrEqual(150)
    for (const line of raw.trim().split('\n')) expect(Object.keys(JSON.parse(line)).sort()).toEqual(['available', 'rss'])
  }
})
