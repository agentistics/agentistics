import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { emptyStatsCache, type AppData, type Filters, type SessionMeta } from '@agentistics/core'
import { computeDerivedStats } from '../hooks/useData'
import { DEFAULT_CARD_ORDER } from '../lib/cardOrder'
import { isSubsetPayload } from '../lib/subsetPayload'

// `react-dom` (and what pulls it in: the router, the page) is imported AFTER the DOM is registered.
// A static import evaluates it with no `window`, and every later test file in the same process then
// gets that copy, with input events that never fire.
let createRoot: typeof import('react-dom/client').createRoot
let Router: typeof import('react-router-dom')
let HomePage: typeof import('./HomePage').default

// PERF.VISAO-GERAL (owner, 2026-12-23): "when I open the Overview, some items like the streak, commits
// and other values show a different value and only load after a while. And the number of commits and
// files is not formatted."
//
// The first payload the app paints is the SLIM one (`/api/data?partial=1&slim=1`): the stats cache plus
// only the newest sessions. The Overview summed commits/files/streak over THAT and drew real-looking
// numbers, which then changed when the full payload landed. These tests render the page from exactly
// that pair and assert the first frame never shows a number the second frame contradicts.

let root: Root | undefined
const realFetch = globalThis.fetch

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1280, height: 900 })
  Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: undefined, writable: true })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  // Charts measure themselves; happy-dom has no layout.
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }
  ;(globalThis as { fetch: unknown }).fetch = async () => ({ ok: true, json: async () => ({ deliveries: [] }) })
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

/** 1 500 sessions, one per hour back from now: each made 1 commit and touched 2 files. */
function session(i: number): SessionMeta {
  const start = new Date(Date.now() - i * 3_600_000 - 60_000)
  return {
    session_id: `s${i}`, harness: 'claude', project_path: `/work/p${i % 7}`, model: 'claude-sonnet-4-5',
    start_time: start.toISOString(), end_time: new Date(start.getTime() + 600_000).toISOString(),
    duration_minutes: 10, user_message_count: 2, assistant_message_count: 2,
    input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0,
    git_commits: 1, git_pushes: 0, lines_added: 10, lines_removed: 2, files_modified: 2,
    tool_counts: { Edit: 1 }, languages: [], message_hours: [start.getHours()],
    user_message_timestamps: [start.toISOString()],
  } as unknown as SessionMeta
}
const all = Array.from({ length: 1500 }, (_, i) => session(i))
const full: AppData = { statsCache: emptyStatsCache(), sessions: all, projects: [], harnesses: ['claude'] } as unknown as AppData
/** What `slimApiResponse` (server/data-slim.ts) answers: the newest sessions only, flagged. */
const slim: AppData = { ...full, sessions: all.slice(0, 60), partial: true, partialReason: 'slim' } as AppData
const filters: Filters = { dateRange: 'all', customStart: '', customEnd: '', projects: [], models: [] }

function ctxFor(data: AppData, lang: 'pt' | 'en') {
  const derived = computeDerivedStats(data, filters)
  const noop = () => {}
  return {
    data, derived, statsCache: data.statsCache, filters, setFilters: noop,
    lang, theme: 'dark', currency: 'USD', setCurrency: noop, brlRate: 5,
    monthlyBudgetUSD: 0, updateBudget: noop, setExpandedChart: noop, setSelectedSession: noop,
    setInfoModalIndex: noop, infoItems: [], cardOrder: DEFAULT_CARD_ORDER, cardPrecision: {}, setCardPrecision: noop,
    costBasis: 'api', setCostBasis: noop, planBasis: { basis: null }, billingReady: { ready: false },
    openBillingSetup: noop, monthCommitment: null, comparisons: [], saveComparisons: async () => {},
  }
}

async function render(data: AppData, lang: 'pt' | 'en' = 'pt') {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const ctx = ctxFor(data, lang)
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
  return { host, derived: ctx.derived! }
}

/** The headline value of the KPI card labelled `label`, or null when it is a skeleton. */
function cardValue(host: HTMLElement, label: string): { loading: boolean; value: string | null } {
  const nodes = host.querySelectorAll<HTMLElement>('.ag-stat-card')
  const cards: HTMLElement[] = []
  for (let i = 0; i < nodes.length; i++) cards.push(nodes[i]!)
  const card = cards
    .find(c => c.querySelector('.ag-stat-label')?.textContent?.trim().toLowerCase() === label.toLowerCase())
  if (!card) throw new Error(`no KPI card labelled ${label}`)
  return {
    loading: card.getAttribute('data-loading') === 'true',
    value: card.querySelector('.ag-stat-value-line')?.textContent ?? null,
  }
}

const quick: AppData = { ...slim, partialReason: 'quick' } as AppData
/** A partial payload that is NOT a subset: the previous run's full build, served while the new one runs. */
const snapshot: AppData = { ...full, partial: true, partialReason: 'snapshot' } as AppData

const WORDS = {
  pt: { commits: 'Commits', files: 'Arquivos', streak: 'Sequência', messages: 'Mensagens', sessions: 'Sessões', thousands: ['1.500', '3.000'] },
  en: { commits: 'Commits', files: 'Files', streak: 'Streak', messages: 'Messages', sessions: 'Sessions', thousands: ['1,500', '3,000'] },
} as const

describe('Overview first paint: a SUBSET payload never shows a number the full one will change', () => {
  test('the pair really disagrees — the bug this guards against is reachable', () => {
    expect(isSubsetPayload(slim)).toBe(true)
    expect(isSubsetPayload(quick)).toBe(true)
    expect(isSubsetPayload(full)).toBe(false)
    expect(isSubsetPayload(snapshot)).toBe(false)
    const a = computeDerivedStats(slim, filters)!
    const b = computeDerivedStats(full, filters)!
    expect(a.gitCommits).not.toBe(b.gitCommits)
    expect(a.filesModified).not.toBe(b.filesModified)
  })

  for (const lang of ['pt', 'en'] as const) {
    const w = WORDS[lang]
    for (const [name, payload] of [['slim', slim], ['quick', quick]] as const) {
      test(`[${lang}] ${name} payload: commits, files and streak are skeletons, and the subset sums appear nowhere`, async () => {
        const { host, derived } = await render(payload, lang)
        for (const label of [w.commits, w.files, w.streak, w.messages, w.sessions]) {
          const v = cardValue(host, label)
          expect(v.loading).toBe(true)
          expect(v.value).toBeNull()
        }
        expect(host.querySelectorAll('[data-testid="stat-card-skeleton"]').length).toBe(DEFAULT_CARD_ORDER.length + 1) // + tasks delivered
        // What a person reads — the page's text without the inline <style> block (which has a `60%` keyframe).
        const copy = host.cloneNode(true) as HTMLElement
        copy.querySelectorAll('style').forEach(n => n.remove())
        const text = copy.textContent ?? ''
        expect(text).not.toContain(`${derived.streak}d`)
        expect(text).not.toMatch(new RegExp(`\\b${derived.gitCommits}\\b`))
        expect(text).not.toMatch(new RegExp(`\\b${derived.filesModified}\\b`))
        // The sections below wait too, said in words.
        expect(host.querySelector('[data-testid="home-full-history-loader"]')).not.toBeNull()
      })
    }

    for (const [name, payload] of [['full', full], ['snapshot (a previous FULL build)', snapshot]] as const) {
      test(`[${lang}] ${name}: the real values, commits and files with the UI locale's thousands separator`, async () => {
        const { host, derived } = await render(payload, lang)
        expect(derived.gitCommits).toBe(1500)
        expect(derived.filesModified).toBe(3000)
        expect(cardValue(host, w.commits)).toEqual({ loading: false, value: w.thousands[0] })
        expect(cardValue(host, w.files)).toEqual({ loading: false, value: w.thousands[1] })
        expect(cardValue(host, w.streak).value).toBe(`${derived.streak}d`)
        expect(host.querySelector('[data-testid="stat-card-skeleton"]')).toBeNull()
        expect(host.querySelector('[data-testid="home-full-history-loader"]')).toBeNull()
      })
    }
  }
})
