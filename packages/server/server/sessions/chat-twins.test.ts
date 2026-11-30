import { describe, expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { ChatTurn } from '@agentistics/core'
import { readChatTurns } from './chat-tail'
import { finishChatRead } from './chat-web'
import { dropEchoedTwins } from './chat-twins'

/**
 * CHAT.MSG-MEIO-DO-TURNO — the fixture is the line buffer the engine's `claude-stream-json` driver
 * holds after a RE-ATTACH (server restart): the transcript tail it read again (the mid-turn message is a
 * `queued_command` attachment, in place) plus the replayed `isReplay` echo of that message, whose uuid
 * is the attachment's `source_uuid` and not the line's own uuid — so the driver did not recognise it as
 * history and appended it at the END. Content redacted (no real text).
 */
const FIXTURE = join(import.meta.dir, 'fixtures', 'claude-midturn-reattach.jsonl')
const Q = 'REDACTED-MID-TURN-QUESTION'

const users = (turns: ChatTurn[]) => turns.filter(t => t.role === 'user').map(t => t.text)

describe('a message sent mid-turn, after a re-attach', () => {
  test('the raw window holds it twice: in place and again at the end (the shape this guards)', async () => {
    const turns = await readChatTurns(FIXTURE, 400)
    expect(users(turns).filter(t => t === Q)).toHaveLength(2)
    expect(turns[turns.length - 1]!.text).toBe(Q)
  })

  test('the payload shows it ONCE, at its own time, with the reply after it', async () => {
    const id = randomUUID()
    const turns = await readChatTurns(FIXTURE, 400)
    const p = await finishChatRead(id, randomUUID(), { turns }, true, 'pt', id, ts => ts)
    const texts = p.turns.map(t => t.text)
    expect(texts.filter(t => t === Q)).toHaveLength(1)
    expect(texts.indexOf(Q)).toBeLessThan(texts.indexOf('REDACTED-REPLY-TO-QUESTION'))
    expect(p.turns[p.turns.length - 1]!.text).toBe('REDACTED-LATER-REPLY')
    expect(users(p.turns)).toEqual(['REDACTED-PROMPT-A', Q, 'REDACTED-LATER-PROMPT'])
  })
})

describe('dropEchoedTwins', () => {
  const at = '2026-11-28T19:13:07.632Z'

  test('drops a later user turn with the same text AND the same instant, keeping the first', () => {
    const out = dropEchoedTwins([
      { role: 'user', text: 'q', at },
      { role: 'assistant', text: 'a', at: '2026-11-28T19:13:37.276Z' },
      { role: 'user', text: 'q', at, composer: true },
    ])
    expect(out.map(t => t.text)).toEqual(['q', 'a'])
  })

  test('keeps a message really sent twice (same words, another instant)', () => {
    const turns: ChatTurn[] = [
      { role: 'user', text: 'terminou?', at },
      { role: 'user', text: 'terminou?', at: '2026-11-28T19:20:00.000Z' },
    ]
    expect(dropEchoedTwins(turns)).toHaveLength(2)
  })

  test('never judges a turn with no recorded time, nor an assistant turn', () => {
    const turns: ChatTurn[] = [
      { role: 'user', text: 'x' },
      { role: 'user', text: 'x' },
      { role: 'assistant', text: 'y', at },
      { role: 'assistant', text: 'y', at },
    ]
    expect(dropEchoedTwins(turns)).toHaveLength(4)
  })

  test('never judges a system note: two distinct notes in the same millisecond both stay', () => {
    const turns: ChatTurn[] = [
      { role: 'user', text: 'Tarefa em segundo plano', at, system: 'task-notification' },
      { role: 'user', text: 'Tarefa em segundo plano', at, system: 'task-notification' },
    ]
    expect(dropEchoedTwins(turns)).toHaveLength(2)
  })

  test('returns the same array when there is nothing to drop', () => {
    const turns: ChatTurn[] = [{ role: 'user', text: 'a', at }, { role: 'assistant', text: 'b', at }]
    expect(dropEchoedTwins(turns)).toBe(turns)
  })
})
