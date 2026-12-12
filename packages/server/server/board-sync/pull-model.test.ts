/** M3 beyond the fixture: the 2000-event cap, updatedAt, people names, orphans, tombstones, absent never clears (§11.3, §5.3). */
import { describe, expect, test } from 'bun:test'
import { capEvents, displayActor, takeEntity, syntheticTitle } from './apply'
import { getRecord } from './book'
import { LIMITS, type BoardOp, type Entity } from './wire'
import { bruno, context, entityOf, opOf, seedSubtask, seedTask, state, T0, TASK } from './world.testing'

const day = (n: number) => new Date(Date.UTC(2026, 11, 1) + n * 60_000).toISOString()

describe('event cap (§11.3: the local book keeps its last 2000)', () => {
  test('a pull over the cap drops the OLDEST by time, whatever order the pages came in', () => {
    const s = state()
    seedTask(s)
    for (let i = 0; i < LIMITS.maxLocalEvents; i++) {
      s.book.events.push({ id: `e-old${String(i).padStart(6, '0')}`, taskId: TASK, at: day(100 + i), actor: 'flow', kind: 'status' })
    }
    const ctx = context()
    // one older than everything and one newer arrive later (rev order is not time order)
    for (const [id, at] of [['e-ancient0001', day(1)], ['e-newest00001', day(99_999)]] as const) {
      const op: BoardOp = { op: 'append', kind: 'event', id, at, actor: { kind: 'system', label: 'flow' }, fields: { taskId: TASK, at, kind: 'status' } }
      takeEntity(ctx, s, entityOf(op, 9_000), { at })
    }
    expect(s.book.events).toHaveLength(LIMITS.maxLocalEvents)
    expect(s.book.events.some(e => e.id === 'e-ancient0001')).toBe(false)
    expect(s.book.events.some(e => e.id === 'e-newest00001')).toBe(true)
    // the oldest of the local ones went with the ancient one
    expect(s.book.events.some(e => e.id === 'e-old000000')).toBe(false)
    capEvents(s)
    expect(s.book.events).toHaveLength(LIMITS.maxLocalEvents)
  })
})

describe('taking an entity', () => {
  test('updatedAt = the latest field time, and never goes back', () => {
    const s = state('mch_bru01')
    const ctx = bruno()
    const op = { op: 'create', kind: 'task', id: 't-upd0000001', at: day(10), actor: { kind: 'person' }, fields: { title: 'T', statusGroup: { status: 'todo', blockedReason: null, deliveredAt: null }, createdAt: day(0) } } as BoardOp
    const e = entityOf(op, 5, 'usr_ana', 'mch_ana01')
    e.fields.title!.at = day(30)
    e.fields.statusGroup!.at = day(20)
    takeEntity(ctx, s, e, { at: T0 })
    expect(getRecord(s.book, 'task', 't-upd0000001')!.data.updatedAt).toBe(day(30))
    e.fields.title!.at = day(5)
    takeEntity(ctx, s, e, { at: T0 })
    expect(getRecord(s.book, 'task', 't-upd0000001')!.data.updatedAt).toBe(day(30))
  })

  test('people names come from BoardState.people: a session shows the person it belongs to, an unknown id a neutral word', () => {
    const ctx = bruno()
    expect(displayActor(ctx, 'usr_ana', { kind: 'person' }, T0)).toBe('Ana')
    expect(displayActor(ctx, 'usr_ana', { kind: 'session', session: { machineId: 'm', ref: 'r' }, harness: 'codex' }, '2026-12-09T14:02:00.000Z')).toBe('Sessão de Ana · Codex · 14:02')
    expect(displayActor(ctx, 'usr_zzz', { kind: 'person' }, T0)).toBe('Pessoa')
    expect(displayActor(ctx, 'removed', { kind: 'person' }, T0)).toBe('Pessoa removida')
    expect(displayActor(ctx, 'usr_ana', { kind: 'system', label: 'guard' }, T0)).toBe('guard')
    expect(syntheticTitle(ctx, { userId: 'usr_ana', actor: { kind: 'person' } }, '2026-12-09T14:02:00.000Z')).toBe('Pedido de Ana · 14:02')
    // the hh:mm is the RECEIVING machine's local time zone, injected
    expect(syntheticTitle({ ...ctx, clock: () => '11:02' }, { userId: 'usr_bru', actor: { kind: 'person' } }, T0)).toBe('Pedido de Bruno · 11:02')
  })

  test('a nested child that arrives before its parent waits in the sidecar and is applied when the parent comes', () => {
    const s = state('mch_bru01')
    const ctx = bruno()
    const link: BoardOp = { op: 'create', kind: 'link', id: 'l-orphan0001', at: T0, actor: { kind: 'person' }, fields: { taskId: TASK, url: 'https://example.com/a', label: 'A' } }
    expect(takeEntity(ctx, s, entityOf(link, 3), { at: T0 })).toBe(false)
    expect(s.side.orphans.map(o => o.id)).toEqual(['l-orphan0001'])
    seedTask(s)
    expect(takeEntity(ctx, s, entityOf(link, 3), { at: T0 })).toBe(true)
    expect(s.side.orphans).toEqual([])
    expect(s.book.tasks[0]!.links).toEqual([{ id: 'l-orphan0001', url: 'https://example.com/a', label: 'A' }])
  })

  test('a tombstone from the pull moves the local copy and its cascade to the local trash, never an outright delete (S8)', () => {
    const s = state()
    const ctx = context()
    seedTask(s)
    seedSubtask(s)
    s.book.files.push({ id: 'f-aa11bb22cc', taskId: TASK, name: 'a', size: 1, createdAt: T0 })
    const gone: Entity = { kind: 'task', id: TASK, rev: 40, createdRev: 3, createdBy: { userId: 'usr_ana', machineId: 'mch_ana01', actor: { kind: 'person' } }, deleted: true, fields: {} }
    takeEntity(ctx, s, gone, { at: T0 })
    expect(s.book.tasks).toEqual([])
    expect(s.book.subtasks).toEqual([])
    expect(s.book.files).toEqual([])
    expect(s.side.trash.map(t => `${t.entity.kind}:${t.entity.id}`).sort()).toEqual([`file:f-aa11bb22cc`, `subtask:s-9f2c1a7e30`, `task:${TASK}`])
    expect(s.book.tombstones).toEqual([TASK])
    expect(s.side.tombstones).toContain(`task:${TASK}`)
  })

  test('an unknown kind, field or key in a response is ignored (§1: responses are open)', () => {
    const s = state()
    const ctx = context()
    seedTask(s)
    const e = entityOf(opOf(ctx, s, 'task', TASK, { person: true }, T0), 7)
    e.fields.somethingNew = { v: 1, rev: 7, at: T0, by: e.createdBy }
    expect(() => takeEntity(ctx, s, e, { at: T0 })).not.toThrow()
    expect(takeEntity(ctx, s, { ...e, kind: 'widget' as never, id: 'w-12345' }, { at: T0 })).toBe(false)
    expect(s.book.tasks[0]).not.toHaveProperty('somethingNew')
  })

  test('the pull skips a field with a pending op and keeps its base (§5.1.3)', () => {
    const s = state()
    const ctx = context()
    seedTask(s, { priority: 'urgent' })
    const e = entityOf(opOf(ctx, s, 'task', TASK, { person: true }, T0), 7)
    e.fields.priority = { v: 'low', rev: 7, at: T0, by: e.createdBy }
    takeEntity(ctx, s, e, { at: T0, skip: new Set(['priority']) })
    expect(s.book.tasks[0]!.priority).toBe('urgent')
    expect(s.side.fields[`task:${TASK}`]!.priority).toBeUndefined()
  })
})
