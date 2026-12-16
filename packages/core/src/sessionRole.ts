/**
 * sessionRole.ts — PURE. What a session's ROLE is and how it shows in the session's title.
 *
 * The role is stored by the server (`server/sessions/session-roles.ts`); this module holds the words
 * and the title arithmetic so the web, the MCP door and the spawn briefing cannot disagree. A leader
 * wears a title prefix ("[ LEADER ] - …" / "[ LÍDER ] - …"); a worker or an automatic session wears none.
 */

export type SessionRole = 'leader' | 'worker'
/** What a caller may ask for: `auto` clears the stored role. */
export type SessionRoleRequest = SessionRole | 'auto'
export type RoleLang = 'en' | 'pt'

/**
 * Who set a stored role: the person (`manual`, also what an entry with no origin means), the session
 * itself (`auto`), or a leader session that set it for a child (`{ leader: <managed session id> }`).
 */
export type RoleOrigin = 'manual' | 'auto' | { leader: string }

export function parseRoleOrigin(v: unknown): RoleOrigin | undefined {
  if (v === 'manual' || v === 'auto') return v
  if (v && typeof v === 'object' && typeof (v as { leader?: unknown }).leader === 'string' && (v as { leader: string }).leader !== '') {
    return { leader: (v as { leader: string }).leader }
  }
  return undefined
}

export const isSessionRole = (v: unknown): v is SessionRole => v === 'leader' || v === 'worker'
export const isSessionRoleRequest = (v: unknown): v is SessionRoleRequest => isSessionRole(v) || v === 'auto'

/** Either language's prefix, with or without accent, whatever the spacing — what a rename by hand leaves. */
const PREFIX_RE = /^\s*\[\s*(?:LEADER|L[ÍI]DER)\s*\]\s*(?:[-–—:]\s*)?/i

export const rolePrefix = (lang: RoleLang): string => (lang === 'pt' ? '[ LÍDER ] - ' : '[ LEADER ] - ')

/** The title without any leader prefix (every spelling, repeated ones included). */
export function stripRolePrefix(title: string): string {
  let t = title
  // No pass limit: each pass removes at least the `[` so it terminates, and a capped loop left the Nth prefix standing (a remote title made a leader).
  while (PREFIX_RE.test(t)) t = t.replace(PREFIX_RE, '')
  return t.trim()
}

export const hasRolePrefix = (title: string): boolean => PREFIX_RE.test(title)

/** The title a session should carry for `role`. Idempotent: applying it twice changes nothing. */
export function titleForRole(title: string, role: SessionRole | null | undefined, lang: RoleLang): string {
  const base = stripRolePrefix(title)
  if (role !== 'leader') return base
  return base === '' ? rolePrefix(lang).trimEnd().replace(/\s*-$/, '') : `${rolePrefix(lang)}${base}`
}

/**
 * The leader's mandatory rules, the ONE source for every harness: the spawn context (every delivery
 * fit), the role change note and the installed hand-offs skill all print these. No double quotes and no
 * newlines: the text travels through TOML/JSON-escaped argv.
 */
export const LEADER_RULE_ITEMS = [
  { id: 'plan-limits', text: 'Before opening a worker, read agentistics_plan_limits and pick yourself a harness and account that have headroom; picking is your job, never a question for the owner.' },
  { id: 'open-command', text: 'A worker is a visible session: open it with `agentop session <harness> [--account <id>] --bg --cwd <dir> -p <request>` (or `agentop session batch`).' },
  { id: 'no-subagent', text: 'NEVER offer or use your harness own subagent or task tool as a substitute for opening a worker session: delivery work happens only in visible worker sessions.' },
  { id: 'no-account-ask', text: 'NEVER ask the owner to turn an account on for agents: when a start is refused, take another account or harness from the refusal message or from agentistics_plan_limits.' },
  { id: 'no-owner-ask', text: 'In autonomous or no-questions mode, never end a turn asking the owner which account, harness or alternative to use: decide, record it on the task, and go on.' },
  { id: 'qa', text: 'Have each delivery QA checked by a different model from its author.' },
  { id: 'handback', text: 'Close your work with a handback (agentistics_session_message, kind handback) to whoever started you, and require the same from every worker you open.' },
] as const

export const leaderRulesText = (): string => `Leader rules: ${LEADER_RULE_ITEMS.map(i => i.text).join(' ')}`

/** The mandatory items a delivered text lacks (empty = complete). Used by the per-harness eval. */
export const missingLeaderItems = (text: string): string[] =>
  LEADER_RULE_ITEMS.filter(i => !text.includes(i.text)).map(i => i.id)

/** The role line, plus the leader's mandatory rules when the role is leader. */
export const roleBrief = (role: SessionRole | null | undefined): string =>
  role === 'leader' ? `${roleLine(role)} ${leaderRulesText()}` : roleLine(role)

/** The one-line statement of a role — what the briefing prints and what the change note quotes. */
export function roleLine(role: SessionRole | null | undefined): string {
  if (role === 'leader') {
    return `Your role here: LEADER. You organise: break the request into Agentask tasks/subtasks, propose which sessions to open (harness + model each), follow them, have each delivery QA'd by a different model, and report to the user; do not implement big pieces yourself.`
  }
  if (role === 'worker') {
    return 'Your role here: WORKER. You implement one defined piece, test it, commit, and report to whoever started you (agentistics_session_message, kind handback); do not orchestrate other sessions.'
  }
  return 'Your role here: decide from the request. LEADER organises: break the request into Agentask tasks/subtasks, propose which sessions to open (harness + model each), follow them, have each delivery QA\'d by a different model, and report to the user; do not implement big pieces yourself. WORKER implements one defined piece, tests, commits, and reports to whoever started it. AUTO: one piece → worker; several fronts → leader; you may become leader if the work grows. Once you decide, record it by calling agentistics_session_role with role "worker" or role "leader" (the leader call also renames you); call it again if you change your mind.'
}

/** The background note delivered into a session whose role just changed. */
export function roleChangeNote(role: SessionRole | null): string {
  return `[from agentistics · role]\n[agentistics] your role is now ${role ? role.toUpperCase() : 'AUTO'} — ${roleBrief(role)}`
}
