/**
 * §2.2 as a property: whatever mix of marked cards, product text and released fields a book holds, a held text never appears in
 * any op the projection builds (M2), and a pull never clears or replaces a held local text (M3). Seeded, deterministic.
 */
import { describe, expect, test } from 'bun:test'
import { takeEntity } from './apply'
import { listRecords } from './book'
import { neutralize, neutralText, releaseHeld, rememberReleased } from './text'
import { assertSendable } from './ops'
import { context, entityOf, opOf, seedSubtask, seedTask, state, T0, TASK } from './world.testing'
import type { BoardKind, BoardOp } from './wire'
import type { SyncState } from './local'

function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const WORDS = ['corrigir', 'login', 'token', 'cliente', 'refatorar', 'sessão', 'quadro', 'deploy', 'bug', 'fila']
const phrase = (r: () => number, tag: string): string =>
  `${tag}-${Math.floor(r() * 1e9).toString(36)} ${Array.from({ length: 3 + Math.floor(r() * 4) }, () => WORDS[Math.floor(r() * WORDS.length)]).join(' ')}`

interface Secret { text: string }

/** A random book: marked cards (held title/notes/detail), plain cards, and product text that restates the held ones. */
function world(seed: number): { s: SyncState; secrets: Secret[] } {
  const r = rng(seed)
  const s = state()
  const secrets: Secret[] = []
  seedTask(s)
  const marked = 1 + Math.floor(r() * 3)
  for (let i = 0; i < marked; i++) {
    const title = phrase(r, `req${i}`)
    const notes = `${phrase(r, `note${i}`)}\n${phrase(r, `second${i}`)}`
    const held: ('title' | 'notes')[] = r() < 0.5 ? ['title', 'notes'] : ['title']
    const id = `s-held${i}000000`
    seedSubtask(s, {
      title, notes, textFrom: 'ownerRequest', textHeld: held,
      ownerRequest: { messageId: `m${i}`, sessionId: 'x', conversationId: 'y', at: T0, text: notes, pedidoId: `p-${i}`.padEnd(14, '0') },
      blockedReason: r() < 0.5 ? `waiting on ${title}` : undefined,
      status: 'blocked',
    }, id)
    for (const f of held) secrets.push({ text: f === 'title' ? title : notes })
    // `notes` not held = a person released it: the card's own field travels. The request text is still held for PRODUCT text.
    if (held.includes('notes')) secrets.push({ text: notes.split('\n')[0]! })
    // product-generated text on other entities restating the held ones
    s.book.events.push({ id: `e-ev${i}000000`, taskId: TASK, subtaskId: id, at: T0, actor: 'flow', kind: 'status', detail: r() < 0.5 ? title : `moved ${title} to review`, from: title, to: `after ${notes.split('\n')[0]}` })
    s.book.events.push({ id: `e-task${i}00000`, taskId: TASK, at: T0, actor: 'flow', kind: 'comment', detail: `on subtask "${title}"` })
    s.book.threads.push({ id: `th-t${i}0000000`, taskId: TASK, title: `discussão: ${title}`, kind: 'topic', openedBy: 'x', createdAt: T0, participants: [] })
    s.book.attempts.push({ id: `a-at${i}0000000`, taskId: TASK, label: `try ${notes.split('\n')[0]}`, config: { harness: 'claude' }, status: 'running', startedAt: T0, updatedAt: T0 })
    ;(s.book.tasks[0]!.links ??= []).push({ id: `l-ln${i}0000000`, url: 'https://example.com/x', label: `see ${title}` })
    s.book.tasks[0]!.criteria = [...(s.book.tasks[0]!.criteria ?? []), {
      id: `ac-cr${i}000000`, key: `AC-${i + 1}`, text: `done when ${title}`, verify: { kind: 'manual' }, reqKeys: [], state: 'failed',
      failed: { by: 'x', at: T0, reason: `because ${notes.split('\n')[0]}`, evidenceIds: [] }, textHash: 'h',
    }]
  }
  // a person released one field earlier: the old value is held text forever (0.2.1)
  const rel = seedReleased(s, r, secrets)
  s.book.events.push({ id: 'e-rel000000', taskId: TASK, at: T0, actor: 'flow', kind: 'status', detail: `was ${rel}` })
  return { s, secrets }
}

function seedReleased(s: SyncState, r: () => number, secrets: Secret[]): string {
  const title = phrase(r, 'released')
  seedSubtask(s, { title, textFrom: 'ownerRequest', textHeld: ['title'] }, 's-rel0000000')
  const sub = s.book.subtasks.at(-1)!
  const before = structuredClone(sub)
  sub.title = 'novo título publicado'
  releaseHeld(sub, ['title'], 'person')
  rememberReleased((s.side.released ??= {}), `subtask:${sub.id}`, before, sub)
  secrets.push({ text: title })
  return title
}

const KINDS: BoardKind[] = ['task', 'subtask', 'thread', 'link', 'attempt', 'criterion', 'event', 'sessionLink']

function opsOfBook(s: SyncState): BoardOp[] {
  const ctx = context()
  return KINDS.flatMap(kind => listRecords(s.book, kind).map(rec => opOf(ctx, s, kind, rec.data.id, { person: true }, T0)))
}

describe('§2.2 property: held text never leaves', () => {
  test('across 300 random books, no held text, first line or released value appears in any op', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const { s, secrets } = world(seed)
      const ops = opsOfBook(s)
      const wire = JSON.stringify(ops)
      for (const { text } of secrets) {
        // the released value is still HELD text for product fields, but the entity's own (new) title is the person's
        expect(wire.includes(text), `seed ${seed}: leaked ${JSON.stringify(text)}`).toBe(false)
      }
      for (const op of ops) assertSendable(op)
      // the cards themselves travel as marked, with no held field
      for (const op of ops.filter(o => o.kind === 'subtask' && String(o.id).startsWith('s-held'))) {
        expect(op.fields).toHaveProperty('textFrom', 'request')
        expect(op.fields).not.toHaveProperty('title')
      }
    }
  })

  test('neutralize drops a whole-value held text and replaces an inner one; neutralText replaces both', () => {
    const { s } = world(7)
    const held = s.book.subtasks[0]!.title
    expect(neutralize(s.book, held, [], s.side.released)).toBeUndefined()
    const inner = neutralize(s.book, `x ${held} y`, [], s.side.released)
    expect(inner).toBe(`x subtask:${s.book.subtasks[0]!.id} y`)
    expect(neutralText(s.book, held, [], s.side.released)).toBe(`subtask:${s.book.subtasks[0]!.id}`)
  })

  test('a pull never clears or replaces the held local text of a marked card (N8), whatever the board sends', () => {
    for (let seed = 1; seed <= 100; seed++) {
      const r = rng(seed)
      const { s } = world(seed)
      const sub = s.book.subtasks[0]!
      const before = { title: sub.title, notes: sub.notes }
      const op = opOf(context(), s, 'subtask', sub.id, { person: true }, T0)
      const e = entityOf(op, 10 + seed)
      // the board carries no text, or nulls on the optional ones
      if (r() < 0.5) e.fields.notes = { v: null, rev: 11, at: T0, by: e.createdBy }
      takeEntity(context(), s, e, { at: T0 })
      const after = s.book.subtasks.find(x => x.id === sub.id)!
      expect(after.title).toBe(before.title)
      expect(after.notes).toBe(before.notes)
      expect(after.textHeld).toEqual(sub.textHeld)
    }
  })
})
