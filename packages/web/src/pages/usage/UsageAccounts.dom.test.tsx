/** Usage → Accounts & assistants: the pencil opens the one editor, it saves through the existing APIs, and every old route lands here. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, createElement as h } from 'react'
import type { Root } from 'react-dom/client'

let createRoot: typeof import('react-dom/client').createRoot
let Router: typeof import('react-router-dom')
let Billing: typeof import('../settings/BillingSettings')
let LimitsPage: typeof import('./UsageLimitsPage').default
let PlanPage: typeof import('./UsagePlanPage').default
let root: Root | undefined
const originalFetch = globalThis.fetch
let patches: { url: string; body: Record<string, unknown> }[]
let account: Record<string, unknown>

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1440, height: 900 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
  ;(globalThis as { EventSource?: unknown }).EventSource = class { addEventListener() {} removeEventListener() {} close() {} }
  ;({ createRoot } = await import('react-dom/client'))
  Router = await import('react-router-dom')
  Billing = await import('../settings/BillingSettings')
  LimitsPage = (await import('./UsageLimitsPage')).default
  PlanPage = (await import('./UsagePlanPage')).default
})
// "before the accounts arrive" mocks a fetch that never answers: the plan-limits store would keep that request
// in flight for the rest of the process, and every later file would join it instead of asking its own fetch.
afterAll(async () => { (await import('../../lib/planLimits')).__resetPlanLimitsForTest(); globalThis.fetch = originalFetch; await GlobalRegistrator.unregister() })
beforeEach(() => {
  patches = []
  account = { id: 'c1', harness: 'claude', key: 'c1', label: 'me@example.test', root: null, available: true }
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (init?.method === 'PATCH') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>
      patches.push({ url, body })
      account = { ...account, ...body }
      return Response.json({ account })
    }
    if (url === '/api/accounts') return Response.json({ accounts: [account] })
    return Response.json({})
  }) as typeof fetch
})
afterEach(() => { act(() => root?.unmount()); root = undefined; document.body.innerHTML = '' })

const flush = async () => { for (let i = 0; i < 5; i++) await act(async () => { await new Promise(r => setTimeout(r, 0)) }) }

function mount(at: string, saves: unknown[] = [], billing: unknown = { profiles: {} }) {
  const { MemoryRouter, Routes, Route, Outlet, useLocation } = Router
  const ctx = {
    lang: 'en', billing, data: { harnesses: ['claude'] },
    saveBilling: async (next: unknown) => { saves.push(next) },
  }
  const Where = () => { const l = useLocation(); return h('output', { 'data-where': `${l.pathname}${l.hash}` }) }
  const el = document.createElement('div'); document.body.append(el)
  root = createRoot(el)
  act(() => root!.render(h(MemoryRouter, { initialEntries: [at] },
    h(Routes, null, h(Route, { element: h(Outlet, { context: ctx }) },
      h(Route, { path: 'usage', element: h('div', null, h(Where), h(Billing.BillingAccountsPanel, { view: 'metrics' })) }),
      h(Route, { path: 'usage/accounts', element: h('div', null, h(Where), h(Billing.BillingAccountsPanel, { view: 'config' })) }),
      h(Route, { path: 'usage/limits', element: h(LimitsPage) }),
      h(Route, { path: 'usage/plan', element: h(PlanPage) }),
      h(Route, { path: 'settings/billing', element: h(Billing.default) }),
    )))))
  return el
}
const where = () => document.querySelector('[data-where]')?.getAttribute('data-where')

describe('old routes land on Usage', () => {
  for (const [from, to] of [['/settings/billing', '/usage/accounts#contas'], ['/usage/limits', '/usage/accounts#contas'], ['/usage/plan', '/usage']] as const) {
    test(`${from} → ${to}`, async () => {
      mount(from)
      await flush()
      expect(where()).toBe(to)
    })
  }
})

describe('before the accounts arrive', () => {
  test('shows a loading state, never the generic one-row-per-assistant list', async () => {
    globalThis.fetch = (() => new Promise<Response>(() => {})) as unknown as typeof fetch // /api/accounts never answers
    const el = mount('/usage/accounts')
    await flush()
    expect(el.querySelector('[data-accounts-loading]')).not.toBeNull()
    expect(el.querySelectorAll('[data-billing-row]').length).toBe(0)
  })
})

describe('when /api/accounts fails', () => {
  for (const [name, f] of [
    ['not ok', () => Promise.resolve(new Response('{}', { status: 500 }))],
    ['network error', () => Promise.reject(new Error('down'))],
  ] as const) {
    test(`${name}: an error with a retry, never the generic list`, async () => {
      const real = globalThis.fetch
      globalThis.fetch = ((u: unknown) => String(u).includes('/api/accounts') ? f() : real(u as string)) as unknown as typeof fetch
      const el = mount('/usage/accounts')
      await flush()
      expect(el.querySelector('[data-accounts-error]')?.textContent).toContain('Could not load the accounts')
      expect(el.querySelector('[data-accounts-retry]')).not.toBeNull()
      expect(el.querySelectorAll('[data-billing-row]').length).toBe(0)
      globalThis.fetch = real
    })
  }
})

describe('the account row and its editor', () => {
  test('one compact row per account with the pencil, and no agent switch (that is Account schedule)', async () => {
    const el = mount('/usage/accounts#contas')
    await flush()
    expect(el.querySelectorAll('[data-billing-row]').length).toBe(1)
    expect(el.querySelector('#contas')).not.toBeNull()
    expect(el.querySelector('[role=switch]')).toBeNull()
    expect(el.querySelector('button[aria-label="Set plan · me@example.test"] .lucide-pencil')).not.toBeNull()
    expect(el.textContent).toContain('Plans and cost')
  })
})

describe('#contas lands on the list (QA P2-1)', () => {
  let scrolled: string[]
  let original: typeof Element.prototype.scrollIntoView
  beforeEach(() => {
    scrolled = []
    original = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this.id) }
  })
  afterEach(() => { Element.prototype.scrollIntoView = original })

  for (const at of ['/usage/accounts#contas', '/usage/limits', '/settings/billing']) {
    test(`${at} scrolls the Contas section into view once the accounts answered`, async () => {
      mount(at)
      await flush()
      await act(async () => { await new Promise(r => setTimeout(r, 30)) })
      expect(scrolled).toContain('contas')
    })
  }

  test('the plain address does not jump to the list', async () => {
    mount('/usage/accounts')
    await flush()
    await act(async () => { await new Promise(r => setTimeout(r, 30)) })
    expect(scrolled).toEqual([])
  })

  test('a failed accounts request still scrolls to the section', async () => {
    globalThis.fetch = (async () => { throw new Error('offline') }) as unknown as typeof fetch
    mount('/usage/accounts#contas')
    await flush()
    await act(async () => { await new Promise(r => setTimeout(r, 30)) })
    expect(scrolled).toContain('contas')
  })
})

describe('removing a plan (CONTAS.MAC.NOVO)', () => {
  const click = (label: string) => {
    const b = Array.from(document.querySelectorAll('button')).find(x => x.textContent === label) as HTMLButtonElement | undefined
    expect(b).toBeDefined()
    act(() => b!.click())
  }
  test('the plan in force is removed from its own editor and the account goes back to no plan', async () => {
    const saves: unknown[] = []
    const billing = { profiles: {}, accountProfiles: { 'claude:c1': { periods: [{ id: 'p1', mode: 'subscription', planId: 'claude-max-5x', label: 'Max 5x', price: { amount: 100, currency: 'USD' }, from: '2026-01-01' }] } } }
    const el = mount('/usage/accounts', saves, billing)
    await flush()
    act(() => (el.querySelector('button[aria-label="Edit · me@example.test"]') as HTMLButtonElement).click())
    await flush()
    click('Remove this plan')
    await flush()
    click('Remove')
    await flush()
    expect(saves.length).toBe(1)
    expect((saves[0] as (b: unknown) => unknown)(billing)).toEqual({ profiles: {} })
  })
})

describe('removing a plan in the edge cases (CONTAS.MAC.NOVO)', () => {
  const click = (label: string) => {
    const b = Array.from(document.querySelectorAll('button')).find(x => x.textContent === label) as HTMLButtonElement | undefined
    expect(b).toBeDefined()
    act(() => b!.click())
  }
  const future = new Date(Date.now() + 20 * 86400000).toISOString().slice(0, 10)
  test('fresh machine, no account listed, a plan that starts later: the row says when, and the pencil removes it', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => String(input) === '/api/accounts' ? Response.json({ accounts: [] }) : Response.json({})) as typeof fetch
    const saves: unknown[] = []
    const billing = { profiles: { claude: { periods: [{ id: 'f1', mode: 'subscription', planId: 'claude-pro', price: { amount: 20, currency: 'USD' }, from: future }] } } }
    const el = mount('/usage/accounts', saves, billing)
    await flush()
    expect(el.textContent).toContain('Plan starts')
    expect(el.textContent).not.toContain('No plan')
    act(() => (el.querySelector('button[aria-label="Edit · Claude Code"]') as HTMLButtonElement).click())
    await flush()
    expect(document.querySelector('[data-account-default]')).not.toBeNull()
    click('Remove this plan'); await flush(); click('Remove'); await flush()
    expect((saves[0] as (b: unknown) => unknown)(billing)).toEqual({ profiles: {} })
  })
  test('a "not sure yet" plan can be removed', async () => {
    const saves: unknown[] = []
    const billing = { profiles: {}, accountProfiles: { 'claude:c1': { periods: [{ id: 'u1', mode: 'unknown', from: '2026-01-01' }] } } }
    const el = mount('/usage/accounts', saves, billing)
    await flush()
    act(() => (el.querySelector('button[aria-label="Edit · me@example.test"]') as HTMLButtonElement).click())
    await flush()
    click('Remove this plan'); await flush(); click('Remove'); await flush()
    expect((saves[0] as (b: unknown) => unknown)(billing)).toEqual({ profiles: {} })
  })
  test('the plan of an account that left the list is listed and removable', async () => {
    const saves: unknown[] = []
    const billing = { profiles: {}, accountProfiles: { 'claude:gone': { periods: [{ id: 'g1', mode: 'unknown', from: '2026-01-01' }] } } }
    const el = mount('/usage/accounts', saves, billing)
    await flush()
    const del = el.querySelector('[data-orphan-plan="claude:gone"] button') as HTMLButtonElement
    expect(del).not.toBeNull()
    act(() => del.click()); await flush(); click('Remove'); await flush()
    expect((saves[0] as (b: unknown) => unknown)(billing)).toEqual({ profiles: {} })
  })
})

describe('the account drawer leaves agent use to Account schedule', () => {
  test('no switches and no schedule in the drawer: one link to this account on Account schedule', async () => {
    const el = mount('/usage/accounts')
    await flush()
    act(() => (el.querySelector('button[aria-label="Set plan · me@example.test"]') as HTMLButtonElement).click())
    await flush()
    const dialog = document.querySelector('[role=dialog]') as HTMLElement
    expect(dialog.querySelector('[data-agent-use-switches]')).toBeNull()
    expect(dialog.querySelector('[data-agent-schedule]')).toBeNull()
    expect(dialog.querySelector('[data-account-schedule-link]')!.getAttribute('href')).toBe('/usage/schedule?account=claude%3Ac1')
  })
})

describe('the account drawer geometry and folds (CONTAS.AGENDA-SALVAR r4 · N2 + N3)', () => {
  const openEditor = async () => {
    const el = mount('/usage/accounts')
    await flush()
    act(() => (el.querySelector('button[aria-label="Set plan · me@example.test"]') as HTMLButtonElement).click())
    await flush()
    return document.querySelector('[role=dialog]') as HTMLElement
  }
  const folds = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[data-drawer-fold]'))

  test('N2: at 1280 the drawer is 460px wide and starts BELOW the top bar', async () => {
    const dialog = await openEditor()
    expect(dialog.style.width).toBe('460px')
    expect((dialog.parentElement as HTMLElement).style.top).toBe('var(--ag-topbar-h, 44px)')
  })

  test('N2: at 390 the drawer is unchanged (full width, from the very top)', async () => {
    const prev = window.innerWidth
    ;(window as { innerWidth: number }).innerWidth = 390
    try {
      const dialog = await openEditor()
      expect(dialog.style.width).toBe('100%')
      expect((dialog.parentElement as HTMLElement).style.top).toBe('0px')
    } finally { (window as { innerWidth: number }).innerWidth = prev }
  })

  test('N2: the shared Drawer default is untouched for other screens (680px, top 0)', async () => {
    const src = readFileSync(join(import.meta.dir, '../../components/Drawer.tsx'), 'utf8')
    expect(src).toContain('min(680px')
    expect(src).toMatch(/variant\??: 'account'/)
  })

  test('N3: three folds — spend limits, plan, nickname — closed by default, in that order', async () => {
    await openEditor()
    expect(folds().map(f => f.getAttribute('data-drawer-fold'))).toEqual(['limits', 'plan', 'nickname'])
    for (const f of folds()) {
      expect(f.getAttribute('aria-expanded')).toBe('false')
      expect(document.getElementById(f.getAttribute('aria-controls')!)!.hidden).toBe(true)
    }
    expect(folds()[1]!.textContent).toContain('Plan')
  })

  test('N3: a click opens a fold (aria-expanded) and a second click closes it; it is a real button, so Enter activates it', async () => {
    await openEditor()
    const plan = folds()[1]!
    expect(plan.tagName).toBe('BUTTON')
    expect(plan.type).toBe('button')
    act(() => plan.click())
    expect(plan.getAttribute('aria-expanded')).toBe('true')
    const body = document.getElementById(plan.getAttribute('aria-controls')!)!
    expect(body.hidden).toBe(false)
    expect(body.textContent).toContain('Started on')
    expect(body.textContent).toContain('I still pay for this plan')
    expect(folds()[0]!.getAttribute('aria-expanded')).toBe('false')
    act(() => plan.click())
    expect(plan.getAttribute('aria-expanded')).toBe('false')
    expect(body.hidden).toBe(true)
  })

  test('N3: no field is lost — nickname lives in its fold, plan fields in the plan fold', async () => {
    await openEditor()
    const nick = document.getElementById(folds()[2]!.getAttribute('aria-controls')!)!
    expect(nick.querySelector('input[maxlength="40"]')).not.toBeNull()
    const plan = document.getElementById(folds()[1]!.getAttribute('aria-controls')!)!
    expect(plan.textContent).toContain('Started on')
    expect(plan.textContent).toContain('I still pay for this plan')
    const limits = document.getElementById(folds()[0]!.getAttribute('aria-controls')!)!
    expect(limits).not.toBeNull()
  })

  test('N3: a plan error opens the plan fold by itself — a failed Save is never hidden behind a closed fold', async () => {
    await openEditor()
    const plan = folds()[1]!
    act(() => plan.click()) // open, change something that needs a plan, fold it again
    const body = document.getElementById(plan.getAttribute('aria-controls')!)!
    act(() => (Array.from(body.querySelectorAll('label,button,span')).find(x => x.textContent === 'I still pay for this plan') as HTMLElement).click())
    await flush()
    act(() => plan.click())
    expect(plan.getAttribute('aria-expanded')).toBe('false')
    act(() => (Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'Save') as HTMLButtonElement).click())
    await flush()
    expect(plan.getAttribute('aria-expanded')).toBe('true') // forced open by the error
    expect(body.hidden).toBe(false)
    expect(body.textContent).toMatch(/plan|date|price/i)
  })
})
