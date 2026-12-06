import { describe, expect, test } from 'bun:test'
import { appendNotice, deliverWithQueued, noticeSender, QUEUE_MAX_PER_SENDER, type QueuedNotice } from './notice-queue'

const mk = (from: string, i: number): QueuedNotice => ({ qid: `${from}-${i}`, at: Date.now() + i, header: `[from session ${from} · notice — no reply needed]`, body: `n${i}` })

describe('per-sender cap on queued notices', () => {
  test('reads the sender off the header', () => {
    expect(noticeSender('[from session abc123 · notice — no reply needed]')).toBe('abc123')
    expect(noticeSender('[from agentistics · away]')).toBe('')
  })
  test('keeps the newest 5 of one sender and counts the folded ones; others are untouched', () => {
    let list: QueuedNotice[] = [mk('other', 0)]
    for (let i = 1; i <= 35; i++) list = appendNotice(list, mk('w1', i))
    const mine = list.filter(n => noticeSender(n.header) === 'w1')
    expect(mine).toHaveLength(QUEUE_MAX_PER_SENDER)
    expect(mine.map(n => n.body)).toEqual(['n31', 'n32', 'n33', 'n34', 'n35'])
    expect(mine[0]!.folded).toBe(30)
    expect(list.some(n => n.qid === 'other-0')).toBe(true)
  })
  test('the block says how many earlier notices were folded', async () => {
    let list: QueuedNotice[] = []
    for (let i = 1; i <= 8; i++) list = appendNotice(list, mk('w1', i))
    let sent = ''
    await deliverWithQueued({ rows: async () => [{ id: 't', queuedNotices: list }], drop: async () => {} }, { id: 't' }, 'hi', async o => { sent = o; return true }, )
    expect(sent).toContain('[avisos enfileirados · 5]')
    expect(sent).toContain('(+3 avisos anteriores deste remetente agrupados)')
  })
})
