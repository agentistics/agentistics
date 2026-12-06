import { afterEach, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createUsageTelemetry } from './telemetry'
import { startTelemetrySchedule, TELEMETRY_PARTIAL_MS, TELEMETRY_RETRY_MS,TELEMETRY_TICK_MS, type TelemetryTickDeps } from './telemetry-tick'

const dirs: string[] = []
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }) })

/** A real usage store with one closed, unsent day, and a receiver whose answer the test chooses. */
async function setup(answer: () => Response | Promise<Response>) {
  const dir = await mkdtemp(join(tmpdir(), 'usage-tick-')); dirs.push(dir)
  let now = new Date('2026-12-04T12:00:00Z')
  const lines: string[] = [], posts: string[] = []
  const store = createUsageTelemetry({
    dataDir: dir, tmpDir: '/not-this-test-temp', env: {}, isCompiled: true, now: () => now, log: line => lines.push(line),
    preferences: async () => ({ usageNoticeSeenAt: '2026-12-04T11:00:00Z' }),
    fetchFn: (async (_url: unknown, init: RequestInit) => { posts.push(String(init.body)); return answer() }) as typeof fetch,
  })
  await store.track('web.rota.inicio', 'web')
  now = new Date('2026-12-05T12:50:00Z')
  const deps = (extra: Partial<TelemetryTickDeps> = {}): TelemetryTickDeps => ({
    enabled: async () => true, clear: () => store.clear(), ping: async () => false,
    capture: () => store.captureHarness([]), send: () => store.sendClosedDays(),
    sendToday: () => store.sendToday(), pending: () => store.pendingClosed(), log: line => lines.push(line), ...extra,
  })
  return { store, lines, posts, deps, setNow: (value: string) => { now = new Date(value) } }
}
function timers() {
  const once: { fn: () => void; ms: number }[] = [], every: { fn: () => void; ms: number }[] = []
  return { once, every, api: { timeout: (fn: () => void, ms: number) => { once.push({ fn, ms }) }, interval: (fn: () => void, ms: number) => { every.push({ fn, ms }) } } }
}

test('a throwing ping and capture still send the closed days, and each failure is one log line', async () => {
  const s = await setup(() => Response.json({ ok: true }))
  const boom = async () => { throw new Error('boom\nsecond line') }
  await startTelemetrySchedule(s.deps({ ping: boom, capture: boom }), timers().api)
  expect(s.posts).toHaveLength(1)
  expect(s.lines).toEqual(['[telemetry] ping failed: error', '[telemetry] harness count failed: error'])
})

test('a receiver without the route (404) is logged and retried soon, not at the next 6 h tick', async () => {
  let status = 404
  const s = await setup(() => new Response('x', { status }))
  const t = timers()
  await startTelemetrySchedule(s.deps(), t.api)
  expect(s.lines).toEqual(['[telemetry] usage send failed: http 404; will retry'])
  expect(t.every.map(e => e.ms)).toEqual([TELEMETRY_PARTIAL_MS])
  expect(TELEMETRY_TICK_MS).toBe(6 * TELEMETRY_PARTIAL_MS)
  expect(t.once.map(e => e.ms)).toEqual([TELEMETRY_RETRY_MS])
  expect(TELEMETRY_RETRY_MS).toBeLessThanOrEqual(15 * 60_000)

  status = 200
  t.once[0]!.fn()
  while ((await s.store.preview()).length) await Bun.sleep(5)
  expect(s.posts).toHaveLength(2)
  expect(t.once).toHaveLength(1)
})

test('retries never stack, and a network failure names only the error kind', async () => {
  const s = await setup(() => { throw new DOMException('https://example/secret', 'TimeoutError') })
  const t = timers()
  await startTelemetrySchedule(s.deps(), t.api)
  await hours(t, 6)
  while (s.posts.length < 2) await Bun.sleep(5)
  await Bun.sleep(20)
  expect(t.once).toHaveLength(1)
  expect(s.lines[0]).toBe('[telemetry] usage send failed: timeout; will retry')
  expect((await s.store.preview())).toHaveLength(1)
})

test('each tick and each hour post today; the hourly run skips capture and sends nothing when off', async () => {
  const s = await setup(() => Response.json({ ok: true }))
  const t = timers()
  let on = true, captures = 0
  await s.store.track('web.rota.inicio', 'web')
  await startTelemetrySchedule(s.deps({ enabled: async () => on, capture: async () => { captures++ } }), t.api)
  expect(s.posts.map(p => JSON.parse(p).day)).toEqual(['2026-12-04', '2026-12-05'])
  const hourly = t.every.find(e => e.ms === TELEMETRY_PARTIAL_MS)!
  hourly.fn()
  while (s.posts.length < 3) await Bun.sleep(5)
  expect(JSON.parse(s.posts[2]!).day).toBe('2026-12-05')
  on = false
  hourly.fn(); await Bun.sleep(30)
  expect(s.posts).toHaveLength(3)
  expect(captures).toBe(1)
})

/** Fires the one hourly timer `n` times, letting each run finish. */
async function hours(t: ReturnType<typeof timers>, n: number) {
  for (let i = 0; i < n; i++) { t.every[0]!.fn(); await Bun.sleep(30) }
}
const daysOf = (posts: string[]) => posts.map(p => JSON.parse(p).day)

test('one hourly timer: the sixth firing is the full tick and posts today once', async () => {
  const s = await setup(() => Response.json({ ok: true }))
  const t = timers()
  let pings = 0
  await s.store.track('web.rota.inicio', 'web')
  await startTelemetrySchedule(s.deps({ ping: async () => { pings++ } }), t.api)
  expect(t.every.map(e => e.ms)).toEqual([TELEMETRY_PARTIAL_MS])
  await hours(t, 5)
  expect(pings).toBe(1)
  expect(s.posts).toHaveLength(7)
  await hours(t, 1)
  expect(pings).toBe(2)
  expect(s.posts).toHaveLength(8)
})

test('a firing that overlaps a running tick is skipped: today is not posted twice', async () => {
  const s = await setup(() => Response.json({ ok: true }))
  const t = timers()
  await s.store.track('web.rota.inicio', 'web')
  let release!: () => void
  const gate = new Promise<void>(r => { release = r })
  const boot = startTelemetrySchedule(s.deps({ ping: () => gate }), t.api)
  await hours(t, 6)
  expect(s.posts).toHaveLength(0)
  release(); await boot
  expect(daysOf(s.posts)).toEqual(['2026-12-04', '2026-12-05'])
  // The full tick that was skipped is still due at the next firing.
  let pings = 0
  const u = timers()
  let free!: () => void
  const slow = new Promise<void>(r => { free = r })
  const again = startTelemetrySchedule(s.deps({ ping: async () => { if (++pings === 1) await slow } }), u.api)
  await hours(u, 6)
  free(); await again
  await hours(u, 1)
  expect(pings).toBe(2)
})

test('the short retry offers closed days only, never today', async () => {
  let status = 503
  const s = await setup(() => new Response('x', { status }))
  const t = timers()
  await s.store.track('web.rota.inicio', 'web')
  await startTelemetrySchedule(s.deps(), t.api)
  expect(daysOf(s.posts)).toEqual(['2026-12-04', '2026-12-05'])
  status = 200
  t.once[0]!.fn()
  await Bun.sleep(50)
  expect(daysOf(s.posts)).toEqual(['2026-12-04', '2026-12-05', '2026-12-04'])
})

test('after UTC midnight yesterday\'s partial goes out as final exactly once', async () => {
  const s = await setup(() => Response.json({ ok: true }))
  const t = timers()
  await s.store.track('web.rota.inicio', 'web')
  await startTelemetrySchedule(s.deps(), t.api)
  s.setNow('2026-12-06T00:30:00Z')
  s.posts.length = 0
  await hours(t, 12)
  expect(daysOf(s.posts)).toEqual(['2026-12-05'])
})

test('a failing step logs its name and the error kind, never the message', async () => {
  const s = await setup(() => Response.json({ ok: true }))
  const boom = async () => { throw new TypeError('https://example/secret-id') }
  await startTelemetrySchedule(s.deps({ ping: boom, sendToday: boom, capture: async () => { throw 'raw secret' } }), timers().api)
  expect(s.lines).toEqual(['[telemetry] ping failed: error', '[telemetry] harness count failed: error', '[telemetry] usage partial send failed: error'])
})

test('a hostile error name never reaches the log: only the fixed categories do', async () => {
  const hostile = Object.assign(new Error('x'), { name: 'https://example/secret-id\nsecond' })
  for (const [thrown, category] of [[hostile, 'error'], [Object.assign(new Error('x'), { code: 'ECONNREFUSED' }), 'network'],
    [new DOMException('x', 'AbortError'), 'timeout'], [{ status: 429 }, 'http 429'], [{ status: '/secret' }, 'error']] as const) {
    const s = await setup(() => Response.json({ ok: true }))
    await startTelemetrySchedule(s.deps({ ping: async () => { throw thrown } }), timers().api)
    expect(s.lines).toEqual([`[telemetry] ping failed: ${category}`])
  }
  const s = await setup(() => { throw hostile })
  await startTelemetrySchedule(s.deps(), timers().api)
  expect(s.lines).toEqual(['[telemetry] usage send failed: network; will retry'])
})

test('a retry that fires during a long tick is skipped and armed again, never run beside it', async () => {
  let status = 503
  const s = await setup(() => new Response('x', { status }))
  const t = timers()
  let pings = 0, release!: () => void
  const gate = new Promise<void>(r => { release = r })
  await startTelemetrySchedule(s.deps({ ping: async () => { if (++pings === 2) await gate } }), t.api)
  expect(t.once).toHaveLength(1)
  await hours(t, 6)
  const before = s.posts.length
  status = 200
  t.once[0]!.fn(); await Bun.sleep(40)
  expect(s.posts).toHaveLength(before)
  expect(t.once).toHaveLength(2)
  release(); await Bun.sleep(50)
  expect(s.posts).toHaveLength(before + 1)
})

test('an hourly firing during a retry is skipped', async () => {
  let release!: () => void, slow = false
  const gate = new Promise<void>(r => { release = r })
  const s = await setup(() => new Response('x', { status: 503 }))
  const t = timers()
  let sends = 0, partials = 0
  await startTelemetrySchedule(s.deps({ send: async () => { sends++; if (slow) await gate }, sendToday: async () => { partials++ }, pending: async () => 1 }), t.api)
  slow = true
  t.once[0]!.fn(); await Bun.sleep(20)
  await hours(t, 1)
  expect([sends, partials]).toEqual([2, 1])
  release()
})

test('telemetry switched off clears and sends nothing', async () => {
  const s = await setup(() => Response.json({}))
  await startTelemetrySchedule(s.deps({ enabled: async () => false }), timers().api)
  expect(s.posts).toHaveLength(0)
  expect(await s.store.preview()).toEqual([])
})
