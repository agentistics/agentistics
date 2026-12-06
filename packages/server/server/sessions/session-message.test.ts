import { beforeEach, describe, expect, test } from 'bun:test'
import {
  answerWithinDeadline, SESSION_MESSAGE_DEADLINE_MS, MESSAGE_MIN_GAP_MS, messageHeader, messageStatus, noticeThreadTitle, resetMessageRateLimit, sendSessionMessage, type MessageDeps,
} from './session-message'
import { NOTICE_INSTRUCTION_MARK, noticeInstruction } from '@agentistics/core'

const ROWS = [
  { id: 'parent-1', title: 'Leader', conversationId: 'conv-p' },
  { id: 'child-1', title: 'Worker', conversationId: 'conv-c' },
]

function fake(over: Partial<MessageDeps> = {}) {
  const prompts: Array<{ id: string; text: string }> = []
  const comments: Array<{ taskId: string; c: Parameters<MessageDeps['comment']>[1] }> = []
  let t = 1_000_000
  const deps: MessageDeps = {
    rows: async () => ROWS,
    prompt: async (id, text) => { prompts.push({ id, text }); return { ok: true, message: 'sent' } },
    senderTask: async () => ({}),
    comment: async (taskId, c) => { comments.push({ taskId, c }); return { ok: true } },
    now: () => t,
    ...over,
  }
  return { deps, prompts, comments, advance: (ms: number) => { t += ms } }
}

beforeEach(resetMessageRateLimit)

describe('messages follow a replaced parent', () => {
  test('resolves before delivery, comment mirroring and handback events', async () => {
    const events: unknown[] = []
    const f = fake({ resolveTarget: async () => 'parent-1', senderTask: async () => ({ taskId: 't1' }), handbackEvent: async e => { events.push(e) } })
    const out = await sendSessionMessage('child-1', { to: 'old-parent', kind: 'handback', body: 'ready' }, f.deps)
    expect(out).toMatchObject({ ok: true, to: 'parent-1' })
    expect(f.prompts[0]!.id).toBe('parent-1')
    expect(f.comments[0]!.c.message?.to).toBe('parent-1')
    expect(events[0]).toMatchObject({ payload: { to: 'parent-1' } })
    expect(await sendSessionMessage('child-1', { to: 'old-conversation', kind: 'question', body: 'again' }, f.deps))
      .toMatchObject({ ok: false, code: 'rate_limited' })
  })

  test('a reference resolving to the sender is still a self-message', async () => {
    const f = fake({ resolveTarget: async () => 'child-1' })
    expect(await sendSessionMessage('child-1', { to: 'old-parent', kind: 'question', body: 'hi' }, f.deps))
      .toMatchObject({ ok: false, code: 'self' })
    expect(f.prompts).toEqual([])
  })

  test('a resolver failure preserves ordinary reference resolution', async () => {
    const f = fake({ resolveTarget: async () => { throw new Error('registry unavailable') } })
    expect(await sendSessionMessage('child-1', { to: 'conv-p', kind: 'question', body: 'hi' }, f.deps))
      .toMatchObject({ ok: true, to: 'parent-1' })
  })
})

describe('handback moves the sender\'s subtask', () => {
  test('handback from a session filed on a subtask calls handbackSubtask', async () => {
    const moved: string[] = []
    const f = fake({ senderTask: async () => ({ taskId: 't1', subtaskId: 's1' }), handbackSubtask: async id => { moved.push(id) } })
    await sendSessionMessage('child-1', { to: 'parent-1', kind: 'handback', body: 'done' }, f.deps)
    expect(moved).toEqual(['s1'])
  })
  test('block / question / no subtask never move it', async () => {
    const moved: string[] = []
    const hb = async (id: string) => { moved.push(id) }
    await sendSessionMessage('child-1', { to: 'parent-1', kind: 'block', body: 'x' }, fake({ senderTask: async () => ({ taskId: 't1', subtaskId: 's1' }), handbackSubtask: hb }).deps)
    resetMessageRateLimit()
    await sendSessionMessage('child-1', { to: 'parent-1', kind: 'handback', body: 'x' }, fake({ senderTask: async () => ({ taskId: 't1' }), handbackSubtask: hb }).deps)
    expect(moved).toEqual([])
  })
})

describe('kind=notice is information, never a delivery', () => {
  test('accepted, typed in with a no-reply header, mirrored as a plain note, no subtask move, no handback event', async () => {
    const moved: string[] = []
    const events: unknown[] = []
    const stamped: string[] = []
    const f = fake({
      senderTask: async () => ({ taskId: 't1', subtaskId: 's1' }),
      handbackSubtask: async id => { moved.push(id) },
      handbackEvent: async e => { events.push(e) },
      stampProvenance: async id => { stamped.push(id) },
    })
    const out = await sendSessionMessage('child-1', { to: 'parent-1', kind: 'notice', body: 'Motor leader is now 514ce7bc43' }, f.deps)
    expect(out).toMatchObject({ ok: true, kind: 'notice', delivered: true, mirrored: true })
    // The id is chosen before typing, so the text names the thread that is opened after delivery.
    const threadId = f.comments[0]!.c.newThread!.id!
    expect(threadId).toMatch(/^th-[0-9a-f]{10}$/)
    expect(f.prompts).toEqual([{ id: 'parent-1', text: `[from session child-1 · notice — no reply needed]\nMotor leader is now 514ce7bc43\n${noticeInstruction({ taskId: 't1', threadId })}` }])
    expect(messageHeader('child-1', 'notice')).toBe('[from session child-1 · notice — no reply needed]')
    expect(f.comments).toHaveLength(1)
    expect(f.comments[0]!.c.kind).toBeUndefined()
    expect(f.comments[0]!.c.message).toEqual({ to: 'parent-1', kind: 'notice' })
    expect(f.comments[0]!.c.newThread).toEqual({ id: threadId, title: 'Motor leader is now 514ce7bc43', kind: 'notice' })
    expect(moved).toEqual([])
    expect(events).toEqual([])
    expect(stamped).toEqual([])
  })
  test('a notice is typed in first and opens its thread only after delivery, under the id the text names', async () => {
    const order: string[] = []
    let opened: string | undefined
    const f = fake({
      senderTask: async () => ({ taskId: 't-e1', subtaskId: 's-1' }),
      comment: async (_taskId, c) => { order.push('comment'); opened = c.newThread?.id; return { ok: true, threadId: opened! } },
      prompt: async (id, text) => { order.push('prompt'); f.prompts.push({ id, text }); return { ok: true } },
    })
    const out = await sendSessionMessage('child-1', { to: 'parent-1', kind: 'notice', body: 'Leader handed over\nmore detail' }, f.deps)
    expect(order).toEqual(['prompt', 'comment'])
    expect(out).toMatchObject({ ok: true, threadId: opened!, mirrored: true })
    const text = f.prompts[0]!.text
    expect(text).toContain(`threadId=${opened}`)
    expect(text).toContain('ref=t-e1')
    expect(text).toContain('no reply to the user')
    expect(text.split('\n').at(-1)).toBe(noticeInstruction({ taskId: 't-e1', threadId: opened! }))
  })
  test('a notice that is NOT delivered opens no thread, whatever the failure', async () => {
    for (const failure of ['prompt', 'unconfirmed', 'ended', undefined] as const) {
      resetMessageRateLimit()
      const f = fake({
        senderTask: async () => ({ taskId: 't1', subtaskId: 's1' }),
        prompt: async () => ({ ok: false, ...(failure ? { failure } : {}) }),
      })
      const out = await sendSessionMessage('child-1', { to: 'parent-1', kind: 'notice', body: 'FYI' }, f.deps)
      expect(out.ok).toBe(false)
      expect(f.comments).toEqual([])
    }
  })
  test('a board that refuses the thread does not undo the delivery', async () => {
    const f = fake({ senderTask: async () => ({ taskId: 't1' }), comment: async () => ({ ok: false }) })
    const out = await sendSessionMessage('child-1', { to: 'parent-1', kind: 'notice', body: 'FYI' }, f.deps)
    expect(out).toMatchObject({ ok: true, delivered: true, mirrored: false })
    expect(out.ok && out.threadId).toBeFalsy()
  })
  test('a notice from an unfiled sender still carries the no-reply instruction, without a thread', async () => {
    const f = fake()
    const out = await sendSessionMessage('child-1', { to: 'parent-1', kind: 'notice', body: 'FYI' }, f.deps)
    expect(out).toMatchObject({ ok: true, mirrored: false })
    expect(out.ok && 'threadId' in out && out.threadId).toBeFalsy()
    expect(f.prompts[0]!.text).toContain(NOTICE_INSTRUCTION_MARK)
    expect(f.prompts[0]!.text).not.toContain('threadId=')
  })
  test('the notice thread title is the first line, cut short', () => {
    expect(noticeThreadTitle('\n  first line  \nsecond')).toBe('first line')
    expect(noticeThreadTitle('x'.repeat(200))).toHaveLength(80)
    expect(noticeThreadTitle('   ')).toBe('Notice')
  })
  test('awaiting is refused with a notice', async () => {
    expect(await sendSessionMessage('child-1', { to: 'parent-1', kind: 'notice', body: 'x', awaiting: 'y' }, fake().deps))
      .toMatchObject({ ok: false, code: 'bad_awaiting' })
  })
  test('the three older kinds keep their headers and comment tags', async () => {
    for (const kind of ['handback', 'block', 'question'] as const) {
      resetMessageRateLimit()
      const f = fake({ senderTask: async () => ({ taskId: 't1' }) })
      await sendSessionMessage('child-1', { to: 'parent-1', kind, body: 'x' }, f.deps)
      expect(f.prompts[0]!.text).toBe(`[from session child-1 · ${kind}]\nx`)
      expect(f.comments[0]!.c.kind).toBe(kind === 'question' ? undefined : kind)
      expect(f.comments[0]!.c.newThread).toBeUndefined()
    }
  })
})

describe('FLUXO.AVISOS 8: an intermediate handback is not a final one', () => {
  const filed = { senderTask: async () => ({ taskId: 't1', subtaskId: 's1' }) }
  test('awaiting: recorded and delivered, but the subtask stays put and the mirror says intermediate', async () => {
    const moved: string[] = []
    const f = fake({ ...filed, handbackSubtask: async id => { moved.push(id) } })
    const out = await sendSessionMessage('child-1', { to: 'parent-1', kind: 'handback', body: 'Phase 1 done', awaiting: 'engine merged' }, f.deps)
    expect(out).toMatchObject({ ok: true, delivered: true, intermediate: true })
    expect(moved).toEqual([])
    expect(f.comments[0]!.c.message).toEqual({ to: 'parent-1', kind: 'handback', intermediate: true })
    expect(f.prompts[0]!.text).toContain('Phase 1 done') // still delivered to the leader
  })
  test('a progress marker with no awaiting is read as intermediate, says so to the worker and tells the engine', async () => {
    for (const body of ['parte 2 de 5 pronta', 'Part 3 of 4 done, pushed', 'etapa 2/6 commitada', 'feito 2/5, seguindo com a fila', 'A fila está pronta. Moving on to the QA slice.']) {
      resetMessageRateLimit()
      const moved: string[] = []
      const events: Array<{ payload: Record<string, unknown> }> = []
      const f = fake({ ...filed, handbackSubtask: async id => { moved.push(id) }, handbackEvent: async e => { events.push(e as never) } })
      const out = await sendSessionMessage('child-1', { to: 'parent-1', kind: 'handback', body }, f.deps)
      expect(out).toMatchObject({ ok: true, intermediate: true })
      expect((out as { message: string }).message).toContain('INTERMEDIATE handback')
      expect(moved).toEqual([])
      expect(String(events[0]!.payload.awaiting)).toMatch(/^progress: /)
    }
  })
  test('a final handback — even one with numbers in it — still moves the subtask and carries no awaiting', async () => {
    for (const body of ['Entregue. 12/12 testes passando, tsc limpo.', 'done: 14/14 tests pass', 'parte 5 de 5 pronta', 'Final handback: parte 2 de 5 era a última; tudo pronto', 'Pushed abc123; 3 files changed.']) {
      resetMessageRateLimit()
      const moved: string[] = []
      const events: Array<{ payload: Record<string, unknown> }> = []
      const f = fake({ ...filed, handbackSubtask: async id => { moved.push(id) }, handbackEvent: async e => { events.push(e as never) } })
      const out = await sendSessionMessage('child-1', { to: 'parent-1', kind: 'handback', body }, f.deps)
      expect(out).toMatchObject({ ok: true }); expect(out).not.toHaveProperty('intermediate')
      expect(moved).toEqual(['s1'])
      expect(events[0]!.payload).not.toHaveProperty('awaiting')
    }
  })
  test('the check-in does not list an intermediate handback as delivered', async () => {
    const { checkinActivity } = await import('../checkin')
    const mk = (id: string, intermediate: boolean) => ({ id, kind: 'comment', at: '2026-11-08T00:00:00Z', taskId: 't1', actor: 'session:abcd', detail: JSON.stringify({ message: { to: 'lead', kind: 'handback', from: 'x', ...(intermediate ? { intermediate: true } : {}) } }) })
    const out = checkinActivity([mk('final', false), mk('slice', true)] as never, 'lead') as Array<{ id: string }>
    expect(out.map(e => e.id)).toEqual(['final'])
  })
})

describe('LIVE.COLUNAS-PRESAS (flow side): the piece is stamped with its provenance BEFORE fechar-entregue can close the sender', () => {
  test('a filed handback stamps first, then emits the event; a question or an unfiled sender stamps nothing', async () => {
    const order: string[] = []
    const f = fake({
      senderTask: async () => ({ taskId: 't1', subtaskId: 's1' }),
      stampProvenance: async id => { order.push(`stamp:${id}`) },
      handbackEvent: async () => { order.push('event') },
    })
    await sendSessionMessage('child-1', { to: 'parent-1', kind: 'handback', body: 'done, commit 8acbd8cd8' }, f.deps)
    expect(order).toEqual(['stamp:child-1', 'event'])
    order.length = 0
    f.advance(10_000)
    await sendSessionMessage('child-1', { to: 'parent-1', kind: 'question', body: 'which?' }, f.deps)
    expect(order).toEqual([])
    const g = fake({ stampProvenance: async id => { order.push(`stamp:${id}`) } })
    await sendSessionMessage('child-1', { to: 'parent-1', kind: 'handback', body: 'done' }, g.deps)
    expect(order).toEqual([])
  })
  test('a stamp that fails never fails the handback', async () => {
    const f = fake({ senderTask: async () => ({ taskId: 't1', subtaskId: 's1' }), stampProvenance: async () => { throw new Error('locked') } })
    expect((await sendSessionMessage('child-1', { to: 'parent-1', kind: 'handback', body: 'done' }, f.deps)).ok).toBe(true)
  })
})

describe('SESSÕES.FECHAR: a delivered handback becomes the session.handback flows event', () => {
  test('handback → one event naming the sender, the target and the sender\'s task', async () => {
    const events: unknown[] = []
    const f = fake({ senderTask: async () => ({ taskId: 't1', subtaskId: 's1' }), handbackEvent: async e => { events.push(e) } })
    await sendSessionMessage('child-1', { to: 'parent-1', kind: 'handback', body: 'done' }, f.deps)
    expect(events).toEqual([{
      type: 'session.handback', id: `session.handback:child-1:${new Date(1_000_000).toISOString()}`,
      payload: { sessionId: 'child-1', to: 'parent-1', at: new Date(1_000_000).toISOString(), taskId: 't1', subtaskId: 's1', text: 'done' },
    }])
  })
  test('awaiting rides the event; invalid awaiting is refused before anything is typed', async () => {
    const events: Array<{ payload: Record<string, unknown> }> = []
    const f = fake({ handbackEvent: async e => { events.push(e as never) } })
    const ok = await sendSessionMessage('child-1', { to: 'parent-1', kind: 'handback', body: 'Phase 1 done', awaiting: ' engine merged abc ' }, f.deps)
    expect(ok.ok).toBe(true)
    expect(events[0]!.payload.awaiting).toBe('engine merged abc')
    expect(events[0]!.payload.text).toBe('Phase 1 done')
    resetMessageRateLimit()
    for (const [kind, awaiting] of [['block', 'x'], ['handback', 'a\nb'], ['handback', 'y'.repeat(201)]] as const) {
      const bad = await sendSessionMessage('child-1', { to: 'parent-1', kind, body: 'x', awaiting }, f.deps)
      expect(bad).toMatchObject({ ok: false, code: 'bad_awaiting' })
    }
    expect(f.prompts.length).toBe(1)
  })
  test('block / question / an undelivered handback emit nothing; a failing emitter never fails the send', async () => {
    const events: unknown[] = []
    const handbackEvent = async (e: unknown) => { events.push(e) }
    await sendSessionMessage('child-1', { to: 'parent-1', kind: 'block', body: 'x' }, fake({ handbackEvent }).deps)
    resetMessageRateLimit()
    await sendSessionMessage('child-1', { to: 'parent-1', kind: 'handback', body: 'x' }, fake({ handbackEvent, prompt: async () => ({ ok: false, message: 'gone' }) }).deps)
    expect(events).toEqual([])
    // FLUXO.WAIT: a question that merely MENTIONS a release is no handback, and a message to someone else never names this sender as `from`.
    resetMessageRateLimit()
    await sendSessionMessage('motor', { to: 'jarvis', kind: 'question', body: '2.192 is out?' }, fake({ handbackEvent }).deps)
    expect(events).toEqual([])
    resetMessageRateLimit()
    const out = await sendSessionMessage('child-1', { to: 'parent-1', kind: 'handback', body: 'x' }, fake({ handbackEvent: async () => { throw new Error('engine down') } }).deps)
    expect(out.ok).toBe(true)
  })
})

describe('agentistics_session_message', () => {
  test('delivers into the target with the header, through the prompt path', async () => {
    const f = fake()
    const out = await sendSessionMessage('child-1', { to: 'parent-1', kind: 'handback', body: 'done, committed' }, f.deps)
    expect(out).toMatchObject({ ok: true, to: 'parent-1', kind: 'handback', mirrored: false })
    expect(f.prompts).toEqual([{ id: 'parent-1', text: `${messageHeader('child-1', 'handback')}\ndone, committed` }])
    expect(f.prompts[0]!.text.startsWith('[from session child-1 · handback]')).toBe(true)
  })
  test('the target may be named by title or conversation id; the parent may message its child', async () => {
    const f = fake()
    expect((await sendSessionMessage('parent-1', { to: 'Worker', kind: 'question', body: 'status?' }, f.deps)).ok).toBe(true)
    expect(f.prompts[0]!.id).toBe('child-1')
  })
  test('a sender filed on a subtask also leaves the body as a task comment of that kind', async () => {
    const f = fake({ senderTask: async () => ({ taskId: 't1', subtaskId: 's1' }) })
    const out = await sendSessionMessage('child-1', { to: 'parent-1', kind: 'block', body: 'stuck on X' }, f.deps)
    expect(out).toMatchObject({ ok: true, mirrored: true })
    expect(f.comments).toEqual([{ taskId: 't1', c: { author: 'session:child-1', body: 'stuck on X', subtaskId: 's1', kind: 'block', session: 'child-1', message: { to: 'parent-1', kind: 'block' } } }])
  })
  test('a question is mirrored as a plain note, not a handback/block record', async () => {
    const f = fake({ senderTask: async () => ({ taskId: 't1' }) })
    await sendSessionMessage('child-1', { to: 'parent-1', kind: 'question', body: 'which?' }, f.deps)
    expect('kind' in f.comments[0]!.c).toBe(false)
    expect(f.comments[0]!.c.message).toEqual({ to: 'parent-1', kind: 'question' })
  })
  test('a failing mirror never undoes the delivery', async () => {
    const f = fake({ senderTask: async () => ({ taskId: 't1' }), comment: async () => { throw new Error('boom') } })
    const out = await sendSessionMessage('child-1', { to: 'parent-1', kind: 'handback', body: 'x' }, f.deps)
    expect(out).toMatchObject({ ok: true, mirrored: false })
  })

  test('refusals: unverified sender, missing args, bad kind, unknown, ambiguous, self', async () => {
    const f = fake()
    const code = async (s: string | null, req: Parameters<typeof sendSessionMessage>[1]) => {
      const o = await sendSessionMessage(s, req, f.deps)
      return o.ok ? 'ok' : o.code
    }
    expect(await code(null, { to: 'parent-1', kind: 'handback', body: 'x' })).toBe('unverified_sender')
    expect(await code('child-1', { to: '', kind: 'handback', body: 'x' })).toBe('missing_argument')
    expect(await code('child-1', { to: 'parent-1', kind: 'handback', body: '  ' })).toBe('missing_argument')
    expect(await code('child-1', { to: 'parent-1', kind: 'shout', body: 'x' })).toBe('bad_kind')
    expect(await code('child-1', { to: 'nobody', kind: 'handback', body: 'x' })).toBe('no_such_session')
    expect(await code('child-1', { to: 'child-1', kind: 'handback', body: 'x' })).toBe('self')
    expect(await code('child-1', { to: 'conv-c', kind: 'handback', body: 'x' })).toBe('self')
    const amb = fake({ rows: async () => [{ id: 'ab1', title: 'a' }, { id: 'ab2', title: 'b' }] })
    const o = await sendSessionMessage('zz', { to: 'ab', kind: 'handback', body: 'x' }, amb.deps)
    expect(!o.ok && o.code).toBe('ambiguous_session')
    expect(f.prompts).toHaveLength(0)
  })

  test('rate limit: one per 2 s per pair; another pair and a later time are fine', async () => {
    const f = fake()
    const send = (from: string, to: string) => sendSessionMessage(from, { to, kind: 'handback', body: 'x' }, f.deps)
    expect((await send('child-1', 'parent-1')).ok).toBe(true)
    const again = await send('child-1', 'parent-1')
    expect(!again.ok && again.code).toBe('rate_limited')
    expect(messageStatus(again)).toBe(429)
    expect((await send('parent-1', 'child-1')).ok).toBe(true)
    f.advance(MESSAGE_MIN_GAP_MS)
    expect((await send('child-1', 'parent-1')).ok).toBe(true)
  })

  test('a refused delivery is reported, mirrors nothing and does not burn the rate window', async () => {
    let ok = false
    const f = fake({ senderTask: async () => ({ taskId: 't1' }), prompt: async () => (ok ? { ok: true } : { ok: false, message: 'on a dialog' }) })
    const first = await sendSessionMessage('child-1', { to: 'parent-1', kind: 'handback', body: 'x' }, f.deps)
    expect(!first.ok && first.code).toBe('not_delivered')
    expect(!first.ok && first.message).toBe('on a dialog')
    expect(f.comments).toHaveLength(0)
    ok = true
    expect((await sendSessionMessage('child-1', { to: 'parent-1', kind: 'handback', body: 'x' }, f.deps)).ok).toBe(true)
  })
})

describe('a parent that was reopened', () => {
  test('the child messages the parent by CONVERSATION id and it reaches the parent\'s NEW managed id', async () => {
    // The parent was `parent-1` when the child started; after a reopen its row is `parent-2`, same conversation.
    const f = fake({ rows: async () => [{ id: 'parent-2', title: 'Leader', conversationId: 'conv-p' }, { id: 'child-1', title: 'Worker', conversationId: 'conv-c' }] })
    const out = await sendSessionMessage('child-1', { to: 'conv-p', kind: 'handback', body: 'done' }, f.deps)
    expect(out).toMatchObject({ ok: true, to: 'parent-2' })
    expect(f.prompts[0]!.id).toBe('parent-2')
  })
  test('the OLD managed id no longer resolves — the stored link must be the conversation', async () => {
    const f = fake({ rows: async () => [{ id: 'parent-2', title: 'Leader', conversationId: 'conv-p' }] })
    const out = await sendSessionMessage('child-1', { to: 'parent-1', kind: 'handback', body: 'x' }, f.deps)
    expect(!out.ok && out.code).toBe('no_such_session')
  })
})

describe('why a message did not land is told apart, for every harness', () => {
  const HARNESSES = ['claude', 'codex', 'gemini', 'copilot', 'kimi', 'antigravity']
  for (const harness of HARNESSES) {
    const rows = [{ id: 'parent-1', title: `Leader (${harness})`, conversationId: 'conv-p' }, { id: 'child-1', title: 'Worker', conversationId: 'conv-c' }]
    test(`${harness}: an open dialog is target_blocked (409), not an ended session`, async () => {
      const f = fake({ rows: async () => rows, prompt: async () => ({ ok: false, message: 'waiting on screen', failure: 'prompt' }) })
      const out = await sendSessionMessage('child-1', { to: 'parent-1', kind: 'handback', body: 'x' }, f.deps)
      expect(!out.ok && out.code).toBe('target_blocked')
      expect(!out.ok && out.message).toContain('NOT delivered')
      expect(messageStatus(out)).toBe(409)
    })
    test(`${harness}: a live target that did not confirm is not_confirmed, with the pane's own sentence`, async () => {
      const f = fake({ rows: async () => rows, prompt: async () => ({ ok: false, message: 'parent-1 is running but did not confirm', failure: 'unconfirmed' }) })
      const out = await sendSessionMessage('child-1', { to: 'parent-1', kind: 'handback', body: 'x' }, f.deps)
      expect(!out.ok && out.code).toBe('not_confirmed')
      expect(!out.ok && out.message).toBe('parent-1 is running but did not confirm')
      expect(messageStatus(out)).toBe(502)
    })
    test(`${harness}: only a pane that is gone is not_delivered`, async () => {
      const f = fake({ rows: async () => rows, prompt: async () => ({ ok: false, message: 'The session ended.', failure: 'ended' }) })
      const out = await sendSessionMessage('child-1', { to: 'parent-1', kind: 'handback', body: 'x' }, f.deps)
      expect(!out.ok && out.code).toBe('not_delivered')
    })
    test(`${harness}: a refusal that is not delivered mirrors nothing and keeps the window open`, async () => {
      const f = fake({ rows: async () => rows, senderTask: async () => ({ taskId: 't1' }), prompt: async () => ({ ok: false, failure: 'prompt' }) })
      await sendSessionMessage('child-1', { to: 'parent-1', kind: 'block', body: 'x' }, f.deps)
      expect(f.comments).toHaveLength(0)
    })
  }
})

// INCIDENTE.SERVER 06/12 (r3) — a send that outlives the deadline answers 504 `fleet_timeout`, in words, and never hangs.
describe('the route deadline', () => {
  test('the production budget is 25 s', () => { expect(SESSION_MESSAGE_DEADLINE_MS).toBe(25_000) })

  test('a send past the deadline answers 504 fleet_timeout with the "may still be delivered" sentence', async () => {
    const t0 = Date.now()
    const a = await answerWithinDeadline(() => new Promise(() => {}), 40)
    expect(Date.now() - t0).toBeLessThan(1000)
    expect(a.status).toBe(504)
    expect(a.body).toMatchObject({ error: 'fleet_timeout' })
    expect((a.body as { message: string }).message).toContain('may still be delivered')
    expect((a.body as { message: string }).message).toContain('before sending it again')
  })

  test('a deps construction that hangs is inside the budget too', async () => {
    const a = await answerWithinDeadline(async () => { await new Promise(() => {}); return sendSessionMessage(null, { to: 'x', kind: 'notice', body: 'y' }, fake().deps) }, 40)
    expect(a.status).toBe(504)
  })

  test('a send inside the deadline keeps its own status (and the timer is cleared)', async () => {
    const f = fake()
    const a = await answerWithinDeadline(() => sendSessionMessage('parent-1', { to: 'child-1', kind: 'notice', body: 'hello' }, f.deps), 5_000)
    expect(a.status).toBe(200)
    expect(a.body).toMatchObject({ ok: true })
    const none = await answerWithinDeadline(() => sendSessionMessage(null, { to: 'child-1', kind: 'notice', body: 'hello' }, f.deps), 5_000)
    expect(none.status).toBe(403)
  })
})
