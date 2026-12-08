import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { UsageConsent } from './UsageConsentModal'
import { setUsageSignal, shouldAskUsageConsent } from '../lib/usageConsent'

let createRoot: typeof import('react-dom/client').createRoot
let root: Root | undefined
let host: HTMLDivElement
let previousAct: unknown
let realFetch: typeof fetch
let prefs: Record<string, unknown> = {}
let writes: Array<{ method: string; url: string; body: unknown }> = []

beforeAll(async () => {
  GlobalRegistrator.register()
  previousAct = (globalThis as any).IS_REACT_ACT_ENVIRONMENT
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  createRoot = (await import('react-dom/client')).createRoot
  realFetch = globalThis.fetch
})
beforeEach(() => {
  prefs = {}; writes = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input), method = init?.method ?? 'GET'
    if (method !== 'GET') writes.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined })
    if (url === '/api/telemetry/usage') return Response.json({ pending: [] })
    return Response.json(prefs)
  }) as typeof fetch
})
afterEach(async () => { await act(async () => { root?.unmount() }); root = undefined; host?.remove(); document.body.innerHTML = '' })
afterAll(async () => { globalThis.fetch = realFetch; (globalThis as any).IS_REACT_ACT_ENVIRONMENT = previousAct; await GlobalRegistrator.unregister() })

const settle = () => act(async () => { await new Promise(r => setTimeout(r, 40)) })
async function mount(props: { blocked?: boolean; lang?: 'pt' | 'en' } = {}) {
  host = document.createElement('div'); document.body.append(host)
  await act(async () => {
    root = createRoot(host)
    root.render(<UsageConsent lang={props.lang ?? 'en'} blocked={props.blocked ?? false} onLangChange={() => {}} delayMs={0} />)
  })
  await settle()
}
const dialog = () => document.querySelector('[data-testid="usage-consent"]')
const button = (text: string) => Array.from(document.querySelectorAll('button')).find(b => b.textContent?.trim() === text || b.getAttribute('aria-label') === text) as HTMLButtonElement
const press = async (el: HTMLElement) => { await act(async () => { el.click() }); await settle() }
const YES = [
  { method: 'PUT', url: '/api/preferences', body: { telemetryEnabled: true, telemetryNoticeDismissed: true } },
  { method: 'POST', url: '/api/telemetry/approve', body: undefined },
]
const NO = [{ method: 'PUT', url: '/api/preferences', body: { telemetryNoticeDismissed: true, usageDeclinedAt: expect.any(String) } }]

test('a person who never answered is asked; nothing is written just by showing it', async () => {
  await mount()
  expect(dialog()).not.toBeNull()
  expect(dialog()!.getAttribute('aria-modal')).toBe('true')
  const text = dialog()!.textContent!
  for (const part of ['screens and commands', '5-minute', 'never', 'prompts', 'Preferences', 'See what will be sent']) expect(text).toContain(part)
  expect(button('Yes').style.background).toBe('var(--anthropic-orange)')
  expect(button('Not now').style.background).toBe('transparent')
  expect(writes).toEqual([])
})

test('portuguese copy and buttons', async () => {
  await mount({ lang: 'pt' })
  for (const part of ['telas e comandos', '5 minutos', 'Nunca', 'Preferências', 'Ver o que será enviado']) expect(dialog()!.textContent).toContain(part)
  expect(button('Sim')).toBeDefined()
  expect(button('Agora não')).toBeDefined()
})

test('Yes records the approval and closes', async () => {
  await mount()
  await press(button('Yes'))
  expect(writes).toEqual(YES)
  expect(dialog()).toBeNull()
})

test.each(['Not now', 'Close'])('%s keeps it off and closes', async name => {
  await mount()
  await press(button(name))
  expect(writes).toEqual(NO)
  expect(dialog()).toBeNull()
})

test('Escape is "Not now"', async () => {
  await mount()
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  await settle()
  expect(writes).toEqual(NO)
  expect(dialog()).toBeNull()
})

// The question is only about the counts ON TOP of the daily signal: declining never writes its switch.
test.each(['Not now', 'Close', 'Escape'])('the daily signal is unchanged after %s, and it is not asked again', async how => {
  for (const before of [{}, { telemetryEnabled: true }]) {
    prefs = before; writes = []
    await mount()
    if (how === 'Escape') await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    else await act(async () => { button(how).click() })
    await settle()
    const after: Record<string, unknown> = Object.assign({}, before, ...writes.map(w => w.body))
    expect(after.telemetryEnabled).toBe((before as { telemetryEnabled?: boolean }).telemetryEnabled)
    expect(after.usageApprovedAt).toBeUndefined()
    expect(shouldAskUsageConsent(after)).toBe(false)
    await act(async () => { root?.unmount() }); root = undefined; document.body.innerHTML = ''
  }
})

test('the Preferences switch still turns the whole signal off, and on is also the yes', async () => {
  expect(await setUsageSignal(false)).toBe(true)
  expect(writes).toEqual([{ method: 'PUT', url: '/api/preferences', body: { telemetryEnabled: false, telemetryNoticeDismissed: true } }])
  writes = []
  expect(await setUsageSignal(true)).toBe(true)
  expect(writes).toEqual(YES)
})

test.each([
  ['approved', { usageApprovedAt: '2026-12-08T00:00:00Z' }],
  ['declined', { usageDeclinedAt: '2026-12-08T00:00:00Z', telemetryNoticeDismissed: true }],
  ['turned off', { telemetryEnabled: false }],
  ['answered with the old buttons', { telemetryEnabled: true, telemetryNoticeDismissed: true }],
])('no modal once answered (%s)', async (_name, answered) => {
  prefs = answered
  await mount()
  expect(dialog()).toBeNull()
})

// The 2.1xx ping notice marked itself dismissed on EMISSION, and merely painting the old toast set usageNoticeSeenAt:
// neither is an answer.
test.each([
  ['legacy auto-mark', { telemetryNoticeDismissed: true }],
  ['old toast only painted', { telemetryNoticeDismissed: true, usageNoticeSeenAt: '2026-12-04T00:00:00Z' }],
])('still asked when nobody answered (%s)', async (_name, old) => {
  prefs = old
  await mount()
  expect(dialog()).not.toBeNull()
})

test('waits while the app says another modal is open', async () => {
  await mount({ blocked: true })
  expect(dialog()).toBeNull()
})

test('waits while another dialog is on the page, then appears', async () => {
  const other = document.createElement('div'); other.setAttribute('aria-modal', 'true'); document.body.append(other)
  await mount()
  expect(dialog()).toBeNull()
  other.remove()
  await act(async () => { await new Promise(r => setTimeout(r, 600)) })
  expect(dialog()).not.toBeNull()
})
