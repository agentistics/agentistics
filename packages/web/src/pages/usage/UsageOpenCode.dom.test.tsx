/**
 * OPENCODE.GO: the provider login ("Connect provider") and the OpenCode plan/limits card live on the
 * Usage screen, in the accounts area — the same panel Settings → Billing now redirects to. They are
 * the one component (`OpenCodeProviders`), mounted by `BillingAccountsPanel`, never a second copy.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, createElement as h } from 'react'
import type { Root } from 'react-dom/client'
import { formatPrice } from '../settings/billingForm'

let createRoot: typeof import('react-dom/client').createRoot
let Router: typeof import('react-router-dom')
let Billing: typeof import('../settings/BillingSettings')
let root: Root | undefined
const originalFetch = globalThis.fetch

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1280, height: 900 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
  ;(globalThis as { EventSource?: unknown }).EventSource = class { addEventListener() {} removeEventListener() {} close() {} }
  ;({ createRoot } = await import('react-dom/client'))
  Router = await import('react-router-dom')
  Billing = await import('../settings/BillingSettings')
})
afterAll(async () => { globalThis.fetch = originalFetch; await GlobalRegistrator.unregister() })
beforeEach(() => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url === '/api/accounts') return Response.json({ accounts: [] })
    if (url === '/api/opencode/auth') {
      return Response.json({
        installed: true,
        connected: [{ id: 'opencode-go', label: 'OpenCode Go', type: 'api' }],
        providers: [{ id: 'opencode-go', label: 'OpenCode Go', url: 'https://opencode.ai/auth', kind: 'go' }],
      })
    }
    return Response.json({})
  }) as typeof fetch
})
afterEach(() => { act(() => root?.unmount()); root = undefined; document.body.innerHTML = '' })

const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise(r => setTimeout(r, 0)) }) }

function mount(at: string, lang: 'en' | 'pt' = 'en', billing: unknown = { profiles: {} }) {
  const { MemoryRouter, Routes, Route, Outlet } = Router
  const ctx = { lang, billing, data: { harnesses: ['claude', 'opencode'] }, saveBilling: async () => {} }
  const el = document.createElement('div'); document.body.append(el)
  root = createRoot(el)
  act(() => root!.render(h(MemoryRouter, { initialEntries: [at] },
    h(Routes, null, h(Route, { element: h(Outlet, { context: ctx }) },
      h(Route, { path: 'usage', element: h(Billing.BillingAccountsPanel, { view: 'metrics' }) }),
      h(Route, { path: 'usage/accounts', element: h(Billing.BillingAccountsPanel, { view: 'config' }) }),
      h(Route, { path: 'settings/billing', element: h(Billing.default) }),
    )))))
  return el
}

describe('OpenCode provider login and plan on the Usage screen', () => {
  test('/usage/accounts shows the provider section, the connected provider and the connect entry', async () => {
    const el = mount('/usage/accounts')
    await flush()
    const section = el.querySelector('[data-opencode-providers]')
    expect(section).not.toBeNull()
    expect(section!.textContent).toContain('OpenCode providers')
    expect(section!.querySelector('[data-opencode-provider="opencode-go"]')).not.toBeNull()
    expect(Array.from(section!.querySelectorAll('button')).some(b => b.textContent?.includes('Connect provider'))).toBe(true)
  })

  test('the Portuguese entry is "Conectar provedor"', async () => {
    const el = mount('/usage/accounts', 'pt')
    await flush()
    const section = el.querySelector('[data-opencode-providers]')
    expect(Array.from(section!.querySelectorAll('button')).some(b => b.textContent?.includes('Conectar provedor'))).toBe(true)
  })

  test('USO.OPENCODE-PROVEDORES: two auth.json providers and one agentistics connection are three account rows', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/accounts') return Response.json({ accounts: [], notInstalled: [] })
      if (url === '/api/opencode/auth') {
        return Response.json({
          installed: true, providers: [],
          connected: [{ id: 'opencode-go', label: 'OpenCode Go', type: 'api' }, { id: 'openrouter', label: 'OpenRouter', type: 'api' }],
          agentistics: [{ id: 'deepseek', label: 'DeepSeek', models: [] }],
        })
      }
      if (url === '/api/opencode/balance') return Response.json({ balances: [{ provider: 'deepseek', label: 'DeepSeek', available: true, at: 1, amounts: [{ currency: 'USD', total: 110, granted: 10, toppedUp: 100 }] }] })
      return Response.json({})
    }) as typeof fetch
    const el = mount('/usage', 'pt')
    await flush()
    // The OpenCode account row (Go) plus one row for each other provider.
    expect(el.querySelectorAll('[data-billing-row="harness:opencode"], [data-opencode-provider-row]')).toHaveLength(3)
    expect(el.querySelector('[data-opencode-provider-row="opencode-go"]')).toBeNull()
    expect(el.querySelector('[data-opencode-provider-row="openrouter"]')!.textContent).toContain('Sem leitura de saldo')
    const deepseek = el.querySelector('[data-opencode-provider-row="deepseek"]')!
    expect(deepseek.textContent).toContain('110,00')
    expect(deepseek.querySelector('button')).toBeNull()
  })

  test('USO.OPENCODE-PROVEDORES: a registered Go plan reads on the OpenCode row, and a provider keeps its balance composition', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/accounts') return Response.json({ accounts: [], notInstalled: [] })
      if (url === '/api/opencode/auth') return Response.json({ installed: true, providers: [], connected: [{ id: 'opencode-go', label: 'OpenCode Go', type: 'api' }, { id: 'deepseek', label: 'DeepSeek', type: 'api' }] })
      if (url === '/api/opencode/balance') return Response.json({ balances: [{ provider: 'deepseek', label: 'DeepSeek', available: true, at: 1, amounts: [{ currency: 'USD', total: 110, granted: 10, toppedUp: 100 }] }] })
      return Response.json({})
    }) as typeof fetch
    const el = mount('/usage', 'pt', { profiles: { opencode: { periods: [{ id: 'bp_go', mode: 'subscription', planId: 'other', label: 'Go', from: '2020-01-01', price: { amount: 10, currency: 'USD' } }] } } })
    await flush()
    expect(el.querySelector('[data-billing-row="harness:opencode"] [data-billing-subtitle]')!.textContent).toBe('OpenCode')
    const balance = el.querySelector('[data-opencode-provider-row="deepseek"] [data-provider-balance]')!.textContent!
    act(() => root!.unmount()); document.body.innerHTML = ''
    const config = mount('/usage/accounts', 'pt', { profiles: { opencode: { periods: [{ id: 'bp_go', mode: 'subscription', planId: 'other', label: 'Go', from: '2020-01-01', price: { amount: 10, currency: 'USD' } }] } } })
    await flush()
    const subtitle = config.querySelector('[data-billing-row="harness:opencode"] [data-billing-subtitle]')!.textContent!
    expect(subtitle).toBe(`OpenCode · Go · ${formatPrice(10, 'USD')}/mês`)
    expect(balance).toContain('110,00')
    expect(balance).toContain('100,00') // topped up
    expect(balance).toContain('10,00') // bonus
  })

  test('USO.HARNESS-DESINSTALADO: an uninstalled assistant has no account row, and its saved plan is not offered for deletion', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input) === '/api/accounts') {
        return Response.json({
          accounts: [{ id: 'acc_k', harness: 'kimi', key: 'k', label: 'Kimi account', root: null, available: true, installed: false }],
          notInstalled: ['kimi', 'opencode'],
        })
      }
      return Response.json({})
    }) as typeof fetch
    const el = mount('/usage/accounts', 'en', { profiles: { kimi: { periods: [{ id: 'bp_k', mode: 'unknown', from: '2026-01-01' }] } } })
    await flush()
    expect(el.querySelector('[data-billing-row="harness:claude"]')).not.toBeNull()
    expect(el.querySelector('[data-billing-row*="kimi"]')).toBeNull()
    expect(el.querySelector('[data-billing-row="harness:opencode"]')).toBeNull()
    expect(el.querySelector('[data-orphan-plans]')).toBeNull()
  })

  test('OPENCODE.PROVEDOR-COMO-CONTA: a configured DeepSeek shows its balance on its account row', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/accounts') return Response.json({ accounts: [] })
      if (url === '/api/opencode/auth') return Response.json({ installed: true, connected: [{ id: 'deepseek', label: 'DeepSeek', type: 'api' }], providers: [] })
      if (url === '/api/opencode/usage') return Response.json({ plan: { id: 'none', label: 'None', priceUsd: null, perMember: false, chosen: false }, usage: null, reason: 'no-go-plan', estimated: true, now: 1 })
      if (url === '/api/opencode/balance') return Response.json({ balances: [{ provider: 'deepseek', label: 'DeepSeek', available: true, at: 1, amounts: [{ currency: 'USD', total: 110, granted: 10, toppedUp: 100 }] }] })
      return Response.json({})
    }) as typeof fetch
    const el = mount('/usage')
    await flush()
    const row = el.querySelector('[data-opencode-provider-row="deepseek"]')
    expect(row).not.toBeNull()
    expect(row!.textContent).toContain('DeepSeek')
    expect(row!.textContent).toContain('$110.00')
  })

  test('the old Settings → Billing route lands on the same panel', async () => {
    const el = mount('/settings/billing')
    await flush()
    expect(el.querySelector('[data-opencode-providers]')).not.toBeNull()
  })
})
