/**
 * CHAT.AVISO-NOQ (owner, 01/12): the no-questions notice rendered as the owner's own prompt bubble.
 * The new header, the legacy text already in transcripts (the exact words on the owner's screen), the
 * policy's reason typed into the child, and the custody notice (an accented flow name) are all system rows.
 */
import { describe, expect, test } from 'bun:test'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { parseSystemEvent, systemEventLine } from '../../lib/systemEvent'

const g = globalThis as Record<string, unknown>
g.window ??= { innerWidth: 1200, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true }
const { ChatBubble } = await import('./ChatBubble')

const BODY = 'Autonomous session 2edcf4b2 needs you: it shows a dialog the no-questions policy cannot answer safely (no-command). Open it and answer.'
const OWNER_SAW = `[agentistics · no-questions] ${BODY}`
const NOW = `[from agentistics · no-questions]\n${BODY}`

const render = (text: string) => renderToStaticMarkup(<ChatBubble turn={{ role: 'user', text }} lang="pt" harness="claude" sessionId="leader-id" />)

describe('the no-questions notice is a system row, never the person\'s bubble', () => {
  for (const [name, text] of [['new header', NOW], ['legacy transcript text', OWNER_SAW]] as const) {
    test(name, () => {
      const event = parseSystemEvent(text)
      expect(event).toEqual({ kind: 'notice', label: 'no-questions', body: BODY })
      expect(systemEventLine(event!, true)).toBe('Modo autônomo · aviso do sistema')
      expect(systemEventLine(event!, false)).toBe('Autonomous mode · system notice')
      const html = render(text)
      expect(html).toContain('Modo autônomo · aviso do sistema')
      expect(html).not.toContain('lucide-user')
      expect(html).not.toContain(BODY)
    })
  }
  test('words that only mention the legacy tag stay the person\'s', () => {
    expect(parseSystemEvent(`why did I get this? ${OWNER_SAW}`)).toBeNull()
    expect(parseSystemEvent('[agentistics · no-questions] what does this tag mean?')).toBeNull()
  })
  test('a flow with an accented name is a flow row', () => {
    expect(parseSystemEvent('[from flow custódia · peças sem líder]\nx')).toEqual({ kind: 'flow', flow: 'custódia', label: 'peças sem líder', body: 'x' })
  })
})
