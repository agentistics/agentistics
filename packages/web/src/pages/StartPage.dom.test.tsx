import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { emptyStatsCache } from '@agentistics/core'
import { dropHandedAnswer, peekHandedAnswer } from '../lib/answerHandoff'
import { approvalIdentity } from '../lib/approvalQuestion'

let createRoot: typeof import('react-dom/client').createRoot
let Router: typeof import('react-router-dom')
let StartPage: typeof import('./HomePage').StartPage
let nudgeFleet: typeof import('../lib/fleet').nudgeFleet
let store: typeof import('../lib/appFlags').homeScreenStore
let root: Root | undefined
let posts: { url: string; body: unknown }[] = []
let nayAnswer: unknown
let nayStatus = 200
let actAnswer: unknown
let fleetStatus = 200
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
      : url.startsWith('/api/fleet/act') ? actAnswer
      : url.startsWith('/api/tasks/deliveries') ? { deliveries: [{ at: new Date().toISOString(), title: 'a', task: 't' }] }
        : url.startsWith('/api/fleet/new') ? { harnesses: [], projects: [] }
          : url.startsWith('/api/fleet') ? { sessions, rows: sessions, attention: 0, tasks: [], finishedTasks: [] } : {}
    return new Response(JSON.stringify(body), { status: url.startsWith('/api/fleet/nay') ? nayStatus : url.startsWith('/api/fleet?') ? fleetStatus : 200, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch
  ;(globalThis as { EventSource?: unknown }).EventSource ??= class { addEventListener() {} removeEventListener() {} close() {} }
  createRoot = (await import('react-dom/client')).createRoot
  Router = await import('react-router-dom')
  StartPage = (await import('./HomePage')).StartPage
  nudgeFleet = (await import('../lib/fleet')).nudgeFleet
  store = (await import('../lib/appFlags')).homeScreenStore
})
beforeEach(() => { posts = []; nayAnswer = { ok: true, id: 'nay1', message: 'ok' }; nayStatus = 200; fleetStatus = 200; actAnswer = { ok: true, message: 'ok' }; sessions = []; store.set(true) })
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
  // The fleet snapshot is shared by the whole page and outlives a test AND a test file (one that was
  // refused leaves "sessions cannot be read" behind): every screen here starts from a fresh read.
  await act(async () => { nudgeFleet(); await new Promise(r => setTimeout(r, 300)) })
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

// Runs before the ones that start a session: they must not inherit this refusal.
test('where sessions cannot be read, that is said and starting one is not offered', async () => {
  fleetStatus = 403
  const h = await render()
  expect(h.textContent).toContain('As sessões não podem ser lidas neste acesso.')
  await type(h, 'corrija o login')
  expect(optionKinds(h)).toEqual(['ask'])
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

test('a question the server refuses as too long is explained and stays in the box', async () => {
  nayStatus = 413
  nayAnswer = { ok: false, message: 'O texto é grande demais.' }
  const h = await render()
  const long = `Por que ${'a'.repeat(70_000)}?`
  await type(h, long)
  await press(h, 'Enter')
  expect(h.querySelector('[role=alert]')?.textContent).toBe('O texto é grande demais.')
  expect(box(h).value).toBe(long)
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
  expect(h.textContent).toContain('2 sessões esperam você e 1 agente está trabalhando.')
  expect(h.textContent).toContain('Sim')
  expect(h.querySelector('button[aria-label="Reabrir"]')).not.toBeNull()
  await type(h, 'loja')
  expect(optionKinds(h)[0]).toBe('open')
  await press(h, 'Enter')
  expect(at(h)).toBe('/sessions/w1')
})

const click = (el: Element | null | undefined) => act(async () => { (el as HTMLElement).click(); await new Promise(r => setTimeout(r, 20)) })
const button = (h: HTMLElement, label: RegExp) => Array.from(h.querySelectorAll('button')).find(b => label.test(b.textContent ?? ''))
const acts = () => posts.filter(p => p.url.startsWith('/api/fleet/act')).map(p => p.body)

test('picking an option of the open question sends that number to that session', async () => {
  sessions = [fleetRow('q2', 'Relatorio', 'waiting-approval', { approvalLines: ['Continuar?', '1. Sim', '2. Nao'], dialogOptions: [{ number: 1, label: 'Sim' }, { number: 2, label: 'Nao' }], canChoose: true })]
  const h = await render()
  await click(button(h, /Nao/))
  expect(acts()).toEqual([{ id: 'q2', action: 'approve', choice: 2 }])
  expect(at(h)).toBe('/home')
})

test('Reopen asks for that conversation and follows the NEW session; a refusal is said and stays', async () => {
  sessions = [fleetRow('e2', 'De ontem', 'exited', { endedAt: Date.now() - 1000 })]
  const h = await render()
  actAnswer = { ok: false, message: 'Sem memoria agora.' }
  await click(h.querySelector('button[aria-label="Reabrir"]'))
  expect(h.querySelector('[role=alert]')?.textContent).toBe('Sem memoria agora.')
  expect(at(h)).toBe('/home')
  actAnswer = { ok: true, message: 'ok', id: 'e2new' }
  await click(h.querySelector('button[aria-label="Reabrir"]'))
  expect(acts()).toEqual([{ id: 'e2', action: 'resume' }, { id: 'e2', action: 'resume' }])
  expect(at(h)).toBe('/sessions/e2new')
})

test('writing an own answer opens the chat carrying the option AND the ticks already made', async () => {
  const approvalLines = ['Cores?', '1. Azul', '2. Verde', '3. Escrever']
  const dialogOptions = [{ number: 1, label: 'Azul', checked: false }, { number: 2, label: 'Verde', checked: false }, { number: 3, label: 'Escrever', checked: false, freeText: true }]
  sessions = [fleetRow('m1', 'Cores da loja', 'waiting-approval', { approvalLines, dialogOptions, dialogForm: { multi: true, together: true }, canChoose: true })]
  const h = await render()
  await click(button(h, /Verde/))
  await click(button(h, /Escrever/))
  expect(at(h)).toBe('/sessions/m1')
  const shape = approvalIdentity(approvalLines, dialogOptions)
  expect(peekHandedAnswer('m1', shape)).toEqual({ number: 3, label: 'Escrever', choices: [2], shape })
  dropHandedAnswer('m1')
  expect(acts()).toEqual([])
})

const css = await Bun.file(new URL('../index.css', import.meta.url)).text()
/** A token's colour as [r, g, b, a]: the first declaration is the dark theme, the second the light one. */
function token(name: string, light: boolean): number[] {
  const all = Array.from(css.matchAll(new RegExp(`^\\s*${name}:\\s*([^;]+);`, 'gm'))).map(m => m[1]!.trim())
  const v = all[light ? 1 : 0]!
  if (v.startsWith('#')) return [1, 3, 5].map(i => parseInt(v.slice(i, i + 2), 16)).concat(1)
  return v.match(/[\d.]+/g)!.map(Number)
}
const over = (top: number[], under: number[]) => [0, 1, 2].map(i => top[i]! * top[3]! + under[i]! * (1 - top[3]!)).concat(1)
const lum = (c: number[]) => [0.2126, 0.7152, 0.0722].reduce((s, w, i) => { const x = c[i]! / 255; return s + w * (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4) }, 0)
const ratio = (a: number[], b: number[]) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi! + 0.05) / (lo! + 0.05) }

test('what each option does is readable (AA) in both themes, highlighted or not', async () => {
  const h = await render()
  await type(h, 'Quanto trabalharam hoje?')
  const texts = Array.from(h.querySelectorAll<HTMLElement>('[data-option] > span:nth-child(2) > span'))
  expect(texts.length).toBe(4)
  for (const el of texts) for (const light of [false, true]) {
    const name = /var\((--[\w-]+)\)/.exec(el.style.color)![1]!
    const card = token('--bg-card', light)
    for (const bg of [card, over(token('--anthropic-orange-dim', light), card)]) {
      expect({ text: el.textContent, name, light, aa: ratio(over(token(name, light), bg), bg) >= 4.5 }).toEqual({ text: el.textContent, name, light, aa: true })
    }
  }
})

test('no gradient anywhere on the screen', async () => {
  const h = await render()
  expect(h.innerHTML).not.toContain('gradient')
})
