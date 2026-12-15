/**
 * fleet-row.ts — PURE. One `ControlSession`, shaped into the row the WEB Sessions page draws, with
 * the verbs it may offer already decided.
 *
 * The decision is NOT made here. `sessionActions` (`@agentistics/tui/control/session-verbs`) is the one
 * answer to "what can this row take", and the cockpit resolves every keypress against it; this
 * module calls it and carries the result over the wire. A browser-side re-derivation would be a
 * second set of rules — the bug `task-reopen.ts` exists to have fixed once — and it would go wrong
 * in the one direction that costs work: offering `approve` on a numbered dialog belonging to a
 * harness with no verified way to pick, where the keystroke takes whichever row is highlighted.
 *
 * What IS decided here is narrower and belongs to the browser: which of those verbs a PAGE can
 * perform at all. `attach` hands a real terminal to a session and a browser has none, so the row
 * carries the command that does it instead of a button that cannot.
 */

import type { SessionConversationLink, SessionMode } from '@agentistics/core'
import { actionWords, sessionActions, type SessionAction } from '@agentistics/tui/control/session-verbs'
import type { ControlSession } from '@agentistics/tui/control/session-fleet'
import type { ControlStrings } from '@agentistics/tui/control/i18n'
import type { HarnessId } from '@agentistics/core'
import { isExternalRowId } from './external-continue'
import { SPAWN_SPECS } from './spawn-spec'
import { FORK_ACTION_HARNESSES } from './fork-capability'
import { packBadgeOf, type FleetPackBadge } from './pack-badge'

/**
 * Verbs the WEB cannot perform, whatever the row says.
 *
 * `attach` needs the tty the cockpit gives up to reach it; a browser tab has none, so it is offered
 * as a COMMAND to copy rather than as a button. The three selection-less verbs (`new`, `search`,
 * `group`) are chrome of the cockpit's own screen and are not per-row actions at all.
 */
const NOT_IN_BROWSER: ReadonlySet<SessionAction> = new Set<SessionAction>([
  'attach', 'new', 'search', 'group', 'reopenFell',
])
// `reopenFell` is in that set because it is not a PER-ROW verb — it acts on the group of sessions
// that fell together, which is a property of the fleet. It is reachable as its own action below.

/**
 * `interrupt` has no entry in the cockpit's `sessionActions` — the terminal answers it with the
 * Escape key inside an attached pane, so it never needed to be a listed verb there. The web has no
 * pane to press a key into, so the row carries it explicitly, offered exactly when it can work: on
 * a row agentop hosts that is measurably working.
 */
/** A NATIVE Agentistics row (`native-fleet.ts`) — the engine's session, not a pane. */
const isNativeRow = (v: Pick<ControlSession, 'harness'>): boolean => v.harness === 'agentistics'

/**
 * The two verbs only a NATIVE row takes: archive and delete. Offered only once the session has
 * ENDED (the engine refuses to delete a session with a run in progress, and archiving a live one
 * would hide it while it works), with that reason while it has not.
 */
function nativeStoreVerbs(v: ControlSession, s: ControlStrings): FleetVerb[] {
  const ended = v.state === 'closed'
  const off = ended ? {} : { reason: s.sessionsEndFirst }
  return [
    { action: 'archive' as SessionAction, label: s.sessionsArchive, enabled: ended, ...off },
    { action: 'delete' as SessionAction, label: s.sessionsDelete, enabled: ended, ...off },
  ]
}

function interruptVerb(v: ControlSession, s: ControlStrings): FleetVerb {
  // A native turn is stopped by the chat's own stop button, which knows the run id; the row has none.
  if (isNativeRow(v)) return { action: 'interrupt' as SessionAction, label: s.sessionsInterrupt, enabled: false, reason: s.sessionsNativeNote }
  const enabled = v.actionable && v.state === 'working'
  return {
    action: 'interrupt' as SessionAction,
    label: s.sessionsInterrupt,
    enabled,
    // The row's own reason, so a disabled control is never silently inert.
    ...(enabled ? {} : { reason: v.actionable ? s.sessionsInterruptIdle : s.sessionsExternalRow }),
  }
}

/**
 * F2.0b — "Open in terminal", offered ONLY on a row running over its harness's protocol right now.
 * Absent (not disabled) everywhere else: a pane session already is a terminal, and a refused verb on
 * every row would be noise. The server action still answers in a sentence when it cannot be done
 * (a harness with no resume by id), which the menu shows.
 */
function terminalVerb(s: ControlStrings): FleetVerb {
  return { action: 'terminal' as SessionAction, label: s.sessionsOpenTerminal, enabled: true }
}

/**
 * What the page may ask to be done to one row — a strict subset of the cockpit's verbs.
 *
 * It lives HERE, in the leaf, rather than beside its implementation in `fleet-web.ts`: `index.ts`
 * names this type to parse a request body, and `fleet-web.ts` reaches `cli-start.ts` and through it
 * Ink and React. The HTTP server must not name that module even in a type position — the two
 * handlers load it by dynamic import precisely so a machine that never opens the Sessions page
 * never pays for it, and naming it in an `import type` puts it back in the resolver's path.
 */
export type FleetActionId =
  | 'approve' | 'prompt' | 'rename' | 'note' | 'task' | 'kill' | 'resume' | 'forget'
  /**
   * Stop what the session is doing WITHOUT ending it.
   *
   * Its own verb rather than a flavour of `kill`, because they are opposites: `kill` destroys the
   * session, this one hands the turn back. The key is `Escape`, which is what `attention-rules.ts`
   * already records these CLIs printing while they work (`esc to interrupt`) — read from the
   * probed rules rather than assumed.
   */
  | 'interrupt'
  /**
   * F2.0b — "open in terminal" on a STRUCTURED session: end its protocol child and resume the same
   * conversation as a TUI under the same row (`backend.toTerminal`). Chat first; the terminal only
   * when the person asks for it. A session already in a terminal answers so, in a sentence.
   */
  | 'terminal'
  /** V-OPENCODE.2 — FORK the conversation into a NEW session through the protocol (`forkOf`); the original stays as it is. */
  | 'fork'
  /** FALLBACK.STRUCTURED — the inverse: a TUI row goes back to the structured (new) mode, same conversation. */
  | 'structured'
  /**
   * Advance the harness to its NEXT mode — `auto` → `manual` → `accept edits` → `plan` → back.
   *
   * It CYCLES rather than picking, because that is all the harness offers: one keystroke, no way to
   * jump to a named mode. Offering a menu of four would be a control that reaches three of them by
   * luck. See `mode-spec.ts`, which was driven against a live session to learn both the key and the
   * order.
   */
  | 'cycleMode'
  /** F4.D — set a structured session's mode DIRECTLY; `text` is one of the row's `modes` ids. */
  | 'setMode'
  /** 1.20 — switch a STRUCTURED session's model through its protocol; `text` is one of the row's `models` ids. */
  | 'setModel'
  /**
   * RESTORE the conversation to the point before one of the person's own prompts (`text` is that
   * prompt, `occurrence` which appearance counting from the latest) — the harness's OWN rewind,
   * driven by `backend.rewindTo`. See `claude-rewind.ts`.
   */
  | 'rewind'
  /** Submit the messages the harness is holding in its own queue NOW — `backend.sendQueuedNow`. */
  | 'sendNow'
  /**
   * The two that act on something other than one row, and carry no `id`.
   *
   * `reopenFell` takes back the group of sessions that fell together — a reboot, a laptop closed —
   * which the cockpit resolves through `task-reopen.ts` and which no caller may name for itself.
   * `deleteTask` removes a piece of work by NAME, which is why it is the one action here whose
   * subject comes from `text`.
   */
  | 'reopenFell' | 'deleteTask' | 'broadcast'
  /**
   * NATIVE-only (`native-fleet.ts`): file an ended native session away, or delete it. Only a native row
   * offers them — a pane session has no store of its own to archive or delete from — and both need
   * the session ENDED first, so neither can remove work that is still running. 
   */
  | 'archive' | 'delete'

export interface FleetActionRequest {
  messageId?: string
  /** The refused/unconfirmed message this one replaces (reopen/restore); its record is dropped from the server outbox. */
  supersedes?: string
  /** Explicit resend after checking an ambiguous pane delivery. Never set by an automatic retry. */
  retryDelivery?: boolean
  asTask?: import('@agentistics/core').ComposerTaskOptions
  id: string
  action: FleetActionId
  /** The text for `prompt`/`rename`/`note`/`task`. */
  text?: string
  /** The option NUMBER for `approve` on a numbered dialog. Never defaulted — see `answerSession`. */
  choice?: number
  /** For `approve` on a STRUCTURED multi-select question: every option ticked, sent as one answer. */
  choices?: number[]
  /** For `approve` on a multi-question form: move to the next/previous question instead of answering. */
  step?: 'next' | 'back'
  /** For `rewind`: which appearance of `text` among the person's prompts, 0 = the latest. */
  occurrence?: number
  /**
   * The rows a FLEET action acts on: which of the fallen to reopen, which sessions to broadcast to.
   *
   * It can only ever NARROW a set the server has already decided. `reopenFell` intersects it with
   * the group `planCrashGroup` computed here, and `broadcast` with the fleet's own live rows — so a
   * caller naming arbitrary ids reaches nothing that was not already going to be offered. That is
   * what makes a list safe to accept at all, and it is checked in `selectFell` / `planBroadcast`
   * rather than trusted from here.
   *
   * For `reopenFell`, ABSENT means the whole group and an EMPTY ARRAY means nothing. The two are
   * deliberately different; see `selectFell`.
   */
  ids?: string[]
  /** This prompt requests a leader handoff; record only confirmed delivery. */
  handoff?: boolean
  /** J.7: pack ids the person attached as chips (metadata, never text). The engine's `packs.turnLine` adds one line. */
  packs?: string[]
  /** J.7 0.2 §B: a pack suggestion card's click — [Usar] (accepted) or [Agora não] — sent as this prompt. */
  packAnswer?: { packId: string; accepted: boolean }
  /**
   * EXT.OPEN: the person said YES to ending an external process so its conversation continues here.
   * Without it a `prompt` to an external row answers `confirm` and changes nothing.
   */
  confirm?: boolean
  /**
   * For `resume` and `fork`: the person confirmed "reopen/start anyway" after the memory gate refused (`memoryBudget`
   * on the answer). Read as `force === true` only — the same override `/api/fleet/new` takes.
   */
  force?: boolean
  /** PLAN.ACCOUNTS D3: an agent's session proof; the server reads it into `callerVerified`. */
  session?: { id?: unknown; token?: unknown }
  /** Server-set (`markCallerVerified`), never trusted from the wire: a verified agent is asking. */
  callerVerified?: boolean
}

/** How a verb is offered to the page: performable, present-but-refused, or absent. */
export interface FleetVerb {
  action: SessionAction | 'forget'
  label: string
  /**
   * False when this row cannot take it. Drawn DISABLED, never removed — the cockpit made the same
   * call and recorded why: with a fleet agentop did not start, a row that drops from nine verbs to
   * four reads as a broken feature, and absence communicates nothing about WHY.
   */
  enabled: boolean
  /**
   * Why it is off, when the row can say. Already localized, and it is the row's OWN sentence
   * (`approveBlind`, `chooseBlind`, …) wherever one exists — a verb that refuses silently is
   * indistinguishable from a control that is broken.
   */
  reason?: string
}

export interface FleetRow {
  provisionFallback?: ControlSession['provisionFallback']
  id: string
  title: string
  harness: string
  cwd: string
  project: string
  state: ControlSession['state']
  stateLabel: string
  /** Busy workers this finished turn waits on — see `ControlSession.waitingOnWorkers`. */
  waitingOnWorkers?: number
  /** The finished turn only reacted to a notice — see `ControlSession.afterNotice`. */
  afterNotice?: true
  /** J.7 0.2 §C: the Agentiskills this session runs (public id/title only; absent: none, or no engine). */
  packs?: FleetPackBadge[]
  /** Why the row is not idle — the one activity reading (`@agentistics/core` sessionActivity). */
  activeSignal?: import("@agentistics/core").ActivitySignal
  /** True for a row agentop hosts. An `external`/`closed` row carries no activity and no verbs. */
  actionable: boolean
  /**
   * This row is one of the sessions the machine TOOK — a reboot, a laptop closed with it open.
   *
   * Only the COUNT used to travel, on the reasoning that the rows are already in this list and
   * shipping the set twice is two things that can disagree. True, and the mark was never sent — so
   * the browser had a count with no way to know WHICH rows it was about, and could offer nothing
   * but all-or-nothing. This is the mark, not a second copy of the set.
   */
  fell?: boolean
  task?: string
  note?: string
  model?: string
  /** The reasoning effort this session was started with — see `ControlSession.effort`. */
  effort?: string
  /** The account this session runs on now — see `ControlSession.accountId`. */
  accountId?: string
  /** The harness mode, in the harness's own words — see `mode-spec.ts`. */
  mode?: SessionMode
  /** F4.D — the modes this STRUCTURED row can be set to directly (`setMode`); absent: cycle with `cycleMode`. */
  modes?: SessionMode[]
  /** 1.20 — the models this STRUCTURED row can switch to through its protocol (`setModel`); absent: no protocol switch. */
  models?: Array<{ id: string; label: string }>
  structured?: true
  conversationId?: string
  /** Exact managed successor recorded by the existing handoff registry. */
  handoffTo?: string
  /** WHERE the conversation link came from (LIVE.1). */
  link?: SessionConversationLink | null
  /**
   * HOW the conversation id was learned, as a flat field — `link.reason` when the row HAS a
   * conversation. It lived only inside `link`, so a client reading `conversationLinkVia` got null
   * for every row. Absent while there is no id: `no-id-route` and friends say why there is NONE,
   * which is not a way the link was established.
   */
  conversationLinkVia: SessionConversationLink['reason'] | null
  /** The dialog this session is blocked on, verbatim, and the options read off it. */
  approvalLines?: string[]
  dialogOptions?: { number: number; label: string; selected: boolean; freeText?: boolean; checked?: boolean }[]
  /** The multi-question form around the dialog — see `ControlSession.dialogForm`. */
  dialogForm?: { steps?: { label: string; done: boolean }[]; position?: { at: number; of: number }; review?: true; multi?: true; together?: true; canStep?: true }
  /** The row's own sentences for what cannot be done to it. Already localized. */
  approvalBlind?: string
  approveBlind?: string
  chooseBlind?: string
  /** Why a visible dialog could not be read. Carries the refusal, never a fallback confirm. */
  dialogBlind?: string
  conversationBlind?: string
  /** `agentop session attach <handle>` — what a browser offers instead of attaching. */
  attachCommand: string
  verbs: FleetVerb[]
}

/**
 * The handle `agentop session attach` resolves — the first characters of the id, as the cockpit's
 * own `id` column prints them. Short on purpose: it is meant to be typed.
 */
export function sessionHandleOf(id: string): string {
  return id.slice(0, 12)
}

/**
 * Why a verb is off for this row, in the row's own words where it has any.
 *
 * Only the cases the ROW can answer are named. "This session is not running" is not returned for
 * `prompt` — the state word beside the button already says it, and a sentence repeating a cell one
 * centimetre away is noise. What is returned is what nothing else on the row says: a row agentop
 * does not host, a harness whose dialog nobody has read, an option list this harness cannot pick
 * from, a conversation that can never be linked.
 *
 * A `closed` row gets NO sentence and is not treated as external: it is a conversation on this
 * machine that is simply not running, which its own state word already says. Handing it
 * "started outside agentop" would be a false sentence in the confident direction.
 */
export function verbReason(
  row: ControlSession,
  action: SessionAction,
  s: ControlStrings,
): string | undefined {
  // A native row's dimmed verbs are not "started outside agentop" — it is the engine's own session.
  if (isNativeRow(row)) return action === 'resume' || action === 'kill' ? undefined : s.sessionsNativeNote
  if (row.state === 'unknown' && action !== 'resume') return s.sessionsExternalNote
  if (action === 'approve') return row.dialogBlind ?? row.chooseBlind ?? row.approveBlind ?? row.approvalBlind
  if (action === 'resume' && !row.resume) return row.conversationBlind ?? s.sessionsNoReopenTarget
  return undefined
}

/** One session row, shaped for the browser — verbs, wording and refusals included. */
const FORGETTABLE_STATES: ReadonlySet<string> = new Set(['exited', 'closed', 'lost'])

export function fleetRow(row: ControlSession, s: ControlStrings): FleetRow {
  const words = actionWords(s)
  const verbs: FleetVerb[] = sessionActions(row)
    .filter(a => !NOT_IN_BROWSER.has(a.action))
    .map(a => {
      const reason = a.enabled ? undefined : verbReason(row, a.action, s)
      return {
        action: a.action,
        label: words[a.action],
        enabled: a.enabled,
        ...(reason ? { reason } : {}),
      }
    })
  // Cleanup does not need a readable directory or a resumable conversation.
  if (isExternalRowId(row.id) && row.pid !== undefined) {
    const kill = verbs.find(v => v.action === 'kill')
    if (kill) { kill.enabled = true; delete kill.reason }
  }
  // Hiding a LIVE managed row would bury a session that keeps running; only external rows and rows
  // that already ended (or were lost) can leave the list.
  if (!isNativeRow(row)) {
    const forgettable = isExternalRowId(row.id) || FORGETTABLE_STATES.has(row.state)
    verbs.push({
      action: 'forget', label: s.sessionsForget, enabled: forgettable,
      ...(forgettable ? {} : { reason: s.sessionsForgetLive }),
    })
  }
  // EXT.OPEN: an EXTERNAL row that named its conversation, on a harness that resumes by id, TAKES a
  // prompt — the first write continues it here (`external-continue.ts`, `continueExternal`). Every
  // other external row keeps its refusal: read-only live.
  if (externalContinuable(row)) {
    const i = verbs.findIndex(v => v.action === 'prompt')
    if (i >= 0) verbs[i] = { action: 'prompt', label: verbs[i]!.label, enabled: true }
  }
  // Appended rather than folded into `sessionActions`: the cockpit answers "stop" with the Escape
  // key inside an attached pane, so it never needed a listed verb. The browser has no pane.
  verbs.push(interruptVerb(row, s))
  if (row.structured && row.actionable && row.harness !== 'hermes') verbs.push(terminalVerb(s))
  // The way back: a row that went to the terminal from the chat offers the chat again (same conversation).
  if (row.structuredBorn && !row.structured && row.actionable && row.conversationId && row.harness !== 'hermes') {
    verbs.push({ action: 'structured' as SessionAction, label: s.sessionsBackStructured, enabled: true })
  }
  if (row.structured && row.actionable && row.conversationId && FORK_ACTION_HARNESSES.has(row.harness)) {
    verbs.push({ action: 'fork' as SessionAction, label: s.sessionsFork, enabled: true })
  }
  if (isNativeRow(row)) verbs.push(...nativeStoreVerbs(row, s))
  return {
    id: row.id,
    ...(row.provisionFallback ? { provisionFallback: row.provisionFallback } : {}),
    title: row.title,
    harness: row.harness,
    cwd: row.cwd,
    project: row.project,
    state: row.state,
    stateLabel: row.stateLabel,
    ...(row.waitingOnWorkers ? { waitingOnWorkers: row.waitingOnWorkers } : {}),
    ...(row.afterNotice ? { afterNotice: true as const } : {}),
    ...((p => p ? { packs: p } : {})(packBadgeOf(row.id, row.conversationId))),
    ...(row.activeSignal ? { activeSignal: row.activeSignal } : {}),
    actionable: row.actionable,
    ...(row.fell ? { fell: true } : {}),
    ...(row.task ? { task: row.task } : {}),
    ...(row.note ? { note: row.note } : {}),
    ...(row.model ? { model: row.model } : {}),
    ...(row.effort ? { effort: row.effort } : {}),
    ...(row.accountId ? { accountId: row.accountId } : {}),
    ...(row.mode ? { mode: row.mode } : {}),
    ...(row.modeChoices ? { modes: row.modeChoices } : {}),
    ...(row.modelChoices ? { models: row.modelChoices.options } : {}),
    ...(row.structured ? { structured: true as const } : {}),
    ...(row.handoffTo ? { handoffTo: row.handoffTo } : {}),
    ...(row.conversationId ? { conversationId: row.conversationId } : {}),
    ...(row.link !== undefined ? { link: row.link } : {}),
    conversationLinkVia: row.conversationId ? (row.conversationLinkVia ?? row.link?.reason ?? null) : null,
    ...(row.approvalLines?.length ? { approvalLines: row.approvalLines } : {}),
    ...(row.dialogOptions?.length ? { dialogOptions: [...row.dialogOptions] } : {}),
    ...(row.dialogOptions?.length && row.dialogForm ? { dialogForm: row.dialogForm } : {}),
    ...(row.approvalBlind ? { approvalBlind: row.approvalBlind } : {}),
    ...(row.approveBlind ? { approveBlind: row.approveBlind } : {}),
    ...(row.chooseBlind ? { chooseBlind: row.chooseBlind } : {}),
    ...(row.dialogBlind ? { dialogBlind: row.dialogBlind } : {}),
    ...(row.conversationBlind ? { conversationBlind: row.conversationBlind } : {}),
    // A native session has no terminal to attach to — its chat is the way in.
    attachCommand: isNativeRow(row) || (row.structured && row.harness === 'hermes') ? '' : `agentop session attach ${sessionHandleOf(row.id)}`,
    verbs,
  }
}

/** EXT.OPEN: an external row a write can CONTINUE here — an exact conversation, a harness that resumes by id. */
export function externalContinuable(row: Pick<ControlSession, 'id' | 'state' | 'harness' | 'conversationId'>): boolean {
  return row.state === 'unknown' && isExternalRowId(row.id) && row.conversationId !== undefined
    && SPAWN_SPECS[row.harness as HarnessId]?.resume !== undefined
}
