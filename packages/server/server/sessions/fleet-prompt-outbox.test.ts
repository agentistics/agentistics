import { afterEach, expect, test } from 'bun:test'
import { __setFleetHostForTest, runFleetAction, drainPromptOutbox } from './fleet-web'
import type { ControlSession } from '@agentistics/tui/control/session-fleet'
import { PROMPT_ACK_MS } from './prompt-deadline'

afterEach(() => { __setFleetHostForTest('en', null) })
function session(state = 'working'): ControlSession {
  return { id: `queue-${crypto.randomUUID()}`, title: 'outbox test', harness: 'codex', cwd: '/tmp', state,
    actionable: true, approvalLines: [] } as unknown as ControlSession
}

test('real fleet action persists an offline message and drain never reopens an ended row', async () => {
  const row = session('exited')
  const typed: string[] = []
  __setFleetHostForTest('en', { sessions: async () => ({ sessions: [row] }), promptSession: async (_: string, text: string) => { typed.push(text); return { ok: true, message: 'ACK' } } } as never)
  const req = { id: row.id, messageId: crypto.randomUUID(), action: 'prompt' as const, text: 'offline words' }
  expect((await runFleetAction('en', req)).delivery).toBe('queued')
  await drainPromptOutbox(true) // the background pass finds the session ended: blocked, no more retries
  expect(typed).toEqual([])
  row.state = 'working'
  await drainPromptOutbox(true)
  expect(typed).toEqual([]) // an ended session's message is only ever sent by an explicit resend
  expect((await runFleetAction('en', req)).delivery).toBe('blocked')
  const receipt = await runFleetAction('en', { ...req, retryDelivery: true })
  expect(receipt.delivery).toBe('confirmed'); expect(typed).toEqual(['offline words'])
})

test('real fleet prompt waits for host acknowledgement; concurrent HTTP retry shares its delivery', async () => {
  const row = session()
  let finish!: (out: { ok: boolean; message: string }) => void
  let entered!: () => void
  const started = new Promise<void>(r => { entered = r })
  let writes = 0
  __setFleetHostForTest('en', { sessions: async () => ({ sessions: [row] }), promptSession: async () => {
    writes++; entered(); return new Promise(r => { finish = r })
  } } as never)
  const req = { id: row.id, messageId: crypto.randomUUID(), action: 'prompt' as const, text: 'slow ACK' }
  let answered = false
  const first = runFleetAction('en', req).then(out => { answered = true; return out })
  await started
  const again = runFleetAction('en', req)
  try {
    // The reported loss window starts AFTER the legacy four-second optimistic acknowledgement.
    await Bun.sleep(PROMPT_ACK_MS + 50)
    expect(answered).toBe(false)
  } finally { finish({ ok: true, message: 'host ACK' }) }
  expect((await first).delivery).toBe('confirmed')
  expect((await again).delivery).toBe('confirmed'); expect(writes).toBe(1)
}, 15_000)

test('automatic queue drain never answers a dialog; approval actions do not enter the outbox', async () => {
  const row = session('waiting-approval')
  row.approvalLines = ['1. Approve']
  let writes = 0, answers = 0
  __setFleetHostForTest('en', { sessions: async () => ({ sessions: [row] }), promptSession: async () => { writes++; return { ok: true, message: '' } },
    answerSession: async () => { answers++; return { ok: true, message: 'answered' } } } as never)
  expect((await runFleetAction('en', { id: row.id, action: 'prompt', text: 'not an answer', messageId: crypto.randomUUID() })).delivery).toBe('queued')
  await drainPromptOutbox(true)
  expect(writes).toBe(0); expect(answers).toBe(0)
  await runFleetAction('en', { id: row.id, action: 'approve', choice: 0, messageId: crypto.randomUUID() })
  expect(answers).toBe(1)
  await drainPromptOutbox(true)
  expect(answers).toBe(1)
})

test('a durable pane receipt rebuilds a lost display queue after restart and survives the row learning its conversation', async () => {
  const row = session()
  __setFleetHostForTest('en', { sessions: async () => ({ sessions: [row] }), promptSession: async () => ({ ok: true, message: 'ACK' }) } as never)
  const text = 'a prompt still absent from the transcript'
  expect((await runFleetAction('en', { id: row.id, action: 'prompt', text, messageId: crypto.randomUUID() })).delivery).toBe('confirmed')
  const { clearPrompts } = await import('./pending-prompts')
  clearPrompts(row.id)
  const { finishChatRead } = await import('./chat-web')
  const conversation = crypto.randomUUID()
  const recovered = await finishChatRead(row.id, conversation, { turns: [] }, false, 'en', row.id, t => t)
  expect(recovered.stranded?.map(p => p.text)).toContain(text)
  const consumed = await finishChatRead(row.id, conversation, { turns: [{ role: 'user', text }] }, true, 'en', row.id, t => t)
  expect(consumed.pending).toBeUndefined()
})
