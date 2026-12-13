import { afterAll, beforeAll, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, createElement } from 'react'

let createRoot: typeof import('react-dom/client').createRoot
let Settings: typeof import('../pages/settings/HarnessesSettings').default
let router: typeof import('react-router-dom')
const originalFetch = globalThis.fetch
const requests: string[] = []
const drivers = ['claude', 'codex', 'gemini', 'copilot']

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1280, height: 800 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  globalThis.fetch = (async (url: string) => {
    requests.push(String(url))
    const ids = String(url).includes('all=1') ? [...drivers, 'antigravity', 'kimi', 'opencode', 'hermes'] : drivers
    return Response.json(ids.map(id => drivers.includes(id)
      ? { id, label: id, installed: true, authReady: true, ready: true, models: [], defaultModel: '', setup: {}, chat: true, authKnown: true }
      : { id, label: id, installed: id !== 'hermes', canInstall: true, installKind: 'script', authReady: false, ready: false, models: [], defaultModel: '', setup: { docUrl: 'https://example.invalid' }, chat: false, authKnown: false }))
  }) as typeof fetch
  ;Object.defineProperty(Element.prototype, 'animate', { value: undefined, configurable: true, writable: true })
  createRoot = (await import('react-dom/client')).createRoot
  Settings = (await import('../pages/settings/HarnessesSettings')).default
  router = await import('react-router-dom')
})
afterAll(async () => { globalThis.fetch = originalFetch; await GlobalRegistrator.unregister() })

test('Settings → AI assistants lists the WHOLE catalog, marking the harnesses without a Nay chat driver', async () => {
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => root.render(createElement(router.MemoryRouter, null,
      createElement(router.Routes, null,
        createElement(router.Route, { element: createElement(router.Outlet, { context: { lang: 'en' } }) },
          createElement(router.Route, { index: true, element: createElement(Settings) }))))))
    expect(requests).toContain('/api/chat-harnesses?all=1')
    expect(host.textContent).toContain('AI assistants')
    expect(host.textContent).toContain('7 of 8 assistants installed')
    for (const id of ['antigravity', 'kimi', 'opencode', 'hermes']) expect(host.textContent).toContain(id)
    expect(host.querySelectorAll('[data-harness-no-chat]')).toHaveLength(4)
    // a harness without a driver is never stuck on "Needs sign-in": installed reads installed, sign-in goes to Contas
    expect(host.textContent).not.toContain('Needs sign-in')
    const buttons = Array.from(host.querySelectorAll('button')).map(b => b.textContent)
    expect(buttons.filter(t => t === 'Sign in')).toHaveLength(3)
    expect(buttons).toContain('Install') // hermes, not installed
    // a row with no eligibility notice links to the official site in neutral words
    expect(host.textContent).toContain('Official site')
    expect(host.textContent).not.toContain('check eligibility')
  } finally { await act(async () => root.unmount()); host.remove() }
})
