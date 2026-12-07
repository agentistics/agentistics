import { beforeEach, describe, expect, test } from 'bun:test'
import { resetMessageRateLimit, sendSessionMessage, type MessageDeps } from './session-message'

function fake(state: string, over: Partial<MessageDeps> = {}) {
  const prompts: string[] = []
  const queued: Array<{ id: string; header: string; body: string }> = []
  const comments: unknown[] = []
  const deps: MessageDeps = {
    rows: async () => [
      { id: 'parent-1', title: 'Leader', conversationId: 'conv-p', state },
      { id: 'child-1', title: 'Worker', conversationId: 'conv-c', state },
    ],
    prompt: async (_id, text) => { prompts.push(text); return { ok: true } },
    senderTask: async () => ({ taskId: 't1' }),
    comment: async (_t, c) => { comments.push(c); return { ok: true, ...(c.newThread ? { threadId: c.newThread.id } : {}) } },
    leads: async (sender, target) => sender === 'parent-1' && target.id === 'child-1',
    queueNotice: async (target, n) => { queued.push({ id: target.id, ...n }) },
    now: () => 1_000_000,
    ...over,
  }
  return { deps, prompts, queued, comments }
}

beforeEach(resetMessageRateLimit)

const send = (f: ReturnType<typeof fake>, from: string, to: string, kind: string) =>
  sendSessionMessage(from, { to, kind, body: 'progress' }, f.deps)

describe('a worker notice to the session that started it never opens a turn', () => {
  test('queued even while the parent is mid-turn; any other sender to a busy target is still typed', async () => {
    const f = fake('working', { startedBy: async (sender, target) => sender === 'child-1' && target.id === 'parent-1' })
    expect(await send(f, 'child-1', 'parent-1', 'notice')).toMatchObject({ ok: true, queued: true, delivered: false })
    expect(f.prompts).toEqual([])
    expect(f.queued).toHaveLength(1)
    resetMessageRateLimit()
    const g = fake('working', { startedBy: async () => false })
    expect(await send(g, 'child-1', 'parent-1', 'notice')).toMatchObject({ ok: true, delivered: true })
  })
  test('handback, block and question from the worker still reach the parent', async () => {
    for (const kind of ['handback', 'block', 'question']) {
      resetMessageRateLimit()
      const f = fake('working', { startedBy: async () => true })
      await send(f, 'child-1', 'parent-1', kind)
      expect(f.prompts).toHaveLength(1)
      expect(f.queued).toEqual([])
    }
  })
})

describe('a worker notice to an idle session does not open a turn', () => {
  test('queued, not typed; the task record is written at once', async () => {
    for (const state of ['waiting', 'idle', 'waiting-approval']) {
      resetMessageRateLimit()
      const f = fake(state)
      const out = await send(f, 'child-1', 'parent-1', 'notice')
      expect(out).toMatchObject({ ok: true, queued: true, delivered: false, mirrored: true })
      expect(f.prompts).toEqual([])
      expect(f.queued).toEqual([{ id: 'parent-1', header: '[from session child-1 · notice — no reply needed]', body: 'progress' }])
      expect(f.comments).toHaveLength(1)
    }
  })

  test('a busy target gets it typed as before', async () => {
    const f = fake('working')
    expect(await send(f, 'child-1', 'parent-1', 'notice')).toMatchObject({ ok: true, delivered: true })
    expect(f.prompts).toHaveLength(1)
    expect(f.queued).toEqual([])
  })

  test('a target that is not running is not queued: the send path says what is wrong', async () => {
    for (const state of ['exited', 'lost', 'closed', 'unknown']) {
      resetMessageRateLimit()
      const f = fake(state)
      await send(f, 'child-1', 'parent-1', 'notice')
      expect(f.queued).toEqual([])
      expect(f.prompts).toHaveLength(1)
    }
  })

  test("the target's own leader is typed in", async () => {
    const f = fake('waiting')
    expect(await send(f, 'parent-1', 'child-1', 'notice')).toMatchObject({ ok: true, delivered: true })
    expect(f.prompts).toHaveLength(1)
    expect(f.queued).toEqual([])
  })

  test('handback, block and question are always typed', async () => {
    for (const kind of ['handback', 'block', 'question']) {
      resetMessageRateLimit()
      const f = fake('waiting')
      await send(f, 'child-1', 'parent-1', kind)
      expect(f.prompts).toHaveLength(1)
      expect(f.queued).toEqual([])
    }
  })

  test('unknown leadership or a store that refuses falls back to typing', async () => {
    for (const over of [
      { leads: async () => { throw new Error('registry') } },
      { queueNotice: async () => { throw new Error('disk full') } },
    ] satisfies Partial<MessageDeps>[]) {
      resetMessageRateLimit()
      const f = fake('waiting', over)
      expect(await send(f, 'child-1', 'parent-1', 'notice')).toMatchObject({ ok: true, delivered: true })
      expect(f.prompts).toHaveLength(1)
    }
  })
})
