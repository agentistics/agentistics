/**
 * Usage → Assistants (option B1): the header counts, one row per assistant with ONE primary verb and a "⋯" menu,
 * the not-installed ones folded, the update notice at the top, and the uninstall flow that used to live in
 * Settings → AI assistants. Plus the plan-usage popup, which lists no account of an assistant that is not installed.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, createElement as h } from 'react'
import type { Root } from 'react-dom/client'

let createRoot: typeof import('react-dom/client').createRoot
let Router: typeof import('react-router-dom')
let UsageNow: typeof import('./UsageNowPage')
let FootButton: typeof import('../../components/PlanUsageFootButton').PlanUsageFootButton
let Warm: typeof import('../../lib/usageWarmup')
let Plan: typeof import('../../lib/planLimits')
let root: Root | undefined
const originalFetch = globalThis.fetch

const row = (id: string, label: string, over: Record<string, unknown> = {}) =>
  ({ id, label, installed: true, ready: true, authReady: true, authKnown: true, canInstall: true, installKind: 'script', version: '1.0.0', models: [], defaultModel: '', setup: {}, chat: true, ...over })

let catalog: Record<string, unknown>[] = []
let posted: string[] = []
let removed = false
let accountRows: Record<string, unknown>[] = []
const baseCatalog = () => [
  row('claude', 'Claude Code', { version: '2.1.290', models: [{ id: 'm1', label: 'Opus' }, { id: 'm2', label: 'Sonnet' }], defaultModel: 'm1' }),
  row('codex', 'Codex'),
  row('hermes', 'Hermes', { version: '0.9.2', updateAvailable: true }),
  row('kimi', 'Kimi Code', { authReady: false, ready: false, version: '0.41.0' }),
  row('gemini', 'Gemini CLI', removed ? { installed: false, ready: false, authReady: false } : {}),
  row('antigravity', 'Antigravity', { installed: false, ready: false, authReady: false, version: undefined }),
  row('copilot', 'Copilot', { installed: false, ready: false, authReady: false, canInstall: false, installKind: 'link', setup: { docUrl: 'https://example.invalid/copilot' } }),
]

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1280, height: 900 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  ;(globalThis as { EventSource?: unknown }).EventSource = class { addEventListener() {} removeEventListener() {} close() {} }
  ;Object.defineProperty(Element.prototype, 'animate', { value: undefined, configurable: true, writable: true })
  ;({ createRoot } = await import('react-dom/client'))
  Router = await import('react-router-dom')
  UsageNow = await import('./UsageNowPage')
  FootButton = (await import('../../components/PlanUsageFootButton')).PlanUsageFootButton
  Warm = await import('../../lib/usageWarmup')
  Plan = await import('../../lib/planLimits')
})
afterAll(async () => { Warm.resetUsageWarmup(); globalThis.fetch = originalFetch; await GlobalRegistrator.unregister() })
beforeEach(() => {
  Warm.resetUsageWarmup(); Plan.__resetPlanLimitsForTest()
  posted = []; removed = false; accountRows = []; catalog = baseCatalog()
  globalThis.fetch = (async (input: RequestInfo | URL, init?: { method?: string }) => {
    const url = String(input)
    if (url.startsWith('/api/chat-harnesses')) return Response.json(removed ? baseCatalog() : catalog)
    if (url === '/api/accounts') return Response.json({ accounts: accountRows })
    if (url.startsWith('/api/harnesses/gemini/uninstall')) {
      if (init?.method !== 'POST') return Response.json({ reason: 'ok', removes: ['/h/.local/bin/gemini'], keeps: ['~/.gemini'] })
      posted.push(url); removed = true
      return new Response('data: {"type":"done","message":"Uninstall complete."}\n\n')
    }
    if (url === '/api/plan-limits') {
      return Response.json({
        limits: [], budgets: [], hiddenFromAgents: [],
        registered: [
          { harness: 'copilot', plan: 'GitHub Copilot Pro', account: 'cp1', accountLabel: 'someone' },
          { harness: 'antigravity', plan: null, account: 'ag1', accountLabel: 'someone@example.test' },
        ],
      })
    }
    return Response.json({})
  }) as typeof fetch
})
afterEach(() => { act(() => root?.unmount()); root = undefined; document.body.innerHTML = '' })

const flush = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise(r => setTimeout(r, 0)) }) }
const dialogTitles = () => Array.from(document.querySelectorAll('[role="dialog"]'))
  .map(d => document.getElementById(d.getAttribute('aria-labelledby') ?? '')?.textContent ?? '')
const ctxOf = (lang: 'en' | 'pt') => ({ lang, billing: { profiles: {} }, data: { harnesses: ['claude'] }, saveBilling: async () => {} })

async function mountPage(lang: 'en' | 'pt' = 'pt', width = 1280) {
  ;(window as unknown as { innerWidth: number }).innerWidth = width
  window.matchMedia = ((q: string) => ({ matches: width < 768 && q.includes('max-width'), addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
  const { MemoryRouter, Routes, Route, Outlet } = Router
  const el = document.createElement('div'); document.body.append(el)
  root = createRoot(el)
  act(() => root!.render(h(MemoryRouter, { initialEntries: ['/usage'] },
    h(Routes, null, h(Route, { element: h(Outlet, { context: ctxOf(lang) }) },
      h(Route, { path: 'usage', element: h(UsageNow.UsageNowContent, { lang, accounts: true }) }))))))
  await flush()
  return el
}
const rowOf = (el: HTMLElement, id: string) => el.querySelector(`[data-assistant-row="${id}"]`) as HTMLElement | null

describe('the section', () => {
  test('PT: sits between the charts and Contas, with the counts in the header', async () => {
    const el = await mountPage('pt')
    const section = el.querySelector('[data-usage-assistants]') as HTMLElement
    expect(section).not.toBeNull()
    expect(section.textContent).toContain('Assistentes · 5 de 7 instalados · 1 atualização · 1 precisa entrar')
    // reading order: charts, Assistentes, Contas
    const accounts = el.querySelector('[data-usage-accounts]')!
    expect(section.compareDocumentPosition(accounts) & 4).toBeTruthy()
    expect(el.querySelector('[data-accounts-harnesses]')).toBeNull() // the old chips are gone
  })

  test('EN: the same section in English', async () => {
    const el = await mountPage('en')
    const section = el.querySelector('[data-usage-assistants]') as HTMLElement
    expect(section.textContent).toContain('Assistants · 5 of 7 installed · 1 update · 1 needs sign-in')
    expect(rowOf(el, 'hermes')!.querySelector('[data-assistant-primary="update"]')!.textContent).toBe('Update')
    expect(rowOf(el, 'kimi')!.querySelector('[data-assistant-primary="sign-in"]')!.textContent).toBe('Sign in')
  })

  test('installed rows are open and the two not installed ones are folded', async () => {
    const el = await mountPage('pt')
    expect(rowOf(el, 'claude')).not.toBeNull()
    expect(rowOf(el, 'antigravity')).toBeNull()
    expect((el.querySelector('[data-assistants-fold]') as HTMLElement).textContent).toContain('Mostrar 2 não instalados')
  })
})

describe('rows', () => {
  test('one primary verb by state and a "⋯" menu only where there is something in it', async () => {
    const el = await mountPage('pt')
    expect(rowOf(el, 'claude')!.querySelector('[data-assistant-primary]')).toBeNull() // up to date, signed in: nothing to press
    expect(rowOf(el, 'hermes')!.querySelector('[data-assistant-primary="update"]')!.textContent).toBe('Atualizar')
    expect(rowOf(el, 'kimi')!.querySelector('[data-assistant-primary="sign-in"]')!.textContent).toBe('Entrar')
    expect(rowOf(el, 'claude')!.textContent).toContain('Instalado · v2.1.290')
    expect(rowOf(el, 'claude')!.textContent).toContain('modelos e padrão no menu')
    expect(rowOf(el, 'claude')!.textContent).not.toContain('m1') // never a technical model id
    expect(rowOf(el, 'claude')!.querySelector('[aria-label^="Mais ações"]')).not.toBeNull()
  })

  test('the not-installed ones: fold, then Install / How to install', async () => {
    catalog = baseCatalog().map(r => r.id === 'gemini' ? { ...r, installed: false, ready: false, authReady: false } : r)
    const el = await mountPage('pt')
    expect(rowOf(el, 'antigravity')).toBeNull()
    const fold = el.querySelector('[data-assistants-fold]') as HTMLButtonElement
    expect(fold.textContent).toContain('Mostrar 3 não instalados')
    await act(async () => fold.click())
    expect(fold.textContent).toContain('Ocultar 3 não instalados')
    expect(rowOf(el, 'gemini')!.querySelector('[data-assistant-primary="install"]')!.textContent).toBe('Instalar')
    expect(rowOf(el, 'antigravity')!.querySelector('[data-assistant-primary="install"]')).not.toBeNull()
    const link = rowOf(el, 'copilot')!.querySelector('[data-harness-official-link]') as HTMLAnchorElement
    expect(link.textContent).toContain('Como instalar')
    expect(link.getAttribute('href')).toBe('https://example.invalid/copilot')
    expect(rowOf(el, 'antigravity')!.querySelector('[aria-label^="Mais ações"]')).toBeNull() // nothing to uninstall
  })

  test('a harness whose sign-in cannot be read is never stuck on "needs sign-in"', async () => {
    catalog = baseCatalog().map(r => r.id === 'codex' ? { ...r, authReady: false, ready: false, authKnown: false, chat: false } : r)
    const el = await mountPage('en')
    expect(rowOf(el, 'codex')!.textContent).not.toContain('Needs sign-in')
    expect(rowOf(el, 'codex')!.querySelector('[data-harness-no-chat]')).not.toBeNull()
  })

  test('"See models" opens the list inside the row', async () => {
    const el = await mountPage('en')
    await act(async () => (rowOf(el, 'claude')!.querySelector('[aria-label^="More actions"]') as HTMLElement).click())
    await act(async () => (document.querySelector('[data-assistant-menu="models"]') as HTMLElement).click())
    expect(rowOf(el, 'claude')!.querySelector('[data-assistant-models]')!.textContent).toContain('Opus')
    expect(rowOf(el, 'claude')!.querySelector('[data-assistant-models]')!.textContent).toContain('Sonnet')
  })
})

describe('update notice and dialogs', () => {
  test('the notice at the top names the assistant and opens the update dialog; "Depois" hides it', async () => {
    const el = await mountPage('pt')
    const notice = el.querySelector('[data-assistant-update-notice]') as HTMLElement
    expect(notice.textContent).toContain('Hermes: nova versão disponível.')
    expect(notice.textContent).toContain('0.9.2')
    await act(async () => (notice.querySelector('[data-assistant-update-now]') as HTMLElement).click())
    await flush()
    expect(dialogTitles().length).toBe(1)
    expect(dialogTitles()[0]).toContain('Hermes')
  })

  test('the update notice sits ABOVE the charts, and the assistants section BELOW them', async () => {
    const el = await mountPage('pt')
    const notice = el.querySelector('[data-assistant-update-notice]') as HTMLElement
    const charts = el.querySelector('[data-usage-charts]') as HTMLElement
    const section = rowOf(el, 'hermes')!
    expect(notice && charts && section).toBeTruthy()
    expect(notice.compareDocumentPosition(charts) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(charts.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  test('"Depois" hides the notice and keeps the row button', async () => {
    const el = await mountPage('pt')
    await act(async () => (el.querySelector('[data-assistant-update-later]') as HTMLElement).click())
    expect(el.querySelector('[data-assistant-update-notice]')).toBeNull()
    expect(rowOf(el, 'hermes')!.querySelector('[data-assistant-primary="update"]')).not.toBeNull()
  })

  test('uninstall is in the menu, shows the plan first and removes only after confirming', async () => {
    const el = await mountPage('en')
    expect(rowOf(el, 'gemini')).not.toBeNull()
    await act(async () => (rowOf(el, 'gemini')!.querySelector('[aria-label^="More actions"]') as HTMLElement).click())
    await act(async () => (document.querySelector('[data-assistant-menu="uninstall"]') as HTMLElement).click())
    await flush()
    expect(document.body.textContent).toContain('Your sessions, settings and sign-in are kept.')
    expect(document.querySelector('[data-testid="harness-uninstall-plan"]')!.textContent).toContain('~/.gemini')
    expect(posted).toEqual([])
    const confirm = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-dialog-footer] button')).find(b => b.textContent === 'Uninstall')!
    await act(async () => confirm.click())
    await flush()
    expect(posted).toHaveLength(1)
  })

  test('an installed assistant with no installer of ours has no Uninstall in its menu', async () => {
    catalog = baseCatalog().map(r => r.id === 'codex' ? { ...r, canInstall: false } : r)
    const el = await mountPage('en')
    expect(rowOf(el, 'codex')!.querySelector('[aria-label^="More actions"]')).not.toBeNull() // still has "sign in with another account"
    await act(async () => (rowOf(el, 'codex')!.querySelector('[aria-label^="More actions"]') as HTMLElement).click())
    expect(document.querySelector('[data-assistant-menu="uninstall"]')).toBeNull()
  })
})

describe('390px', () => {
  test('rows wrap and the menu keeps a projected 44px target', async () => {
    const el = await mountPage('pt', 390)
    const hermes = rowOf(el, 'hermes')!
    expect(hermes.style.flexWrap).toBe('wrap')
    const more = hermes.querySelector('[aria-label^="Mais ações"]') as HTMLElement
    // the 44px target is PROJECTED around a 32px icon (`ag-tap`), never painted as a 44x44 square
    expect(more.className).toContain('ag-tap-icon') // an icon-only button grows on both axes, never `ag-tap`
    expect(more.style.width).toBe('32px')
    expect(el.querySelector('[data-assistant-update-notice]')).not.toBeNull()
  })
})

describe('Plan usage popup', () => {
  test('hides the account of an assistant that is not installed and keeps the installed one', async () => {
    catalog = baseCatalog().map(r => r.id === 'copilot' ? { ...r, installed: true, ready: true, authReady: true } : r)
    const el = document.createElement('div'); document.body.append(el)
    root = createRoot(el)
    await act(async () => { root!.render(h(FootButton, { lang: 'pt', collapsed: false, footBtn: { width: 34, height: 34 } })) })
    await flush()
    const btn = el.querySelector('button') as HTMLButtonElement
    await act(async () => { btn.focus() })
    await flush()
    const pop = document.querySelector('[data-plan-usage-popover]') as HTMLElement
    expect(pop).not.toBeNull()
    expect(pop.querySelector('[data-plan-row="copilot"]')).not.toBeNull()
    expect(pop.querySelector('[data-plan-row="antigravity"]') === null).toBe(true)
  })
})

describe('r2 fixes', () => {
  const solid = (b: HTMLElement) => ({ background: b.style.background, color: b.style.color })

  test('Update / Sign in wear the same solid orange as the notice\'s "Update now" (one primary look per screen)', async () => {
    const el = await mountPage('pt')
    const notice = solid(el.querySelector('[data-assistant-update-now]') as HTMLElement)
    expect(notice.background).toBe('var(--anthropic-orange)')
    expect(solid(rowOf(el, 'hermes')!.querySelector('[data-assistant-primary="update"]') as HTMLElement)).toEqual(notice)
    expect(solid(rowOf(el, 'kimi')!.querySelector('[data-assistant-primary="sign-in"]') as HTMLElement)).toEqual(notice)
  })

  test('the line under an up-to-date row counts accounts, and says where the models are; no model id', async () => {
    accountRows = [{ id: 'a1', harness: 'claude', label: 'one@example.test' }, { id: 'a2', harness: 'claude', label: 'two@example.test' }, { id: 'a3', harness: 'claude', label: 'old@example.test', retired: true }, { id: 'c1', harness: 'codex', label: 'cx@example.test' }]
    const el = await mountPage('pt')
    const text = (id: string) => rowOf(el, id)!.textContent!
    expect(text('claude')).toContain('2 contas · modelos e padrão no menu')
    expect(text('claude')).not.toContain('m1')
    expect(text('codex')).toContain('1 conta')
    const en = await (async () => { act(() => root!.unmount()); document.body.innerHTML = ''; return mountPage('en') })()
    expect(rowOf(en, 'claude')!.textContent).toContain('2 accounts · models and default in the menu')
  })

  test('the update pill says the version you are on, and "vX → vY" when the server states the target', async () => {
    let el = await mountPage('pt')
    expect(rowOf(el, 'hermes')!.textContent).toContain('Atualização disponível · v0.9.2')
    expect(rowOf(el, 'hermes')!.textContent).not.toContain('→ v')
    act(() => root!.unmount()); document.body.innerHTML = ''
    catalog = baseCatalog().map(r => r.id === 'hermes' ? { ...r, latestVersion: '0.10.0' } : r)
    el = await mountPage('en')
    expect(rowOf(el, 'hermes')!.textContent).toContain('Update available · v0.9.2 → v0.10.0')
  })

  test('an update waiting AND a sign-in missing: pill, header, button and notice all say "update"; sign-in stays in the menu', async () => {
    catalog = baseCatalog().map(r => r.id === 'hermes' ? { ...r, authReady: false, ready: false } : r)
    const el = await mountPage('pt')
    const hermes = rowOf(el, 'hermes')!
    expect(hermes.getAttribute('data-assistant-state')).toBe('update')
    expect(hermes.querySelector('[data-assistant-primary="update"]')).not.toBeNull()
    expect(hermes.querySelector('[data-assistant-primary="sign-in"]')).toBeNull()
    expect(hermes.textContent).toContain('Atualização disponível')
    expect(el.querySelector('[data-usage-assistants]')!.textContent).toContain('1 atualização · 1 precisa entrar') // kimi only
    await act(async () => (hermes.querySelector('[aria-label^="Mais ações"]') as HTMLElement).click())
    expect(document.querySelector('[data-assistant-menu="sign-in"]')).not.toBeNull()
  })

  test('the notice sits ABOVE the charts and the Assistants section', async () => {
    const el = await mountPage('pt')
    const notice = el.querySelector('[data-assistant-update-notice]')!
    const section = el.querySelector('[data-usage-assistants]')!
    expect(notice.compareDocumentPosition(section) & 4).toBeTruthy() // section FOLLOWS the notice
    const between = Array.from(el.querySelectorAll('*')).filter(n => (notice.compareDocumentPosition(n) & 4) && (n.compareDocumentPosition(section) & 4) && n.tagName === 'svg')
    expect(between.length).toBeGreaterThan(0) // the charts (svg) are drawn between the two
  })

  test('several updates waiting: one sentence naming them all, and the first version only', async () => {
    catalog = baseCatalog().map(r => r.id === 'gemini' ? { ...r, updateAvailable: true } : r)
    const el = await mountPage('pt')
    const notice = el.querySelector('[data-assistant-update-notice]') as HTMLElement
    expect(notice.textContent).toContain('Novas versões disponíveis: Hermes, Gemini CLI.')
    act(() => root!.unmount()); document.body.innerHTML = ''
    const en = await mountPage('en')
    expect((en.querySelector('[data-assistant-update-notice]') as HTMLElement).textContent).toContain('New versions available: Hermes, Gemini CLI.')
  })

  test('"Sign in with another account" asks for the sign-in of THAT assistant', async () => {
    const { accountSignInStore } = await import('../../lib/accountSignIn')
    const asked: string[] = []
    const off = accountSignInStore.subscribe(() => { const r = accountSignInStore.get(); if (r) asked.push(r.harness) })
    const el = await mountPage('en')
    await act(async () => (rowOf(el, 'codex')!.querySelector('[aria-label^="More actions"]') as HTMLElement).click())
    const item = document.querySelector('[data-assistant-menu="sign-in"]') as HTMLElement
    expect(item.textContent).toBe('Sign in with another account')
    await act(async () => item.click())
    off()
    expect(asked).toEqual(['codex'])
  })

  test('/usage#assistentes scrolls the section into view once the catalog is there', async () => {
    const calls: unknown[] = []
    const real = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function (this: Element, arg?: unknown) { calls.push([this.getAttribute('data-usage-assistants'), arg]) } as never
    window.location.hash = '#assistentes'
    try {
      await mountPage('pt')
      expect(calls.length).toBeGreaterThan(0)
      expect((calls[0] as unknown[])[0]).toBe('true') // it is the section itself (`data-usage-assistants`)
    } finally { Element.prototype.scrollIntoView = real; window.location.hash = '' }
  })

  test('a not-installed assistant with a note keeps the "Learn more / check eligibility" link of the old screen', async () => {
    catalog = baseCatalog().map(r => r.id === 'gemini' ? { ...r, installed: false, ready: false, authReady: false, setup: { docUrl: 'https://example.invalid/gemini' } } : r)
    const el = await mountPage('pt')
    await act(async () => (el.querySelector('[data-assistants-fold]') as HTMLElement).click())
    const link = rowOf(el, 'gemini')!.querySelector('[data-harness-learn-more]') as HTMLAnchorElement
    expect(link.getAttribute('href')).toBe('https://example.invalid/gemini')
    expect(link.textContent).toContain('Saiba mais / confira a elegibilidade')
    // the sentence points at that link, so the link must exist wherever the sentence does
    expect(rowOf(el, 'gemini')!.textContent).toContain('“Saiba mais”')
    // Copilot's row has no second link: its primary button already is the official page
    expect(rowOf(el, 'copilot')!.querySelector('[data-harness-learn-more]')).toBeNull()
  })
})
