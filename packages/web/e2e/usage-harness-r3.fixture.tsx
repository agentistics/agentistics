/** Test-only native viewport fixture of the production Usage accounts panel; never an app entry. */
import React from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Outlet, Route, Routes } from 'react-router-dom'
import { BillingAccountsPanel } from '../src/pages/settings/BillingSettings'
import { __setPlanLimitsForTest } from '../src/lib/planLimits'
import type { AppContext } from '../src/lib/app-context'
import type { HarnessChatStatus } from '../src/hooks/useChatHarnesses'
import '../src/index.css'

const lang = new URLSearchParams(location.search).get('lang') === 'en' ? 'en' : 'pt'
document.documentElement.setAttribute('data-theme', 'dark')
const accounts = [
  { id: 'go', harness: 'opencode', key: 'go', label: 'Go account', root: null, available: true },
  { id: 'saved-kimi', harness: 'kimi', key: 'saved-kimi', label: 'Saved uninstalled account', root: null, available: true, installed: false },
  { id: 'unknown', harness: 'gemini', key: 'unknown', label: 'Unknown installation', root: null, available: true, installUnverified: true },
]
const billing = { profiles: { opencode: { periods: [{ id: 'go-period', mode: 'subscription', planId: 'other', label: 'Go', from: '2020-01-01', price: { amount: 10, currency: 'USD' } }] } } }
const catalog: HarnessChatStatus[] = [
  { id: 'opencode', label: 'OpenCode', installed: true },
  { id: 'kimi', label: 'Kimi', installed: false },
  { id: 'gemini', label: 'Gemini CLI', installed: false, installUnverified: true as const },
].map(h => ({ ...h, canInstall: true, authReady: true, ready: h.installed, models: [], defaultModel: '', setup: {}, chat: false }))

globalThis.fetch = (async (input: RequestInfo | URL) => {
  const path = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.origin).pathname
  if (path === '/api/accounts') return Response.json({ accounts, notInstalled: ['kimi'], unverified: ['gemini'] })
  if (path === '/api/accounts/roots') return Response.json({ roots: [], installed: ['opencode'] })
  if (path === '/api/opencode/auth') return Response.json({ installed: true, connected: [{ id: 'opencode-go', label: 'OpenCode Go' }, { id: 'deepseek', label: 'DeepSeek' }], agentistics: [{ id: 'openrouter', label: 'OpenRouter' }] })
  if (path === '/api/opencode/balance') return Response.json({ balances: [{ provider: 'deepseek', amounts: [{ currency: 'USD', total: 110, granted: 10, toppedUp: 100 }], at: 42, available: true }] })
  if (path === '/api/plan-limits') return Response.json({ limits: [], budgets: [], readings: [] })
  if (path === '/api/billing/detect') return Response.json({ detections: [] })
  if (path === '/api/billing/plan-prices') return Response.json({ prices: [] })
  return Response.json({ enabled: false, providers: [], harnesses: [] })
}) as typeof fetch
__setPlanLimitsForTest([], Date.now(), [], [], [])
const ctx = { lang, data: { harnesses: ['opencode', 'kimi', 'gemini'] }, billing, saveBilling: async () => {} } as unknown as AppContext
createRoot(document.getElementById('root')!).render(<BrowserRouter><Routes>
  <Route element={<Outlet context={ctx} />}><Route path="*" element={<main style={{ padding: 16, minWidth: 0 }}>
    <BillingAccountsPanel catalog={catalog} onCatalogChanged={() => {}} />
  </main>} /></Route>
</Routes></BrowserRouter>)
