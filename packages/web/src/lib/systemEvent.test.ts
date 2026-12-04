import { noticeInstruction, roleChangeNote, roleLine } from '@agentistics/core'
import { describe, expect, test } from 'bun:test'
import { noticeReactionGroups, noticeReactionHint, noticeReplyIndexes, noticeReplyLabel, parseSystemEvent, systemEventLine, systemEventSender, systemEventTitle } from './systemEvent'

describe('parseSystemEvent', () => {
  test('a session message wrapped as pasted content by the harness is still a system event', () => {
    const wrapped = '\n\n<pasted_content id="a245">\n[from session 0bcf21c173 · handback]\nfix ready @ fc61e0d4\n- tests 6671 pass\n</pasted_content id="a245">\n'
    expect(parseSystemEvent(wrapped)).toEqual({ kind: 'handback', sender: '0bcf21c173', body: 'fix ready @ fc61e0d4\n- tests 6671 pass' })
    expect(parseSystemEvent('<pasted_content id="x1">\n[from agentistics · away]\nAway on\n</pasted_content id="x1">')?.kind).toBe('away')
  })
  test('pasted ordinary text, or a wrapper that does not span the whole message, stays the person\'s', () => {
    expect(parseSystemEvent('<pasted_content id="a">\nsome log\n</pasted_content id="a">')).toBeNull()
    expect(parseSystemEvent('look at this\n<pasted_content id="a">\n[from session abc · handback]\nx\n</pasted_content id="a">')).toBeNull()
    expect(parseSystemEvent('<pasted_content id="a">\n[from session abc · handback]\nx\n</pasted_content id="a">\nmy comment')).toBeNull()
    expect(parseSystemEvent('<pasted_content id="a">\n[from session abc · handback]\nx\n</pasted_content id="b">')).toBeNull()
  })
  test('marked check-in keeps the checklist and away instructions as the body', () => {
    const body = 'Faça o check-in da liderança agora.\n- Review sessions\nAUTONOMOUS MODE — decide within the authorisations.'
    expect(parseSystemEvent(`[from agentistics · check-in]\n${body}`)).toEqual({ kind: 'checkin', body })
  })
  test('legacy Portuguese and English check-in prompts keep their full text', () => {
    for (const opener of ['Faça o check-in da liderança agora.', 'Run the leadership check-in now.']) {
      const body = `${opener}\n- Review sessions\n\nagentistics_checkin_report`
      expect(parseSystemEvent(body)).toEqual({ kind: 'checkin', body })
    }
  })
  test('legacy prompt tolerates leading whitespace; a quoted reply stays ordinary text', () => {
    expect(parseSystemEvent('\n  Run the leadership check-in now.\nx')?.kind).toBe('checkin')
    expect(parseSystemEvent('> [from agentistics · check-in]\nreply')).toBeNull()
  })
  test('merely mentioning check-in is ordinary user text', () => {
    expect(parseSystemEvent('Can you explain the leadership check-in?')).toBeNull()
    expect(parseSystemEvent('Please discuss: Faça o check-in da liderança agora.')).toBeNull()
    expect(parseSystemEvent('Please discuss: Run the leadership check-in now.')).toBeNull()
    expect(parseSystemEvent('[from session abc · check-in]\nx')?.kind).toBe('session-note')
  })
  test('check-in system lines are localized', () => {
    const event = parseSystemEvent('[from agentistics · check-in]\nx')!
    expect(systemEventLine(event, true)).toBe('Check-in da liderança · sistema')
    expect(systemEventLine(event, false)).toBe('Leadership check-in · system')
  })
  test('agentistics headers', () => {
    expect(parseSystemEvent('[from agentistics · away]\nAway off')).toEqual({ kind: 'away', body: 'Away off' })
    expect(parseSystemEvent('[from agentistics · question]\nhand off?')?.kind).toBe('question')
  })
  test('away OFF is told apart from ON/updated', () => {
    const off = parseSystemEvent('[from agentistics · away]\n[agentistics · autonomous mode is now OFF for this session] back')!
    expect(off.kind).toBe('away-off')
    expect(systemEventLine(off, true)).toBe('Modo autônomo desligado nesta sessão')
    expect(systemEventLine(parseSystemEvent('[from agentistics · away]\nAway on')!, true)).toBe('Modo autônomo atualizado')
    expect(systemEventLine(parseSystemEvent('[from agentistics · question]\nx')!, true)).toBe('Dica de passagem de contexto')
  })
  test('session headers carry the sender', () => {
    expect(parseSystemEvent('[from session child-1 · handback]\ndone')).toEqual({ kind: 'handback', sender: 'child-1', body: 'done' })
    expect(parseSystemEvent('[from session ab12 · block]\nx')?.kind).toBe('block')
    expect(parseSystemEvent('[from session ab12 · question]\nx')?.kind).toBe('session-question')
  })
  test('ordinary text is not an event; unknown headers are generic system events', () => {
    expect(parseSystemEvent('hello [from agentistics · away]')).toBeNull()
    expect(parseSystemEvent('[from agentistics · nope]\nx')?.kind).toBe('notice')
    expect(parseSystemEvent('[from session a · nope]\nx')?.kind).toBe('session-note')
  })
  test('lines are localized', () => {
    const e = parseSystemEvent('[from session s1 · block]\nx')!
    expect(systemEventLine(e, true)).toBe('Sessão bloqueada')
    expect(systemEventLine(e, false, 'Title')).toBe('Session blocked · Title')
  })
})

test('r2: multi-line body and CRLF headers parse', () => {
  expect(parseSystemEvent('[from session ab1 · block]\nl1\nl2\n')).toEqual({ kind: 'block', sender: 'ab1', body: 'l1\nl2' })
  expect(parseSystemEvent('[from agentistics · away]\r\nAutonomous mode is now OFF')?.kind).toBe('away-off')
})
test('r2: header-like prose does not match', () => {
  expect(parseSystemEvent('please see [from session x · handback] text')).toBeNull()
  expect(parseSystemEvent('[from session x · handback] same line')).toBeNull()
  expect(parseSystemEvent('hello\n[from agentistics · away]\nx')).toBeNull()
})


test('role notices: marked and exact historical output, wrapped or plain', () => {
  for (const role of ['leader', 'worker', null] as const) {
    const legacy = `[agentistics] your role is now ${role ? role.toUpperCase() : 'AUTO'} — ${roleLine(role)}`
    for (const text of [roleChangeNote(role), legacy]) {
      expect(parseSystemEvent(text)?.kind).toBe('role')
      expect(parseSystemEvent(`<pasted_content id="r">\n${text}\n</pasted_content id="r">`)?.kind).toBe('role')
    }
  }
  expect(systemEventLine({ kind: 'role', body: '' }, false)).toBe('Session role updated')
  expect(systemEventLine({ kind: 'role', body: '' }, true)).toBe('Papel da sessão atualizado')
})

test('typed prose merely containing the agentistics marker remains ordinary text', () => {
  for (const text of ['Please explain [agentistics]', '[agentistics] is the app name', '[agentistics] your role is now LEADER', `Please review:\n${roleChangeNote('leader')}`]) {
    expect(parseSystemEvent(text)).toBeNull()
  }
})


test('session kind labels in both languages never fall back to sender ids', () => {
  for (const [kind, pt, en] of [
    ['handback', 'Tarefa entregue', 'Task handed back'],
    ['block', 'Sessão bloqueada', 'Session blocked'],
    ['session-question', 'Pergunta de uma sessão', 'Question from a session'],
    ['session-notice', 'Aviso', 'Notice'],
  ] as const) {
    const event = { kind, sender: 'raw-session-id', body: '' }
    expect(systemEventLine(event, true)).toBe(pt)
    expect(systemEventLine(event, false)).toBe(en)
    expect(systemEventLine(event, true, '[ LÍDER ] - Revisão')).toBe(`${pt} · Revisão`)
    expect(systemEventLine(event, false, '[ LEADER ] - Review')).toBe(`${en} · Review`)
  }
  expect(systemEventTitle('[ LEADER ] - ')).toBeUndefined()
})

test('a session notice is a neutral info row, never a delivery', () => {
  const event = parseSystemEvent('[from session 4c5cb63d · notice — no reply needed]\nO líder do Motor mudou: agora é 514ce7bc43.')
  expect(event).toEqual({ kind: 'session-notice', sender: '4c5cb63d', body: 'O líder do Motor mudou: agora é 514ce7bc43.' })
  expect(systemEventLine(event!, true, '[ LÍDER ] - Motor')).toBe('Aviso · Motor')
  expect(systemEventLine(event!, false, '[ LEADER ] - Motor')).toBe('Notice · Motor')
  for (const pt of [true, false]) expect(systemEventLine(event!, pt, 'Motor')).not.toMatch(/entregue|handed back/i)
  // Also when the harness wrapped the typed-in block.
  expect(parseSystemEvent('<pasted_content id="n1">\n[from session abc · notice — no reply needed]\nfyi\n</pasted_content id="n1">')?.kind).toBe('session-notice')
  // The three older session kinds are unchanged.
  expect(parseSystemEvent('[from session abc · handback]\nx')?.kind).toBe('handback')
  expect(parseSystemEvent('[from session abc · block]\nx')?.kind).toBe('block')
  expect(parseSystemEvent('[from session abc · question]\nx')?.kind).toBe('session-question')
})

test('sender resolution includes ended rows and full or short conversation ids', () => {
  const active = { id: 'ab123456', conversationId: 'conv-active', title: 'Active' }
  const ended = { id: 'closed:claude:conv-ended', conversationId: 'conv-ended', title: 'Ended', state: 'closed' }
  const rows = [active, ended]
  for (const id of [active.id, 'ab12', active.conversationId]) expect(systemEventSender(rows, id)).toBe(active)
  for (const id of [ended.id, 'conv-ended', 'conv-end']) expect(systemEventSender(rows, id)).toBe(ended)
  expect(systemEventSender(rows, 'unknown')).toBeUndefined()
  expect(systemEventSender(rows, 'conv-')).toBeUndefined()
  expect(systemEventSender([...rows, { id: 'ab12', conversationId: 'exact' }], 'ab12')?.id).toBe('ab12')
})

test('nested whole-message and body pasted wrappers are stripped without losing markdown', () => {
  const raw = '<pasted_content id="outer">\n<pasted_content id="inner">\n[from session abc · handback]\n<pasted_content id="body">\n## Ready\n<pasted_content id="nested">\n- **Verified**\n</pasted_content id="nested">\n</pasted_content id="body">\n</pasted_content id="inner">\n</pasted_content id="outer">'
  const event = parseSystemEvent(raw)!
  expect(event.kind).toBe('handback')
  expect(event.body).toContain('## Ready')
  expect(event.body).toContain('- **Verified**')
  expect(event.body).not.toContain('pasted_content')
})

describe('relay and unknown headers fail closed', () => {
  test('the relay header is a relay event, readable', () => {
    const e = parseSystemEvent('[from agentistics · relay]\nChegou na sessão anterior')!
    expect(e.kind).toBe('relay')
    expect(systemEventLine(e, false)).toContain('previous session')
  })
  test('unknown headers are system events, never null', () => {
    expect(parseSystemEvent('[from agentistics · brand-new]\nx')).toEqual({ kind: 'notice', label: 'brand-new', body: 'x' })
    const s = parseSystemEvent('<pasted_content id="z">\n[from session abc123 · fyi]\nx\n</pasted_content id="z">')!
    expect(s.kind).toBe('session-note')
    expect(systemEventLine(s, true)).toBe('Mensagem de uma sessão (fyi)')
  })

  test('agent-message relay wrappers are system events, never the owner', () => {
    const event = parseSystemEvent('<agent-message>worker report\n- tests pass\n</agent-message>')!
    expect(event.kind).toBe('session-note')
    expect(event.label).toBe('agent')
    expect(event.body).toContain('worker report')
  })

  test('Claude Code\'s own lead-in and a missing closing tag still make a peer report, never the owner', () => {
    const msg = 'Another Claude session sent a message:\n<agent-message from="a055f643708b4b3a8">\n[Subagent hand-back] The text below is the final report.\nOs três itens estão feitos.'
    const event = parseSystemEvent(msg)!
    expect(event.kind).toBe('session-note')
    expect(event.body).toContain('Os três itens estão feitos.')
    const closed = parseSystemEvent('Another Claude session sent a message:\n<agent-message from="x">report</agent-message>')!
    expect(closed.body).toBe('report')
  })
  test('a person merely mentioning the tag mid-prose is still the person', () => {
    expect(parseSystemEvent('olha isso: <agent-message> aparece no chat')).toBeNull()
  })
  test('a closed wrapper followed by the person\'s own prose stays the person', () => {
    expect(parseSystemEvent('<agent-message from="x">a</agent-message> e aqui é texto meu')).toBeNull()
  })

  test('a handoff context block is a system notice, never the owner\'s prompt', () => {
    const event = parseSystemEvent('<agentistics-context>handoff from predecessor\nsummary</agentistics-context>')!
    expect(event).toEqual({ kind: 'notice', label: 'handoff', body: '' })
    expect(systemEventLine(event, true)).toBe('Passagem de bastão · sistema')
  })
  test('every producer header in the codebase is recognised', async () => {
    const { Glob } = await import('bun')
    const found = new Set<string>()
    for (const f of new Glob('packages/{server,core,mcp}/**/*.ts').scanSync({ cwd: new URL('../../../../', import.meta.url).pathname })) {
      if (/\.test\.|node_modules/.test(f)) continue
      const src = await Bun.file(new URL('../../../../' + f, import.meta.url)).text()
      for (const m of src.matchAll(/\[from agentistics · ([a-z-]+)\]/g)) found.add(m[1]!)
    }
    expect(found.size).toBeGreaterThan(3)
    for (const k of found) {
      const event = parseSystemEvent(`[from agentistics · ${k}]\nbody`)
      if (k === 'surface') expect(event).toBeNull()
      else expect(event).not.toBeNull()
    }
    expect(parseSystemEvent('[from agentistics · relay]\nx')?.kind).toBe('relay')
  })
})

test('surface-submitted turns are user messages and strip only leading transport instructions', async () => {
  const { surfaceTurnText } = await import('./systemEvent')
  const raw = '[from agentistics · surface]\n[Respond briefly.\nUse the current context.]\n\nShow my tasks [today].'
  expect(parseSystemEvent(raw)).toBeNull()
  expect(surfaceTurnText(raw)).toBe('Show my tasks [today].')
  expect(surfaceTurnText('[from agentistics · surface]\nHello')).toBe('Hello')
  expect(surfaceTurnText('[from agentistics · surface]\n[Use [the current context].]\n\nHello')).toBe('Hello')
  expect(surfaceTurnText('[from session abc · handback]\nHello')).toBeNull()
  expect(surfaceTurnText('I typed [from agentistics · surface]')).toBeNull()
})

test('a peer wrapper containing a surface header remains a system event', () => {
  expect(parseSystemEvent('<agent-message>[from agentistics · surface]\nhello</agent-message>')?.kind).toBe('notice')
})

describe('notice → thread (owner, 27/11)', () => {
  const notice = `[from session 4c5cb63d · notice — no reply needed]\nO líder do Motor mudou\n${noticeInstruction({ taskId: 't1', threadId: 'th1' })}`

  test('the instruction line is for the model: the shown body drops it', () => {
    expect(parseSystemEvent(notice)).toEqual({ kind: 'session-notice', sender: '4c5cb63d', body: 'O líder do Motor mudou' })
    expect(parseSystemEvent(`[from session x · notice — no reply needed]\nfyi\n${noticeInstruction()}`)?.body).toBe('fyi')
  })

  test('the assistant turns after a notice, up to the next user turn, are its reaction', () => {
    const turns = [
      { role: 'user' as const, text: 'hello' },
      { role: 'assistant' as const, text: 'hi' },
      { role: 'user' as const, text: notice },
      { role: 'assistant' as const, text: 'O líder mudou de novo…' },
      { role: 'assistant' as const, text: 'second part' },
      { role: 'user' as const, text: 'next person message' },
      { role: 'assistant' as const, text: 'normal reply' },
    ]
    expect([...noticeReplyIndexes(turns)]).toEqual([3, 4])
  })

  test('older kinds do not fold their replies', () => {
    for (const kind of ['handback', 'block', 'question']) {
      const turns = [{ role: 'user' as const, text: `[from session ab · ${kind}]\nx` }, { role: 'assistant' as const, text: 'answer' }]
      expect(noticeReplyIndexes(turns).size).toBe(0)
    }
  })

  test('the fold header says it is not addressed to the person, pt and en', () => {
    expect(noticeReplyLabel(true)).toBe('Reação ao aviso · não é para você')
    expect(noticeReplyLabel(false)).toBe('Reaction to the notice · not addressed to you')
  })
})

describe('noticeReactionGroups', () => {
  const n = { role: 'user' as const, text: '[from session ab · notice]\nx' }
  const a = (t: string) => ({ role: 'assistant' as const, text: t })
  test('every reply after a notice belongs to it; the next person turn ends the group', () => {
    const turns = [n, a('r1'), a('r2'), { role: 'user' as const, text: 'hi' }, a('normal'), n, a('r3')]
    const g = noticeReactionGroups(turns)
    expect([...g.byNotice]).toEqual([[0, [1, 2]], [5, [6]]])
    expect([...g.grouped]).toEqual([1, 2, 6])
  })
  test('a reply whose notice is before the window is not grouped (keeps the old fold)', () => {
    const g = noticeReactionGroups([n, a('r1'), n, a('r2')], 2)
    expect([...g.byNotice]).toEqual([[2, [3]]])
    expect(g.grouped.has(1)).toBe(false)
  })
  test('a notice without reply owns nothing', () => {
    expect(noticeReactionGroups([n]).byNotice.size).toBe(0)
  })
  test('hint pt/en', () => {
    expect(noticeReactionHint(true)).toBe('com reação')
    expect(noticeReactionHint(false)).toBe('with reaction')
  })
})
