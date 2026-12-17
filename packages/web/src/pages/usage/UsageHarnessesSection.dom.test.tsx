/**
 * CONTAS.HARNESS-INSTALADOS: the install state of the assistants lives in a "Harnesses" section beside
 * "Add account" on Usage → Accounts (never as chips at the top of the screen), and the plan-usage popup
 * lists no account of an assistant that is not installed.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, createElement as h } from 'react'
import type { Root } from 'react-dom/client'

let createRoot: typeof import('react-dom/client').createRoot
let Router: typeof import('react-router-dom')
let Billing: typeof import('../settings/BillingSettings')
let UsageNow: typeof import('./UsageNowPage')
let FootButton: typeof import('../../components/PlanUsageFootButton').PlanUsageFootButton
let Warm: typeof import('../../lib/usageWarmup')
let Plan: typeof import('../../lib/planLimits')
let root: Root | undefined
const originalFetch = globalThis.fetch

const catalog = [
  { id: 'claude', label: 'Claude Code', installed: true, ready: true, authReady: true, canInstall: true, setup: {} },
  { id: 'copilot', label: 'Copilot', installed: true, ready: true, authReady: true, canInstall: true, setup: {} },
  { id: 'gemini', label: 'Gemini CLI', installed: false, canInstall: true, setup: {} },
  { id: 'antigravity', label: 'Antigravity', installed: false, canInstall: true, setup: {} },
]

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1280, height: 900 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
  ;(globalThis as { EventSource?: unknown }).EventSource = class { addEventListener() {} removeEventListener() {} close() {} }
  // The progress loader animates through the Web Animations API; happy-dom rejects a cancelled one on unmount.
  ;Object.defineProperty(Element.prototype, 'animate', { value: undefined, configurable: true, writable: true })
  ;({ createRoot } = await import('react-dom/client'))
  Router = await import('react-router-dom')
  Billing = await import('../settings/BillingSettings')
  UsageNow = await import('./UsageNowPage')
  FootButton = (await import('../../components/PlanUsageFootButton')).PlanUsageFootButton
  Warm = await import('../../lib/usageWarmup')
  Plan = await import('../../lib/planLimits')
})
// The warmed account list is module state kept for 10 s: clear it, or the next file gets this one's answer.
afterAll(async () => { Warm.resetUsageWarmup(); globalThis.fetch = originalFetch; await GlobalRegistrator.unregister() })
beforeEach(() => {
  Warm.resetUsageWarmup()
  // The plan-limits store is module state too: a request another file left pending would be joined, and
  // this file's mocked /api/plan-limits never asked.
  Plan.__resetPlanLimitsForTest()
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.startsWith('/api/chat-harnesses')) return Response.json(catalog)
    if (url === '/api/accounts') return Response.json({ accounts: [] })
    if (url === '/api/plan-limits') {
      return Response.json({
        limits: [], budgets: [], hiddenFromAgents: [],
        registered: [
          { harness: 'copilot', plan: 'GitHub Copilot Pro', account: 'cp1', accountLabel: 'blpsoares' },
          { harness: 'antigravity', plan: null, account: 'ag1', accountLabel: 'someone@example.test' },
        ],
      })
    }
    return Response.json({})
  }) as typeof fetch
})
afterEach(() => { act(() => root?.unmount()); root = undefined; document.body.innerHTML = '' })

const flush = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise(r => setTimeout(r, 0)) }) }
/** The titles of the dialogs on screen, read through each dialog's own `aria-labelledby`. */
const dialogTitles = () => Array.from(document.querySelectorAll('[role="dialog"]'))
  .map(d => document.getElementById(d.getAttribute('aria-labelledby') ?? '')?.textContent ?? '')
const ctxOf =(lang: 'en' | 'pt') => ({ lang, billing: { profiles: {} }, data: { harnesses: ['claude'] }, saveBilling: async () => {} })

function mountPage(lang: 'en' | 'pt' = 'pt', accounts = true) {
  const { MemoryRouter, Routes, Route, Outlet } = Router
  const el = document.createElement('div'); document.body.append(el)
  root = createRoot(el)
  act(() => root!.render(h(MemoryRouter, { initialEntries: ['/usage'] },
    h(Routes, null, h(Route, { element: h(Outlet, { context: ctxOf(lang) }) },
      h(Route, { path: 'usage', element: h(UsageNow.UsageNowContent, { lang, accounts }) }))))))
  return el
}

describe('Usage → Accounts: the Harnesses section', () => {
  test('the top of the screen carries no install chips', async () => {
    const el = mountPage('pt', false)
    await flush()
    expect(el.querySelector('[data-usage-missing-harnesses]') === null).toBe(true)
    expect(el.querySelector('[data-harness-card]') === null).toBe(true)
  })

  test('the section sits right after "Add account" and lists installed with Uninstall, missing with Install', async () => {
    const el = mountPage('pt')
    await flush()
    const section = el.querySelector('[data-accounts-harnesses]') as HTMLElement
    expect(section).not.toBeNull()
    const add = el.querySelector('[data-add-account]')
    // Same visual block: the section follows "Adicionar conta" (or its place) inside the accounts panel.
    expect(el.querySelector('[data-usage-accounts]')!.contains(section)).toBe(true)
    if (add) expect(add.compareDocumentPosition(section) & 4).toBeTruthy()
    // installed: chip + "Desinstalar"
    for (const id of ['claude', 'copilot']) {
    const item = section.querySelector(`[data-harness-card="${id}"]`)!
      expect(item).not.toBeNull()
      expect(item.querySelector('[data-harness-uninstall]')?.textContent).toBe('Desinstalar')
      expect(item.textContent).not.toContain('Instalar')
    }
    // not installed: the picker chip with "Instalar" and no uninstall
    for (const id of ['gemini', 'antigravity']) {
      const chip = section.querySelector(`[data-harness-card="${id}"]`)!
      expect(chip.textContent).toContain('Instalar')
      expect(chip.querySelector('[data-harness-uninstall]') === null).toBe(true)
    }
    expect(section.querySelectorAll('[data-harness-uninstall]').length).toBe(2)
  })

  const openFrom = async (id: string) => {
    const el = mountPage('en')
    await flush()
    expect(dialogTitles()).toEqual([])
    await act(async () => { (el.querySelector(`[data-accounts-harnesses] [data-harness-card="${id}"]`) as HTMLElement).click() })
    await flush()
  }

  test('a missing assistant opens the install dialog', async () => {
    await openFrom('gemini')
    expect(dialogTitles()).toEqual(['Install Gemini CLI?'])
  })

  test('an installed assistant opens the uninstall dialog, not the install one', async () => {
    await openFrom('copilot')
    expect(dialogTitles()).toEqual(['Uninstall Copilot?'])
  })
})

describe('Plan usage popup', () => {
  test('hides the account of an assistant that is not installed and keeps the installed one', async () => {
    const el = document.createElement('div'); document.body.append(el)
    root = createRoot(el)
    await act(async () => { root!.render(h(FootButton, { lang: 'pt', collapsed: false, footBtn: { width: 34, height: 34 } })) })
    await flush()
    const btn = el.querySelector('button') as HTMLButtonElement
    await act(async () => { btn.focus() })
    await flush()
    const pop = document.querySelector('[data-plan-usage-popover]') as HTMLElement
    expect(pop).not.toBeNull()
    expect(pop.querySelector('[data-plan-row="copilot"]')).not.toBeNull()
    expect(pop.querySelector('[data-plan-row="antigravity"]') === null).toBe(true)
  })
})
