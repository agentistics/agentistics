/**
 * NAVEGADOR.PAINEL-DIREITO in a real DOM: the chat holds ONE compact card per run of browser calls, the
 * agent starting to browse asks for the panel (history does not), and the panel shows the agent's browser
 * beside the person's.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, createElement, Fragment } from 'react'
import type { Root } from 'react-dom/client'
import { browserSequences, type SequenceTurn } from '../../lib/browserSequence'
import { registerBrowserFocusHandler, requestBrowserFocus, resetBrowserFocus } from '../../lib/browserFocus'

const NAV = 'mcp__agentistics__agentistics_browser_navigate'
const CLICK = 'mcp__agentistics__agentistics_browser_click'
const call = (name: string, ref: string, detail?: string) => ({ name, ref, ...(detail ? { detail } : {}) })
const turn = (tools: ReturnType<typeof call>[], text = ''): SequenceTurn => ({ role: 'assistant', text, tools })

describe('browserSequences', () => {
  test('consecutive steps are one sequence; another tool or a message from the person ends it', () => {
    const turns: SequenceTurn[] = [
      turn([call(NAV, 'a', '{"url":"https://google.com/"}')], 'Vou abrir.'),
      turn([call(CLICK, 'b')]),
      turn([call(CLICK, 'c')], 'Agora o botão.'),
      turn([call('Bash', 'd')]),
      turn([call(CLICK, 'e')]),
      { role: 'user', text: 'e agora?' },
      turn([call(NAV, 'f', 'https://loja.exemplo/x')]),
    ]
    expect(browserSequences(turns).map(s => [s.start, s.key, s.count, s.url])).toEqual([
      [0, 'a', 3, 'https://google.com/'], [4, 'e', 1, null], [6, 'f', 1, 'https://loja.exemplo/x'],
    ])
  })
  test("every harness's spelling counts, a foreign browser does not", () => {
    expect(browserSequences([turn([call('agentistics_browser_click', 'a')])])).toHaveLength(1)
    expect(browserSequences([turn([call('mcp__playwright__browser_click', 'a')])])).toHaveLength(0)
  })
})

let createRoot: typeof import('react-dom/client').createRoot
let SB: typeof import('./SessionBrowser')
let originalFetch: typeof globalThis.fetch
let originalAct: boolean | undefined
let liveRows: unknown[] = []
let root: Root
let host: HTMLDivElement
let asked: Array<[string, string]> = []
const posts: string[] = []

beforeAll(async () => {
  originalFetch = globalThis.fetch
  originalAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT
  GlobalRegistrator.register({ width: 1280, height: 800 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never
  ;(globalThis as { fetch?: unknown }).fetch = async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') posts.push(url)
    return new Response(JSON.stringify({ live: liveRows }), { headers: { 'content-type': 'application/json' } })
  }
  createRoot = (await import('react-dom/client')).createRoot
  SB = await import('./SessionBrowser')
})
afterAll(async () => {
  await new Promise(r => setTimeout(r, 50))
  globalThis.fetch = originalFetch
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = originalAct
  await GlobalRegistrator.unregister()
})
beforeEach(() => {
  liveRows = []
  asked = []
  resetBrowserFocus()
  registerBrowserFocusHandler((s, why) => { asked.push([s, why]); return true })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

const row = { owner: { kind: 'session', managedId: 'm1' }, phase: 'ready', tabs: [{ targetId: 't', url: 'https://www.google.com/', title: 'Google', active: true }] }
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 20)) })
const cards = () => Array.from(host.querySelectorAll<HTMLButtonElement>('[data-browser-sequence]'))

function Chat({ turns, ready = true }: { turns: SequenceTurn[]; ready?: boolean }) {
  const list = SB.useChatBrowser('m1', turns, { lang: 'pt', ready })
  return createElement(Fragment, {}, list.map(c => createElement(Fragment, { key: c.key }, c.node)))
}
const chat = (turns: SequenceTurn[], ready = true) => act(() => root.render(createElement(Chat, { turns, ready })))

describe('the chat card', () => {
  test('one card per sequence, updated in place, naming the live page and pointing at the panel — no screen in the chat', async () => {
    liveRows = [row]
    const steps = [turn([call(NAV, 'a', 'https://google.com')]), turn([call(CLICK, 'b')]), turn([call(CLICK, 'c')])]
    chat(steps)
    await settle()
    expect(cards()).toHaveLength(1)
    expect(cards()[0]!.textContent).toBe('Usando o navegadorwww.google.com · Google · aberto no painel lateral')
    expect(host.querySelector('[data-browser-screen], [data-browser-card], img')).toBeNull()
    act(() => cards()[0]!.click())
    expect(asked.at(-1)).toEqual(['m1', 'click'])
  })

  test('opening a session with browser history asks for nothing; a NEW sequence asks once, not per click', async () => {
    const history = [turn([call(NAV, 'a', 'https://google.com')])]
    chat([], false)
    chat(history)
    await settle()
    expect(asked).toEqual([])
    const more = [...history, turn([call('Bash', 'x')]), turn([call(NAV, 'b', 'https://loja.exemplo')])]
    chat(more)
    expect(asked).toEqual([['m1', 'auto']])
    chat([...more, turn([call(CLICK, 'c')])])
    expect(asked).toHaveLength(1)
  })

  test('no per-site permission is asked: showing the browser writes nothing to the server', () => {
    chat([turn([call(NAV, 'a', 'https://google.com')])])
    expect(posts).toEqual([])
    expect(host.textContent).not.toContain('Permitir')
  })
})

describe('the side panel', () => {
  const pane = () => act(() => root.render(createElement(SB.SessionBrowserPane, {
    managedId: 'm1', lang: 'pt', onClose: () => {}, openStream: () => ({ addEventListener() {}, removeEventListener() {}, close() {}, onerror: null }) as never,
    personal: createElement('div', { 'data-personal': '' }, 'meu'),
  })))

  test("a session with no browser shows the person's own, with no switch", async () => {
    pane()
    await settle()
    expect(host.querySelector('[data-personal]')).not.toBeNull()
    expect(host.querySelector('[role="tablist"]')).toBeNull()
  })

  test("a live one shows the agent's browser, and the switch goes to the person's and back", async () => {
    liveRows = [row]
    pane()
    await settle()
    expect(host.querySelector('[data-browser-pane="agent"] [data-browser-card="m1"]')).not.toBeNull()
    expect(host.querySelector('[data-personal]')).toBeNull()
    act(() => host.querySelector<HTMLButtonElement>('[data-browser-view="mine"]')!.click())
    expect(host.querySelector('[data-personal]')).not.toBeNull()
    expect(host.querySelector('[data-browser-card]')).toBeNull()
    act(() => { requestBrowserFocus('m1', 'auto') })
    expect(host.querySelector('[data-browser-pane="agent"]')).not.toBeNull()
  })

  test("asked for before the host answers: never mounts the person's browser (it would start a second Chromium)", () => {
    requestBrowserFocus('m1', 'auto')
    pane()
    expect(host.querySelector('[data-personal]')).toBeNull()
    expect(host.querySelector('[data-browser-agent-empty]')!.textContent).toBe('Abrindo o navegador do agente…')
  })
})
