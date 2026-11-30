/**
 * NewSessionModal in a real DOM (happy-dom).
 *
 * - SESSAO.SEM-DESINSTALAR (owner, 30/11): creating a session never offers to UNINSTALL the chosen
 *   assistant — that lives in Settings → Assistants only.
 * - Prefill (owner, 23/11): reopening the wizard brings step 1 (assistant, model) from the last
 *   session the person created; the title starts empty.
 */
import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'

let createRoot: typeof import('react-dom/client').createRoot
let NewSessionModal: typeof import('./NewSessionModal').NewSessionModal
let rememberLastChoice: typeof import('../../lib/lastSessionChoice').rememberLastChoice
const realFetch = globalThis.fetch

const CLAUDE = {
  id: 'claude', label: 'Claude Code', installed: true, supportsModel: true,
  modelSuggestions: ['claude-opus-5', 'claude-opus-5-5', 'claude-sonnet-5-5'],
  models: [
    { id: 'claude-opus-5', label: 'Opus 5' },
    { id: 'claude-opus-5-5', label: 'Opus 5.5' },
    { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
  ],
  efforts: ['low', 'medium', 'high'], modes: ['default', 'plan'],
}
const CODEX = { ...CLAUDE, id: 'codex', label: 'Codex', modelSuggestions: ['gpt-6'], models: [{ id: 'gpt-6', label: 'GPT-6' }] }

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1280, height: 900 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  ;(Element.prototype as unknown as { animate: unknown }).animate = undefined
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never
  ;(globalThis as unknown as { EventSource: unknown }).EventSource = class { readyState = 1; onopen = null; onerror = null; onmessage = null; addEventListener() {} removeEventListener() {} close() {} }
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url.startsWith('/api/fleet/new')) return Response.json({ harnesses: [CLAUDE, CODEX], projects: [] })
    if (url.startsWith('/api/chat-harnesses')) return Response.json([
      { id: 'claude', label: 'Claude Code', installed: true, canInstall: true, authReady: true, ready: true, models: [], defaultModel: '', setup: {} },
      { id: 'codex', label: 'Codex', installed: true, canInstall: true, authReady: true, ready: true, models: [], defaultModel: '', setup: {} },
    ])
    return Response.json(null)
  }) as unknown as typeof fetch
  createRoot = (await import('react-dom/client')).createRoot
  NewSessionModal = (await import('./NewSessionModal')).NewSessionModal
  rememberLastChoice = (await import('../../lib/lastSessionChoice')).rememberLastChoice
})
afterAll(async () => {
  await new Promise(r => setTimeout(r, 50))
  globalThis.fetch = realFetch
  await GlobalRegistrator.unregister()
})
beforeEach(async () => { (await import('../../lib/newSessionWizardStore')).clearWizard(); document.body.innerHTML = '' })

const settle = () => act(async () => { await new Promise(r => setTimeout(r, 30)) })

async function open(): Promise<{ root: ReturnType<typeof createRoot>; host: HTMLElement }> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => {
    root.render(createElement(MemoryRouter, null,
      createElement(NewSessionModal, { lang: 'pt', onClose: () => {}, onStarted: () => {} })))
  })
  for (let i = 0; i < 6; i++) await settle()
  return { root, host }
}

test('the new-session modal shows NO uninstall control, even with an installed assistant chosen', async () => {
  const { root } = await open()
  // Choose Claude Code (installed, installable — exactly the case that used to draw the button).
  const card = Array.from(document.querySelectorAll('button, [role="radio"], [role="option"]'))
    .find(b => (b.textContent ?? '').includes('Claude Code')) as HTMLElement | undefined
  expect(card).toBeTruthy()
  await act(async () => { card!.click() })
  await settle()
  const text = document.body.textContent ?? ''
  expect(text).toContain('Claude Code')
  expect(text).not.toMatch(/desinstalar|uninstall/i)
  const labelled = Array.from(document.querySelectorAll('[aria-label], [title]'))
    .map(e => `${e.getAttribute('aria-label') ?? ''} ${e.getAttribute('title') ?? ''}`)
    .filter(s => /desinstalar|uninstall/i.test(s))
  expect(labelled).toEqual([])
  await act(async () => root.unmount())
})

test('reopening the modal pre-fills step 1 from the last created session; title stays empty', async () => {
  rememberLastChoice({
    harnessId: 'claude', nativeProvider: '', model: 'claude-opus-5-5', effort: 'high', mode: 'default',
  })
  const { root } = await open()
  const text = document.body.textContent ?? ''
  expect(text).toContain('Opus 5.5')
  const titleInputs = Array.from(document.querySelectorAll('input')).filter(i => i.type !== 'search' && i.value !== '')
  expect(titleInputs.map(i => i.value)).toEqual([])
  await act(async () => root.unmount())
})

test('a remembered assistant this machine no longer offers falls back to no choice', async () => {
  rememberLastChoice({
    harnessId: 'gone', nativeProvider: '', model: 'x', effort: '', mode: 'default',
  })
  const { root } = await open()
  expect(document.body.textContent ?? '').not.toContain('Opus 5.5')
  await act(async () => root.unmount())
})
