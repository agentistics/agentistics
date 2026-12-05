/**
 * Native sessions filed on the board — a `NativeSessionLink` becomes a row the board's rollups walk,
 * priced by the ENGINE's snapshot, never by a meta or a rate table. Pure, no filesystem (the store
 * round-trip lives in `task-store.test.ts`).
 */
import { describe, expect, it } from 'bun:test'
import type { SessionMeta } from '@agentistics/core'
import { harnessKeyOf, isNativeRow, nativeRows, sanitizeNativeUsage, scrubHiddenNativeEvents, scrubNativeDeep, scrubNativeLine, visibleSessionRows } from './task-native'
import { buildTaskDetail, buildTaskList } from './task-report'
import { buildBoardOverview } from './task-overview'
import { rollupAttempt } from './task-rollup'
import { nativeLinkId, type NativeSessionLink, type NativeSessionUsage, type Subtask, type Task } from './task-model'
import type { ManagedSession } from './types'

const at = (hh: number) => `2026-10-03T${String(hh).padStart(2, '0')}:00:00.000Z`
const task = (id: string): Task => ({ id, title: `Task ${id}`, status: 'in_progress', createdAt: at(1), updatedAt: at(1) } as Task)
const sub = (id: string, taskId: string): Subtask => ({ id, taskId, title: id, status: 'todo', done: false, createdAt: at(1), updatedAt: at(1) } as Subtask)
const usage = (over: Partial<NativeSessionUsage> = {}): NativeSessionUsage => ({
  responses: 3, rounds: 2, tokens: 1500, costUSD: 0.42, costMeasured: true, model: 'anthropic/claude-sonnet-4.6', updatedAt: at(5), ...over,
})
const link = (sid: string, taskId: string, over: Partial<NativeSessionLink> = {}): NativeSessionLink => ({
  id: nativeLinkId(sid), sessionId: sid, taskId, linkedAt: at(3), ...over,
})
const meta = (id: string): SessionMeta => ({
  session_id: id, project_path: '/repo', start_time: at(2), end_time: at(2), harness: 'claude', model: 'claude-sonnet-5',
  input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, user_message_count: 4,
} as SessionMeta)
const cliRow = (over: Partial<ManagedSession>): ManagedSession => ({ id: 'r', harness: 'claude', cwd: '/repo', createdAt: at(2), ...over } as ManagedSession)
const costOf = () => 5

describe('nativeRows', () => {
  it('a flagged row: native harness, the session id as its conversation, the filing stamp, the snapshot', () => {
    const [r] = nativeRows([link('ses_a', 'tA', { subtaskId: 's1', label: 'Fix it', cwd: '/w', usage: usage() })], true)
    expect(isNativeRow(r!)).toBe(true)
    expect(r).toMatchObject({
      id: 'ses_a', harness: 'agentistics', conversationId: 'ses_a', taskId: 'tA', subtaskId: 's1',
      createdAt: at(3), label: 'Fix it', cwd: '/w', model: 'anthropic/claude-sonnet-4.6', native: true,
    })
    expect(r!.nativeUsage?.costUSD).toBe(0.42)
  })
})

describe('while the native harness is HIDDEN (owner, 2026-12-01): spend stays, the name goes', () => {
  const rows = () => [cliRow({ id: 'r1', taskId: 'tA', conversationId: 'c1' }), ...nativeRows([link('ses_a', 'tA', { subtaskId: 's1', usage: usage() })], false)]
  it('the row carries no harness name and is flagged hidden', () => {
    const [r] = nativeRows([link('ses_a', 'tA', { usage: usage() })], false)
    expect(r).toMatchObject({ hidden: true, native: true })
    expect(harnessKeyOf(r!)).toBe('')
    expect(visibleSessionRows([r!])).toEqual([])
  })
  it('task detail: totals keep the native cost, the session list and every breakdown key drop it', () => {
    const d = buildTaskDetail({ task: task('tA'), attempts: [], rows: rows(), metas: new Map([['c1', meta('c1')]]), costOf, subtasks: [sub('s1', 'tA')] })
    expect(d.rollup).toMatchObject({ costUSD: 5.42, tokens: 1650, rounds: 6, sessionsUsed: 1, sessionsLinked: 1 })
    expect(d.rollup.costByHarness).toEqual({ claude: 5, '': 0.42 })
    expect(d.sessions.map(s => s.id)).toEqual(['r1'])
    expect(d.sessions.some(s => s.native)).toBe(false)
    expect(d.subtaskRollups.find(v => v.id === 's1')?.rollup.costUSD).toBe(0.42)
    expect(JSON.stringify(d)).not.toContain('agentistics')
  })
  it('task list: the cost is in the total, the harness chip is not', () => {
    const [item] = buildTaskList({ tasks: [task('tA')], attempts: [], rows: rows(), metas: new Map([['c1', meta('c1')]]), costOf })
    expect(item!.rollup.costUSD).toBe(5.42)
    expect(item!.harnesses).toEqual(['claude'])
    expect(JSON.stringify(item)).not.toContain('agentistics')
  })
  it('board overview: summed once, never ranked or keyed as a harness', () => {
    const o = buildBoardOverview({ tasks: [task('tA')], rows: rows(), metas: new Map([['c1', meta('c1')]]), costOf })
    expect(o.totalCostUSD).toBe(5.42)
    expect(o.totalSessions).toBe(1)
    expect(o.topHarnesses.map(h => h.key)).toEqual(['claude'])
    expect(JSON.stringify(o)).not.toContain('agentistics')
  })
  it('activity: no native title or session id is served; the stored events are untouched', () => {
    const sid = `ses_${'a'.repeat(32)}`
    const events = [
      { kind: 'session', actor: 'Old native', detail: 'agentistics · native', to: sid },
      { kind: 'session', actor: 'Gone native', detail: 'agentistics · historical', to: 'ses_hist' },
      { kind: 'status', actor: 'Old native', from: 'todo', to: 'in_progress' },
      { kind: 'status', actor: 'Gone native', from: 'in_progress', to: 'done' },
      { kind: 'comment', actor: sid, detail: JSON.stringify({ message: { from: sid } }) },
      { kind: 'session', actor: 'claude one', detail: 'claude', to: 'abc' },
    ]
    const links = [link(sid, 'tA', { label: 'Old native' })]
    const out = scrubHiddenNativeEvents(events, links, false)
    expect(JSON.stringify(out)).not.toMatch(/Old native|Gone native|ses_|agentistics/)
    expect(out.map(e => [e.kind, e.actor])).toEqual([
      ['status', 'assistant'], ['status', 'assistant'], ['comment', 'assistant'], ['session', 'claude one'],
    ])
    expect(out.at(-1)).toBe(events.at(-1)!)
    expect(scrubHiddenNativeEvents(events, links, true)).toEqual(events)
  })
})

describe('sanitizeNativeUsage', () => {
  it('keeps a well-formed snapshot; drops a negative, non-integer or undated one', () => {
    expect(sanitizeNativeUsage(usage())).toEqual(usage())
    expect(sanitizeNativeUsage(usage({ costUSD: -1 }))).toBeNull()
    expect(sanitizeNativeUsage(usage({ rounds: 1.5 }))).toBeNull()
    expect(sanitizeNativeUsage({ ...usage(), updatedAt: 'x' })).toBeNull()
    // `costMeasured` cannot be claimed for a cost that is not there.
    expect(sanitizeNativeUsage(usage({ costUSD: null, costMeasured: true }))?.costMeasured).toBe(false)
  })
})

describe('the rollup reads the engine snapshot', () => {
  it('a native session counts its cost (measured), tokens and rounds, keyed by its own harness', () => {
    const rows = [cliRow({ id: 'r1', taskId: 'tA', conversationId: 'c1' }), ...nativeRows([link('ses_a', 'tA', { usage: usage() })], true)]
    const d = buildTaskDetail({ task: task('tA'), attempts: [], rows, metas: new Map([['c1', meta('c1')]]), costOf })
    expect(d.rollup).toMatchObject({
      sessionsUsed: 2, sessionsLinked: 2, costUSD: 5.42, tokens: 1650, rounds: 6,
      costByHarness: { claude: 5, agentistics: 0.42 }, costMeasuredSessions: 1, costEstimatedSessions: 1,
    })
    const n = d.sessions.find(s => s.native)!
    expect(n).toMatchObject({ id: 'ses_a', harness: 'agentistics', conversationId: 'ses_a', costUSD: 0.42, tokens: 1500, rounds: 2 })
  })

  it('with no snapshot yet: a session used, unmeasured — never a confident zero', () => {
    const r = rollupAttempt({ sessions: [] })
    expect(r.costUSD).toBeNull()
    const d = buildTaskDetail({ task: task('tA'), attempts: [], rows: nativeRows([link('ses_a', 'tA')], true), metas: new Map(), costOf })
    expect(d.rollup).toMatchObject({ sessionsUsed: 1, sessionsLinked: 0, costUSD: null, tokens: null, rounds: null })
  })

  it('a session filed under a subtask lands in that subtask\'s bucket, and the list total includes it', () => {
    const rows = nativeRows([link('ses_a', 'tA', { subtaskId: 's1', usage: usage() })], true)
    const d = buildTaskDetail({ task: task('tA'), attempts: [], rows, metas: new Map(), costOf, subtasks: [sub('s1', 'tA')] })
    expect(d.subtaskRollups.find(v => v.id === 's1')?.rollup.costUSD).toBe(0.42)
    const [item] = buildTaskList({ tasks: [task('tA')], attempts: [], rows, metas: new Map(), costOf })
    expect(item!.rollup.costUSD).toBe(0.42)
    expect(item!.harnesses).toEqual(['agentistics'])
  })

  it('the board overview sums it once, with its model and harness', () => {
    const rows = nativeRows([link('ses_a', 'tA', { usage: usage() })], true)
    const o = buildBoardOverview({ tasks: [task('tA')], rows, metas: new Map(), costOf })
    expect(JSON.stringify(o)).toContain('agentistics')
    expect(o.costByHarness).toEqual({ agentistics: 0.42 })
  })
})

describe('scrubNativeDeep — the last line of the board readers (RE-QA r9)', () => {
  const SID = 'ses_' + 'b'.repeat(32)
  it('drops native ids, anonymises a name beside one, keeps free text, titles and other sessions', () => {
    const reply = {
      task: { id: 't', title: 'Old native', repoFromSession: SID, claim: { by: 'Holder', sessionId: SID } },
      subtasks: [{ id: 's', title: 'Sub', sessionId: SID, ownerRequest: { sessionId: SID, conversationId: SID, text: 'pedido' } }],
      comments: [{ author: 'Old native', body: `quoted ${SID} stays`, sessionId: 'claude-1' }, { author: 'W', sessionId: 'claude-2' }],
      sessionIds: [SID, 'claude-3'],
    }
    const out = scrubNativeDeep(reply, new Set(['Old native']))
    expect(out.task).toEqual({ id: 't', title: 'Old native', claim: { by: 'assistant' } } as never)
    expect(out.subtasks[0]).toEqual({ id: 's', title: 'Sub', ownerRequest: { text: 'pedido' } } as never)
    expect(out.comments).toEqual([{ author: 'assistant', body: `quoted ${SID} stays`, sessionId: 'claude-1' }, { author: 'W', sessionId: 'claude-2' }])
    expect(out.sessionIds).toEqual(['claude-3'])
    expect(reply.task.repoFromSession).toBe(SID) // input untouched
  })
})

describe('scrubNativeLine — text rule (RE-QA r14 observation)', () => {
  it('replaces a hidden title only as a whole word, never inside another word', () => {
    const names = new Set(['Fix', 'Old native', 'ses_aaaaaaaaaaaaaaaa'])
    expect(scrubNativeLine('Fixture kept · Fix by Old native (ses_aaaaaaaaaaaaaaaa)', names)).toBe('Fixture kept · assistant by assistant (assistant)')
    expect(scrubNativeLine('prefix-Fix_x and Fix.', names)).toBe('prefix-Fix_x and assistant.')
  })
  it('escapes regex characters in a title', () => {
    expect(scrubNativeLine('run (a+b)? done', new Set(['(a+b)?']))).toBe('run assistant done')
  })
})

describe('native id recognition — an OpenCode id is not a hidden native session (RE-QA r15)', () => {
  const OC = 'ses_e53f48c24ffeMy9oUiacfDl4ld'
  it('scrubNativeLine keeps an OpenCode id and still replaces a native one', () => {
    expect(scrubNativeLine(`to ${OC} and ses_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`, new Set())).toBe(`to ${OC} and assistant`)
  })
  it('scrubNativeDeep keeps an OpenCode session id field', () => {
    const out = scrubNativeDeep({ to: OC, sessionIds: [OC, 'ses_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'] }, new Set()) as { to?: string; sessionIds: string[] }
    expect(out.to).toBe(OC)
    expect(out.sessionIds).toContain(OC)
    expect(JSON.stringify(out)).not.toContain('ses_bbbb')
  })
})

describe('activity keeps an OpenCode session (RE-QA r15)', () => {
  it('a thread message to an OpenCode id keeps its `to`; a native id is still dropped', () => {
    const OC = 'ses_e53f48c24ffeMy9oUiacfDl4ld'
    const events = [
      { kind: 'thread', actor: 'leader', to: OC },
      { kind: 'thread', actor: 'leader', to: `ses_${'c'.repeat(32)}` },
    ]
    const out = scrubHiddenNativeEvents(events, [], false)
    expect(out[0]).toBe(events[0])
    expect(out[1]).not.toHaveProperty('to')
  })
})
