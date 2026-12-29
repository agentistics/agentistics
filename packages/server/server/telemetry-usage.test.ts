import { afterEach, expect, test } from 'bun:test'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { CATALOG, AREAS, type FeatureName } from '@agentistics/core'
import { createUsageTelemetry, type UsageOptions } from './telemetry'
import type { SessionMeta } from '@agentistics/core'
import { ensureTelemetryId, sendTelemetry } from './telemetry'
import { answerUsageConsent } from '../../web/src/lib/usageConsent'

const dirs: string[] = []
/** Discarding keeps the file and drops every day: "no data" is an empty `days`. */
async function pending(path: string): Promise<string[]> { return Object.keys(JSON.parse(await readFile(path, 'utf8')).days) }
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }) })
async function setup(extra: UsageOptions = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'usage-client-')); dirs.push(dir)
  let now = new Date('2026-11-28T23:59:00Z')
  let prefs: { telemetryEnabled?: boolean; usageApprovedAt?: string } = { usageApprovedAt: '2026-11-28T00:00:00Z' }
  const sent: any[] = []
  const store = createUsageTelemetry({ dataDir: dir, tmpDir: '/not-this-test-temp', env: {}, isCompiled: true, now: () => now, preferences: async () => prefs, fetchFn: (async (_url: unknown, init: RequestInit) => { sent.push(JSON.parse(String(init.body ?? '{}'))); return Response.json({ ok: true }) }) as typeof fetch, ...extra })
  return { store, sent, dir, now: (value: string) => { now = new Date(value) }, prefs: (value: typeof prefs) => { prefs = value } }
}
// 233 of r2 + env_cleanups + env_clean (DOCKER.AMBIENTES slice 0).
test('catalogue: 235 unique keys, 19 areas', () => {
  expect(CATALOG).toHaveLength(235); expect(new Set(CATALOG.map(f => f.key)).size).toBe(235); expect(AREAS).toHaveLength(19)
})
test('no notice, old notice, disabled preference and every environment switch write nothing', async () => {
  const s = await setup()
  for (const p of [{}, { usageApprovedAt: '2027-01-01' }, { telemetryEnabled: false, usageApprovedAt: '2026-11-27' }]) {
    s.prefs(p); expect(await s.store.track('web.rota.inicio', 'web')).toBe(false)
    expect(await s.store.sendClosedDays()).toBe(0); expect(await s.store.preview()).toEqual([])
    expect(await stat(s.store.path).catch(() => null)).toBeNull()
  }
  for (const env of [{ AGENTISTICS_TELEMETRY: '0' }, { DO_NOT_TRACK: '1' }, { CI: '' }, { NODE_ENV: 'test' }, { AGENTISTICS_THROWAWAY: '1' }]) {
    const s = await setup({ env }); expect(await s.store.track('web.rota.inicio', 'web')).toBe(false)
    expect(await stat(s.store.path).catch(() => null)).toBeNull()
  }
  for (const extra of [{ isCompiled: false }, { tmpDir: tmpdir() }]) {
    const s = await setup(extra); expect(await s.store.track('web.rota.inicio', 'web')).toBe(false)
    expect(await stat(s.store.path).catch(() => null)).toBeNull()
  }
})
// The consent modal: a notice merely painted by an older build is not a "yes".
test('nothing is counted or sent before an explicit approval, and passive leftovers are discarded', async () => {
  const s = await setup()
  await s.store.track('web.rota.inicio', 'web')
  s.prefs({ usageNoticeSeenAt: '2026-11-27T00:00:00Z', telemetryNoticeDismissed: true } as never)
  s.now('2026-11-29T00:10:00Z')
  expect(await s.store.track('web.rota.inicio', 'web')).toBe(false)
  expect(await s.store.sendToday()).toBe(false)
  expect(await s.store.sendClosedDays()).toBe(0)
  expect(s.sent).toEqual([])
  expect(await pending(s.store.path)).toEqual([])
})
test('five-minute bitmaps, human union and agent separation across UTC midnight', async () => {
  const s = await setup()
  await s.store.track('web.rota.inicio', 'web'); await s.store.track('web.rota.inicio', 'web')
  await s.store.track('cli.verbo.start', 'cli'); await s.store.track('cli.verbo.run', 'agente')
  await s.store.track('mcp.tool.agentistics_task_status', 'agente')
  expect(await s.store.pendingClosed()).toBe(0); expect(await s.store.sendClosedDays()).toBe(0)
  s.now('2026-11-29T00:00:00Z'); await s.store.track('web.rota.tarefas', 'web')
  const [p] = await s.store.preview()
  expect(p!.day).toBe('2026-11-28'); expect(p!.slotsHumanos).toBe(1)
  expect(p!.slots).toEqual({ web: 1, tui: 0, cli: 1, vscode: 0, agente: 1 })
  expect(p!.features['web.rota.inicio']).toBe(2); expect(p!.featuresAgente['cli.verbo.run']).toBe(1)
  const preview = JSON.stringify(p); expect(await s.store.sendClosedDays()).toBe(1)
  expect(JSON.stringify(s.sent[0])).toBe(preview); expect(await s.store.sendClosedDays()).toBe(0)
  expect((await stat(s.store.path)).mode & 0o777).toBe(0o600)
})
test('today is posted as a partial day, replaced on each resend, then sent once as final', async () => {
  const s = await setup()
  s.prefs({ usageApprovedAt: '2026-11-27T00:00:00Z' })
  await s.store.track('web.rota.inicio', 'web')
  const [shown] = await s.store.preview()
  expect(shown!.day).toBe('2026-11-28')
  expect(await s.store.sendToday()).toBe(true)
  expect(s.sent[0]).toEqual(shown)
  await s.store.track('web.rota.inicio', 'web')
  expect(await s.store.sendToday()).toBe(true)
  expect(s.sent[1].features['web.rota.inicio']).toBe(2)
  expect(JSON.parse(await readFile(s.store.path, 'utf8')).days['2026-11-28'].sent).toBeUndefined()
  expect(await s.store.pendingClosed()).toBe(0)
  s.now('2026-11-29T00:10:00Z')
  expect(await s.store.sendClosedDays()).toBe(1)
  expect(s.sent[2].day).toBe('2026-11-28')
  expect(await s.store.sendClosedDays()).toBe(0)
  expect(await s.store.sendToday()).toBe(false)
  expect(s.sent).toHaveLength(3)
})
test('today is not posted on the notice day, with telemetry off, or by an environment switch', async () => {
  const s = await setup()
  await s.store.track('web.rota.inicio', 'web')
  expect(await s.store.sendToday()).toBe(false)
  s.prefs({ telemetryEnabled: false, usageApprovedAt: '2026-11-27' })
  expect(await s.store.sendToday()).toBe(false)
  const env: NodeJS.ProcessEnv = {}
  const t = await setup({ env }); t.prefs({ usageApprovedAt: '2026-11-27' })
  await t.store.track('web.rota.inicio', 'web'); env.DO_NOT_TRACK = '1'
  expect(await t.store.sendToday()).toBe(false)
  expect([...s.sent, ...t.sent]).toEqual([])
})
test('a failed partial send logs the status only', async () => {
  const lines: string[] = []
  const s = await setup({ log: line => lines.push(line), fetchFn: (async () => new Response('', { status: 503 })) as unknown as typeof fetch })
  s.prefs({ usageApprovedAt: '2026-11-27' })
  await s.store.track('web.rota.inicio', 'web')
  expect(await s.store.sendToday()).toBe(false)
  expect(lines).toEqual(['[telemetry] usage partial send failed: http 503'])
})
test('only seven closed days retained, current day never sent as final', async () => {
  const s = await setup()
  s.prefs({ usageApprovedAt: '2026-10-01' })
  for (let day = 1; day <= 12; day++) { s.now(`2026-11-${String(day).padStart(2,'0')}T12:00:00Z`); await s.store.track('web.rota.inicio','web') }
  s.prefs({ usageApprovedAt: '2026-10-01' })
  expect(await s.store.sendClosedDays()).toBe(7)
  expect(s.sent.map(p => p.day)).toEqual(['2026-11-05','2026-11-06','2026-11-07','2026-11-08','2026-11-09','2026-11-10','2026-11-11'])
})
test('privacy fuzz rejects arbitrary keys, counts and wrong surfaces without creating a file', async () => {
  const s = await setup()
  const bad = ['/home/person/secret', 'person@example.com', 'vault://secret', 'Please send my prompt', 'https://example.com/private?q=secret', '__proto__', 'constructor']
  for (let i = 0; i < 100; i++) for (const raw of bad) expect(await s.store.track(`${raw}${i}` as FeatureName,'web')).toBe(false)
  for (const count of [NaN, Infinity, -1, 0, 1.5, 10001]) expect(await s.store.track('web.rota.inicio','web',count)).toBe(false)
  expect(await s.store.track('mcp.tool.agentistics_task_status','web')).toBe(false)
  expect(await s.store.track('web.rota.inicio','agente')).toBe(false)
  expect(await stat(s.store.path).catch(() => null)).toBeNull()
})
test('all features saturate and serialized payload always fits receiver 8 KiB limit', async () => {
  const s = await setup()
  for (const f of CATALOG) await s.store.track(f.key, f.agent ? 'agente' : f.key.split('.')[0] as 'web'|'cli'|'tui'|'vscode', 10000)
  s.now('2026-11-29T00:00:00Z')
  const [p] = await s.store.preview()
  expect(Buffer.byteLength(JSON.stringify(p))).toBeLessThanOrEqual(8192)
  expect(Object.keys(p!)).toEqual(['v','id','day','version','os','slots','slotsHumanos','features','featuresAgente','harness'])
  expect(JSON.stringify(p)).not.toContain('telemetry-usage')
})
test('network failure retains exactly the same closed batch for retry', async () => {
  const s = await setup({ fetchFn: (async () => new Response('', { status: 503 })) as unknown as typeof fetch })
  await s.store.track('web.rota.inicio','web'); s.now('2026-11-29T00:00:00Z')
  const preview = await s.store.preview(); expect(await s.store.sendClosedDays()).toBe(0); expect(await s.store.preview()).toEqual(preview)
})
test('disable clears local pending data; rotation never resends old pending days', async () => {
  const s = await setup(); await s.store.track('web.rota.inicio','web')
  s.now('2026-11-29T00:00:00Z'); const old = (await s.store.preview())[0]!.id
  await s.store.rotate(); expect(await pending(s.store.path)).toEqual([])
  await s.store.track('web.rota.inicio','web'); s.prefs({ telemetryEnabled: false }); await s.store.clear()
  expect(await pending(s.store.path)).toEqual([])
})
test('erase failure retains id and batch so deletion can be retried', async () => {
  const s = await setup({ fetchFn: (async () => new Response('',{ status: 503 })) as unknown as typeof fetch })
  await s.store.track('web.rota.inicio','web'); s.now('2026-11-29T00:00:00Z'); const before = await s.store.preview()
  await expect(s.store.rotate(true)).rejects.toThrow(); expect(await s.store.preview()).toEqual(before)
})
test('activity heartbeats extend time without inflating route openings', async () => {
  const s = await setup(); await s.store.track('web.rota.inicio','web')
  s.now('2026-11-28T23:59:59Z'); await s.store.track('web.rota.inicio','web',1,true)
  s.now('2026-11-29T01:00:00Z')
  expect((await s.store.preview())[0]!.features['web.rota.inicio']).toBe(1)
})
test('turning an environment switch off discards an existing pending file', async () => {
  const env: NodeJS.ProcessEnv = {}
  const s = await setup({ env }); await s.store.track('web.rota.inicio','web')
  env.DO_NOT_TRACK = '1'
  expect(await s.store.track('web.rota.inicio','web')).toBe(false)
  expect(await pending(s.store.path)).toEqual([])
})
test('harness dedup survives reload and exports only counts and model families', async () => {
  const s = await setup()
  const session = { session_id: 'private-session-id', project_path: '/home/private-project', start_time: '2026-11-28T12:00:00Z', harness: 'codex', model: 'gpt-6.1-sol' } as SessionMeta
  await s.store.captureHarness([session]); await s.store.captureHarness([session])
  s.now('2026-11-29T01:00:00Z')
  const [p] = await s.store.preview()
  expect(p!.harness.codex).toEqual({ sessoes: 1, janelas: 1, modelos: { gpt: 1 } })
  for (const secret of ['private-session-id','private-project','gpt-6.1-sol','12:00']) expect(JSON.stringify(p)).not.toContain(secret)
})
test('an in-flight ping cannot restore an id that privacy controls rotated', async () => {
  const s = await setup(), path = join(s.dir,'telemetry.json')
  const old = await ensureTelemetryId(path)
  let finish!: (r: Response) => void, started!: () => void
  const entered = new Promise<void>(r => { started = r })
  const response = new Promise<Response>(r => { finish = r })
  const ping = sendTelemetry({ env: {}, dataDir: s.dir, tmpDir: '/not-this-temp', statePath: path, isCompiled: true, fetchFn: (async () => { started(); return response }) as unknown as typeof fetch })
  await entered
  const rotation = s.store.rotate()
  finish(Response.json({ ok: true }))
  await Promise.all([ping, rotation])
  const state = JSON.parse(await readFile(path,'utf8'))
  expect(state.id).not.toBe(old.id); expect(state.lastSentDay).toBeUndefined()
})
test('successful erase uses the existing id, then clears pending usage and rotates', async () => {
  let request: { url: string; method: string } | undefined
  const s = await setup({ fetchFn: (async (url: unknown, init: RequestInit) => { request = { url: String(url), method: init.method! }; return Response.json({ ok: true }) }) as typeof fetch })
  const old = await ensureTelemetryId(join(s.dir,'telemetry.json'))
  await s.store.track('web.rota.inicio','web'); await s.store.rotate(true)
  expect(request?.method).toBe('DELETE'); expect(new URL(request!.url).pathname).toBe(`/v1/usage/${old.id}`)
  expect(await pending(s.store.path)).toEqual([])
  expect(JSON.parse(await readFile(join(s.dir,'telemetry.json'),'utf8')).id).not.toBe(old.id)
})
test('late harness capture after midnight preserves human counts when the closed day is upserted again', async () => {
  const s = await setup()
  await s.store.track('web.rota.inicio','web')
  s.now('2026-11-29T01:00:00Z'); expect(await s.store.sendClosedDays()).toBe(1)
  const session = { session_id: 'late-session', project_path: '/private', start_time: '2026-11-28T23:58:00Z', harness: 'codex', model: 'gpt-6.1' } as SessionMeta
  await s.store.captureHarness([session]); expect(await s.store.sendClosedDays()).toBe(1)
  expect(s.sent[1].features['web.rota.inicio']).toBe(1)
  expect(s.sent[1].harness.codex.sessoes).toBe(1)
  await s.store.captureHarness([session]); expect(await s.store.sendClosedDays()).toBe(0)
})
test('after "Not now" the daily ping still goes out and the usage counts stay off', async () => {
  const s = await setup()
  const prefs: { telemetryEnabled?: boolean; usageDeclinedAt?: string } = {}
  await answerUsageConsent(false, (async (_url: unknown, init: RequestInit) => { Object.assign(prefs, JSON.parse(String(init.body))); return Response.json({}) }) as typeof fetch)
  expect(prefs.usageDeclinedAt).toBeDefined()
  s.prefs(prefs)
  let pings = 0
  // `enabled` is the expression the server's scheduler uses for the daily signal.
  expect(await sendTelemetry({ enabled: prefs.telemetryEnabled !== false, env: {}, dataDir: s.dir, tmpDir: '/not-this-temp', statePath: join(s.dir, 'telemetry.json'), isCompiled: true, fetchFn: (async () => { pings++; return Response.json({}) }) as unknown as typeof fetch })).toBe(true)
  expect(pings).toBe(1)
  expect(await s.store.track('web.rota.inicio', 'web')).toBe(false)
  expect(s.sent).toEqual([])
})
