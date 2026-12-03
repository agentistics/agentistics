import { describe, expect, it } from 'bun:test'
import { emptyStatsCache, withoutHiddenNative, type AppData, type SessionMeta } from '@agentistics/core'
import { computeDerivedStats } from '../hooks/useData'
import { rankModels, rankProjects } from './homeTop'
import { rankTop } from './topUsage'

// A disabled harness's rows leave the list but its spend stays in the totals (historicalUsage).
// The home's "Top projects" must keep that spend exactly like the /top page does.
describe('home projects board with a hidden harness', () => {
  const sessions = ['codex', 'agentistics'].map(harness => ({
    session_id: harness, harness, input_tokens: 4000, output_tokens: 1000, model: 'claude-sonnet-4-6',
    start_time: '2026-11-29T10:00:00Z', project_path: '/demo', user_message_count: 1, assistant_message_count: 1,
    tool_counts: {}, languages: [],
  })) as unknown as SessionMeta[]
  const data = withoutHiddenNative(
    { sessions, harnesses: ['codex', 'agentistics'], projects: [], allSessions: [], statsCache: emptyStatsCache() } as unknown as AppData,
    false,
  )
  const d = computeDerivedStats(data, { dateRange: 'all', customStart: '', customEnd: '', projects: [], models: [] } as never)!

  it('keeps the hidden spend in the project amount, as the /top page does', () => {
    const top = rankTop(d.filteredSessions, 'project', 'cost', 3, d.historicalUsage)
    const home = rankProjects(d.filteredSessions, 'cost', 5, d.historicalUsage)
    expect(d.historicalUsage.length).toBeGreaterThan(0)
    expect(home.entries[0]!.cost).toBeCloseTo(top.entries[0]!.cost, 6)
    expect(home.entries[0]!.tokens).toBe(10_000)
  })
  it('never counts the hidden spend as a session', () => {
    const home = rankProjects(d.filteredSessions, 'sessions', 5, d.historicalUsage)
    expect(home.entries[0]!.sessions).toBe(1)
  })
  it('without hidden facts the board is unchanged', () => {
    expect(rankProjects(d.filteredSessions, 'tokens').entries[0]!.tokens).toBe(5_000)
  })
})

describe('model boards and the per-model table with a hidden harness', () => {
  const sessions = ['codex', 'agentistics'].map(harness => ({
    session_id: harness, harness, input_tokens: 4000, output_tokens: 1000, model: 'claude-sonnet-4-6',
    start_time: '2026-11-29T10:00:00Z', project_path: '/demo', user_message_count: 1, assistant_message_count: 1,
    tool_counts: {}, languages: [],
  })) as unknown as SessionMeta[]
  const data = withoutHiddenNative(
    { sessions, harnesses: ['codex', 'agentistics'], projects: [], allSessions: [], statsCache: emptyStatsCache() } as unknown as AppData,
    false,
  )
  const d = computeDerivedStats(data, { dateRange: 'all', customStart: '', customEnd: '', projects: [], models: [] } as never)!

  it('home Top models and /top model keep the hidden spend, never as a session', () => {
    const home = rankModels(d.filteredSessions, 'cost', 5, d.historicalUsage)
    const top = rankTop(d.filteredSessions, 'model', 'cost', 3, d.historicalUsage)
    expect(home.entries[0]!.cost).toBeCloseTo(d.totalCostUSD, 6)
    expect(top.entries[0]!.cost).toBeCloseTo(d.totalCostUSD, 6)
    expect(home.entries[0]!.tokens).toBe(10_000)
    expect(rankModels(d.filteredSessions, 'sessions', 5, d.historicalUsage).entries[0]!.sessions).toBe(1)
  })
  it('the per-model table (derived.modelUsage) adds up to the global total', () => {
    const u = d.modelUsage['claude-sonnet-4-6']!
    expect(u.inputTokens + u.outputTokens).toBe(10_000)
    expect(Object.keys(d.modelUsage)).toEqual(['claude-sonnet-4-6'])
  })
})
