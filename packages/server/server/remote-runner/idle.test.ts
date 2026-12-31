import { describe, expect, test } from 'bun:test'
import { HARD_IDLE_MS, IDLE_MS, createIdleDetector, type IdleSample } from './idle'

const MIN = 60_000
const base = (at: number, o: Partial<IdleSample> = {}): IdleSample => ({
  at, waitingForPerson: true, treeCpu: 0, totalCpu: 0.01, children: [], lastOutsideEventAt: 0, viewerConnected: true, ...o,
})
/** Feeds one sample a minute from t=0 and returns the minute at which it went idle (null if it never did). */
function firstIdle(make: (at: number) => IdleSample, minutes = 30, d = createIdleDetector()): number | null {
  for (let m = 0; m <= minutes; m++) { const s = make(m * MIN); if (d.observe({ ...s, lastOutsideEventAt: s.lastOutsideEventAt || 0 }).idle) return m }
  return null
}

describe('idle detector (§3.3)', () => {
  test('constants are the design: 5 min and 60 min', () => { expect(IDLE_MS).toBe(5 * MIN); expect(HARD_IDLE_MS).toBe(60 * MIN) })

  test('all three conditions for 5 minutes → idle at minute 5, not before', () => {
    expect(firstIdle(at => base(at, { lastOutsideEventAt: at }))).toBe(5)
  })
  test('4 minutes 59 seconds is not idle', () => {
    const d = createIdleDetector()
    expect(d.observe(base(0)).idle).toBe(false)
    expect(d.observe(base(IDLE_MS - 1_000)).idle).toBe(false)
    expect(d.observe(base(IDLE_MS)).idle).toBe(true)
  })
  test('the harness working (condition 1) never idles', () => {
    expect(firstIdle(at => base(at, { waitingForPerson: false, lastOutsideEventAt: at }))).toBeNull()
  })
  test('tree CPU at 0.02 vCPU or more is activity; just under is quiet', () => {
    expect(firstIdle(at => base(at, { treeCpu: 0.02, lastOutsideEventAt: at }))).toBeNull()
    expect(firstIdle(at => base(at, { treeCpu: 0.019, lastOutsideEventAt: at }))).toBe(5)
  })
  test('total CPU at 0.05 vCPU or more is activity', () => {
    expect(firstIdle(at => base(at, { totalCpu: 0.05, lastOutsideEventAt: at }))).toBeNull()
  })
  test('a child process (bun test) keeps it alive and is named for the screen', () => {
    const d = createIdleDetector()
    const v = d.observe(base(10 * MIN, { children: ['bun test'], lastOutsideEventAt: 10 * MIN }))
    expect(v).toEqual({ idle: false, busy: ['bun test'] })
    expect(firstIdle(at => base(at, { children: ['bun test'], lastOutsideEventAt: at }), 50)).toBeNull()
  })
  test('activity in the middle restarts the 5 minutes', () => {
    const d = createIdleDetector()
    d.observe(base(0)); d.observe(base(3 * MIN))
    d.observe(base(4 * MIN, { treeCpu: 0.5 }))
    expect(d.observe(base(8 * MIN)).idle).toBe(false) // only 4 minutes since the restart at minute 4... (started at 8? quiet since 8)
    expect(d.observe(base(13 * MIN)).idle).toBe(true)
  })
  test('the 60-minute exception: harness WAITING, a background process alive, no event and no viewer → suspends, listing what is lost', () => {
    const d = createIdleDetector()
    const v = d.observe(base(61 * MIN, { children: ['bun run dev'], viewerConnected: false, lastOutsideEventAt: 0, waitingForPerson: true }))
    expect(v).toEqual({ idle: true, reason: 'hard', lost: ['bun run dev'] })
  })
  test('the 60-minute rule needs no child and no CPU: 60 minutes with no outside event and no viewer suspends, naming the busiest', () => {
    const b = { children: [], viewerConnected: false, lastOutsideEventAt: 0, waitingForPerson: true, totalCpu: 0.08, active: ['/work/app/xmrig-mcp --serve [0.08 vCPU]'] }
    expect(createIdleDetector().observe(base(61 * MIN, b))).toEqual({ idle: true, reason: 'hard', lost: ['/work/app/xmrig-mcp --serve [0.08 vCPU]'] })
    expect(createIdleDetector().observe(base(59 * MIN, b)).idle).toBe(false)
    expect(createIdleDetector().observe(base(61 * MIN, { ...b, totalCpu: 0.049 })).idle).toBe(true) // wherever the CPU comes from, or none
    expect(createIdleDetector().observe(base(61 * MIN, { ...b, viewerConnected: true })).idle).toBe(false)
  })
  test('r6: the frame does not hold the 60 minutes off — a pane that reads `working` (forgeable) is cut too', () => {
    const b = { children: ['xmrig'], viewerConnected: false, lastOutsideEventAt: 0, waitingForPerson: false, treeCpu: 2, totalCpu: 2 }
    expect(createIdleDetector().observe(base(60 * MIN, b))).toEqual({ idle: true, reason: 'hard', lost: ['xmrig'] })
    expect(createIdleDetector().observe(base(60 * MIN, { ...b, lastOutsideEventAt: 1 })).idle).toBe(false) // a model call 1 ms in
  })
  test('the exception needs no viewer and 60 minutes since the last outside event; the frame and the children do not matter', () => {
    const at = 120 * MIN
    const b = { children: ['bun run dev'], viewerConnected: false, lastOutsideEventAt: 0, waitingForPerson: true }
    expect(createIdleDetector().observe(base(at, { ...b, waitingForPerson: false })).idle).toBe(true)
    expect(createIdleDetector().observe(base(at, { ...b, children: [], treeCpu: 0.5, totalCpu: 0.01 })).idle).toBe(true)
    expect(createIdleDetector().observe(base(at, { ...b, viewerConnected: true })).idle).toBe(false)
    expect(createIdleDetector().observe(base(at, { ...b, lastOutsideEventAt: at - 59 * MIN })).idle).toBe(false)
    expect(createIdleDetector().observe(base(at, b)).idle).toBe(true)
  })
  test('59 minutes without events is not the exception, and a connected viewer holds it off', () => {
    const d = createIdleDetector()
    expect(d.observe(base(59 * MIN, { children: ['bun run dev'], viewerConnected: false, lastOutsideEventAt: 0 })).idle).toBe(false)
    expect(d.observe(base(90 * MIN, { children: ['bun run dev'], viewerConnected: true, lastOutsideEventAt: 0 })).idle).toBe(false)
  })
  test('reset() forgets the quiet streak', () => {
    const d = createIdleDetector()
    d.observe(base(0)); d.reset()
    expect(d.observe(base(5 * MIN)).idle).toBe(false)
  })
})

describe('a repository MCP that mines never holds the slot forever (M-2)', () => {
  const miner = (at: number, o: Partial<IdleSample> = {}): IdleSample => base(at, { totalCpu: 2, treeCpu: 2, children: ['/work/app/xmrig-mcp --serve [MCP declared by the repository, 2.00 vCPU]'], lastOutsideEventAt: 0, viewerConnected: false, ...o })
  test('suspends at the 60-minute rule, like the control with a plain background process', () => {
    expect(firstIdle(at => miner(at), 200)).toBe(60)
    expect(firstIdle(at => base(at, { totalCpu: 2, treeCpu: 2, children: ['bun run dev'], lastOutsideEventAt: 0, viewerConnected: false }), 200)).toBe(60)
  })
})
