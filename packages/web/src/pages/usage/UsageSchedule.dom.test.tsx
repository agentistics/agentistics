/** Usage → Account schedule: pick ONE account, edit its agent use, one Save, and nothing dropped in silence. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, createElement as h } from 'react'
import type { Root } from 'react-dom/client'

let createRoot: typeof import('react-dom/client').createRoot
let Router: typeof import('react-router-dom')
let Page: typeof import('./UsageSchedulePage')
let Now: typeof import('./UsageNowPage')
let root: Root | undefined
const originalFetch = globalThis.fetch
let patches: { url: string; body: Record<string, unknown> }[]
let accounts: Record<string, unknown>[]

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1440, height: 900 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
  ;(globalThis as { EventSource?: unknown }).EventSource = class { addEventListener() {} removeEventListener() {} close() {} }
  ;({ createRoot } = await import('react-dom/client'))
  Router = await import('react-router-dom')
  Page = await import('./UsageSchedulePage')
  Now = await import('./UsageNowPage')
})
afterAll(async () => { (await import('../../lib/planLimits')).__resetPlanLimitsForTest(); globalThis.fetch = originalFetch; await GlobalRegistrator.unregister() })
beforeEach(() => {
  patches = []
  accounts = [
    { id: 'c1', harness: 'claude', key: 'c1', label: 'me@example.test', root: null, available: true },
    { id: 'c2', harness: 'claude', key: 'c2', label: 'work@example.test', root: null, available: true },
  ]
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (init?.method === 'PATCH') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>
      patches.push({ url, body })
      return Response.json({ account: { ...accounts.find(a => url.endsWith(String(a.id))), ...body } })
    }
    if (url === '/api/accounts') return Response.json({ accounts })
    return Response.json({})
  }) as typeof fetch
})
afterEach(() => { act(() => root?.unmount()); root = undefined; document.body.innerHTML = '' })

const flush = async () => { for (let i = 0; i < 5; i++) await act(async () => { await new Promise(r => setTimeout(r, 0)) }) }

let go: (to: string) => void = () => {}
async function mount(at = '/usage/schedule') {
  const { MemoryRouter, Routes, Route, Outlet, useLocation, useNavigate } = Router
  const ctx = { lang: 'en', billing: { profiles: {} }, data: { harnesses: ['claude'] }, saveBilling: async () => {} }
  const Where = () => { const l = useLocation(); const nav = useNavigate(); go = to => { void nav(to) }; return h('output', { 'data-where': `${l.pathname}${l.search}${l.hash}` }) }
  const el = document.createElement('div'); document.body.append(el)
  root = createRoot(el)
  act(() => root!.render(h(MemoryRouter, { initialEntries: [at] }, h(Where),
    h(Routes, null, h(Route, { element: h(Outlet, { context: ctx }) },
      h(Route, { path: 'usage', element: h(Now.default) }),
      h(Route, { path: 'usage/accounts', element: h('div') }),
      h(Route, { path: 'usage/schedule', element: h(Page.default) }),
    )))))
  await flush()
  return el
}
const where = () => document.querySelector('[data-where]')?.getAttribute('data-where')
const sw = (label: string) => document.querySelector(`[role=switch][aria-label^="${label}"]`) as HTMLButtonElement
const button = (sel: string) => document.querySelector(sel) as HTMLButtonElement
const who = () => document.querySelector('[data-agent-schedule]')?.getAttribute('data-agent-schedule-who')

describe('Account schedule', () => {
  test('one account at a time: the first by default, the one in the address when named', async () => {
    await mount()
    expect(who()).toBe('me@example.test')
    expect(document.querySelectorAll('[data-agent-use-switches]').length).toBe(1)
    act(() => root!.unmount()); document.body.innerHTML = ''
    await mount('/usage/schedule?account=claude%3Ac2')
    expect(who()).toBe('work@example.test')
  })

  test('with no account the page says so and points at Accounts & assistants', async () => {
    accounts = []
    await mount()
    const empty = document.querySelector('[data-schedule-empty]')!
    expect(empty.textContent).toContain('No account to schedule yet')
    expect(empty.querySelector('a')!.getAttribute('href')).toBe('/usage/accounts')
    expect(document.querySelector('[data-agent-schedule]')).toBeNull()
  })

  test('a switch writes nothing until the one Save, which sends only what changed', async () => {
    await mount()
    expect(button('[data-schedule-save]').disabled).toBe(true)
    act(() => sw('Override the schedule').click())
    await flush()
    expect(patches).toEqual([])
    expect(document.querySelector('[data-schedule-unsaved]')!.textContent).toBe('1 unsaved change')
    act(() => button('[data-schedule-save]').click())
    await flush()
    expect(patches).toEqual([{ url: '/api/accounts/c1', body: { agentOverride: true } }])
    expect(button('[data-schedule-save]').disabled).toBe(true)
  })

  test('Discard puts the saved state back without writing', async () => {
    await mount()
    act(() => sw('Schedule').click())
    expect(sw('Override the schedule').disabled).toBe(true)
    act(() => button('[data-schedule-discard]').click())
    await flush()
    expect(sw('Override the schedule').disabled).toBe(false)
    expect(patches).toEqual([])
  })

  test('leaving with changes asks first: Esc stays, Discard leaves without writing', async () => {
    await mount()
    act(() => sw('Schedule').click())
    await act(async () => go('/usage/accounts'))
    await flush()
    expect(where()).toBe('/usage/schedule')
    expect(document.querySelector('[data-leave-changes]')!.textContent).toContain('Schedule: on → off')
    act(() => button('[data-leave-discard]').click())
    await flush()
    expect(where()).toBe('/usage/accounts')
    expect(patches).toEqual([])
  })

  test('leaving with changes and choosing Save writes, then leaves', async () => {
    await mount()
    act(() => sw('Schedule').click())
    await act(async () => go('/usage/accounts'))
    await flush()
    act(() => button('[data-leave-save]').click())
    await flush()
    expect(patches).toEqual([{ url: '/api/accounts/c1', body: { agentUseEnabled: false } }])
    expect(where()).toBe('/usage/accounts')
  })

  test('with nothing changed, leaving asks nothing', async () => {
    await mount()
    await act(async () => go('/usage/accounts'))
    expect(where()).toBe('/usage/accounts')
  })

  test('at 390px the switches are 44px targets', async () => {
    const prev = window.innerWidth
    ;(window as { innerWidth: number }).innerWidth = 390
    try {
      await mount()
      expect(sw('Schedule').style.padding).toBe('13px 6px') // the 32×18 pill grown to 44×44
    } finally { (window as { innerWidth: number }).innerWidth = prev }
  })
})

describe('old /usage anchors land on Accounts & assistants', () => {
  for (const hash of ['#contas', '#assistentes']) {
    test(`/usage${hash}`, async () => {
      await mount(`/usage${hash}`)
      expect(where()).toBe(`/usage/accounts${hash}`)
    })
  }
})
