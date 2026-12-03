import { expect, test } from 'bun:test'
import { withoutHiddenNative } from '@agentistics/core'
import { legacyCosts, legacyHarnesses, legacyProjects, legacyRepos, legacySummary } from './legacy-analytics'
import { projectedCosts, projectedSummary } from './projected-analytics'
import { parseMetricsQuery, runMetricsQuery } from '../server/server/runtime-metrics-query'
import { costFact, fakeReader } from '../server/server/runtime-metrics-fixtures'
import { overviewTotals, projectRows } from '../tui/src/selectors'
import { projectedFigures } from '../tui/src/projected-figures'
import { todayTotals } from '../vscode/src/today'

const session = (harness: 'codex' | 'agentistics', input_tokens: number) => ({
  harness, session_id: harness, input_tokens, output_tokens: 500, model: 'claude-sonnet-4-6',
  start_time: '2026-11-29T10:00:00Z', project_path: '/demo',
})
const raw = { sessions: [session('codex', 1000), session('agentistics', 2000)], harnesses: ['codex', 'agentistics'] as const }

test('RE-QA r3 R2: project and repo totals include the hidden spend, without a session row', () => {
  const remote = 'github.com/o/demo'
  const withRepo = raw.sessions.map(s => ({ ...s, git_remote: remote }))
  const data = withoutHiddenNative({ sessions: withRepo, harnesses: [...raw.harnesses], projects: [{ name: 'demo', path: '/demo', sessions: [] }] }, false)
  for (const rows of [legacyProjects(data) as any[], legacyRepos(data) as any[]]) {
    expect(rows).toHaveLength(1)
    expect(rows[0].estimatedCostUSD).toBeCloseTo(0.024)
    expect(rows[0].totalTokens ?? rows[0].inputTokens + rows[0].outputTokens).toBe(4000)
  }
  expect((legacyRepos(data) as any[])[0].sessions).toBe(1)
  expect(JSON.stringify([legacyProjects(data), legacyRepos(data)])).not.toContain('agentistics')
  // A harness-scoped answer is about visible sessions only.
  expect((legacyRepos(data, 'codex') as any[])[0].inputTokens).toBe(1000)
  expect((legacyProjects(data, 'codex') as any[])[0].inputTokens).toBe(1000)
  const [row] = projectRows(data as any)
  expect([row!.tokens, row!.sessions]).toEqual([4000, 1])
  expect(row!.costUSD).toBeCloseTo(0.024)
})

test.each(['terminal', 'extension'])('%s total independently retains hidden historical usage', surface => {
  const data = withoutHiddenNative({ ...raw, harnesses: [...raw.harnesses] }, false)
  const total = surface === 'terminal'
    ? overviewTotals(data as any)
    : todayTotals(data.sessions as any, new Date('2026-11-29T12:00:00Z'), (data as any).historicalUsage)
  expect(total.tokens).toBe(4000)
  expect(total.costUSD).toBeCloseTo(0.024)
})

test('hidden rows keep historical tokens and priced spend in MCP totals, idempotently', () => {
  const data = withoutHiddenNative({ ...raw, harnesses: [...raw.harnesses] }, false)
  const summary = legacySummary(data) as any
  expect(summary.totalInputTokens + summary.totalOutputTokens).toBe(4000)
  expect(summary.estimatedCostUSD).toBe(0.02)
  expect(legacySummary(withoutHiddenNative(data, false))).toEqual(summary)
  expect((legacySummary(data, 'codex') as any).totalInputTokens).toBe(1000)
  expect(data.sessions).toHaveLength(1)
  expect(JSON.stringify(data)).not.toContain('agentistics')
  expect((legacyHarnesses(data) as any[]).map(r => r.harness)).toEqual(['codex'])
  const costs = legacyCosts(data) as any[]
  expect(costs.reduce((s, r) => s + r.totalTokens, 0)).toBe(4000)
  expect(costs.reduce((s, r) => s + r.estimatedCostUSD, 0)).toBeCloseTo(0.024)
  const tui = overviewTotals(data as any)
  expect(tui.tokens).toBe(4000)
  expect(tui.costUSD).toBeCloseTo(0.024)
  const vscode = todayTotals(data.sessions as any, new Date('2026-11-29T12:00:00Z'), (data as any).historicalUsage)
  expect(vscode.tokens).toBe(4000)
  expect(vscode.costUSD).toBeCloseTo(0.024)
  expect(vscode.sessions).toBe(1)
})

test('projected metrics and MCP preserve historical spend without harness/run/session disclosure', async () => {
  const reader = fakeReader([
    costFact({ harness: 'codex', tokens: { input: 1000, output: 500, cacheRead: 0, cacheWrite: 0 }, costUSD: 0.0105 }),
    costFact({ harness: 'agentistics', sessionId: 'hidden-id', tokens: { input: 2000, output: 500, cacheRead: 0, cacheWrite: 0 }, costUSD: 0.0135 }),
  ], [])
  const query = async (params: Record<string, string>) => {
    const parsed = parseMetricsQuery(new URLSearchParams(params))
    if (!parsed.ok) throw new Error(parsed.error.sentence)
    return runMetricsQuery(reader, { ...parsed.query, hiddenHarnesses: ['agentistics'] })
  }
  const totals = await query({ metrics: 'cost,tokens' })
  expect(totals.groups[0]?.metrics.tokens?.total).toBe(4000)
  expect(totals.groups[0]?.metrics.cost?.usd).toBeCloseTo(0.024)
  expect(JSON.stringify(totals)).not.toContain('agentistics')
  for (const groupBy of ['harness', 'run', 'agent']) {
    const rows = await query({ groupBy, metrics: 'cost,tokens' })
    expect(JSON.stringify(rows)).not.toContain('agentistics')
    expect(JSON.stringify(rows)).not.toContain('hidden-id')
    expect(rows.groups.reduce((s, g) => s + (g.metrics.tokens?.total ?? 0), 0)).toBe(1500)
  }
  const mcpQuery = async (params: URLSearchParams) => ({ ok: true as const, body: await query(Object.fromEntries(params)) })
  const summary = await projectedSummary(mcpQuery) as any
  expect(summary.totalInputTokens + summary.totalOutputTokens).toBe(4000)
  expect(summary.estimatedCostUSD).toBe(0.02)
  const costs = await projectedCosts(mcpQuery) as any[]
  expect(costs.reduce((s, r) => s + r.totalTokens, 0)).toBe(4000)
  const tui = await projectedFigures(mcpQuery)
  expect(tui.totals.tokens).toBe(4000)
  expect(tui.totals.costUSD).toBeCloseTo(0.024)
  expect(tui.harnesses.map(r => r.harness)).toEqual(['codex'])
})
