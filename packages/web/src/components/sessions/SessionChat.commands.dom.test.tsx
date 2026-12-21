import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, createElement } from 'react'
import type { ControlSession } from '@agentistics/tui/control/session-fleet'

let createRoot: typeof import('react-dom/client').createRoot
let SessionChat: typeof import('./SessionChat').SessionChat
let MemoryRouter: typeof import('react-router-dom').MemoryRouter
let root: import('react-dom/client').Root | undefined
let host: HTMLDivElement | undefined
const realFetch = globalThis.fetch
const realEventSource = (globalThis as { EventSource?: unknown }).EventSource
const commands = [{ name: 'customize-opencode', description: 'Customize assistant preferences' }]
const skills = [{ name: 'review', description: 'Review installed files' }]
const sent: string[] = []
let sequence = 0
let resetChatFeed: typeof import('../../lib/chatFeed').resetChatFeed

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1280, height: 800, url: 'http://localhost/' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never
  Object.defineProperty(Element.prototype, 'animate', { value: undefined, configurable: true, writable: true })
  Object.defineProperty(Element.prototype, 'scrollIntoView', { value() {}, configurable: true, writable: true })
  ;(globalThis as { EventSource?: unknown }).EventSource = class { addEventListener() {} removeEventListener() {} close() {} }
  createRoot = (await import('react-dom/client')).createRoot
  MemoryRouter = (await import('react-router-dom')).MemoryRouter
  SessionChat = (await import('./SessionChat')).SessionChat
  resetChatFeed = (await import('../../lib/chatFeed')).resetChatFeed
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  resetChatFeed()
  root = undefined
  host?.remove()
  host = undefined
  sent.length = 0
  globalThis.fetch = realFetch
})
afterAll(async () => {
  ;(globalThis as { EventSource?: unknown }).EventSource = realEventSource
  await GlobalRegistrator.unregister()
})

const tick = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 80)) })
const field = () => host!.querySelector<HTMLTextAreaElement>('textarea')!
async function type(text: string) {
  await act(async () => {
    const el = field()
    el.focus()
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, text)
    el.setSelectionRange(text.length, text.length)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await tick()
}
async function mount(harness: 'opencode' | 'hermes' | 'claude' | 'codex', lang: 'en' | 'pt') {
  localStorage.clear()
  sessionStorage.clear()
  const id = `commands-${++sequence}`
  globalThis.fetch = (async (url: unknown) => {
    const path = String(url)
    if (path.startsWith('/api/fleet/skills')) return Response.json({ skills })
    if (path.startsWith('/api/fleet/chat')) return Response.json({ source: 'adapter', turns: [], live: true, working: false, commands })
    return new Response('{}', { status: 404 })
  }) as typeof fetch
  const session = {
    id, title: 'Commands', harness, cwd: '/w', project: 'w', state: 'waiting', stateLabel: 'waiting', actionable: true, attached: false,
    searchFields: { name: '', folder: '', harness: '', note: '', task: '', prompt: '' },
  } as ControlSession
  const row = { ...session, structured: true, verbs: [{ action: 'prompt', label: 'Send a prompt', enabled: true }] }
  const send = async (req: { action: string; text?: string }) => {
    if (req.action === 'prompt') sent.push(req.text ?? '')
    return { ok: true, delivery: 'confirmed' as const, message: '' }
  }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(SessionChat, { session, row: row as never, lang, act: send as never }))) })
  await tick()
  await type('/')
}

for (const harness of ['opencode', 'hermes'] as const) for (const lang of ['pt', 'en'] as const) {
  test(`${harness} ${lang}: both groups show names/descriptions and selecting a command sends its slash prompt with arguments`, async () => {
    await mount(harness, lang)
    expect(host!.textContent).toContain(lang === 'pt' ? 'Comandos do assistente' : 'Assistant commands')
    expect(host!.textContent).toContain(lang === 'pt' ? 'Skills instaladas' : 'Installed skills')
    const options = Array.from(host!.querySelectorAll<HTMLButtonElement>('[data-skill-index]'))
    expect(options.map(b => b.title)).toEqual(['Customize assistant preferences', 'Review installed files'])
    await type('/preferences')
    expect(host!.querySelectorAll('[data-skill-index]')).toHaveLength(1)
    expect(host!.querySelector('[data-skill-index]')!.textContent).toContain('/customize-opencode')
    await type('/')
    await act(async () => { host!.querySelector<HTMLButtonElement>('[data-skill-index="0"]')!.click() })
    await tick()
    expect(field().value).toBe('/customize-opencode ')
    expect(sent).toEqual([])
    await type('/customize-opencode concise replies')
    await act(async () => { field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
    await tick()
    expect(sent).toEqual(['/customize-opencode concise replies'])
  })
}

for (const harness of ['claude', 'codex'] as const) {
  test(`${harness}: the existing package selector is preserved`, async () => {
    await mount(harness, 'en')
    expect(host!.textContent).toContain('No package')
    expect(host!.textContent).not.toContain('Assistant commands')
    expect(host!.querySelectorAll('[data-skill-index]')).toHaveLength(1)
  })
}
