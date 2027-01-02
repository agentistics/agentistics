/**
 * INICIO.HIERARQUIA (owner 01/01): the Home cards group sessions like the sidebar — a leader with its
 * workers under it, "Sem líder" for the rest — and one ended session is ONE row.
 */
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { emptyStatsCache } from '@agentistics/core'

let createRoot: typeof import('react-dom/client').createRoot
let Router: typeof import('react-router-dom')
let StartPage: typeof import('./HomePage').StartPage
let nudgeFleet: typeof import('../lib/fleet').nudgeFleet
let store: typeof import('../lib/appFlags').homeScreenStore
let root: Root | undefined
let sessions: unknown[] = []
const realFetch = globalThis.fetch

const row = (id: string, title: string, state: string, over: object = {}) => ({
  id, title, harness: 'claude', cwd: '/w/p', project: 'loja', state, stateLabel: state, actionable: true, attached: false, managed: true, attachCommand: '',
  verbs: [{ action: 'resume', label: 'resume', enabled: true }], ...over,
})

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1280, height: 900, url: 'http://localhost/' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: undefined, writable: true })
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input)
    const body = url.startsWith('/api/fleet/new') ? { harnesses: [], projects: [] }
      : url.startsWith('/api/fleet') ? { sessions, rows: sessions, attention: 0, tasks: [], finishedTasks: [] } : {}
    return Response.json(body)
  }) as typeof fetch
  ;(globalThis as { EventSource?: unknown }).EventSource ??= class { addEventListener() {} removeEventListener() {} close() {} }
  createRoot = (await import('react-dom/client')).createRoot
  Router = await import('react-router-dom')
  StartPage = (await import('./HomePage')).StartPage
  nudgeFleet = (await import('../lib/fleet')).nudgeFleet
  store = (await import('../lib/appFlags')).homeScreenStore
})
afterEach(async () => { await act(async () => root?.unmount()); root = undefined; document.body.innerHTML = ''; store.set(false) })
afterAll(async () => { globalThis.fetch = realFetch; await GlobalRegistrator.unregister() })

async function render() {
  store.set(true)
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const { MemoryRouter, Outlet, Route, Routes } = Router
  const ctx = { lang: 'pt', data: { sessions: [], statsCache: emptyStatsCache() }, capabilities: {} }
  await act(async () => root!.render(
    <MemoryRouter initialEntries={['/home']}><Routes><Route element={<Outlet context={ctx} />}>
      <Route path="home" element={<StartPage />} />
    </Route></Routes></MemoryRouter>,
  ))
  await act(async () => { nudgeFleet(); await new Promise(r => setTimeout(r, 300)) })
  return host
}
const count = (el: Element, text: string) => el.textContent!.split(text).length - 1

test('a leader shows its workers under it and the loose ones under "Sem líder"; the count counts sessions', async () => {
  sessions = [
    row('l1', '[ LÍDER ] - Loja', 'waiting', { startedAt: 9 }),
    row('w1', 'Carrinho', 'waiting', { parentSessionId: 'l1', startedAt: 8 }),
    row('s1', 'Solta', 'waiting', { startedAt: 7 }),
    row('w2', 'Pagamento', 'working', { parentSessionId: 'l1' }),
  ]
  const h = await render()
  const teams = h.querySelectorAll('[data-team]')
  // "Precisa de você": the leader with its worker. "Trabalhando agora": the leader as dimmed context.
  expect(teams.length).toBe(2)
  expect(teams[0]!.querySelector('[data-team-members]')!.textContent).toContain('Carrinho')
  expect(teams[0]!.querySelector('[data-team-leader-context]')).toBeNull()
  expect(teams[1]!.querySelector('[data-team-leader-context]')).not.toBeNull()
  expect(teams[1]!.querySelector('[data-team-members]')!.textContent).toContain('Pagamento')
  expect(h.querySelector('[data-team-loose]')!.textContent).toContain('Solta')
  expect(h.textContent).toContain('Precisa de você 3')
  await act(async () => { teams[0]!.querySelector<HTMLButtonElement>('[data-team-fold]')!.click() })
  expect(h.querySelector('[data-team]')!.querySelector('[data-team-members]')).toBeNull()
})

test('one ended session is one row: its registry row and the history row are not two', async () => {
  const end = Date.now() - 60_000
  sessions = [
    row('m1', 'HOTFIX.ENVIO-HTTP', 'exited', { endedAt: end, conversationId: 'c1' }),
    row('closed:c1', 'HOTFIX.ENVIO-HTTP', 'closed', { endedAt: end, managed: false }),
    row('m2', 'QA ENV.409', 'exited', { endedAt: end - 1000 }),
    row('closed:c2', 'QA ENV.409', 'closed', { endedAt: end - 900, managed: false }),
  ]
  const h = await render()
  expect(count(h, 'HOTFIX.ENVIO-HTTP')).toBe(1)
  expect(count(h, 'QA ENV.409')).toBe(1)
})
