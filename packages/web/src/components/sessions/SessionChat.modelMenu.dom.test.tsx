/**
 * The composer's live model menu in a real DOM (happy-dom): who gets a switch, from which list, and
 * for which ACCOUNT that list is asked.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, createElement } from 'react'
import { readFileSync } from 'node:fs'
import type { ControlSession } from '@agentistics/tui/control/session-fleet'
import type { FleetRow } from '../../lib/fleet'

let createRoot: typeof import('react-dom/client').createRoot
let SessionChat: typeof import('./SessionChat').SessionChat
let MemoryRouter: typeof import('react-router-dom').MemoryRouter
let root: import('react-dom/client').Root | undefined
let host: HTMLDivElement | undefined
const asked: string[] = []
const acts: { action: string; text?: string }[] = []
let listStatus = 200

const realFetch = globalThis.fetch
const realEventSource = (globalThis as { EventSource?: unknown }).EventSource
const composerCss = readFileSync(new URL('../../index.css', import.meta.url), 'utf8')

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1200, height: 800 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never
  ;Object.defineProperty(Element.prototype, 'animate', { value: undefined, configurable: true, writable: true })
  ;(globalThis as { EventSource?: unknown }).EventSource = class { addEventListener() {} removeEventListener() {} close() {} }
  globalThis.fetch = (async (url: string) => {
    const at = String(url)
    if (at.startsWith('/api/fleet/new')) {
      asked.push(at)
      if (listStatus !== 200) return new Response(JSON.stringify({ error: 'account_signed_out' }), { status: listStatus })
      return new Response(JSON.stringify({ harnesses: ['claude', 'codex'].map(id => ({ id, models: [{ id: `${id}-listed`, label: `${id} listed` }] })) }), { status: 200 })
    }
    if (at.startsWith('/api/fleet/switch-account')) return new Response(JSON.stringify({ ok: true, supported: false, options: [] }), { status: 200 })
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch
  createRoot = (await import('react-dom/client')).createRoot
  MemoryRouter = (await import('react-router-dom')).MemoryRouter
  SessionChat = (await import('./SessionChat')).SessionChat
})

beforeEach(() => { asked.length = 0; acts.length = 0; listStatus = 200; localStorage.clear() })

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  host?.remove()
  host = undefined
  document.body.innerHTML = ''
  document.querySelector('[data-composer-test-css]')?.remove()
  ;(window as unknown as { happyDOM: { setViewport(v: { width: number; height: number }): void } }).happyDOM.setViewport({ width: 1200, height: 800 })
})

afterAll(async () => {
  await GlobalRegistrator.unregister()
  globalThis.fetch = realFetch
  ;(globalThis as { EventSource?: unknown }).EventSource = realEventSource
})

let n = 0
async function openMenu(harness: 'claude' | 'codex', extra: Partial<FleetRow> = {}) {
  const id = `m${++n}`
  const session = {
    id, title: 't', harness, cwd: '/w', project: 'w', state: 'waiting', stateLabel: 'waiting', actionable: true, attached: false,
    searchFields: { name: '', folder: '', harness: '', note: '', task: '', prompt: '' },
  } as ControlSession
  const row = {
    id, title: 't', harness, cwd: '/w', project: 'w', state: 'waiting', stateLabel: 'waiting', actionable: true, attachCommand: '',
    verbs: [{ action: 'prompt', label: 'Send a prompt', enabled: true }], ...extra,
  } as unknown as FleetRow
  const send = async (req: { action: string; text?: string }) => { acts.push(req); return { ok: true, message: '' } }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(SessionChat, { session, row, lang: 'en', act: send as never }))) })
  await act(async () => { await new Promise(r => setTimeout(r, 20)) })
  const trigger = document.querySelector<HTMLButtonElement>('[data-composer-menu-trigger]')!
  await act(async () => { trigger.click() })
  return () => document.getElementById('composer-menu-model-region')!
}

const allButtons = (el: HTMLElement) => Array.from(el.querySelectorAll('button'))
const buttons = (el: HTMLElement) => allButtons(el).map(b => b.textContent?.trim())
const press = async (el: HTMLElement, label: string) => {
  await act(async () => { allButtons(el).find(b => b.textContent?.trim() === label)!.click() })
}

describe('composer footer in a narrow pane', () => {
  for (const width of [1280, 390]) {
    test(`${width}px viewport: the model label yields space to the character counter`, async () => {
      ;(window as unknown as { happyDOM: { setViewport(v: { width: number; height: number }): void } }).happyDOM.setViewport({ width, height: 800 })
      const style = document.createElement('style')
      style.setAttribute('data-composer-test-css', '')
      style.textContent = composerCss
      document.head.appendChild(style)
      await openMenu('claude')
      host!.style.width = '320px'
      const left = host!.querySelector<HTMLElement>('.ag-composer-status-left')!
      const button = left.querySelector<HTMLElement>('.ag-composer-status-button')!
      const label = button.querySelector<HTMLElement>('.ag-composer-status-button-label')!
      const right = host!.querySelector<HTMLElement>('.ag-composer-status-right')!
      const count = right.querySelector<HTMLElement>('.ag-composer-status-count')!
      expect(count.textContent).toBe('0 characters')
      expect(getComputedStyle(left).flexShrink).toBe('1')
      expect(parseFloat(getComputedStyle(left).minWidth)).toBe(0)
      expect(getComputedStyle(left).overflow).toBe('hidden')
      expect(getComputedStyle(button).flexShrink).toBe('1')
      expect(parseFloat(getComputedStyle(button).minWidth)).toBe(0)
      expect(getComputedStyle(label).textOverflow).toBe('ellipsis')
      expect(getComputedStyle(right).flexShrink).toBe('0')
    })
  }
})

describe('composer model menu', () => {
  test('a structured Claude session without a protocol list keeps the /model switch', async () => {
    const menu = await openMenu('claude', { structured: true })
    expect(buttons(menu())).toContain('claude listed')
    expect(menu().textContent).toContain('Sends /model to the session.')
    expect(menu().textContent).not.toContain('does not advertise')
    await press(menu(), 'claude listed')
    expect(acts).toContainEqual(expect.objectContaining({ action: 'prompt', text: '/model claude-listed' }))
  })

  test('a session whose protocol lists its models switches through setModel — no fixed phrase', async () => {
    const menu = await openMenu('codex', { structured: true, models: [{ id: 'proto-1', label: 'Proto One' }] })
    expect(buttons(menu())).toContain('Proto One')
    expect(menu().textContent).not.toContain('does not advertise')
    await press(menu(), 'Proto One')
    expect(acts).toContainEqual(expect.objectContaining({ action: 'setModel', text: 'proto-1' }))
  })

  test('Codex without a protocol list says why', async () => {
    const menu = await openMenu('codex', { structured: true })
    expect(menu().textContent).toContain('Codex does not advertise live model switching')
    expect(buttons(menu())).toEqual([])
  })

  test('the list is asked for the account the session runs on', async () => {
    await openMenu('claude', { accountId: 'acc_b' })
    expect(asked.map(u => new URL(u, 'http://x').searchParams.get('account'))).toEqual(['acc_b'])
  })

  test('a session with no recorded account asks for the default root, not the router pick', async () => {
    await openMenu('claude')
    expect(asked.map(u => new URL(u, 'http://x').searchParams.get('account'))).toEqual(['default'])
  })

  test('an account with no list (signed out) offers a typed id instead of another account\'s list', async () => {
    listStatus = 409
    const menu = await openMenu('claude', { accountId: 'acc_out' })
    expect(buttons(menu())).not.toContain('claude listed')
    expect(menu().querySelector('input')).not.toBeNull()
  })
})
