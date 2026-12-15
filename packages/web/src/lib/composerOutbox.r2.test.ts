import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createComposerOutbox, outboxResendLabel, outboxSentence, shouldAutoRetry } from './composerOutbox'
import { durablePromptFailure } from './fleetAct'

function disk() {
  const data = new Map<string, string>()
  return { get length() { return data.size }, key(i: number) { return [...data.keys()][i] ?? null },
    getItem(k: string) { return data.get(k) ?? null }, setItem(k: string, v: string) { data.set(k, v) }, removeItem(k: string) { data.delete(k) } }
}
const request = { id: 'row', action: 'prompt' as const, text: 'hello there' }
const here = (p: string) => readFileSync(join(import.meta.dir, p), 'utf8')

test('a message ID is never reused for another payload, in either direction of the change', () => {
  const queue = createComposerOutbox(disk())
  const first = queue.prepare({ ...request, messageId: 'm-1' }, 'conv:one')
  expect(() => queue.prepare({ ...request, text: 'different words', messageId: 'm-1' }, 'conv:one')).toThrow('Message ID already used')
  expect(() => queue.prepare({ ...request, id: 'another-row', messageId: 'm-1' }, 'conv:one')).toThrow('Message ID already used')
  expect(queue.prepare({ ...request, messageId: 'm-1' }, 'conv:one')).toEqual(first) // the identical payload is the same message
  expect(queue.list()).toHaveLength(1)
  expect(queue.list()[0]?.request.text).toBe('hello there') // the refused attempt wrote nothing
})

test('only a never-attempted (queued) message is retried without a gesture; ambiguous and refused ones wait for Resend', () => {
  const p = (state: 'queued' | 'unconfirmed' | 'blocked', extra: object = {}) =>
    ({ state, native: false, conversation: 'conv:one', request: { id: 'row' }, ...extra })
  expect(shouldAutoRetry(p('queued'), 'conv:one', 'row')).toBe(true)
  expect(shouldAutoRetry(p('unconfirmed'), 'conv:one', 'row')).toBe(false)
  expect(shouldAutoRetry(p('blocked'), 'conv:one', 'row')).toBe(false)
  expect(shouldAutoRetry(p('queued', { native: true }), 'conv:one', 'row')).toBe(false)
  expect(shouldAutoRetry(p('queued'), 'conv:two', 'row')).toBe(false)
  expect(shouldAutoRetry(p('queued'), 'conv:one', 'reopened-row')).toBe(false) // never replayed into a different row
})

test('a send that got no answer stays queued under the same ID and is never settled by an older identical text', () => {
  expect(durablePromptFailure({ action: 'prompt', text: 'run it', messageId: 'm-9' })).toEqual({ ok: false, delivery: 'queued', messageId: 'm-9', message: '' })
  expect(durablePromptFailure({ action: 'prompt', text: 'run it' })).toBeNull() // legacy clients keep their own path
  expect(durablePromptFailure({ action: 'approve', text: 'run it', messageId: 'm-9' })).toBeNull()
  // The act() catch consults it BEFORE it ever looks at the conversation for an equal text.
  const source = here('fleet.ts')
  const catchAt = source.indexOf('durablePromptFailure(req)')
  expect(catchAt).toBeGreaterThan(0)
  expect(catchAt).toBeLessThan(source.indexOf('confirmSendLanded(async', catchAt))
  expect(source).not.toMatch(/delivery: 'queued', messageId: req\.messageId, message: sendUnconfirmedMessage/)
})

test('each state has exactly one sentence, it never names the action, and never promises a delivery that did not happen', () => {
  for (const pt of [true, false]) {
    const lines = (['queued', 'unconfirmed', 'blocked'] as const).map(s => outboxSentence(s, pt))
    expect(new Set(lines).size).toBe(3)
    for (const line of lines) {
      expect(line).not.toMatch(/delivered|entregue|Retry|Tentar de novo/i)
      expect(line).not.toContain(outboxResendLabel(pt)) // the button is the action; the sentence does not repeat it
    }
  }
  expect(outboxSentence('blocked', false)).toBe('Not sent yet.')
  expect(outboxSentence('blocked', true)).toBe('Ainda não enviado.')
  expect(outboxResendLabel(true)).toBe('Reenviar'); expect(outboxResendLabel(false)).toBe('Resend')
})

test('the composer draws ONE status line and ONE resend button per kept message, with no echo bubble and no extra notice', () => {
  const chat = readFileSync(join(import.meta.dir, '../components/sessions/SessionChat.tsx'), 'utf8')
  // exactly one Resend button, built from the shared label
  expect(chat.match(/outboxResendLabel\(pt\)/g)).toHaveLength(1)
  expect(chat.match(/data-outbox-state/g)).toHaveLength(1)
  // an echo for a message the outbox still holds is filtered out (also after a reload)
  expect(chat).toContain('echo.filter(t => !held.has(t))')
  // a queued/ambiguous answer neither sets a notice nor leaves an echo behind
  const branch = chat.slice(chat.indexOf("out.delivery === 'queued' || out.delivery === 'unconfirmed'"))
  const block = branch.slice(0, branch.indexOf('return false'))
  expect(block).not.toContain('setNotice')
  expect(block).toContain('editEcho(list => list.filter(t => t !== full))')
  // the button must not stretch the line on a phone: the 44px target is made of negative margin, not height
  expect(chat).toContain('minHeight: 44, marginBlock: -10')
})
