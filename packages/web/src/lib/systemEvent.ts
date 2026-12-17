import { promptOriginMatches, type PromptOrigin, parseInjectedHeader, roleLine, slashInvocation, splitQueuedNotices, stripNoticeInstruction, unwrapAllPasted } from '@agentistics/core'

/**
 * systemEvent.ts — PURE: recognise a message agentistics itself injected into a session.
 *
 * Producers write a header line as the first line of the prompt: `[from agentistics · away]`
 * (server/away.ts), `[from agentistics · question]` (sessions/handoff-hint.ts) and
 * `[from session <id> · handback|block|question]` (the session-message route). The chat must not
 * draw them as something the person typed.
 *
 * The session-message route types the prompt into the harness's terminal, and Claude Code wraps a
 * typed-in block like that as `<pasted_content id="…">…</pasted_content id="…">` before storing it,
 * so the header is no longer the first line. Whole-message wrappers are unwrapped before matching;
 * a wrapper the person really pasted around ordinary text still finds no header and stays theirs.
 */
export type SystemEventKind = 'away' | 'away-off' | 'question' | 'handback' | 'block' | 'session-question' | 'session-notice' | 'checkin' | 'role' | 'rename' | 'relay' | 'notice' | 'session-note' | 'flow' | 'queued-notices' | 'passagem' | 'brief'

export interface SystemEvent {
  kind: SystemEventKind
  /** The sending session's id (or short id) for `from session` headers. */
  sender?: string
  /** Everything after the header line, or the full legacy prompt. */
  body: string
  /** The header's own kind word, for the generic kinds (`notice`, `session-note`, `flow`). */
  label?: string
  /** The flow's name for a `[from flow <name> · …]` message. */
  flow?: string
}

/** Agentistics' relay channel may fence a peer report in this wrapper before it reaches a CLI. Claude
 *  Code delivers it with its own lead-in line ("Another Claude session sent a message:") and, for a
 *  subagent hand-back, sometimes without the closing tag — both still a peer report, never the person
 *  (owner, 2026-10-30: "sua correção das mensagens chegando como prompt não vão sair???"). */
const AGENT_MESSAGE = /^\s*(?:Another (?:Claude )?session sent a message:\s*)?<agent-message(?:\s+[^>]*)?>([\s\S]*?)(?:<\/agent-message>\s*)?$/i
const CONTEXT_BLOCK = /^\s*<agentistics-context>[\s\S]*<\/agentistics-context>\s*$/i

function unwrapAgentMessage(text: string): string | null {
  const match = AGENT_MESSAGE.exec(text)
  if (!match) return null
  // Unclosed is only a hand-back when no closing tag exists at all: a closed wrapper followed by more
  // text is the person quoting a relay, and stays theirs.
  if (/<\/agent-message>/i.test(match[1]!)) return null
  return match[1]!.trim()
}

// Before the producer added a header, these prompts were stored as ordinary user turns.
const LEGACY_CHECKIN = /^\s*(?:Faça o check-in da liderança agora\.|Run the leadership check-in now\.)/

/** The no-questions notice as it was typed before it wore a header; it is still in old transcripts. */
const LEGACY_NOQ = /^\s*\[agentistics · no-questions\] (Autonomous session \S+ needs you:[\s\S]*)$/

/** The harness's own "Session renamed to: X" acknowledgement. The typed `/rename` already draws ONE
 *  "Session renamed" line, so this echo must never become a second one (a bubble named after the harness). */
export function isRenameEcho(text: string): boolean {
  return /^\s*(?:<local-command-stdout>\s*)?Session renamed to:[^\n<]*(?:<\/local-command-stdout>)?\s*$/i.test(text)
}

export function parseSystemEvent(raw: string): SystemEvent | null {
  const text = unwrapAllPasted(raw)
  if (CONTEXT_BLOCK.test(text)) {
    const handoff = /handoff|passagem|predecessor|successor/i.test(text)
    return { kind: 'notice', label: handoff ? 'handoff' : 'context', body: '' }
  }
  const queued = splitQueuedNotices(text)
  if (queued) return { kind: 'queued-notices', label: String(queued.count), body: queued.block.split('\n').slice(1, -1).map(l => l.replace(/^- \[from session [^\]]*\] /, '- ')).join('\n') }
  const agentBody = unwrapAgentMessage(text)
  const normalized = agentBody ?? text
  const h = parseInjectedHeader(agentBody ?? raw)
  if (!h) {
    if (agentBody !== null) return { kind: 'session-note', label: 'agent', body: agentBody }
    const invocation = slashInvocation(normalized)
    if (invocation?.command === '/rename' && invocation.args && !/[\r\n]/.test(invocation.args)) {
      return { kind: 'rename', body: invocation.args }
    }
    // Match the entire historical producer output, never a mention of its marker in typed prose.
    if ((['leader', 'worker', null] as const).some(role =>
      normalized.trim() === `[agentistics] your role is now ${role ? role.toUpperCase() : 'AUTO'} — ${roleLine(role)}`,
    )) return { kind: 'role', body: normalized.trim() }
    const noq = LEGACY_NOQ.exec(normalized)
    if (noq) return { kind: 'notice', label: 'no-questions', body: noq[1]!.trim() }
    return LEGACY_CHECKIN.test(normalized) ? { kind: 'checkin', body: normalized } : null
  }
  const { kind: what, body } = h
  if (h.origin === 'agentistics') {
    if (what === 'surface' && agentBody === null) return null
    if (what === 'role') return { kind: 'role', body }
    if (what === 'check-in') return { kind: 'checkin', body }
    if (what === 'away') return { kind: /autonomous mode is now OFF/i.test(body) ? 'away-off' : 'away', body }
    if (what === 'question') return { kind: 'question', body }
    if (what === 'relay') return { kind: 'relay', body }
    // Fail closed: a header nobody listed is still agentistics talking, never the person.
    return { kind: 'notice', label: what, body }
  }
  // A flow's nudge is the flow talking — a system card, never the person's bubble.
  if (h.origin === 'flow') return { kind: 'flow', flow: h.flow!, label: what, body }
  if (what === 'handback' || what === 'block') return { kind: what, sender: h.sender, body }
  if (what === 'question') return { kind: 'session-question', sender: h.sender, body }
  // `notice — no reply needed`: an FYI from another session (a leader handover, an id change) — never a delivery.
  // The instruction line is for the receiving model (where its reaction goes), not for the person.
  if (/^notice\b/.test(what)) return { kind: 'session-notice', sender: h.sender, body: stripNoticeInstruction(body) }
  return { kind: 'session-note', sender: h.sender, label: what, body }
}

/**
 * What each notice from another session set off: notice turn index → the assistant turns after it, up to the
 * next user turn. That reaction is not a reply to the person, so the chat draws it INSIDE the notice card
 * (open to read it) and nowhere in the flow.
 */
export function noticeReactions(turns: readonly { role: 'user' | 'assistant'; text: string }[]): Map<number, number[]> {
  const out = new Map<number, number[]>()
  let notice: number | null = null
  turns.forEach((t, i) => {
    if (t.role === 'user') { notice = parseSystemEvent(t.text)?.kind === 'session-notice' ? i : null; return }
    if (notice === null) return
    const list = out.get(notice)
    if (list) list.push(i)
    else out.set(notice, [i])
  })
  return out
}

/** Session titles are shown without the role prefix used by the sidebar. */
export function systemEventTitle(title?: string): string | undefined {
  return title?.replace(/^\[\s*(?:LÍDER|LEADER)\s*\]\s*-\s*/i, '').trim() || undefined
}

/** Resolve against all fleet rows, including ended sessions; never guess an ambiguous prefix. */
export function systemEventSender<T extends { id: string; conversationId?: string }>(rows: readonly T[], id: string): T | undefined {
  const exact = rows.find(row => row.id === id || row.conversationId === id)
  if (exact) return exact
  const matches = rows.filter(row => row.id.startsWith(id) || row.conversationId?.startsWith(id))
  return matches.length === 1 ? matches[0] : undefined
}

/** The one short localized line. Unknown senders are omitted, never shown as raw ids. */
export function systemEventLine(e: SystemEvent, pt: boolean, who?: string): string {
  const title = systemEventTitle(who)
  const suffix = title ? ` · ${title}` : ''
  switch (e.kind) {
    case 'rename': return pt ? `Sessão renomeada para “${e.body}”` : `Session renamed to “${e.body}”`
    case 'role': return pt ? 'Papel da sessão atualizado' : 'Session role updated'
    case 'checkin': return pt ? 'Check-in da liderança · sistema' : 'Leadership check-in · system'
    case 'away-off': return pt ? 'Modo autônomo desligado nesta sessão' : 'Autonomous mode turned off for this session'
    case 'away': return pt ? 'Modo autônomo atualizado' : 'Autonomous mode updated'
    case 'question': return pt ? 'Dica de passagem de contexto' : 'Context hand-off hint'
    case 'handback': return (pt ? 'Tarefa entregue' : 'Task handed back') + suffix
    case 'block': return (pt ? 'Sessão bloqueada' : 'Session blocked') + suffix
    case 'session-question': return (pt ? 'Pergunta de uma sessão' : 'Question from a session') + suffix
    case 'session-notice': return (pt ? 'Aviso' : 'Notice') + suffix
    case 'queued-notices': return `${pt ? 'Avisos enfileirados' : 'Queued notices'} · ${e.label}`
    case 'passagem': return pt ? `Passagem de ${title ?? 'outra sessão'}` : `Handoff from ${title ?? 'another session'}`
    case 'brief': return pt ? `Brief de ${title ?? 'outra sessão'}` : `Brief from ${title ?? 'another session'}`
    case 'relay': return pt ? 'Mensagem encaminhada da sessão anterior' : 'Forwarded from the previous session'
    case 'notice':
      if (e.label === 'handoff') return pt ? 'Passagem de bastão · sistema' : 'Handoff context · system'
      if (e.label === 'context') return pt ? 'Contexto do agentistics · sistema' : 'agentistics context · system'
      if (e.label === 'no-questions') return pt ? 'Modo autônomo · aviso do sistema' : 'Autonomous mode · system notice'
      return pt ? `Aviso do agentistics (${e.label ?? 'aviso'})` : `agentistics notice (${e.label ?? 'notice'})`
    case 'flow': return pt ? `Fluxo ${e.flow ?? ''} · ${e.label ?? 'aviso'}` : `Flow ${e.flow ?? ''} · ${e.label ?? 'notice'}`
    case 'session-note':
      if (e.label === 'agent') return pt ? 'Mensagem de outro agente' : 'Message from another agent'
      return (pt ? `Mensagem de uma sessão (${e.label ?? 'mensagem'})` : `Message from a session (${e.label ?? 'message'})`) + suffix
  }
}

/** The two kinds whose card names the opening session in its own label ("Passagem de <title>"). */
export function isPromptOriginEvent(e: SystemEvent): boolean {
  return e.kind === 'passagem' || e.kind === 'brief'
}

/**
 * The first prompt of a session that another VERIFIED agentop session opened (`ManagedSession.promptOrigin`,
 * recorded by the server). Only the FIRST ordinary person-turn can be it: the same words typed by the owner
 * later are another turn and stay their bubble. Returns the turn index and the card to draw, or null.
 */
export function promptOriginTurn(
  origin: PromptOrigin | undefined,
  turns: readonly { role: 'user' | 'assistant'; text: string; system?: string | undefined }[],
): { index: number; event: SystemEvent } | null {
  if (!origin) return null
  // A harness note (Codex's `# AGENTS.md instructions`, an environment block) arrives as a `system` user turn
  // BEFORE the prompt: it is not a person's turn, so it is skipped, never taken for "the first one".
  const index = turns.findIndex(t => t.role === 'user' && !t.system && parseSystemEvent(t.text) === null)
  if (index < 0 || !promptOriginMatches(origin, turns[index]!.text)) return null
  return { index, event: { kind: origin.kind === 'handoff' ? 'passagem' : 'brief', sender: origin.from, body: turns[index]!.text } }
}

/** A surface submits the person's text with optional leading bracketed instructions. */
export function surfaceTurnText(raw: string): string | null {
  const h = parseInjectedHeader(raw)
  if (h?.origin !== 'agentistics' || h.kind !== 'surface') return null
  let body = h.body.trim()
  while (body.startsWith('[')) {
    let depth = 0, end = -1
    for (let i = 0; i < body.length; i++) {
      if (body[i] === '[') depth++
      if (body[i] === ']' && --depth === 0) { end = i; break }
    }
    if (end < 0) break
    body = body.slice(end + 1).trimStart()
  }
  return body
}
