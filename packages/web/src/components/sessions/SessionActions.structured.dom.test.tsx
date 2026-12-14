/**
 * "Voltar ao chat" (`structured`): the menu item, the confirmation it asks (it ends the live terminal
 * session) and where the page lands — on the NEW row's id, never on the retired one.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, createElement } from 'react'
import type { FleetRow } from '../../lib/fleet'

let createRoot: typeof import('react-dom/client').createRoot
let SessionActions: typeof import('./SessionActions').SessionActions

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1200, height: 800 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never
  Object.defineProperty(Element.prototype, 'animate', { value: undefined, configurable: true, writable: true })
  class FakeEventSource { readyState = 0; constructor(public url: string) {} addEventListener() {} removeEventListener() {} close() {} }
  ;(globalThis as { EventSource?: unknown }).EventSource = FakeEventSource
  ;(window as unknown as { EventSource?: unknown }).EventSource = FakeEventSource
  globalThis.fetch = (async () => new Response('{"options":[],"enabled":false}', { status: 200, headers: { 'content-type': 'application/json' } })) as never
  createRoot = (await import('react-dom/client')).createRoot
  SessionActions = (await import('./SessionActions')).SessionActions
})
afterAll(async () => { await new Promise(r => setTimeout(r, 50)); await GlobalRegistrator.unregister() })

const rowOf = (label: string) => ({
  id: 'agentop-old', title: 'OpenCode', harness: 'opencode', cwd: '/x', project: 'x', state: 'waiting', stateLabel: 'waiting', actionable: true, attachCommand: '',
  verbs: [{ action: 'structured', label, enabled: true }],
}) as unknown as FleetRow

const byText = (host: HTMLElement, text: string) => Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes(text)) as HTMLButtonElement | undefined
const settle = () => new Promise(r => setTimeout(r, 10))

async function mount(row: FleetRow, lang: 'pt' | 'en', actFn: (req: { id: string; action: string }) => Promise<unknown>, onOpened: (id: string) => void) {
  const host = document.createElement('div'); document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(createElement(SessionActions, { row, lang, inline: true, act: actFn as never, onOpened })) })
  return { host, root }
}

for (const [lang, label, sentence, confirm] of [
  ['pt', 'Voltar ao chat', 'A sessão no terminal é encerrada e a conversa continua aqui no chat.', 'Voltar ao chat'],
  ['en', 'Back to chat', 'The terminal session ends and the conversation continues here in the chat.', 'Back to chat'],
] as const) {
  test(`${lang}: the item asks first, nothing runs until confirmed, then the page follows the returned id`, async () => {
    const calls: Array<{ id: string; action: string }> = []
    const opened: string[] = []
    const { host, root } = await mount(rowOf(label), lang, async req => { calls.push(req); return { ok: true, message: 'ok', id: 'agentop-new' } }, id => opened.push(id))
    expect(byText(host, label)).toBeTruthy()
    await act(async () => { byText(host, label)!.click() })
    expect(calls).toEqual([])
    expect(document.body.textContent).toContain(sentence)
    expect(document.querySelector('[role="alertdialog"]')).toBeTruthy()
    await act(async () => { byText(document.body, confirm)!.click(); await settle() })
    expect(calls).toEqual([{ id: 'agentop-old', action: 'structured' }])
    expect(opened).toEqual(['agentop-new'])
    root.unmount(); host.remove()
  })
}

test('cancel sends nothing and leaves the page where it is', async () => {
  const calls: unknown[] = []
  const opened: string[] = []
  const { host, root } = await mount(rowOf('Back to chat'), 'en', async req => { calls.push(req); return { ok: true, message: '', id: 'x' } }, id => opened.push(id))
  await act(async () => { byText(host, 'Back to chat')!.click() })
  await act(async () => { byText(document.body, 'Cancel')!.click() })
  expect(calls).toEqual([])
  expect(opened).toEqual([])
  root.unmount(); host.remove()
})

test('a refusal (ok:false) keeps the page where it is and shows the message', async () => {
  const opened: string[] = []
  const { host, root } = await mount(rowOf('Back to chat'), 'en', async () => ({ ok: false, message: 'The session could not be ended in the terminal. Nothing changed.' }), id => opened.push(id))
  await act(async () => { byText(host, 'Back to chat')!.click() })
  await act(async () => { byText(document.body, 'Back to chat')!.click(); await settle() })
  expect(opened).toEqual([])
  expect(document.body.textContent).toContain('could not be ended in the terminal')
  root.unmount(); host.remove()
})
