import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { MessageBubble, TranscriptMessages } from './HarnessChat'

const g = globalThis as Record<string, unknown>
g.window ??= { innerWidth: 1200, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true }

describe('MessageBubble', () => {
  test('a session handback wrapped as pasted content is not drawn as the person', () => {
    const content = '\n\n<pasted_content id="a245">\n[from session 0bcf21c173 · handback]\nfix ready\n</pasted_content id="a245">\n'
    const html = renderToStaticMarkup(<MessageBubble msg={{ role: 'user', content } as never} harness="claude" pt />)
    expect(html).not.toContain('Você')
    expect(html).toContain('Tarefa entregue')
    expect(html).not.toContain('0bcf21c173') // unknown senders are named by kind, never by a raw id
  })
  test('ordinary user text stays the person\'s bubble', () => {
    const html = renderToStaticMarkup(<MessageBubble msg={{ role: 'user', content: 'oi' } as never} harness="claude" pt />)
    expect(html).toContain('Você')
  })
})

test('surface turns show the person text and mic marker in the harness transcript', () => {
  const html = renderToStaticMarkup(<MessageBubble msg={{ role: 'user', content: '[from agentistics · surface]\n[Internal instructions.]\n\nShow my tasks.' } as never} harness="claude" pt={false} />)
  expect(html).toContain('Show my tasks.')
  expect(html).toContain('You')
  expect(html).toContain('data-surface-turn')
  expect(html).not.toContain('Internal instructions')
  expect(html).not.toContain('from agentistics')
})

describe('TranscriptMessages — a reaction to a notice', () => {
  const notice = '[from session 0bcf21c173 · notice]\nO líder mudou.\n(notice: no reply to the user. If nothing needs doing, end your turn with no chat text addressed to the user.)'
  const turns = [
    { role: 'user', content: notice },
    { role: 'assistant', content: 'Entendido: registrei a troca.' },
    { role: 'user', content: 'e agora?' },
    { role: 'assistant', content: 'Resposta normal.' },
  ] as never
  test('adds no line of its own: only the closed notice card, the next ordinary answer stays', () => {
    const html = renderToStaticMarkup(<TranscriptMessages transcript={turns} harness="codex" pt />)
    expect(html).not.toContain('Entendido: registrei a troca.')
    expect(html).not.toContain('Reação ao aviso')
    expect(html).toContain('Aviso')
    expect(html).toContain('Resposta normal.')
  })
  test('a queued block in front of a prompt is a notice card followed by the person\'s own bubble', () => {
    const content = '[avisos enfileirados · 1]\n- [from session ab · notice — no reply needed] xyzzy-queued\n[/avisos enfileirados]\nfaça isso'
    const html = renderToStaticMarkup(<TranscriptMessages transcript={[{ role: 'user', content }] as never} harness="claude" pt />)
    expect(html).toContain('Avisos enfileirados · 1')
    expect(html).not.toContain('xyzzy-queued')
    expect(html).toContain('faça isso')
  })
})
