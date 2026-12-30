import { describe, expect, test } from 'bun:test'
import { BOARD_SYNC_DETAIL, boardSyncBlocker, boardSyncTarget, planBoardMove, planBoardSync, BOARD_SYNC_REFUSED_RETRY_MS } from './board-sync'
import { newDelivery, nextPhases, planTransition, type DeliveryRecord } from './machine'

const AT = '2026-11-01T00:00:00.000Z'
const NOW = Date.parse('2026-11-02T00:00:00.000Z')
const adopted = (id: string, over: Partial<DeliveryRecord> = {}): DeliveryRecord => ({ ...newDelivery({ subtaskId: id, taskId: 't1', at: AT, phase: 'executando' }), ...over })

describe('board sync — which records may follow the board', () => {
  test('a pure mirror adopted into executando may move', () => {
    expect(boardSyncBlocker(adopted('s1'), NOW)).toBeNull()
  })

  test.each([
    ['a gate was run', { gates: { salvo: { ok: true, at: AT, revision: 1 } } }],
    ['a verified head', { headSha: 'abc' }],
    ['an author session', { authorSessionId: 'w' }],
    ['a QA session', { qaSessionId: 'q' }],
    ['a PR', { pr: 3 }],
    ['a second move', { history: [...adopted('s1').history, { from: 'executando' as const, to: 'qa' as const, at: AT, actor: 'w', detail: '', revision: 2 }] }],
    ['a transition of the flow', { history: [{ from: 'fila' as const, to: 'executando' as const, at: AT, actor: 'leader', detail: 'sessão x aberta', revision: 2 }] }],
  ])('flow activity (%s) is left to the flow', (_name, over) => {
    expect(boardSyncBlocker(adopted('s1', over), NOW)).toBe('flow_activity')
  })

  test('other phases, dequeued pieces, human gates and a fresh guard refusal are left alone', () => {
    expect(boardSyncBlocker({ ...adopted('s1'), phase: 'qa' }, NOW)).toBe('not_executando')
    expect(boardSyncBlocker(adopted('s1', { dequeued: { at: AT, actor: 'leader', reason: 'x' } }), NOW)).toBe('not_executando')
    expect(boardSyncBlocker(adopted('s1', { humanGates: ['revisao_lider'] }), NOW)).toBe('human_gate')
    const note = { at: new Date(NOW - 1000).toISOString(), phase: 'executando' as const, revision: 1, reason: 'guard-refused', failed: true }
    expect(boardSyncBlocker(adopted('s1', { tickNote: note }), NOW)).toBe('refused_recently')
    expect(boardSyncBlocker(adopted('s1', { tickNote: note }), NOW + BOARD_SYNC_REFUSED_RETRY_MS)).toBeNull()
  })

  test('only in_review and done move it; anything behind stays and an unreadable or absent status is unknown', () => {
    expect(boardSyncTarget('in_review')).toEqual({ ok: true, status: 'in_review' })
    expect(boardSyncTarget('done')).toEqual({ ok: true, status: 'done' })
    for (const s of ['todo', 'in_progress', 'blocked', 'abandoned', 'my_status']) expect(boardSyncTarget(s)).toEqual({ ok: false, skip: 'board_not_ahead' })
    expect(boardSyncTarget(null)).toEqual({ ok: false, skip: 'board_unknown' })
    expect(boardSyncTarget(undefined)).toEqual({ ok: false, skip: 'board_unknown' })
  })

  test('the move goes through the machine to the review and is marked as bookkeeping', () => {
    const at = '2026-11-02T00:00:00.000Z'
    for (const status of ['in_review', 'done'] as const) {
      const plan = planBoardMove(adopted('s1', { step: 3 }), status, at)
      expect(plan.ok).toBe(true)
      if (!plan.ok) return
      expect(plan.next).toMatchObject({ phase: 'revisao_lider', revision: 2, updatedAt: at })
      expect(plan.next.step).toBeUndefined()
      expect(plan.next.history.at(-1)!.detail.startsWith(BOARD_SYNC_DETAIL)).toBe(true)
    }
  })

  test.each([
    ['not adopted', { history: [{ from: 'fila' as const, to: 'executando' as const, at: AT, actor: 'leader', detail: 'sessão aberta', revision: 1 }] }],
    ['with a gate', { gates: { salvo: { ok: true, at: AT, revision: 1 } } }],
    ['with a QA', { qaSha: 'abc' }],
    ['with a sha', { headSha: 'abc' }],
    ['with a PR', { pr: 7 }],
  ])('the adoption edge is refused for a record %s', (_name, over) => {
    const plan = planBoardMove(adopted('s1', over), 'done', AT)
    expect(!plan.ok && plan.code).toBe('fase_pulada')
  })

  test('the edge is refused without the board already handed back, without a reason, and never advertised', () => {
    const ctx = { at: AT, actor: 'x', autonomous: true }
    for (const boardStatus of [undefined, 'in_progress', 'todo', 'abandoned']) {
      expect(planTransition(adopted('s1'), 'revisao_lider', { detail: 'd' }, { ...ctx, ...(boardStatus ? { boardStatus } : {}) }).ok).toBe(false)
    }
    expect(planTransition(adopted('s1'), 'revisao_lider', {}, { ...ctx, boardStatus: 'done' }).ok).toBe(false)
    expect(nextPhases('executando')).toEqual(['qa'])
  })

  test('the dry run counts by what the board says and by why a record stays', async () => {
    const status: Record<string, string | null> = { a: 'in_review', b: 'done', c: 'todo', d: null }
    const report = await planBoardSync([adopted('a'), adopted('b'), adopted('c'), adopted('d'), adopted('e', { headSha: 'x' }), { ...adopted('f'), phase: 'publicado' }], async id => status[id] ?? null, NOW)
    expect(report).toMatchObject({ total: 6, executando: 5, move: { in_review: 1, done: 1 }, skipped: { flow_activity: 1, board_not_ahead: 1, board_unknown: 1, human_gate: 0, refused_recently: 0 } })
    expect(report.ids.map(i => i.subtaskId)).toEqual(['a', 'b'])
  })
})
