/** CHAT.AVISO-NOQ: both things the no-questions runner types into a session are system turns. */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseInjectedHeader } from '@agentistics/core'
import { createNoqRunner, noqParentTurn } from './noq-runner'
import type { SessionSnapshot } from './sessions-host'
import { isOwnerTurn } from './handoff-relay'

const OPTS = [{ number: 1, label: 'Yes' }, { number: 4, label: 'No' }]
const snap = (activity: string) => ({
  sessions: [{ id: 's1', cwd: '/tmp/noq-turn', harness: 'claude', activity, status: 'running', mode: { id: 'x', label: 'x', canonical: 'no-questions' }, approvalLines: [], dialogOptions: OPTS }],
  attention: 0, rang: [], polledAtMs: 0,
}) as unknown as SessionSnapshot

describe('no-questions system turns', () => {
  test('the refusal reason reaches the child under the system header', async () => {
    let frame = readFileSync(join(import.meta.dir, 'fixtures/noq-claude-2.1.326', 'multiline-plain.txt'), 'utf8').split('\n')
    const prompts: string[] = []
    const runner = createNoqRunner({
      capture: async () => frame,
      answer: async () => ({ ok: true, message: 'ok' }),
      prompt: async (_id, t) => { prompts.push(t); return { ok: true, message: 'ok' } },
      record: () => {},
      home: '/home/x',
    })
    await runner.consume(snap('waiting-approval'))
    frame = ['❯ ']
    await runner.consume(snap('working'))
    expect(prompts).toHaveLength(1)
    const h = parseInjectedHeader(prompts[0]!)
    expect(h).toMatchObject({ origin: 'agentistics', kind: 'no-questions' })
    expect(h!.body).toMatch(/one line/)
    expect(isOwnerTurn({ role: 'user', text: prompts[0]! })).toBe(false)
  })

  test('the parent notice carries the header and says to answer in the child, not ask the owner', () => {
    const turn = noqParentTurn('Autonomous session 2edcf4b2 needs you: x. Open it and answer.')
    expect(turn.startsWith('[from agentistics · no-questions]\n')).toBe(true)
    expect(parseInjectedHeader(turn)!.body).toContain('Open it and answer.')
    expect(parseInjectedHeader(turn)!.body).toContain('Do not ask the owner')
    expect(isOwnerTurn({ role: 'user', text: turn })).toBe(false)
  })

  test('the legacy tag already in a transcript is not relayed as the owner\'s words', () => {
    expect(isOwnerTurn({ role: 'user', text: '[agentistics · no-questions] Autonomous session 2edcf4b2 needs you: it shows a dialog.' })).toBe(false)
  })
})
