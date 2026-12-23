import { describe, expect, test } from 'bun:test'
import { describeLive } from './task-live-view'
import type { LiveDelivery, LiveReply } from './task-live'

/**
 * QUADRO.ESTADO-REAL r2 (QA ressalva C): `view.activeBreakdown` is the WIRING of the pure `liveActiveBreakdown` into the view
 * the MCP `agentistics_live_delivery` and `/api/tasks/live` answer with. Its parts must add up to `counts.active` on the
 * same answer, each bucket fed by its own stages, and it must follow the task filter like the counts do.
 */
const H = 3600_000, NOW = 400 * H
const d = (over: Partial<LiveDelivery>): LiveDelivery => ({
  key: 't/a', taskId: 't', taskTitle: 'Task', subtaskId: 'a', title: 'Piece', status: 'in_progress', stage: 'running',
  stageSinceMs: NOW - H, startedAtMs: NOW - 2 * H, sessionIds: [], harnesses: [], models: [], eta: { kind: 'none', reason: 'no-history' },
  lastAction: null, blockedReason: null, deliveredAtMs: null, priority: 'low',
  workMs: null, efforts: [], trail: [], stageEta: { kind: 'none', reason: 'no-history' }, publishEta: { kind: 'none', reason: 'no-history' }, block: null, ci: null,
  ...over,
} as LiveDelivery)

const deliveries = [
  // working: 4 (running, qa, adjust on task t; running on task u)
  d({ key: 't/1', stage: 'running' }),
  d({ key: 't/2', stage: 'qa' }),
  d({ key: 't/3', stage: 'adjust' }),
  d({ key: 'u/1', taskId: 'u', taskTitle: 'Other', stage: 'running' }),
  // leader review: 3 — drawn in no column, counted nowhere
  d({ key: 't/4', stage: 'leader', status: 'in_review', deliveredAtMs: NOW - H }),
  d({ key: 't/5', stage: 'leader', status: 'in_review', deliveredAtMs: NOW - 2 * H }),
  d({ key: 'u/2', taskId: 'u', taskTitle: 'Other', stage: 'leader', status: 'in_review', deliveredAtMs: NOW - H }),
  // publishing: 2 (merge, ci)
  d({ key: 't/6', stage: 'merge' }),
  d({ key: 't/7', stage: 'ci' }),
  // outside "Em andamento": queue and a fresh publication
  d({ key: 't/8', stage: 'queue' }),
  d({ key: 't/9', stage: 'published', status: 'done', deliveredAtMs: NOW - H }),
]

const view = (filters: object) => describeLive({
  reply: { generatedAt: 'x', deliveries, samples: 0, hidden: [], sessionTasks: {} } as unknown as LiveReply,
  rows: [], leaderIds: new Set(), nowMs: NOW, filters,
}).view

describe('view.activeBreakdown — what "Em andamento" is made of, on the same answer', () => {
  test('every bucket is fed by its own stages and the parts add up to counts.active', () => {
    const v = view({ tab: 'active', period: 'all' })
    // LIVE.SEM-COLUNAS-LIDER: the 3 leader-stage pieces have no column, so they are in no count and no bucket.
    expect(v.activeBreakdown).toEqual({ working: 4, awaiting: 0, publishing: 2 })
    expect(v.counts.active).toBe(6)
    expect(v.activeBreakdown.working + v.activeBreakdown.awaiting + v.activeBreakdown.publishing).toBe(v.counts.active)
  })
  test('the breakdown does not depend on the tab being shown (it describes the active tab\'s count)', () => {
    expect(view({ tab: 'all', period: 'all' }).activeBreakdown).toEqual(view({ tab: 'active', period: 'all' }).activeBreakdown)
  })
  test('it follows the task filter exactly like counts.active', () => {
    const v = view({ tab: 'active', period: 'all', task: 'u' })
    expect(v.activeBreakdown).toEqual({ working: 1, awaiting: 0, publishing: 0 })
    expect(v.activeBreakdown.working + v.activeBreakdown.awaiting + v.activeBreakdown.publishing).toBe(v.counts.active)
  })
})
