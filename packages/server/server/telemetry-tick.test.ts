import { afterEach, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createUsageTelemetry } from './telemetry'
import { startTelemetrySchedule, TELEMETRY_RETRY_MS, TELEMETRY_TICK_MS, type TelemetryTickDeps } from './telemetry-tick'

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
    pending: async () => (await store.preview()).length, log: line => lines.push(line), ...extra,
  })
  return { store, lines, posts, deps }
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
  expect(s.lines).toEqual(['[telemetry] ping failed: boom', '[telemetry] harness count failed: boom'])
})

test('a receiver without the route (404) is logged and retried soon, not at the next 6 h tick', async () => {
  let status = 404
  const s = await setup(() => new Response('x', { status }))
  const t = timers()
  await startTelemetrySchedule(s.deps(), t.api)
  expect(s.lines).toEqual(['[telemetry] usage send failed: HTTP 404; will retry'])
  expect(t.every.map(e => e.ms)).toEqual([TELEMETRY_TICK_MS])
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
  t.every[0]!.fn()
  while (s.posts.length < 2) await Bun.sleep(5)
  await Bun.sleep(20)
  expect(t.once).toHaveLength(1)
  expect(s.lines[0]).toBe('[telemetry] usage send failed: TimeoutError; will retry')
  expect((await s.store.preview())).toHaveLength(1)
})

test('telemetry switched off clears and sends nothing', async () => {
  const s = await setup(() => Response.json({}))
  await startTelemetrySchedule(s.deps({ enabled: async () => false }), timers().api)
  expect(s.posts).toHaveLength(0)
  expect(await s.store.preview()).toEqual([])
})
