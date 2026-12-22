import { describe, expect, it } from 'bun:test'
import type { ControlSession } from '@agentistics/tui/control'
import { controlStrings } from '@agentistics/tui/control/i18n'
import { emptySearchFields } from '@agentistics/tui/control/search-scope'
import { cliStrings } from '../cli-i18n'
import { toControlSession } from './control-session'
import { fleetRow, sessionHandleOf, verbReason } from './fleet-row'
import type { SessionView } from './session-view'
import { overlayProvisionFallbacks, rememberProvisionFallback } from './registry'

const S = controlStrings('en')

it('exposes the saved provisioning fallback on the fleet row', () => {
  const fallback = { reason: 'refused' as const, firstRefusal: 'login', at: '2026-01-01T00:00:00Z', en: 'terminal', pt: 'terminal' }
  expect(fleetRow(row({ provisionFallback: fallback }), S).provisionFallback).toEqual(fallback)
})

it('exposes a volatile provisioning fallback when persistence fails', () => {
  const fallback = { reason: 'refused' as const, firstRefusal: 'login', at: '2026-01-01T00:00:00Z', en: 'terminal', pt: 'terminal' }
  const managed = { id: 'test-volatile', harness: 'claude' as const, cwd: '/tmp', createdAt: '2026-01-01T00:00:00Z' }
  rememberProvisionFallback(managed.id, fallback)
  try {
    const [overlaid] = overlayProvisionFallbacks([managed])
    expect(fleetRow(row({ provisionFallback: overlaid!.provisionFallback }), S).provisionFallback).toEqual(fallback)
  } finally { rememberProvisionFallback(managed.id, null) }
})

function row(over: Partial<ControlSession> = {}): ControlSession {
  return {
    id: 'agentop-abcdef123456',
    title: 'a session',
    harness: 'claude',
    cwd: '/home/u/proj',
    project: 'proj',
    state: 'working',
    stateLabel: 'working',
    actionable: true,
    searchText: '',
    attached: false,
    ...over,
  } as ControlSession
}

const verb = (r: ReturnType<typeof fleetRow>, a: string) => r.verbs.find(v => v.action === a)!

// SESSAO.MENU-ENCERRAR: the server half of "a live session always offers End" — pane, structured
// and native rows, every live state. (The menu half is `rowMenu.ts` / SessionRowMenu.encerrar.dom.test.)
describe('fleetRow — End is enabled on every row that may still be running', () => {
  const states = ['working', 'waiting', 'waiting-approval', 'idle', 'lost'] as const
  for (const state of states) {
    it(`pane / structured / native · ${state}`, () => {
      const kinds: Partial<ControlSession>[] = [{}, { structured: true }, { harness: 'agentistics' as ControlSession['harness'] }]
      for (const over of kinds) {
        const r = fleetRow(row({ state, ...over }), S)
        expect(verb(r, 'kill').enabled).toBe(true)
      }
    })
  }
  it('whenever Remove is refused as live, End is enabled on the same row', () => {
    for (const state of ['working', 'waiting', 'waiting-approval', 'idle'] as const) {
      const r = fleetRow(row({ state }), S)
      expect(verb(r, 'forget').enabled).toBe(false)
      expect(verb(r, 'kill').enabled).toBe(true)
    }
  })
})

describe('fleetRow — the verbs a web row is offered', () => {
  it('never offers attach: a browser tab has no terminal, so it carries the command instead', () => {
    const r = fleetRow(row(), S)
    expect(r.verbs.some(v => v.action === 'attach')).toBe(false)
    expect(r.attachCommand).toBe('agentop session attach agentop-abcd')
  })

  it('keeps the shape constant — an external row is DIMMED, never stripped down to nothing', () => {
    const lost = fleetRow(row({ state: 'lost' }), S)
    const external = fleetRow(row({ state: 'unknown', actionable: false }), S)
    // Same verbs in the same order: a bar that shrank from six buttons to one reads as a broken
    // feature, which is the reason `sessionActions` returns them all and dims the rest.
    expect(external.verbs.map(v => v.action)).toEqual(lost.verbs.map(v => v.action))
    expect(verb(external, 'rename').enabled).toBe(false)
    expect(verb(external, 'kill').enabled).toBe(false)
    // The ONE shape difference is the leading verb, and it is the cockpit's own rule: something
    // running is attached to, everything else is reopened, and they are never both live. Attaching
    // needs a terminal, so the running row spends that slot on the command instead.
    expect(fleetRow(row({ state: 'working' }), S).verbs.some(v => v.action === 'resume')).toBe(false)
  })

  it('an external row refuses in a SENTENCE, never silently', () => {
    const external = fleetRow(row({ state: 'unknown', actionable: false }), S)
    expect(verb(external, 'kill').reason).toBe(S.sessionsExternalNote)
    expect(verb(external, 'prompt').reason).toBe(S.sessionsExternalNote)
  })

  it('a CLOSED row is not called external — it is a conversation here that is not running', () => {
    const closed = fleetRow(row({ state: 'closed', actionable: false }), S)
    expect(verb(closed, 'kill').reason).toBeUndefined()
    // …and reopen is the verb it actually has, once a conversation resolves.
    expect(verb(closed, 'resume').enabled).toBe(false)
    const reopenable = fleetRow(
      row({ state: 'closed', actionable: false, resume: { sessionId: 'conv-1', title: 'a session' } }),
      S,
    )
    expect(verb(reopenable, 'resume').enabled).toBe(true)
  })

  it('a running row is offered PROMPT and no reopen; a lost one the reverse', () => {
    const running = fleetRow(row({ state: 'working' }), S)
    expect(verb(running, 'prompt').enabled).toBe(true)
    expect(running.verbs.some(v => v.action === 'resume')).toBe(false)

    const lost = fleetRow(row({ state: 'lost', resume: { sessionId: 'c', title: 't' } }), S)
    expect(verb(lost, 'resume').enabled).toBe(true)
    expect(verb(lost, 'prompt').enabled).toBe(false)
    // A reboot loses every backend session and keeps every name, so the naming verbs survive.
    expect(verb(lost, 'rename').enabled).toBe(true)
  })

  it('approve is off unless the session is genuinely asking AND the harness can answer', () => {
    expect(verb(fleetRow(row({ state: 'working' }), S), 'approve').enabled).toBe(false)
    const bare = fleetRow(row({ state: 'waiting-approval', canApprove: true }), S)
    expect(verb(bare, 'approve').enabled).toBe(true)
  })

  it('a numbered dialog this harness cannot pick from is REFUSED by name, not confirmed', () => {
    const blind = fleetRow(row({
      state: 'waiting-approval',
      dialogOptions: [{ number: 1, label: 'yes', selected: true }, { number: 2, label: 'no', selected: false }],
      chooseBlind: 'codex cannot be answered by number from here',
    }), S)
    // `sessionActions` still ENABLES the verb — pressing it opens the refusal that names what does
    // work — and the sentence travels with it so the page can say it.
    expect(blind.chooseBlind).toBe('codex cannot be answered by number from here')
    expect(blind.dialogOptions).toHaveLength(2)
  })

  it('carries the row\'s own blind sentences rather than inventing any', () => {
    const r = fleetRow(row({ approvalBlind: 'no probed rules for gemini' }), S)
    expect(r.approvalBlind).toBe('no probed rules for gemini')
    expect(verb(r, 'approve').reason).toBe('no probed rules for gemini')
  })

  it('F4.D — a structured row carries the modes it can be set to; a terminal row carries none', () => {
    const choices = [{ id: 'default', label: 'Default' }, { id: 'plan', label: 'Plan' }]
    const structured = fleetRow(row({ state: 'waiting', mode: choices[0], modeChoices: choices }), S)
    expect(structured.mode).toEqual(choices[0])
    expect(structured.modes).toEqual(choices)
    const terminal = fleetRow(row({ state: 'waiting', mode: { id: 'plan', label: 'plan mode' } }), S)
    expect(terminal.modes).toBeUndefined()
  })

  it('verbReason says nothing it cannot know', () => {
    expect(verbReason(row(), 'rename', S)).toBeUndefined()
    expect(verbReason(row({ state: 'closed' }), 'kill', S)).toBeUndefined()
  })

  it('Reopen without a target always says why, preferring the harness-specific sentence', () => {
    expect(verbReason(row({ state: 'exited' }), 'resume', S)).toBe(S.sessionsNoReopenTarget)
    expect(verbReason(row({ state: 'closed' }), 'resume', S)).toBe(S.sessionsNoReopenTarget)
    expect(verbReason(row({ state: 'exited', conversationBlind: 'blind' }), 'resume', S)).toBe('blind')
    expect(verbReason(row({ state: 'exited', resume: { conversationId: 'c-1' } as never }), 'resume', S)).toBeUndefined()
  })

  it('the handle is what `agentop session attach` resolves', () => {
    expect(sessionHandleOf('agentop-abcdef123456')).toBe('agentop-abcd')
    expect(sessionHandleOf('short')).toBe('short')
  })
})

describe('fleetRow — an EXTERNAL session takes a write when it can be continued here (EXT.OPEN)', () => {
  const ext = (over: Parameters<typeof row>[0]) => fleetRow(row({ id: 'external:claude:c-1', state: 'unknown', actionable: false, harness: 'claude', ...over }), S)
  it('an exact conversation on a harness that resumes by id: prompt is ENABLED (the first write continues it here)', () => {
    expect(verb(ext({ conversationId: 'c-1' }), 'prompt').enabled).toBe(true)
  })
  it('no conversation named: prompt keeps its sentence — read-only live', () => {
    expect(verb(ext({}), 'prompt').enabled).toBe(false)
    // opencode HAS a launcher now (V-OPENCODE.2: `opencode --session <id>`), so a conversation it names continues here too
    expect(verb(ext({ conversationId: 'c-1', harness: 'opencode' }), 'prompt').enabled).toBe(true)
  })
  it('the destructive verbs are untouched: an external row is never killed from its row', () => {
    expect(verb(ext({ conversationId: 'c-1' }), 'kill').enabled).toBe(false)
  })
})

describe('fleetRow — conversationLinkVia is a flat field, not only link.reason', () => {
  const view = (over: Partial<SessionView> = {}): SessionView => ({
    id: 'agentop-link-via',
    harness: 'claude',
    cwd: '/home/u/proj',
    status: 'lost',
    attached: false,
    approvalDetection: true,
    searchFields: emptySearchFields(),
    ...over,
  })

  const build = (over: Partial<SessionView> = {}) => fleetRow(toControlSession(view(over), cliStrings('en')), S)

  it('fleet row exposes the registry conversationLinkVia at top level', () => {
    expect(build({ conversationId: 'conv-1', conversationLinkVia: 'resumed-id' }).conversationLinkVia).toBe('resumed-id')
  })

  it('legacy fleet row without via derives it from the canonical link reader', () => {
    const r = build({ conversationId: 'conv-1', conversationLink: 'observed' })
    expect(r.conversationLinkVia).toBe('first-sighting')
    expect(r.conversationLinkVia).toBe(r.link?.reason ?? null)
  })

  it('fleet row without a conversation keeps conversationLinkVia null', () => {
    expect(build().conversationLinkVia).toBeNull()
  })

  it('conversationLinkVia and link.reason never disagree', () => {
    const reasons = ['assigned-id', 'resumed-id', 'harness-session-file', 'process-log', 'first-sighting', 'protocol-stated'] as const
    for (const reason of reasons) {
      const r = build({ conversationId: `conv-${reason}`, conversationLinkVia: reason })
      expect(r.conversationLinkVia).toBe(reason)
      expect(r.conversationLinkVia).toBe(r.link?.reason ?? null)
    }
  })
})

describe('fleetRow — back to chat (opencode terminal hand-off)', () => {
  const back = (r: ReturnType<typeof fleetRow>) => r.verbs.find(v => (v.action as string) === 'structured')
  it('is offered on a terminal row that began structured, with the row\'s language', () => {
    const r = row({ harness: 'opencode', structuredBorn: true, conversationId: 'ses_a' })
    expect(back(fleetRow(r, S))?.label).toBe('Back to chat')
    expect(back(fleetRow(r, controlStrings('pt')))?.label).toBe('Voltar ao chat')
  })
  it('is absent on a structured row, a terminal-born row, without a conversation, or not hosted', () => {
    expect(back(fleetRow(row({ harness: 'opencode', structuredBorn: true, structured: true, conversationId: 'ses_a' }), S))).toBeUndefined()
    expect(back(fleetRow(row({ harness: 'opencode', conversationId: 'ses_a' }), S))).toBeUndefined()
    expect(back(fleetRow(row({ harness: 'opencode', structuredBorn: true }), S))).toBeUndefined()
    expect(back(fleetRow(row({ harness: 'opencode', structuredBorn: true, conversationId: 'ses_a', actionable: false, state: 'unknown' }), S))).toBeUndefined()
  })
})

describe('fleetRow — fork (V-OPENCODE.2)', () => {
  const has = (r: ReturnType<typeof fleetRow>) => r.verbs.some(v => (v.action as string) === 'fork')
  it('is offered on a structured, linked opencode row, in the row\'s language', () => {
    const r = fleetRow(row({ harness: 'opencode', structured: true, conversationId: 'ses_a' }), S)
    expect(has(r)).toBe(true)
    expect(verb(fleetRow(row({ harness: 'opencode', structured: true, conversationId: 'ses_a' }), controlStrings('pt')), 'fork' as never).label).toBe('Ramificar esta conversa')
  })
  it('is offered on a structured, linked hermes row too (its driver declares fork)', () => {
    expect(has(fleetRow(row({ harness: 'hermes', structured: true, conversationId: 'h-uuid' }), S))).toBe(true)
    expect(has(fleetRow(row({ harness: 'hermes', structured: true }), S))).toBe(false)
  })
  it('is absent without a linked conversation, off the protocol, on a row not hosted, or on a harness whose driver declares no fork', () => {
    expect(has(fleetRow(row({ harness: 'opencode', structured: true }), S))).toBe(false)
    expect(has(fleetRow(row({ harness: 'opencode', conversationId: 'ses_a' }), S))).toBe(false)
    expect(has(fleetRow(row({ harness: 'opencode', structured: true, conversationId: 'ses_a', actionable: false, state: 'unknown' }), S))).toBe(false)
    expect(has(fleetRow(row({ harness: 'claude', structured: true, conversationId: 'c' }), S))).toBe(false)
  })
})

describe('fleetRow — "open in terminal" (F2.0b)', () => {
  it('structured Hermes has no terminal verb or tmux attach command', () => {
    const r = fleetRow(row({ harness: 'hermes', structured: true, state: 'waiting' }), S)
    expect(r.verbs.some(v => (v.action as string) === 'terminal')).toBe(false)
    expect(r.attachCommand).toBe('')
  })

  it('is offered on a row running over its protocol, in the row\'s language, and enabled', () => {
    const r = fleetRow(row({ structured: true, state: 'waiting' }), S)
    expect(r.structured).toBe(true)
    expect(verb(r, 'terminal')).toEqual({ action: 'terminal' as never, label: 'Open in terminal', enabled: true })
    expect(verb(fleetRow(row({ structured: true }), controlStrings('pt')), 'terminal').label).toBe('Abrir no terminal')
  })

  it('is ABSENT (not dimmed) on a pane session — it already is a terminal', () => {
    expect(fleetRow(row(), S).structured).toBeUndefined()
    expect(fleetRow(row(), S).verbs.some(v => (v.action as string) === 'terminal')).toBe(false)
  })

  it('is absent on a row agentop does not host, even if flagged', () => {
    expect(fleetRow(row({ structured: true, actionable: false, state: 'unknown' }), S).verbs.some(v => (v.action as string) === 'terminal')).toBe(false)
  })

  it('is the same for every harness — the server action, not the row, decides who can resume', () => {
    for (const harness of ['claude', 'codex', 'gemini', 'copilot', 'antigravity', 'kimi']) {
      expect(fleetRow(row({ harness, structured: true }), S).verbs.some(v => (v.action as string) === 'terminal')).toBe(true)
    }
  })
})

it('carries the exact handoff successor into the browser row', () => {
  expect(fleetRow(row({ handoffTo: 'target', state: 'exited' }), S).handoffTo).toBe('target')
  expect(fleetRow(row(), S).handoffTo).toBeUndefined()
})
