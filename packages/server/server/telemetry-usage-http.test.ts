import { expect, test } from 'bun:test'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createUsageTelemetry } from './telemetry'
import { createTelemetryUsageRoute } from './telemetry-usage-routes'
import type { Preferences, PreferencesMutator } from './preferences'
import { routeUsageName } from '../../web/src/lib/usageTelemetry'

for (const enabled of [true, false]) test(`HTTP tracking of three routes; flag ${enabled ? 'on' : 'off'}`, async () => {
  const dir = await mkdtemp(join(tmpdir(),'usage-http-'))
  let prefs: Preferences = { telemetryEnabled: enabled }
  const store = createUsageTelemetry({ dataDir: dir, tmpDir: '/not-the-test-temp', env: {}, isCompiled: true, preferences: async () => prefs })
  const handler = createTelemetryUsageRoute(store, { read: async () => prefs, update: async (mutate: PreferencesMutator) => { prefs = { ...prefs, ...mutate(prefs) }; return prefs } })
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: handler })
  const base = `http://127.0.0.1:${server.port}`
  const events = ['/', '/sessions/private-id', '/tasks/board'].map(path => ({ name: routeUsageName(path), surface: 'web' }))
  const send = () => fetch(`${base}/api/telemetry/track`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ events }) }).then(r => r.json())
  try {
    expect((await send()).accepted).toBe(0)
    expect(await stat(store.path).catch(() => null)).toBeNull()
    // The retired passive acknowledgement (an older cached bundle may still call it) approves nothing.
    expect((await fetch(`${base}/api/telemetry/notice`,{ method: 'POST' })).status).toBe(405)
    expect((await send()).accepted).toBe(0)
    expect((await fetch(`${base}/api/telemetry/approve`,{ method: 'POST' })).ok).toBe(true)
    expect(prefs.usageApprovedAt).toBeDefined()
    expect((await send()).accepted).toBe(enabled ? 3 : 0)
    if (enabled) {
      const text = await readFile(store.path,'utf8')
      const day = Object.values(JSON.parse(text).days)[0] as any
      expect(day.features).toEqual({ 'web.rota.inicio': 1, 'web.rota.sessoes.detalhe': 1, 'web.rota.tarefas': 1 })
      expect(text).not.toContain('private-id')
      // The preview shows today's partial day; no closed day is waiting, and nothing leaves on the notice day.
      expect((await (await fetch(`${base}/api/telemetry/usage`)).json()).pending.map((p: { day: string }) => p.day)).toEqual([new Date().toISOString().slice(0, 10)])
      expect(await store.sendToday()).toBe(false)
      expect(await store.sendClosedDays()).toBe(0)
      prefs.telemetryEnabled = false; await store.clear()
    }
    if (enabled) expect(JSON.parse(await readFile(store.path, 'utf8')).days).toEqual({}); else expect(await stat(store.path).catch(() => null)).toBeNull()
    const invalid = await fetch(`${base}/api/telemetry/track`, { method: 'POST', body: JSON.stringify({ events: 'not-an-array' }) })
    expect(invalid.status).toBe(400)
  } finally { server.stop(true); await rm(dir,{ recursive: true, force: true }) }
})
