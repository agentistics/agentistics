import { expect, test } from 'bun:test'
import { emptyStatsCache, withoutHiddenNative, type AppData, type Filters, type SessionMeta } from '@agentistics/core'
import { computeDerivedStats } from './useData'
import { rankTop } from '../lib/topUsage'

const filters: Filters = { dateRange: 'all', customStart: '', customEnd: '', projects: [], models: [] }
test('web totals retain anonymous historical spend while sessions and harness columns stay hidden', () => {
  const sessions = ['codex', 'agentistics'].map((harness, i) => ({
    session_id: harness, harness, input_tokens: (i + 1) * 1000, output_tokens: 500,
    model: 'claude-sonnet-4-6', start_time: '2026-11-29T10:00:00Z', project_path: '/demo',
    user_message_count: 1, assistant_message_count: 1, tool_counts: {}, languages: [],
  })) as unknown as SessionMeta[]
  const data = withoutHiddenNative({ sessions, harnesses: ['codex', 'agentistics'], projects: [], allSessions: [], statsCache: emptyStatsCache() } as AppData, false)
  const d = computeDerivedStats(data, filters)!
  expect(d.tokenTotals.input + d.tokenTotals.output).toBe(4000)
  expect(d.totalCostUSD).toBeCloseTo(0.024)
  expect(d.inputTokens + d.outputTokens).toBe(4000)
  expect(d.filteredSessions).toHaveLength(1)
  expect(JSON.stringify(d)).not.toContain('agentistics')
  expect(computeDerivedStats(data, { ...filters, harnesses: ['codex'] })!.tokenTotals.input).toBe(1000)
  expect(computeDerivedStats(data, { ...filters, dateRange: 'all', customStart: '2026-11-30' })!.totalCostUSD).toBe(0)
})

test('RE-QA r3 R2: repository, top-usage and tag-filtered totals include the hidden spend as an amount', () => {
  const sessions = ['codex', 'agentistics'].map((harness, i) => ({
    session_id: harness, harness, input_tokens: (i + 1) * 1000, output_tokens: 500,
    model: 'claude-sonnet-4-6', start_time: '2026-11-29T10:00:00Z', project_path: '/demo', git_remote: 'github.com/o/demo',
    user_message_count: 1, assistant_message_count: 1, tool_counts: {}, languages: [],
  })) as unknown as SessionMeta[]
  const data = withoutHiddenNative({ sessions, harnesses: ['codex', 'agentistics'], projects: [], allSessions: [], statsCache: emptyStatsCache() } as AppData, false)
  const d = computeDerivedStats(data, filters)!
  expect(d.repoStats).toHaveLength(1)
  expect(d.repoStats[0]!.costUSD).toBeCloseTo(0.024)
  expect(d.repoStats[0]!.sessions).toBe(1)
  expect(d.repoStats[0]!.harnesses).toEqual(['codex'])
  for (const dim of ['project', 'repo'] as const) {
    const top = rankTop(d.filteredSessions, dim, 'cost', 3, d.historicalUsage)
    expect(top.entries[0]!.cost).toBeCloseTo(0.024)
    expect(top.entries[0]!.tokens).toBe(4000)
    expect(top.entries[0]!.sessions).toBe(1)
  }
  expect(rankTop(d.filteredSessions, 'harness', 'cost', 3, d.historicalUsage).total).toBeCloseTo(0.0105)
  const tags = (type: 'project' | 'harness', value: string) => [{ _id: 't', name: 't', sources: [{ type, value }] }]
  const byTag = computeDerivedStats(data, { ...filters, tags: ['t'] }, tags('project', '/demo'))!
  expect(byTag.totalCostUSD).toBeCloseTo(0.024)
  expect(byTag.filteredSessions).toHaveLength(1)
  // A harness source never covers the anonymous history.
  expect(computeDerivedStats(data, { ...filters, tags: ['t'] }, tags('harness', 'claude'))!.totalCostUSD).toBe(0)
  expect(JSON.stringify(byTag)).not.toContain('agentistics')
})
