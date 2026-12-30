import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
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
let posts: { url: string; body: unknown }[] = []
let nayAnswer: unknown
let sessions: unknown[] = []
const realFetch = globalThis.fetch

const verb = (action: string) => ({ action, label: action, enabled: true })
const fleetRow = (id: string, title: string, state: string, over: object = {}) => ({
  id, title, harness: 'claude', cwd: '/w/p', project: 'loja', state, stateLabel: state, actionable: true, attached: false, managed: true, attachCommand: '', verbs: [verb('resume'), verb('approve')], ...over,
})

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1280, height: 900 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: undefined, writable: true })
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input)
    if (init?.method === 'POST') posts.push({ url, body: init.body ? JSON.parse(String(init.body)) : null })
    const body = url.startsWith('/api/fleet/nay') ? nayAnswer
      : url.startsWith('/api/tasks/deliveries') ? { deliveries: [{ at: new Date().toISOString(), title: 'a', task: 't' }] }
        : url.startsWith('/api/fleet/new') ? { harnesses: [], projects: [] }
          : url.startsWith('/api/fleet') ? { sessions, rows: sessions, attention: 0, tasks: [], finishedTasks: [] } : {}
    return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch
  ;(globalThis as { EventSource?: unknown }).EventSource ??= class { addEventListener() {} removeEventListener() {} close() {} }
  createRoot = (await import('react-dom/client')).createRoot
  Router = await import('react-router-dom')
  StartPage = (await import('./HomePage')).StartPage
  nudgeFleet = (await import('../lib/fleet')).nudgeFleet
  store = (await import('../lib/appFlags')).homeScreenStore
})
beforeEach(() => { posts = []; nayAnswer = { ok: true, id: 'nay1', message: 'ok' }; sessions = []; store.set(true) })
afterEach(async () => { await act(async () => root?.unmount()); root = undefined; document.body.innerHTML = ''; store.set(false) })
afterAll(async () => { globalThis.fetch = realFetch; await GlobalRegistrator.unregister() })

async function render(lang: 'pt' | 'en' = 'pt') {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const { MemoryRouter, Outlet, Route, Routes, useLocation } = Router
  const Where = () => <i data-at>{useLocation().pathname}</i>
  const ctx = { lang, data: { sessions: [], statsCache: emptyStatsCache() }, capabilities: {} }
  await act(async () => root!.render(
    <MemoryRouter initialEntries={['/home']}><Where /><Routes><Route element={<Outlet context={ctx} />}>
      <Route path="home" element={<StartPage />} /><Route path="*" element={null} />
    </Route></Routes></MemoryRouter>,
  ))
  await act(async () => { await new Promise(r => setTimeout(r, 30)) })
  return host
}
const at = (h: HTMLElement) => h.querySelector('[data-at]')!.textContent
const box = (h: HTMLElement) => h.querySelector<HTMLTextAreaElement>('[data-home] textarea')!
async function type(h: HTMLElement, text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box(h), text)
    box(h).dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const press = (h: HTMLElement, key: string) => act(async () => { box(h).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); await new Promise(r => setTimeout(r, 5)) })
const optionKinds = (h: HTMLElement) => Array.from(h.querySelectorAll('[data-option]')).map(e => e.getAttribute('data-option'))

test('switch off: /home goes back to the Overview and nothing of Home is drawn', async () => {
  store.set(false)
  const h = await render()
  expect(at(h)).toBe('/')
  expect(h.querySelector('[data-home]')).toBeNull()
})

test('a question goes to Nay as the first message of a conversation, and opens it', async () => {
  const h = await render()
  await type(h, 'Quanto trabalharam hoje?')
  expect(optionKinds(h)).toEqual(['ask', 'new'])
  await press(h, 'Enter')
  expect(posts.find(p => p.url.startsWith('/api/fleet/nay'))?.body).toEqual({ prompt: 'Quanto trabalharam hoje?' })
  expect(at(h)).toBe('/sessions/nay1')
})

test('a refusal is said and the words stay in the box', async () => {
  nayAnswer = { ok: false, message: 'chat_disabled' }
  const h = await render()
  await type(h, 'Quanto trabalharam hoje?')
  await press(h, 'Enter')
  expect(h.querySelector('[role=alert]')?.textContent).toContain('desligada')
  expect(box(h).value).toBe('Quanto trabalharam hoje?')
  expect(at(h)).toBe('/home')
})

test('a request opens the New session screen with the words in it: nothing starts by itself', async () => {
  const h = await render('en')
  await type(h, 'build a landing page for the shop')
  await press(h, 'Enter')
  expect(posts.filter(p => p.url.startsWith('/api/fleet'))).toEqual([])
  expect(Array.from(document.querySelectorAll('textarea')).filter(t => t !== box(h)).map(t => t.value)).toContain('build a landing page for the shop')
})

test('sessions: the open question is answerable here, a row opens its session, an ended one reopens from its button', async () => {
  sessions = [
    fleetRow('w1', 'Loja nova', 'waiting', { startedAt: 5 }),
    fleetRow('q1', 'Relatorio', 'waiting-approval', { approvalLines: ['Continuar?', '1. Sim', '2. Nao'], dialogOptions: [{ number: 1, label: 'Sim' }, { number: 2, label: 'Nao' }], canChoose: true }),
    fleetRow('k1', 'Em andamento', 'working'),
    fleetRow('e1', 'De ontem', 'exited', { endedAt: Date.now() - 1000 }),
  ]
  const h = await render()
  // The fleet snapshot is shared by the whole page and outlives a test: ask for it again.
  await act(async () => { nudgeFleet(); await new Promise(r => setTimeout(r, 300)) })
  expect(h.textContent).toContain('2 sessões esperam você e 1 agente está trabalhando.')
  expect(h.textContent).toContain('Sim')
  expect(h.querySelector('button[aria-label="Reabrir"]')).not.toBeNull()
  await type(h, 'loja')
  expect(optionKinds(h)[0]).toBe('open')
  await press(h, 'Enter')
  expect(at(h)).toBe('/sessions/w1')
})

test('no gradient anywhere on the screen', async () => {
  const h = await render()
  expect(h.innerHTML).not.toContain('gradient')
})
