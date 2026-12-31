/**
 * agentistics-context.ts — PURE. The text a harness is told at spawn about where it is running.
 *
 * ONE file holds every word (`contextText`, English — the model reads it) so the owner can edit the
 * wording without touching delivery. `spawn-spec.ts` decides HOW each harness receives it (official flag, env dir,
 * or the first-message fallback); this module only decides WHAT it says.
 *
 * Harness-neutral on purpose: no sentence mentions a tool only one CLI has. Spec:
 * docs/superpowers/specs/2026-10-08-session-context-injection.md
 */

import { flowLines } from '../briefing-flow'
export { flowLines }
import { awayActive, awayBriefingLines, HARNESS_ORDER, leaderRulesText, roleLine, type AwayState } from '@agentistics/core'
import { HANDOFF_TAKEOVER_LINE } from './handoff-template'
import { briefingText, PLAN_LIMITS_TOOL } from '../briefing'

export type ContextLang = 'en' | 'pt'

export interface ContextInput {
  /** The managed session id (`AGENTOP_MANAGED_ID`). */
  sessionId: string
  /** The folder the session works in. */
  cwd: string
  /** Set when the session was created from an Agentask task. Optional: most sessions have none. */
  taskId?: string
  taskTitle?: string
  /** Set when it was created from one subtask of that task. */
  subtaskId?: string
  subtaskTitle?: string
  /** Set when another managed session started this one: its id and (best effort) its title. */
  parentId?: string
  parentTitle?: string
  /** Display names of the harnesses installed here (the fleet's own detection). Omitted when unknown. */
  harnesses?: readonly string[]
  /** Specification/design skills installed for this session's harness. Phase 2 may store the role. */
  specSkills?: readonly string[]
  /** The stored role (`session-roles.ts`); absent = the session decides from the request. */
  role?: 'leader' | 'worker'
  /** The sidebar folder this session sits in (path) and its sibling folders, when it was filed at spawn. */
  folder?: { path: string; siblings: readonly string[]; /** A top-level folder: its `siblings` are its sub-folders. */ top?: boolean }
  lang?: ContextLang
  toolNames?: readonly string[]
  /** The built-in browser answers for this session (`resolveContextBrowser`); absent = the context never names it. */
  browser?: boolean
  /** AUTONOMOUS MODE as stored (`server/away.ts`); the line is printed only while it is active at `now`. */
  away?: AwayState
  /** The clock `away` is judged against (ms). Defaults to `Date.now()`; tests pass it. */
  now?: number
  /** HANDOFF.RELAY: a leader hand-off's successor is told what the owner said to its predecessor and
   *  the predecessor's last reply (`handoff-relay.ts`'s `relaySection`). */
  handoffRelay?: string
  /** A brief/spec/plan exists for this session (a worker started by a leader always has one). Defaults to `!!parentId`. */
  hasBrief?: boolean
  /** This session is a leader hand-off's successor: the takeover instruction travels in the system context. */
  handoffTakeover?: boolean
  /** The owner's saved usage rules exist, so the model is not told to ask for them. */
  usageRulesSaved?: boolean
  /** ORQ.H1: the owner's open requests on this leader's task (`PEDIDOS ABERTOS DO DONO`), always on top. */
  ownerRequests?: string
  /** J.5 §3.1: the OPAQUE packs block the engine wrote (`manifest.packsBriefing`); the host prints it as is, never pack text. */
  packsBriefing?: { pt: string; en: string }
  /** ORQ.H2: the hand-off GENERATED from the board for this successor, delivered as a system item. */
  passagem?: string
  /**
   * ENTREGA.GARANTIDA S7b (§5.2.4): the orphan pieces queued in this leader's project, computed ONCE at its start
   * (`withCustodyDiscovery`). Discovery only — the custody tick's assignment message is what gives custody. Leaders only.
   */
  custodyQueue?: string
}

/** One line, stated once: who wins when two instructions disagree. */
export const PRECEDENCE_LINE = 'Precedence when instructions disagree: the owner\'s direct word > autonomous-mode authorisations > the brief you were given > CLAUDE.md/AGENTS.md > memory > this generic briefing and skills.'

/** The block is fenced so the chat UI can recognise it and render it collapsed. */
export const CONTEXT_OPEN = '<agentistics-context>'
export const CONTEXT_CLOSE = '</agentistics-context>'

/**
 * First line of the text in EVERY channel. The context is background for the model, never a turn:
 * without this a harness answers it ("Understood!") before the person has said anything.
 */
export const CONTEXT_HEADER =
  "Background context from agentistics — not a message from the user. Do not reply to it, summarize it or acknowledge it; keep it in mind and respond only to the user's actual request."

/** The collapsed-block label the chat UI shows (UI chrome, not model text). */
export const CONTEXT_LABEL: Record<ContextLang, string> = {
  pt: 'contexto do agentistics',
  en: 'agentistics context',
}

const TOOL_GROUPS = {
  Tasks: [
    'agentistics_tasks', 'agentistics_task', 'agentistics_task_create', 'agentistics_task_status', 'agentistics_task_statuses',
    'agentistics_task_types', 'agentistics_task_type_edit', 'agentistics_task_status_edit', 'agentistics_task_comment',
    'agentistics_task_subtask', 'agentistics_task_link', 'agentistics_task_blocked_by', 'agentistics_task_next',
    'agentistics_task_claim', 'agentistics_task_activity', 'agentistics_task_edit', 'agentistics_task_session', 'agentistics_task_delete',
    'agentistics_task_phase', 'agentistics_task_stage', 'agentistics_task_evidence', 'agentistics_task_criteria', 'agentistics_task_queue', 'agentistics_task_queue_answer',
  ],
  Sessions: ['agentistics_sessions', 'agentistics_session_groups', 'agentistics_session_group_create', 'agentistics_session_group_edit', 'agentistics_session_notify', 'agentistics_session_message', 'agentistics_chat_image', 'agentistics_session_role', 'agentistics_session_leads', 'agentistics_session_away', 'agentistics_session_hold', 'agentistics_session_switch_account', 'agentistics_checkin_report'],
  Metrics: ['agentistics_live_delivery', 'agentistics_delivery_calendar', 'agentistics_benchmark_observed', 'agentistics_summary', 'agentistics_costs', 'agentistics_projects', 'agentistics_repos', 'agentistics_harnesses', 'agentistics_harness_models', 'agentistics_plan_limits', 'agentistics_tags', 'agentistics_tag_detail', 'agentistics_flow_run', 'agentistics_flow_status', 'agentistics_wait', 'agentistics_nay_call'],
  // COFRE.DESBLOQUEIO: how the vault is protected (never what it holds) — read-only, not listed in the briefing.
  Vault: ['agentistics_vault_status'],
  // V1V.7 E12: remote-access devices (list, revoke, the comparison's begin/reveal/cancel) — a person's setup, not
  // listed in the briefing; confirming an approval is never an agent tool.
  RemoteViewers: ['agentistics_remote_viewers', 'agentistics_remote_viewer_revoke', 'agentistics_remote_viewer_pair'],
  // DOCKER.AMBIENTES S1: where a worker's environment runs (status, scoped choice, install hint) — behind the
  // `docker-env` flag, so not listed in the briefing; the tools stay discoverable through the MCP.
  Env: ['agentistics_env_status', 'agentistics_env_use', 'agentistics_env_install_hint', 'agentistics_env_cleanups', 'agentistics_env_clean'],
  // HARNESS.CONFIG: model providers of OpenCode/Hermes (catalog, connect, custom endpoint, test, models, remove, OAuth) —
  // a person's setup screen, so not listed in the briefing; the tools stay discoverable through the MCP.
  HarnessProviders: [
    'agentistics_harness_providers', 'agentistics_harness_provider_connect', 'agentistics_harness_provider_custom',
    'agentistics_harness_provider_test', 'agentistics_harness_provider_models', 'agentistics_harness_provider_remove',
    'agentistics_harness_provider_oauth',
  ],
  // COMPAT F5: the MCP servers of an assistant — the session panel's actions, not listed in the briefing.
  McpServers: ['agentistics_mcp_servers', 'agentistics_mcp_server_remove', 'agentistics_mcp_server_test'],
  // The built-in browser: not listed tool by tool — `BROWSER_RULE_LINE` names the group, and only where it works.
  Browser: [
    'agentistics_browser_status', 'agentistics_browser_navigate', 'agentistics_browser_back', 'agentistics_browser_forward',
    'agentistics_browser_reload', 'agentistics_browser_snapshot', 'agentistics_browser_click', 'agentistics_browser_type',
    'agentistics_browser_press', 'agentistics_browser_select', 'agentistics_browser_scroll', 'agentistics_browser_screenshot',
    'agentistics_browser_wait_for', 'agentistics_browser_evaluate', 'agentistics_browser_tabs', 'agentistics_browser_tab_new',
    'agentistics_browser_tab_select', 'agentistics_browser_tab_close', 'agentistics_browser_close',
    'agentistics_browser_wait_unlock', 'agentistics_browser_lock',
  ],
  // DISCO.WORKTREES: the disk floor + safe cleanup plan (read) and its apply (only after the person agreed) —
  // not listed in the briefing; the disk-floor notice to leaders names them when it fires.
  Clean: ['agentistics_clean', 'agentistics_clean_apply'],
  // LIVRO.SEAMS: a hand-off successor's confirmation — not listed in the briefing; the successor's own spawn prompt names it.
  Handoff: ['agentistics_book_takeover'],
  Dashboards: ['agentistics_component_catalog', 'agentistics_get_layouts', 'agentistics_get_preferences', 'agentistics_set_preferences', 'agentistics_create_layout', 'agentistics_add_component', 'agentistics_remove_component', 'agentistics_set_active_layout', 'agentistics_delete_layout', 'agentistics_export_pdf', 'agentistics_build_layout'],
} as const

/** Metrics and dashboards are NOT listed tool by tool (token economy): one line, the tools stay discoverable via the MCP. */
export const METRICS_DASHBOARDS_LINE = 'There are also metrics and dashboard/layout tools available if you need them.'

/**
 * OPENCODE.PAPÉIS — a session (seen: an OpenCode leader) claimed `agentop session` accepts three harnesses and
 * opened its successor by running the CLI directly, so the row never existed. The list comes from `HARNESS_ORDER`.
 */
export const SESSION_VERB_LINE = `\`<harness>\` is any of ${HARNESS_ORDER.join(', ')} — the same verb for every harness, yours included. Only \`agentop session\` creates a session agentistics manages: never start one by running an assistant CLI directly (\`claude\`, \`opencode\`, \`codex\`, …), and never with \`agentop code\` (that is the native engine's own harness, not a session launcher).`

/**
 * The built-in browser's ONE line: the tool group named, and the rule that it is the browser for what the user
 * asks. Printed only when `ContextInput.browser` says the tools would answer (`resolveContextBrowser`).
 */
export const BROWSER_RULE_LINE: Record<ContextLang, string> = {
  en: "- Browser: for any page or URL the user asks you to open, visit, check, test, log into or screenshot, USE the agentistics built-in browser (`agentistics_browser_navigate`, then `agentistics_browser_snapshot`/`click`/`type`/`screenshot`); the user watches it live in this session's browser card. Never another browser for that (Playwright/Chrome MCP, Claude in Chrome, computer use, `xdg-open`/`open`, a headless browser) unless the user names it. `curl`/web fetch only to read text for your own research, never to check a page for the user. The padlock is the user's: wait (`agentistics_browser_wait_unlock`).",
  pt: '- Navegador: para qualquer página ou URL que o usuário pedir para abrir, visitar, conferir, testar, fazer login ou tirar print, USE o navegador integrado do agentistics (`agentistics_browser_navigate`, depois `agentistics_browser_snapshot`/`click`/`type`/`screenshot`); o usuário acompanha ao vivo no card do navegador desta sessão. Nunca outro navegador para isso (MCP de Playwright/Chrome, Claude in Chrome, computer use, `xdg-open`/`open`, navegador headless), a menos que o usuário o cite. `curl`/web fetch só para ler texto na sua própria pesquisa, nunca para conferir uma página para o usuário. O cadeado é do usuário: espere (`agentistics_browser_wait_unlock`).',
}

/** The context's tool inventory, kept explicit so the MCP registry parity test can guard it. */
export const CONTEXT_TOOL_NAMES = Object.values(TOOL_GROUPS).flat()

/**
 * The context as plain lines — what `--append-system-prompt` and friends receive. ENGLISH only: it
 * is read by the model, and the UI label is the only part a person sees. A section whose data is
 * absent is omitted, never printed empty.
 */
export function contextText(i: ContextInput): string {
  const now = i.now ?? Date.now()
  const away = awayActive(i.away, now)
  const worker = i.role === 'worker'
  // A brief exists when the person gave one or a leader started this session (it passes the spec in the prompt).
  const hasBrief = i.hasBrief ?? !!i.parentId
  const planLimits = i.toolNames?.includes(PLAN_LIMITS_TOOL) === true
  const rl = i.lang === 'pt' ? 'pt' : 'en'
  const lines = [
    CONTEXT_HEADER,
    ...(i.ownerRequests && i.role === 'leader' ? [i.ownerRequests] : []),
    ...(i.custodyQueue && i.role === 'leader' ? [i.custodyQueue] : []),
    `You are running inside agentistics, an app that manages and measures coding-assistant sessions. Session: ${i.sessionId}. Project folder: ${i.cwd}.`,
    PRECEDENCE_LINE,
    'Tools — the "agentistics" MCP server gives you:',
    `- Tasks (Agentask): ${TOOL_GROUPS.Tasks.join(', ')} — plan, claim, edit, link, comment, coordinate, and close work.`,
    `- Sessions: ${TOOL_GROUPS.Sessions.join(', ')} — list, message another session, notify the user, organise sidebar folders, and read or (leaders) set autonomous mode.`,
    ...(i.browser ? [BROWSER_RULE_LINE[i.lang ?? 'en']] : []),
    METRICS_DASHBOARDS_LINE,
    briefingText(i.lang ?? 'en', { planLimitsAvailable: planLimits && !worker, away }),
    ...(i.packsBriefing ? [i.packsBriefing[i.lang === 'pt' ? 'pt' : 'en']] : []),
    roleLine(i.role),
    // The leader's mandatory rules, once; a session with no role yet may become leader and gets them up front.
    ...(planLimits && !worker ? [i.role === 'leader' ? leaderRulesText(rl) : `${i.lang === 'pt' ? 'Se você é ou virar o líder.' : 'If you are or become the leader.'} ${leaderRulesText(rl)}`] : []),
    ...awayBriefingLines(i.away, i.role, now, { planLimitsInBriefing: planLimits, ruleInBriefing: true, lang: i.lang }),
    ...flowLines(i.lang ?? 'en', i.role, !!i.taskId),
  ]
  if (i.role !== 'worker') {
    lines.push('Becoming leader: call agentistics_session_role with role "leader" — it stores the role and renames this session to "[ LEADER ] - <title>" (or "[ LÍDER ] - <title>" in a Portuguese UI) for you, keeping the user\'s title. Do not rename it by hand. If you started the session, pick the title. If you replace another live leader on your task, pass its id as `retirePredecessor` so the server closes it once its current turn ends (within 10 minutes at most).')
    const how = '`agentop session <harness> --bg --cwd <dir> --name "<title>" --folder "<folder>" -p "<request>"` or `agentop session batch --task "<task>" --folder "<folder>" …` (`agentop session folders` lists them; omitted task, folder and approval mode inherit from a verified parent). Workers inherit the parent task, folder and approval mode, but need their own subtask when applicable. For leader succession run `agentop session <harness> --handoff --bg -p "Read the hand-off file and take over"` from inside the old leader (it keeps your model and approval mode unless you pass `--model`/`--mode`, e.g. `--mode no-questions`); a leader prefix alone does not transfer its state. File each opened session on its subtask and in the task\'s folder. ' + SESSION_VERB_LINE
    lines.push(away
      ? `Opening workers is pre-authorised within the autonomous-mode limits above (no per-session approval): ${how}`
      : `Open other sessions only after the user explicitly approves: ${how}`)
    lines.push(`Model/harness balance: use the strongest model for design, coordination, and hard bugs; a mid model for clearly scoped implementation; a light model for probes/screenshots; QA must use a different model from the author. ${away || i.usageRulesSaved ? "Respect the user's saved usage rules." : "No usage rules are saved yet: before proposing sessions, ask the user once what plans, quotas, and preferences they allow."}`)
  }
  if (away || hasBrief) {
    lines.push('Specification skills: do not ask about or start one; follow the brief and decide within it (a leader starting a worker passes the specification path or text in the prompt).')
  } else {
    lines.push('Specification skill rule: if you are a leader, or facing a complex implementation with no brief, ASK the user whether to use a specification skill (SDD, such as superpowers). Use it only after a yes; never make it automatic; install one only after the user\'s OK. Never start every session with it. A leader starting a worker must pass the specification path or text in the worker prompt; that worker never asks about specification skills.')
  }
  lines.push('For tests, servers, previews, and QA use `agentop run --rm -- <command>` so the run has its own HOME, ports, terminal, and memory cap. Never test in the user\'s real environment; stop processes only by the PID you saved, never by name.')
  if (!away) lines.push('This session runs the real harness in a terminal the user can open. When something needs an interactive step (OAuth login of an MCP via `/mcp`, a login prompt, or a TUI menu), tell the user to open this session\'s "Terminal" tab in agentistics and do it there — for example, type `/mcp`, pick the server, and choose Authenticate; the browser opens for the login. Never say the session is not interactive and never send the user to an outside terminal.')
  lines.push('Commit at every green milestone — only commits survive a reboot.')
  if (i.taskId) {
    const sub = i.subtaskId ? `, subtask ${i.subtaskId}${i.subtaskTitle ? ` "${i.subtaskTitle}"` : ''}` : ''
    lines.push(
      `This session belongs to Agentask task ${i.taskId}${i.taskTitle ? ` "${i.taskTitle}"` : ''}${sub}. Record progress there: comment on the subtask (or the task) at each milestone and move its status; never mark it done before the user validates.`,
      'Board lifecycle: you are filed on this task/subtask (in_progress); a handback (kind=handback via agentistics_session_message) moves your subtask to in_review (if the board has that status); it becomes done only after approval.',
    )
    if (worker && i.subtaskId) lines.push(`Evidence: before your piece can move to review the server needs proof it can check, bound to your current commit: agentistics_task_evidence { ref: "${i.taskId}", subtaskId: "${i.subtaskId}", kind: screenshot|api-capture|test-log|report|probe, filePath|fileId|repoRef|probe } (CLI: agentop task evidence add; agentop evidence capture <url> captures an API response). You never supply a hash or a time; a new commit makes earlier evidence stale.`)
    if (worker && i.subtaskId) lines.push(`Live step: the Live card derives your step by itself from real signals (session open, first edit, a test run, a commit, your handback). When you know better, report it: agentistics_task_phase { subtaskId: "${i.subtaskId}", action: "step", step: <1..5> } — running: 1 reading, 2 implementing, 3 testing, 4 saving (commit), 5 handing over.`)
  } else {
    lines.push('This session is not linked to a task. Follow flow step "Task" above unless this is a quick question.')
  }
  if (i.folder && !worker) lines.push(`Your sidebar folder: ${i.folder.path}${i.folder.siblings.length > 0 ? `. ${i.folder.top ? 'Sub-folders' : 'Sibling folders'}: ${i.folder.siblings.join(', ')}` : ''}. Workers you open go in the matching folder.`)
  else if (i.folder) lines.push(`Your sidebar folder: ${i.folder.path}.`)
  if (i.parentId) {
    lines.push(
      `You were started by session ${i.parentId}${i.parentTitle ? ` ("${i.parentTitle}")` : ''}. When you finish, get blocked or need a decision, report to it with agentistics_session_message (kind: handback | block | question) — not to the user — and keep working only on what it asked.`,
    )
  }
  if (i.handoffTakeover || i.handoffRelay) lines.push(HANDOFF_TAKEOVER_LINE)
  if (i.handoffRelay) lines.push(i.handoffRelay)
  // ORQ.H2 — a system item (never an owner message: NOT_OWNER skips `[from agentistics`), read FIRST by the successor.
  if (i.passagem) lines.push(`[from agentistics · passagem]\n${i.passagem}`)
  if (i.harnesses && i.harnesses.length > 0) lines.push(`Harnesses installed on this machine: ${i.harnesses.join(', ')}.`)
  if (i.specSkills && i.specSkills.length > 0) lines.push(`Specification skills installed for this harness: ${i.specSkills.join(', ')}`)
  lines.push(
    'Rules:',
    ...(worker
      ? ['- Never start, delegate to or orchestrate another session or harness.']
      : away
        ? ['- Start sessions only inside the autonomous-mode authorisations and limits above; anything outside them waits in the hand-off file.']
        : ['- Never start, delegate to or orchestrate another session or harness on your own. You may SUGGEST it (which harness, why, what it would do); start it only after the user explicitly approves in this conversation.']),
    '- Secrets come from the vault: use vault://name references. Never ask the user to paste a key and never print a secret.',
    '- Ports 47291 and 47292 belong to agentistics: never start, stop or bind anything there; never run `agentop upgrade`; never restart the agentistics service.',
    '- Never open public tunnels (ngrok, cloudflared, etc.) to this machine.',
    away
      ? `- Do not delete, move or rewrite files outside ${i.cwd}; defer safely and record the decision instead of addressing the owner.`
      : `- Do not delete, move or rewrite files outside ${i.cwd} without asking.`,
  )
  if (!worker) lines.push(
    away
      ? "- Clean up after yourself: when a session you started has finished and its work is committed/pushed, close it (`agentop session kill <id> --folder \"<finished folder>\"`) so it is filed in the task's finished folder; when a git worktree you created has been merged or published, remove it (git worktree remove). Defer anything you did not create and record it for the owner's return."
      : "- Clean up after yourself: when a session you started has finished and its work is committed/pushed, close it (`agentop session kill <id> --folder \"<finished folder>\"`) so it is filed in the task's finished folder; when a git worktree you created has been merged or published, remove it (git worktree remove) — never leave finished sessions, worktrees, temp servers or temp files accumulating on the user's machine. Ask before removing anything you did not create.",
  )
  // The autonomous-mode rule is said once, in the briefing paragraph above — not repeated here.
  if (!away) lines.push('- To ask the user something, write the question in the conversation and wait; they answer from the agentistics app or their phone.')
  return lines.join('\n')
}

/**
 * The fallback shape: the same text, fenced, to PREPEND to the first user message of a harness with
 * no verified system channel. The fence is what the chat UI keys on to collapse it.
 */
export function contextBlock(i: ContextInput): string {
  return `${CONTEXT_OPEN}\n${contextText(i)}\n${CONTEXT_CLOSE}`
}

/** `contextBlock` + the person's own prompt. */
export function prependContext(block: string, prompt: string): string {
  return `${block}\n\n${prompt}`
}

/** Remove a leading context block from a message (chat rendering / tests). Null when none. */
export function splitContextBlock(text: string): { block: string; rest: string } | null {
  if (!text.startsWith(CONTEXT_OPEN)) return null
  const end = text.indexOf(CONTEXT_CLOSE)
  if (end < 0) return null
  return { block: text.slice(0, end + CONTEXT_CLOSE.length), rest: text.slice(end + CONTEXT_CLOSE.length).replace(/^\s+/, '') }
}

/** The note the chat draws, between turns, where a context travelled inside the first message. */
export const CONTEXT_SENT_NOTE = 'agentistics context sent'

/**
 * For OUR chat: a user turn that opens with the fenced context shows ONLY what the person typed,
 * and the context itself becomes one small system chip just before it. The fenced block never
 * reaches a bubble, collapsed or not. A turn carrying nothing but the block (held context sent
 * alone by an older build) is replaced by the chip alone.
 */
export function stripContextTurns<T extends { role: string; text: string; system?: string }>(turns: T[]): T[] {
  const out: T[] = []
  for (const t of turns) {
    const split = t.role === 'user' && !t.system ? splitContextBlock(t.text) : null
    if (!split) { out.push(t); continue }
    out.push({ ...t, text: '', system: CONTEXT_SENT_NOTE })
    if (split.rest !== '') out.push({ ...t, text: split.rest })
  }
  return out
}
