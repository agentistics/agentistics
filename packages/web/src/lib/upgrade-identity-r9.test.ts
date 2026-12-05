import { expect, test } from 'bun:test'
import { dismissFlow, getFlow, IDLE_FLOW, resetFlow, restoreFailedUpgrade, setFlowForTest } from './upgradeFlow'

for (const offset of [-5000, 0, 5000]) test(`new failure survives close and reload with clock offset ${offset}`, async () => {
  const storage = new Map<string, string>()
  const g = globalThis as any
  const original = { window: g.window, localStorage: g.localStorage, fetch: g.fetch }
  const at = Date.now() + offset
  g.window = { location: { pathname: '/', search: '', hash: '' }, scrollY: 0 }
  g.localStorage = { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v), removeItem: (k: string) => storage.delete(k) }
  g.fetch = async (url: string) => new Response(JSON.stringify(url.startsWith('/api/upgrade/status') ? { progress: { stage: 'failed', version: '2.0.0', at, attempt: 'page', failureId: 'new', reason: 'new failure' } } : url.startsWith('/api/version') ? { current: '1.0.0' } : { ok: true }))
  try {
    setFlowForTest({ ...IDLE_FLOW, phase: 'failed', recordAt: at, attempt: 'page', failureId: 'old' } as any)
    dismissFlow(); resetFlow(); await restoreFailedUpgrade('en')
    expect(getFlow()).toMatchObject({ phase: 'failed', message: 'new failure' })
  } finally { resetFlow(); g.window = original.window; g.localStorage = original.localStorage; g.fetch = original.fetch }
})
