/**
 * CHAT.PASSAGEM-NAO-E-DONO (owner, 16/12): the first prompt a session opened by another verified session was
 * drawn as the owner's bubble. The server records `promptOrigin` on the row; the chat draws that turn as a
 * collapsed system card ("Passagem de <session>" / "Brief de <session>"), everything else stays the owner's.
 */
import { describe, expect, test } from 'bun:test'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { promptOriginOf } from '@agentistics/core'
import { parseSystemEvent, promptOriginTurn, systemEventLine } from '../../lib/systemEvent'

const g = globalThis as Record<string, unknown>
g.window ??= { innerWidth: 1200, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true }
const { SystemEventRow, ChatBubble } = await import('./ChatBubble')

const PROMPT = 'You are taking over the leadership of the engine task. Read the handoff file first.'
const handoff = promptOriginOf({ prompt: PROMPT, parentSessionId: 'lead-1', verified: true, handoff: true })!
const brief = promptOriginOf({ prompt: 'Implement the card', parentSessionId: 'lead-1', verified: true })!

type T = { role: 'user' | 'assistant'; text: string }
const turns: T[] = [
  { role: 'user', text: `<agentistics-context>x</agentistics-context>` },
  { role: 'user', text: PROMPT },
  { role: 'assistant', text: 'ok' },
  { role: 'user', text: PROMPT },
]

describe('promptOriginTurn — which turn is the parent\'s words', () => {
  test('the FIRST ordinary person-turn matching the record becomes a handoff card from the parent', () => {
    const hit = promptOriginTurn(handoff, turns)
    expect(hit?.index).toBe(1)
    expect(hit?.event).toEqual({ kind: 'passagem', sender: 'lead-1', body: PROMPT })
  })
  test('a brief is a brief card', () => {
    expect(promptOriginTurn(brief, [{ role: 'user', text: 'Implement the card' }])?.event.kind).toBe('brief')
  })
  test('the same words typed later by the owner stay the owner\'s bubble (only one index qualifies)', () => {
    expect(promptOriginTurn(handoff, turns)?.index).not.toBe(3)
  })
  test('A1: harness notes (`system` user turns) BEFORE the prompt are skipped, never taken for the first turn', () => {
    const withNotes = [
      { role: 'user' as const, text: 'instructions from the harness', system: '# AGENTS.md instructions for /x' },
      { role: 'user' as const, text: 'instructions from the harness', system: '<environment_context>' },
      { role: 'user' as const, text: PROMPT },
    ]
    expect(promptOriginTurn(handoff, withNotes)?.index).toBe(2)
  })
  test('M2: when the FIRST person-turn does not match, a LATER owner turn with the same words stays the owner\'s', () => {
    expect(promptOriginTurn(handoff, [
      { role: 'user', text: 'something the owner typed first' },
      { role: 'assistant', text: 'ok' },
      { role: 'user', text: PROMPT },
    ])).toBeNull()
  })
  test('A4: the owner\'s first turn merely containing the words is not the brief', () => {
    expect(promptOriginTurn(handoff, [{ role: 'user', text: `my own note: ${PROMPT}` }])).toBeNull()
  })
  test('no record (a session the owner opened) or another first text: nothing becomes a card', () => {
    expect(promptOriginTurn(undefined, turns)).toBeNull()
    expect(promptOriginTurn(handoff, [{ role: 'user', text: 'hello there' }])).toBeNull()
  })
  test('the classifier alone never turns plain text into a system event', () => {
    expect(parseSystemEvent(PROMPT)).toBeNull()
  })
})

describe('the card', () => {
  const event = promptOriginTurn(handoff, turns)!.event
  test('labels name the opening session, PT and EN', () => {
    expect(systemEventLine(event, true, 'Motor')).toBe('Passagem de Motor')
    expect(systemEventLine(event, false, 'Motor')).toBe('Handoff from Motor')
    expect(systemEventLine({ ...event, kind: 'brief' }, true, 'Motor')).toBe('Brief de Motor')
    expect(systemEventLine({ ...event, kind: 'brief' }, false)).toBe('Brief from another session')
  })
  test('renders collapsed: the label and no owner bubble, the text only on open', () => {
    const html = renderToStaticMarkup(<SystemEventRow event={event} pt titleOf={() => 'Motor'} />)
    expect(html).toContain('Passagem de Motor')
    expect(html).not.toContain('lucide-user')
    expect(html).not.toContain('taking over the leadership')
    const open = renderToStaticMarkup(<SystemEventRow event={event} pt titleOf={() => 'Motor'} defaultOpen />)
    expect(open).toContain('taking over the leadership')
  })
  test('ChatBubble with promptEvent draws the card, without it the owner\'s bubble', () => {
    const card = renderToStaticMarkup(<ChatBubble turn={{ role: 'user', text: PROMPT }} promptEvent={{ ...event, sender: undefined }} lang="pt" harness="claude" />)
    expect(card).toContain('Passagem de')
    expect(card).not.toContain('lucide-user')
    const bubble = renderToStaticMarkup(<ChatBubble turn={{ role: 'user', text: PROMPT }} lang="pt" harness="claude" />)
    expect(bubble).not.toContain('Passagem de')
  })
})
