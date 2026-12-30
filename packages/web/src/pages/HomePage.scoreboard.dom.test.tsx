import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { emptyStatsCache, type AppData, type Filters, type SessionMeta } from '@agentistics/core'
import { computeDerivedStats } from '../hooks/useData'
import { DEFAULT_CARD_ORDER } from '../lib/cardOrder'

// VISAO.A: the scoreboard Overview. No card or panel of the previous page may disappear, the tokens
// card stays in the grid with the other metrics, and nothing is filled with a gradient of its own.

// react-dom and the page are imported AFTER the DOM is registered (see the first-paint test).
let createRoot: typeof import('react-dom/client').createRoot
let Router: typeof import('react-router-dom')
let HomePage: typeof import('./HomePage').default
let root: Root | undefined
const realFetch = globalThis.fetch
let answer: () => Promise<unknown>

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1280, height: 900 })
  Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: undefined, writable: true })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }
  window.matchMedia = ((q: string) => ({ matches: q.includes('reduce'), addEventListener() {}, removeEventListener() {} })) as never
  ;(globalThis as { fetch: unknown }).fetch = () => answer()
  createRoot = (await import('react-dom/client')).createRoot
  Router = await import('react-router-dom')
  HomePage = (await import('./HomePage')).default
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  document.body.innerHTML = ''
})
afterAll(async () => { globalThis.fetch = realFetch; await GlobalRegistrator.unregister() })

function session(i: number): SessionMeta {
  const start = new Date(Date.now() - i * 3_600_000 - 60_000)
  const day = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}-${String(start.getDate()).padStart(2, '0')}`
  return {
    session_id: `s${i}`, harness: i % 3 ? 'claude' : 'codex', project_path: `/work/p${i % 3}/.worktrees/w${i % 2}`, model: 'claude-sonnet-4-5',
    start_time: start.toISOString(), end_time: new Date(start.getTime() + 600_000).toISOString(),
    duration_minutes: 60, active_minutes: 60, daily: { [day]: { messages: 4, hours: { [start.getHours()]: 4 } } },
    user_message_count: 2, assistant_message_count: 2,
    input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0,
    git_commits: 1, git_pushes: 0, lines_added: 10, lines_removed: 2, files_modified: 2,
    tool_counts: { Edit: 1 }, languages: [], message_hours: [start.getHours()],
    user_message_timestamps: [start.toISOString()],
  } as unknown as SessionMeta
}
const sessions = Array.from({ length: 1500 }, (_, i) => session(i))
const data = { statsCache: emptyStatsCache(), sessions, projects: [], harnesses: ['claude', 'codex'] } as unknown as AppData

const PLAN = { basis: { multiple: 59.2, apiCostUSD: 5920, planCostUSD: 100, coverage: { computable: true, coveredDays: 30, uncoveredDays: 0, windowDays: 30, excludedSessions: 0, excludedApiCostUSD: 0, undatedApiCostUSD: 0, invalidTimeline: false, brlRateUnusable: false, start: '2026-12-01', end: '2026-12-30' }, uncoveredHarnesses: [] } }

async function render(o: { lang?: 'pt' | 'en'; range?: Filters['dateRange']; plan?: boolean; board?: 'ok' | 'down' } = {}) {
  const lang = o.lang ?? 'pt'
  const filters: Filters = { dateRange: o.range ?? 'all', customStart: '', customEnd: '', projects: [], models: [] }
  const today = new Date().toISOString()
  answer = async () => (o.board === 'down'
    ? { ok: false, json: async () => ({}) }
    : { ok: true, json: async () => ({ deliveries: [{ at: today, title: 'a', task: 'Motor' }, { at: today, title: 'b', task: 'Motor' }] }) })
  const derived = computeDerivedStats(data, filters)!
  const noop = () => {}
  // The plan panel reads more of the basis than the card does; it has its own tests.
  const planBasis = o.plan ? { basis: { ...PLAN.basis, perHarness: {} } } : { basis: null }
  const ctx = {
    data, derived, statsCache: data.statsCache, filters, setFilters: noop, tags: [], activeOnly: false,
    lang, theme: 'dark', currency: 'USD', setCurrency: noop, brlRate: 5,
    monthlyBudgetUSD: 0, updateBudget: noop, setExpandedChart: noop, setSelectedSession: noop,
    setInfoModalIndex: noop, infoItems: [], cardOrder: DEFAULT_CARD_ORDER, cardPrecision: {}, setCardPrecision: noop,
    costBasis: 'api', setCostBasis: noop, planBasis, billingReady: { ready: false },
    openBillingSetup: noop, monthCommitment: null, comparisons: [], saveComparisons: async () => {},
  }
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const { MemoryRouter, Outlet, Route, Routes } = Router
  await act(async () => root!.render(
    <MemoryRouter>
      <Routes>
        <Route element={<Outlet context={ctx} />}>
          <Route index element={<HomePage />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  ))
  await act(async () => { await new Promise(r => setTimeout(r, 0)) })
  return { host, derived }
}

const gridIds = (host: HTMLElement) =>
  Array.from(host.querySelector('.ag-grid.cols-3')!.children).map(c => c.getAttribute('data-flash-id'))

const card = (host: HTMLElement, id: string) => host.querySelector<HTMLElement>(`[data-flash-id="${id}"]`)!

describe('the scoreboard Overview', () => {
  test('every metric card is in one grid, tokens with them, delivered first', async () => {
    const { host } = await render()
    const ids = gridIds(host)
    expect(ids).toEqual(['delivered', ...DEFAULT_CARD_ORDER])
    expect(card(host, 'tokens').className).toBe('ag-span-2')
    // Without a plan the cost takes the plan card's cell, so the rows stay flush: 12 cells.
    expect(card(host, 'cost').className).toBe('ag-span-2')
  })

  test('with a plan, the yield sits after the commits and the cost takes one cell', async () => {
    const { host } = await render({ plan: true })
    const ids = gridIds(host)
    expect(ids.indexOf('plan-yield')).toBe(ids.indexOf('commits') + 1)
    expect(card(host, 'plan-yield').textContent).toContain('59,2×')
    expect(card(host, 'cost').className).toBe('')
  })

  test('every panel of the previous page is still there', async () => {
    const { host } = await render()
    for (const id of ['hours-hero', 'race', 'rhythm', 'heatmap', 'hours', 'projects', 'delivered-tasks', 'highlights',
      'top-boards', 'activity', 'models', 'budget', 'cache', 'languages', 'tools', 'agents']) {
      expect(host.querySelector(`[data-flash-id="${id}"]`)).not.toBeNull()
    }
  })

  for (const lang of ['pt', 'en'] as const) test(`[${lang}] hours are an estimate that can be explained, numbers carry separators`, async () => {
    const { host, derived } = await render({ lang })
    const hero = card(host, 'hours-hero')
    expect(hero.querySelector('[data-testid="hours-value"]')!.textContent).toBe(lang === 'pt' ? '1.500' : '1,500')
    expect(hero.querySelector('[data-testid="hours-explained"]')).toBeNull()
    await act(async () => hero.querySelector<HTMLButtonElement>('button')!.click())
    expect(hero.querySelector('[data-testid="hours-explained"]')!.textContent).toContain(lang === 'pt' ? 'estimativa' : 'estimate')
    expect(card(host, 'sessions').querySelector('.ag-stat-value-line')!.textContent)
      .toBe(derived.totalSessions.toLocaleString(lang === 'pt' ? 'pt-BR' : 'en-US'))
  })

  test('deliveries come from the board; a period shows the change, "all time" shows none', async () => {
    const all = await render()
    expect(card(all.host, 'delivered').querySelector('.ag-stat-value-line')!.textContent).toBe('2')
    expect(card(all.host, 'delivered-tasks').textContent).toContain('Motor')
    expect(card(all.host, 'hours-hero').textContent).not.toContain('dias antes')
    await act(async () => root?.unmount())
    document.body.innerHTML = ''
    const month = await render({ range: '30d' })
    expect(card(month.host, 'hours-hero').textContent).toMatch(/que nos \d+ dias antes/)
  })

  test('a board that does not answer is a dash, never a zero', async () => {
    const { host } = await render({ board: 'down' })
    expect(card(host, 'delivered').querySelector('.ag-stat-value-line')!.textContent).toBe('—')
    expect(card(host, 'delivered-tasks').textContent).toContain('O quadro não respondeu')
  })

  test('nothing new is filled with a gradient, and no number is painted with one', async () => {
    const { host } = await render()
    for (const id of ['hours-hero', 'race', 'rhythm', 'projects', 'delivered-tasks']) {
      expect(card(host, id).innerHTML).not.toContain('gradient(')
    }
  })
})
