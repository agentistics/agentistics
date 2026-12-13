/**
 * Phase-1 QA notes closed (R1, R2, R3): rule 2 on every generated text field, the scrubber on every text field, the id map on
 * statuses, and the wire constants held equal to the contract's `BOARD`.
 */
import { describe, expect, test } from 'bun:test'
import { BOARD } from '@agentistics/contract'
import { projectRecord } from './project'
import { createOp } from './ops'
import { CONTENT_FIELDS, ID_PATTERNS, LIMITS, PROTECTED_STATUSES, SET_FIELDS } from './wire'
import { context, seedSubtask, seedTask, state, SUB, T0, TASK } from './world.testing'

const REQUEST = 'Corrigir o calendário do dono\nDetalhes completos do pedido.'
const held = (s: ReturnType<typeof state>): void => {
  seedTask(s, { title: 'Pedido do dono sobre login', textFrom: 'ownerRequest', textHeld: ['title', 'detail'], detail: 'Detalhe retido do dono' })
  seedSubtask(s, { title: 'Corrigir o calendário do dono', notes: REQUEST, textFrom: 'ownerRequest', textHeld: ['title', 'notes'] })
}

describe('R1 · rule 2 on attempt.config.method and task.labels', () => {
  test('a method that IS a held text becomes the neutral reference, one that contains it too; the rest of config is untouched', () => {
    const s = state()
    held(s)
    const ctx = context()
    s.book.attempts.push({ id: 'a-1', taskId: TASK, label: 'tentativa', config: { method: 'Corrigir o calendário do dono', harness: 'claude' } } as never)
    s.book.attempts.push({ id: 'a-2', taskId: TASK, label: 'tentativa', config: { method: 'faça: Corrigir o calendário do dono agora' } } as never)
    s.book.attempts.push({ id: 'a-3', taskId: TASK, label: 'tentativa', config: { method: 'plano livre', harness: 'codex' } } as never)
    const cfg = (id: string) => (projectRecord(ctx, s, 'attempt', { data: s.book.attempts.find(a => a.id === id)!, taskId: TASK } as never).config as Record<string, unknown>)
    expect(cfg('a-1')).toEqual({ method: `subtask:${SUB}`, harness: 'claude' })
    expect(cfg('a-2').method).toBe(`faça: subtask:${SUB} agora`)
    expect(cfg('a-3')).toEqual({ method: 'plano livre', harness: 'codex' })
  })

  test('the method goes through the scrubber', () => {
    const s = state()
    seedTask(s)
    s.book.attempts.push({ id: 'a-1', taskId: TASK, label: 'x', config: { method: 'usa SECRET aqui' } } as never)
    const out = projectRecord(context(), s, 'attempt', { data: s.book.attempts[0]!, taskId: TASK } as never)
    expect((out.config as { method: string }).method).toBe('usa vault://x aqui')
  })

  test('a label that repeats a held text is neutralised, an ordinary one only scrubbed', () => {
    const s = state()
    held(s)
    s.book.tasks[0]!.labels = ['Corrigir o calendário do dono', 'urgente', 'tem SECRET']
    const out = projectRecord(context(), s, 'task', { data: s.book.tasks[0]! } as never)
    expect(out.labels).toEqual([`subtask:${SUB}`, 'urgente', 'tem vault://x'])
  })
})

describe('R3 · the scrubber runs on every text field (kills "scrubber skipped")', () => {
  test('task and subtask title, detail and notes', () => {
    const s = state()
    seedTask(s, { title: 'login SECRET', detail: 'detalhe SECRET' })
    seedSubtask(s, { title: 'peça SECRET', notes: 'notas SECRET' })
    const ctx = context()
    const t = projectRecord(ctx, s, 'task', { data: s.book.tasks[0]! } as never)
    const sub = projectRecord(ctx, s, 'subtask', { data: s.book.subtasks[0]! } as never)
    expect([t.title, t.detail]).toEqual(['login vault://x', 'detalhe vault://x'])
    expect([sub.title, sub.notes]).toEqual(['peça vault://x', 'notas vault://x'])
  })

  test('event detail, from and to', () => {
    const s = state()
    seedTask(s)
    s.book.events.push({ id: 'e-1', taskId: TASK, at: T0, kind: 'note', detail: 'd SECRET', from: 'f SECRET', to: 't SECRET' } as never)
    const out = projectRecord(context(), s, 'event', { data: s.book.events[0]! } as never)
    expect([out.detail, out.from, out.to]).toEqual(['d vault://x', 'f vault://x', 't vault://x'])
  })

  test('status and type labels, link url, comment body', () => {
    const s = state()
    seedTask(s)
    s.book.statuses.push({ id: 'qa', label: 'QA SECRET', color: '#fff' } as never)
    s.book.types.push({ id: 'core', label: 'T SECRET', color: '#fff' } as never)
    s.book.tasks[0]!.links = undefined
    const ctx = context()
    expect(projectRecord(ctx, s, 'status', { data: s.book.statuses[0]! } as never).label).toBe('QA vault://x')
    expect(projectRecord(ctx, s, 'type', { data: s.book.types[0]! } as never).label).toBe('T vault://x')
    expect(projectRecord(ctx, s, 'link', { data: { id: 'l-1', url: 'https://x/?k=SECRET' }, taskId: TASK } as never).url).toBe('https://x/?k=vault://x')
    s.book.comments.push({ id: 'c-1', taskId: TASK, body: 'olha SECRET', createdAt: T0, role: 'leader' } as never)
    expect(projectRecord(ctx, s, 'comment', { data: s.book.comments[0]! } as never).body).toBe('olha vault://x')
  })

  test('the op that leaves the machine carries the scrubbed title (create path)', () => {
    const s = state()
    seedTask(s, { title: 'login SECRET' })
    expect(createOp(context(), s, 'task', TASK, { author: 'dono' }, T0)!.fields!.title).toBe('login vault://x')
  })
})

describe('R3 · statusGroup goes through the id map (kills "status without idMap")', () => {
  test('a status id outside the pattern travels as its alias, on a task and on a subtask', () => {
    const s = state()
    seedTask(s, { status: 'Em Revisão!' })
    seedSubtask(s, { status: 'Em Revisão!' })
    s.side.idMap['Em Revisão!'] = 'em_revisao_ab12cd34'
    const ctx = context()
    const t = projectRecord(ctx, s, 'task', { data: s.book.tasks[0]! } as never)
    const sub = projectRecord(ctx, s, 'subtask', { data: s.book.subtasks[0]! } as never)
    expect((t.statusGroup as { status: string }).status).toBe('em_revisao_ab12cd34')
    expect((sub.statusGroup as { status: string; done: boolean }).status).toBe('em_revisao_ab12cd34')
    expect((sub.statusGroup as { done: boolean }).done).toBe(false)
  })
})

describe('R2 · a mark with no valid held list errs wide', () => {
  test('textFrom without textHeld holds title, detail and notes: nothing leaves', () => {
    const s = state()
    seedTask(s, { title: 'segredo do pedido', detail: 'detalhe secreto', textFrom: 'ownerRequest' })
    const out = projectRecord(context(), s, 'task', { data: s.book.tasks[0]! } as never)
    expect(out.title).toBeUndefined()
    expect(out.detail).toBeUndefined()
    expect(out.textFrom).toBe('request')
  })
})

describe('R3 · wire.ts constants equal the contract (a MINOR cannot drift)', () => {
  test('limits, id patterns, set fields, content fields, protected statuses', () => {
    expect(LIMITS.maxOps).toBe(BOARD.maxOps)
    expect(LIMITS.maxBodyBytes).toBe(BOARD.maxBodyBytes)
    expect(LIMITS.maxOpBytes).toBe(BOARD.maxOpBytes)
    expect(LIMITS.maxLeaseMs).toBe(BOARD.maxLeaseMs)
    expect(LIMITS.batchIdempotencyDays).toBe(BOARD.batchIdempotencyDays)
    expect(LIMITS.restoreDays).toBe(BOARD.restoreDays)
    for (const k of ['entity', 'status', 'type', 'sessionLink'] as const) expect(ID_PATTERNS[k].source).toBe(BOARD.idPatterns[k])
    expect([...SET_FIELDS]).toEqual([...BOARD.setFields])
    expect([...CONTENT_FIELDS]).toEqual([...BOARD.contentFields])
    expect([...PROTECTED_STATUSES]).toEqual([...BOARD.protectedStatuses])
  })
})
