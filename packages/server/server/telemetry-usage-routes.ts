/** These controls are host-local (capability guard); no client supplies a destination or id.
 * Pure over its dependencies: `index.ts` hands in the one admitted writer and the preferences door. */
import type { FeatureName, UsageControls, UsageSurface } from '@agentistics/core'

export interface TelemetryRoutePreferences {
  read(): Promise<{ telemetryEnabled?: boolean }>
  update(mutate: (p: { usageApprovedAt?: string }) => { usageApprovedAt: string } | undefined): Promise<unknown>
}

export function createTelemetryUsageRoute(store: UsageControls, preferences: TelemetryRoutePreferences) {
  return async function telemetryUsageRoute(req: Request): Promise<Response> {
    const path = new URL(req.url).pathname
    const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { 'cache-control': 'no-store' } })
    try {
      if (path === '/api/telemetry/usage' && req.method === 'GET') return json({ pending: await store.preview(), preferences: { telemetryEnabled: (await preferences.read()).telemetryEnabled !== false } })
      // The person's explicit "yes". A new path on purpose: an older cached bundle still posts `/notice` on paint.
      if (path === '/api/telemetry/approve' && req.method === 'POST') {
        await preferences.update(p => p.usageApprovedAt ? undefined : { usageApprovedAt: new Date().toISOString() })
        return json({ ok: true })
      }
      if (path === '/api/telemetry/rotate' && req.method === 'POST') { await store.rotate(); return json({ ok: true }) }
      if (path === '/api/telemetry/erase' && req.method === 'DELETE') { await store.rotate(true); return json({ ok: true }) }
      if (path === '/api/telemetry/track' && req.method === 'POST') {
        if (Number(req.headers.get('content-length') ?? 0) > 8192) return json({ error: 'too large' }, 413)
        const text = await req.text()
        if (new TextEncoder().encode(text).length > 8192) return json({ error: 'too large' }, 413)
        const body = JSON.parse(text)
        if (!Array.isArray(body.events) || body.events.length > 100) return json({ error: 'invalid events' }, 400)
        let accepted = 0
        for (const e of body.events) if (e && typeof e.name === 'string' && await store.track(e.name as FeatureName, e.surface as UsageSurface, e.count ?? 1, e.activeOnly === true)) accepted++
        return json({ ok: true, accepted })
      }
      return json({ error: 'method not allowed' }, 405)
    } catch { return json({ error: 'telemetry operation failed' }, 503) }
  }
}
