/**
 * SESSOES.FILTRO-STATUS (owner 2026-11-28) — the Ativas list filtered by the row icon's live state:
 * only matching sessions stay, the hierarchy holds (a leader that does not match is kept DIMMED as
 * context, not counted), the tab says "N de M", the ⋮ badge counts the filter, and the choice persists.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act } from 'react'
import type { ControlSession } from '@agentistics/tui/control/session-fleet'
import type { Filters } from '@agentistics/core'
import type { Root } from 'react-dom/client'

let createRoot: typeof import('react-dom/client').createRoot
let MemoryRouter: typeof import('react-router-dom').MemoryRouter
let SessionsAside: typeof import('./SessionsAside').SessionsAside
let loadSharedPrefs: typeof import('../../lib/sharedPref').loadSharedPrefs
let writePrefs: typeof import('../../lib/sessionsAsidePrefs').writeAsideGroupPrefs
let readPrefs: typeof import('../../lib/sessionsAsidePrefs').readAsideGroupPrefs
let originalFetch: typeof globalThis.fetch
let originalEventSource: typeof globalThis.EventSource
let svgAnimate: PropertyDescriptor | undefined
const roles = { lead: 'leader' }
const filters = { dateRange: 'all', customStart: '', customEnd: '', projects: [], models: [] } as Filters
const row = (id: string, state: ControlSession['state'], extra: Partial<ControlSession> = {}): ControlSession => ({
  id, title: `Title ${id}`, harness: 'claude', state, stateLabel: state, project: 'p', cwd: '/p',
  searchFields: { name: `Title ${id}`, folder: '', harness: 'claude', note: '', task: '', prompt: '' }, actionable: true, attached: false,
  ...extra,
} as ControlSession)
// A leader waiting on its workers, two of them writing, one waiting on the person.
const fleet = [
  row('lead', 'waiting', { waitingOnWorkers: 3 } as Partial<ControlSession>),
  row('w1', 'working', { parentSessionId: 'lead' }),
  row('w2', 'working', { parentSessionId: 'lead' }),
  row('w3', 'waiting', { parentSessionId: 'lead' }),
]

beforeAll(async () => {
  originalFetch = globalThis.fetch
  originalEventSource = globalThis.EventSource
  GlobalRegistrator.register({ width: 1280, height: 900 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  globalThis.EventSource = class { close() {} addEventListener() {} removeEventListener() {} } as never
  svgAnimate = Object.getOwnPropertyDescriptor(SVGElement.prototype, 'animate')
  Object.defineProperty(SVGElement.prototype, 'animate', { configurable: true, writable: true, value: undefined })
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (init?.method && init.method !== 'GET') return Response.json({ ok: true })
    if (url === '/api/user-prefs') return Response.json({ sessionsAside: {} }, { headers: { 'X-Prefs-Writable': 'false' } })
    if (url === '/api/session-roles') return Response.json({ roles })
    if (url.startsWith('/api/fleet/new')) return Response.json({ harnesses: [], projects: [] })
    return Response.json({ rows: [], sessions: [] })
  }) as typeof fetch
  createRoot = (await import('react-dom/client')).createRoot
  MemoryRouter = (await import('react-router-dom')).MemoryRouter
  SessionsAside = (await import('./SessionsAside')).SessionsAside
  loadSharedPrefs = (await import('../../lib/sharedPref')).loadSharedPrefs
  writePrefs = (await import('../../lib/sessionsAsidePrefs')).writeAsideGroupPrefs
  readPrefs = (await import('../../lib/sessionsAsidePrefs')).readAsideGroupPrefs
})

afterAll(async () => {
  await new Promise(resolve => setTimeout(resolve, 50))
  if (svgAnimate) Object.defineProperty(SVGElement.prototype, 'animate', svgAnimate)
  else delete (SVGElement.prototype as unknown as { animate?: unknown }).animate
  globalThis.fetch = originalFetch
  globalThis.EventSource = originalEventSource
  await GlobalRegistrator.unregister()
})

async function mount(width: number, lang: 'en' | 'pt') {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
  window.matchMedia = (() => ({ matches: width < 768, addEventListener() {}, removeEventListener() {} })) as never
  await loadSharedPrefs()
  act(() => writePrefs({ leadersOnly: false, tab: 'active', foldedTeams: [], stateFilter: [] }))
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root: Root = createRoot(host)
  const render = () => act(() => root.render(
    <MemoryRouter><SessionsAside lang={lang} rows={fleet} filters={filters} activeOnly={false}
      loading={false} unsupported={false} finishedTasks={[]} hideNew act={async () => ({ ok: true, message: '' })} />
    </MemoryRouter>,
  ))
  render()
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  return {
    host, render,
    titles: () => Array.from(host.querySelectorAll<HTMLElement>('[data-tab-body="active"] [data-line-title]')).map(n => n.textContent),
    members: () => Array.from(host.querySelectorAll<HTMLElement>('[data-team-members] [data-line-title]')).map(n => n.textContent),
    context: () => host.querySelector('[data-team-leader-context]'),
    activeBadge: () => host.querySelector('[data-segment="active"] span[aria-label]')?.textContent,
    unmount: async () => {
      await act(async () => root.unmount())
      act(() => writePrefs({ stateFilter: [] }))
      host.remove()
    },
  }
}

for (const width of [1280, 390]) for (const lang of ['en', 'pt'] as const) test(`Status filter keeps the hierarchy (${lang}, ${width}px)`, async () => {
  const m = await mount(width, lang)
  try {
    expect([...m.members()].sort()).toEqual(['Title w1', 'Title w2', 'Title w3'])
    expect(m.context()).toBeNull()
    expect(m.activeBadge()).toBe('4')

    // A worker-only match: the leader stays as a DIMMED context header, only 2 of its 3 workers.
    act(() => writePrefs({ stateFilter: ['writing'] }))
    m.render()
    expect(m.titles()).toEqual(['Title lead', 'Title w1', 'Title w2'])
    expect(m.context()?.textContent).toContain('Title lead')
    expect(m.activeBadge()).toBe(lang === 'pt' ? '2 de 4' : '2 of 4')

    // The leader matches too: no longer dimmed, counted.
    act(() => writePrefs({ stateFilter: ['writing', 'workers'] }))
    m.render()
    expect(m.context()).toBeNull()
    expect(m.members()).toEqual(['Title w1', 'Title w2'])
    expect(m.activeBadge()).toBe(lang === 'pt' ? '3 de 4' : '3 of 4')

    // The ⋮ badge counts the filter as one more active option.
    const overflow = m.host.querySelector<HTMLButtonElement>('[data-aside-overflow]')!
    expect(overflow.getAttribute('aria-label')).toContain('1')
  } finally { await m.unmount() }
})

test('a non-matching leader is dimmed only while the Status filter is on, never under a plain search', async () => {
  const m = await mount(1280, 'pt')
  try {
    const input = m.host.querySelector<HTMLInputElement>('input[aria-label="Buscar sessão"]')!
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    act(() => {
      setValue.call(input, 'Title w1')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    // Search alone: the leader leads a matching worker and looks as it always did.
    expect(m.titles()).toEqual(['Title lead', 'Title w1'])
    expect(m.context()).toBeNull()
    expect(m.host.querySelector<HTMLElement>('[data-team] > div')!.style.opacity).toBe('')

    // Search AND Status: now it is context, dimmed.
    act(() => writePrefs({ stateFilter: ['writing'] }))
    m.render()
    expect(m.titles()).toEqual(['Title lead', 'Title w1'])
    expect(m.context()?.textContent).toContain('Title lead')
    expect((m.context() as HTMLElement).style.opacity).toBe('0.5')
  } finally { await m.unmount() }
})

test('picking an option in the ⋮ menu persists it, "Todos"/"All" clears', async () => {
  const m = await mount(1280, 'pt')
  try {
    act(() => m.host.querySelector<HTMLButtonElement>('[data-aside-overflow]')!.click())
    const item = (label: string) => Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
      .find(b => b.querySelector('[data-menu-title]')?.textContent === label)!
    act(() => item('Status').click())
    act(() => item('esperando você (1)').click())
    expect(readPrefs().stateFilter).toEqual(['you'])
    // The submenu stayed open (multi-select).
    act(() => item('trabalhando (2)').click())
    expect(readPrefs().stateFilter).toEqual(['writing', 'you'])
    act(() => item('Todos').click())
    expect(readPrefs().stateFilter).toEqual([])
  } finally { await m.unmount() }
})
