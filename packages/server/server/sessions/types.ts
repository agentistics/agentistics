  /**
 * types.ts — the whole contract of the session manager.
 *
 * Two boundaries live here. `SpawnSpec` / `planSpawn` decide WHAT to run and are per harness;
 * `SessionBackend` decides WHERE it runs and is per platform. Neither knows about the other: the
 * planner emits an argv, the backend hosts an argv, and that is the only thing they share.
 */

import type { CanonicalMode, ConversationLinkReason, HarnessId, KillEndReason, SendNowOutcome, SessionMode } from '@agentistics/core'
import type { RepoFacts } from './repo-facts'
import type { HarnessChat, StructuredAmendResult, StructuredAnswer, StructuredAttention, StructuredCancelReceipt, StructuredLimits, StructuredMcpServer, StructuredRequestState, StructuredSetModel, StructuredSubmit, StructuredSubmitReceipt } from '@agentistics/engine-api'

/**
 * How a harness accepts an initial prompt while starting an INTERACTIVE session.
 *
 * `send-keys` is not a fallback for laziness — it is the honest answer for a CLI whose only prompt
 * flag is non-interactive. `kimi -p` prints one response and exits, so passing the prompt that way
 * would leave nothing to attach to; typing it into the session is what a person does.
 */
export type PromptMode =
  | { kind: 'positional' }
  | { kind: 'flag'; flag: string }
  | { kind: 'send-keys' }

export interface SpawnSpec {
  /** The binary, as it is found on PATH. */
  bin: string
  /** Safe per-process flags that avoid shared-daemon state; never written to the user's config. */
  startupArgs?: readonly string[]
  /** Official per-process log override; only supplied for a managed spawn. */
  logFileFlag?: string
  prompt: PromptMode
  /** Absent when the CLI has no model flag. */
  modelFlag?: string
  /**
   * Models offered by the picker. Deliberately NOT a validation list: `claude --help` documents
   * `--model` as an alias "or a model's full name", so refusing anything outside a fixed list
   * would reject valid input the day a model ships.
   */
  modelSuggestions: string[]
  /**
   * The model this CLI uses when `--model` is not passed — ONLY when the CLI itself publishes it.
   *
   * It exists so a picker can say "Default (sonnet)" instead of "the assistant's default", which
   * names a thing without saying what it is. ABSENT is the honest answer everywhere it cannot be
   * read out of the tool's own output, and absent is what every entry is today — see the block
   * above `SPAWN_SPECS` for what was checked, per harness, and how. Never fill this from a vendor
   * page, a config file, or memory: a wrong default is stated with the same confidence as a right
   * one and is read at a glance.
   */
  defaultModel?: string
  /** Absent when the CLI has no effort flag. Paired with `efforts`; never one without the other. */
  effortFlag?: string
  /** Config-based effort selection where the CLI has no dedicated flag (Codex `-c`). */
  effortArgs?: (effort: string) => string[]
  /**
   * MODE.EVERYWHERE — the argv that STARTS the TUI in a canonical permission mode, read from the CLI's
   * own `--help` (dated beside each entry). `default` is never here: it means "pass nothing, the
   * harness's configuration decides". A canonical mode absent here cannot be started as a TUI.
   */
  modeArgs?: Partial<Record<Exclude<CanonicalMode, 'default'>, readonly string[]>>
  /** A genuine closed enum, printed by the CLI itself — so this one IS validated. */
  efforts?: string[]
  /**
   * The first installed version whose protocol STATES the effort (opencode 2.2.5's ACP `effort` select). Below it —
   * or when the version cannot be read — the efforts are not offered at all (`effortsOffered`), never shown and ignored.
   * Absent = the efforts are offered whatever the version.
   */
  effortSince?: string
  /** The effort used when `--effort` is not passed, under exactly `defaultModel`'s rule. */
  defaultEffort?: string
  /**
   * The argv (after `bin`) that reopens an existing conversation by ID.
   *
   * A function rather than a flag string because the shapes genuinely differ: codex takes a
   * SUBCOMMAND (`codex resume <id>`), the rest take a flag, and they do not agree on which. Absent
   * when the CLI cannot reopen a conversation by id at all, and the verb is then simply not offered.
   * (Gemini's `--resume` is documented as "latest | index" but takes the session UUID too, which is
   * what is passed — see its entry in `SPAWN_SPECS`.)
   */
  resume?: (id: string) => string[]
  /**
   * The OFFICIAL channel that tells this harness where it is running (see `agentistics-context.ts`).
   * ABSENT = no verified channel: the context is prepended to the FIRST user message instead.
   *  - `args`    — a flag carrying the text itself;
   *  - `env-dir` — an env var naming a directory that holds an instructions file we write.
   */
  context?:
    | { kind: 'args'; args: (text: string) => string[] }
    | { kind: 'env-dir'; env: string; file: string }
    /**
     * Files we write under the session's own context dir (OUTSIDE the user's project), reached by an
     * env var and/or flags that point the harness at them.
     */
    | {
        kind: 'files'
        files: (dir: string, text: string) => { name: string; text: string }[]
        env?: (dir: string) => Record<string, string>
        args?: (dir: string) => string[]
      }
  /**
   * The argv (after `bin`) that tells a FRESH session which conversation id to write under.
   *
   * Absent for every CLI that invents its own and never reports it back, which is most of them —
   * and absence is load-bearing: it is what makes the cockpit say the link cannot be recorded for
   * this harness rather than showing the harness-and-directory guess as though it were a fact.
   *
   * Only ever set where the id the CLI accepts is EXACTLY the id the adapter reads sessions back
   * by, verified by running it. Gemini is the case that needed a bridge: it accepts a UUID, but the
   * store keys its chats by a synthetic path id, so the UUID is matched through
   * `SessionMeta.native_session_id` — see its entry in `SPAWN_SPECS`.
   */
  assignId?: (id: string) => string[]
  /**
   * Which conversation ids `resume` can be given. Absent = any. A harness whose store holds ids the
   * CLI cannot open (gemini's old synthetic `<project>/<file>`) sets it, and `planSpawn` then
   * REFUSES `resume-id-unusable` instead of launching a CLI that fails on a pane nobody watches.
   */
  resumeIdOk?: (id: string) => boolean
}

export interface SpawnRequest {
  harness: HarnessId
  cwd: string
  /**
   * Reopen this conversation instead of starting a fresh one.
   *
   * Mutually exclusive with `prompt` in practice — the conversation already has its history — but
   * not refused, because a resumed session accepting an opening line is a reasonable thing to want.
   */
  resumeId?: string
  /**
   * A conversation id to ASSIGN to a fresh session — a UUID the caller minted.
   *
   * Offered, never imposed: it is used only where `SpawnSpec.assignId` says the CLI accepts one,
   * and ignored beside `resumeId`, whose conversation already has an id. The caller reads back
   * `SpawnPlan.conversationId` to learn whether it was actually applied, so nothing is ever
   * recorded that was not passed to the CLI.
   */
  conversationId?: string
  /** Exclusive log path chosen by the host; ignored by harnesses without a log override. */
  logFile?: string
  prompt?: string
  /**
   * What the harness is told about agentistics at spawn. `dir` is where an `env-dir` harness gets its
   * instructions file (the caller writes `SpawnPlan.contextFile` there). Ignored beside `resumeId`.
   */
  context?: { text: string; block: string; dir: string }
  model?: string
  effort?: string
  /**
   * MODE.EVERYWHERE — the permission mode to START in. Absent or `default`: nothing is passed and the
   * harness's own configuration decides. See `SpawnSpec.modeArgs` / `SpawnPlan.modeNeedsProtocol`.
   */
  mode?: CanonicalMode
  label?: string
  task?: string
  /** See `ManagedSession.taskId`: recorded at spawn, the one moment it is a fact. */
  taskId?: string
  attemptId?: string
  /**
   * PLAN.ACCOUNTS D3: the account root to run in (`ManagedSession.accountId`'s root). Its isolation
   * variable (`ISOLATION_ENV`) joins `SpawnPlan.env`; an explicit null root removes the inherited
   * variable. An absent account preserves the legacy environment.
   */
  account?: { root: string | null }
}

/**
 * How the initial prompt reaches the harness once it is READY to receive it — see `initial-prompt.ts`.
 *
 * `type`   — a `send-keys` harness (its only prompt flag exits): the text is typed in and submitted.
 * `submit` — a `positional` harness: the text is already in argv; it may only need an Enter to submit
 *            it, on a harness/version that pre-fills without auto-submitting. Verified by a working
 *            marker so a CLI that DID auto-submit is never double-submitted.
 *
 * A `flag` harness (`--prompt-interactive`) runs the prompt by design and carries no delivery.
 */
export interface InitialPrompt {
  mode: 'type' | 'submit'
  /** The text to type. Present only for mode `type`. */
  text?: string
}

export interface SpawnPlan {
  argv: string[]
  /** MODE.EVERYWHERE — the requested mode this argv cannot carry (no TUI flag): only a structured start can. */
  modeNeedsProtocol?: CanonicalMode
  /** Extra environment for the pane (an `env-dir` context channel). */
  env?: Record<string, string>
  /** Remove inherited variables before launching the child. */
  unsetEnv?: string[]
  /** A file the CALLER must write before spawning (this module is pure). */
  contextFile?: { dir: string; name: string; text: string }
  /** Further files of a `files` channel, written beside `contextFile` (same dir). */
  contextExtraFiles?: { name: string; text: string }[]
  /** How the context travelled; absent when none was asked for. */
  contextVia?: 'args' | 'env-dir' | 'files' | 'first-message' | 'none'
  /** How to deliver the initial prompt once the harness is up — absent when there is no prompt, or a
   *  `flag` harness that runs it itself. */
  initialPrompt?: InitialPrompt
  /**
   * The conversation this spawn is KNOWN to drive — the id reopened, or the id assigned.
   *
   * This is the whole of what a caller may record. Absent means the harness will invent its own and
   * never say what it was, and the registry must then hold nothing rather than a plausible guess:
   * `conversationForProcess` matches by harness and directory, so a guess files every session of
   * one repository under the same conversation, which is how a crash left one conversation listed
   * three times under three names.
   */
  conversationId?: string
}

export type SpawnPlanError =
  | { code: 'unsupported-harness'; harness: HarnessId }
  | { code: 'resume-unsupported'; harness: HarnessId }
  | { code: 'resume-id-unusable'; harness: HarnessId; id: string }
  | { code: 'model-unsupported'; harness: HarnessId }
  | { code: 'effort-unsupported'; harness: HarnessId }
  | { code: 'unknown-effort'; harness: HarnessId; value: string; accepted: string[] }
  | { code: 'unknown-mode'; harness: HarnessId; value: string }
  /** An account root was asked for on a harness with no isolation variable. */
  | { code: 'account-unsupported'; harness: HarnessId }
  | { code: 'structured-only'; harness: HarnessId; notice: string }

export type SpawnPlanResult =
  | { ok: true; plan: SpawnPlan }
  | { ok: false; error: SpawnPlanError }

/** What the backend is asked to host. Harness-agnostic by construction. */
/** Stable provisioning fallback record shared with the session fleet and the future stepper. */
export interface ProvisionFallback {
  reason: 'no-engine' | 'refused'
  firstRefusal: string
  secondRefusal?: string
  at: string
  en: string
  pt: string
}

export interface BackendSpawn {
  /** Server-only transport policy, retained for recovery: false forbids terminal fallback. */
  localShell?: boolean
  /** Our session id. The backend derives its own name from it; callers never see that name. */
  id: string
  cwd: string
  argv: string[]
  /** Extra environment variables for the pane, merged over the session env. */
  env?: Record<string, string>
  /** Remove inherited variables before launching the child. */
  unsetEnv?: string[]
  /**
   * How to deliver the initial prompt once the harness is ready to receive it.
   *
   * The harness's screen RULES ride along so the backend can tell a live turn and a startup dialog
   * from an idle prompt WITHOUT importing the harness table — it stays harness-agnostic, the caller
   * resolves the rules. Absent when there is nothing to deliver.
   */
  initialPrompt?: BackendInitialPrompt
  /**
   * F2.0 — what a STRUCTURED driver needs to start the same session over its harness's protocol
   * (`structured-backend.ts`). Ignored by tmux. Absent = route on the argv alone (A5.4's rule).
   */
  structured?: StructuredIntent
  /**
   * MODE.EVERYWHERE — the TUI argv does NOT carry this requested mode (its CLI has no flag for it), so
   * only a structured start can honour it. A spawn that would run as a TUI is then REFUSED in a
   * sentence, never started in another mode.
   */
  modeNeedsProtocol?: CanonicalMode
}

/** F2.0 — the spawn, in the terms a structured driver takes (`StructuredSpawn` minus the host's own id/cwd). */
export interface StructuredIntent {
  harness: HarnessId
  /** `web` = born in the browser: structured when the flag is on and a driver is ready. */
  origin?: 'web' | 'terminal' | 'background'
  model?: string
  effort?: string
  /** The id offered for assignment (fresh sessions). */
  conversationId?: string
  resumeId?: string
  /** V-OPENCODE.2 — open a FORK of this conversation (a driver that declares `fork`); a fork carries no opening context. */
  forkOf?: string
  /** MODE.EVERYWHERE — the canonical mode to start in (the driver honours only its `startModes`). */
  mode?: CanonicalMode
  /** The person's first prompt alone — the context travels in `instructions`, never prepended here. */
  prompt?: string
  instructions?: { text: string; block: string }
  mcp?: StructuredMcpServer[]
  /** 1.20 — the language of the screen that asked for this session (the request's own `?lang`), for the driver's chat sentences. */
  lang?: 'en' | 'pt'
}

export interface BackendInitialPrompt extends InitialPrompt {
  /** The harness's probed markers, for readiness / already-submitted detection. Absent = only the
   *  input-surface heuristic gates readiness, and a `submit` is never forced (cannot verify safely). */
  rules?: AttentionRules
}

/**
 * The pane's live geometry and cursor, read alongside a capture.
 *
 * `capture-pane` renders the grid but says nothing about where the cursor is or whether the hosted
 * command has exited, and both are things the terminal channel must tell the browser honestly: a
 * frozen last frame that still shows a blinking cursor is exactly the `waiting` lie this house has
 * a rule against. So the backend reads it in the same breath as the content (one `display-message`).
 */
export interface PaneInfo {
  cols: number
  rows: number
  cursorX: number
  cursorY: number
  /** False once the hosted command has exited — the pane is dead but still capturable (remain-on-exit). */
  alive: boolean
  /** How many lines of scrollback tmux is holding above the visible screen, right now. */
  historySize: number
}

/** One ANSI-preserving read of a pane: its rendered lines plus the geometry beside them. */
export interface TerminalCapture {
  /** Newest-last lines of the rendered frame, WITH the SGR escape sequences (`capture-pane -e`).
   *  NOT trailing-trimmed: a full-screen TUI uses the whole grid and its blank rows are layout. */
  lines: string[]
  info: PaneInfo
}

/** One session as the BACKEND sees it — existence and liveness, no product metadata. */
export interface BackendSession {
  id: string
  createdMs: number
  attached: boolean
  /** False once the hosted command has exited. The session is still listable and capturable. */
  alive: boolean
  /** Last time the backend saw activity, epoch ms. Phase 2's quiescence gate reads this. */
  lastActivityMs: number
}

/** See `ManagedSession.retire`. Times are ISO (a local JSON store). */
export interface RetireRequest {
  requestedAt: string
  /** Who asked: the managed id of the calling session, or `person` from a terminal. */
  by: string
  /** The session that takes over (a hand-off). A successor that dies CANCELS the request. */
  successorId?: string
  /** Folder to file the session into once it is retired (a "Finalizadas"/"Finished" folder). */
  folderId?: string
  /** How long the session must have been confirmed `waiting` before it is ended. */
  quietForMs: number
  /** Past this, nothing is killed: the request expires and a notification says why. */
  deadlineAt: string
  /** Set once the deadline passed without a quiet window. An expired request is never acted on. */
  expiredAt?: string
  /** Why it never went quiet, in words. */
  expiredReason?: string
  /** When whatever holds this session was told that the leadership passed to `successorId` (said once). */
  handoffNoticeAt?: string
  /** Set when a hold moved `deadlineAt`: that extension then binds a hand-off too (it is not trimmed back to the 10-minute cap). */
  holdExtendedAt?: string
}

/** One session as the PRODUCT sees it. Persisted; the backend knows none of this. */
export interface ManagedSession {
  /** When `model` was last stated by a live switch (ISO); absent = at `createdAt`. See `effective-model.ts`. */
  modelAt?: string
  provisionFallback?: ProvisionFallback
  id: string
  harness: HarnessId
  cwd: string
  /**
   * 1.31 — `engine`: the owner's own session an engine opened through `fleet.openOwnerSession` (`engine-delegate.ts`). The row is
   * an ordinary managed session in every other way — listed while it lives, among the ended ones after, reopenable.
   */
  origin?: 'engine'
  /** ISO string: this is a local JSON store, where ISO is the correct representation. */
  createdAt: string
  /** Requested approval policy; separate from the briefing role. */
  mode?: CanonicalMode
  spawnConfiguration?: import('./spawn-configuration').SpawnConfiguration
  model?: string
  effort?: string
  /**
   * PLAN.ACCOUNTS: the harness account (`acc_…`, `harness-accounts.ts`) this session runs on. Set
   * at spawn (D3, `spawn-account.ts`) and IMMUTABLE: a reopen/attach/restart inherits it and runs in
   * that account's root, because the conversation's transcript exists only there. Read by the
   * plan-limits taps so a meter is filed under the account that produced it. Absent on a session
   * started before accounts existed (or with `multi-account` off): the default root.
   */
  accountId?: string
  /** Explicit leader role, used by the context handoff hint. */
  leader?: boolean
  /**
   * PER-SESSION AUTONOMOUS MODE (`awayMode.ts`, `sessionAwayState`): this session is told the owner is
   * away even while the global switch is off. Set at spawn (`away`, or inherited from a verified away
   * parent) or toggled at runtime (`/api/away/session`); carried across a reopen by `inheritedIdentity`.
   * Absent = not away on its own.
   */
  away?: boolean
  /** Last confirmed handoff prompt delivery (manual or automatic). */
  handoffRequestedAt?: string
  /** Highest LEADER.HANDOFF.HINT level already delivered. */
  handoffHintLevel?: number
  /** Context size when the last hint went out; reminders come every +50k after it. */
  handoffHintTokens?: number
  /**
   * HANDOFF.RELAY — a leader hand-off links both rows. On the PREDECESSOR: the successor's managed id
   * (`handoffTo`), the time of the last predecessor turn already relayed (`handoffRelayedAt`, the
   * forward cursor) and whether an owner message was still unanswered then (`handoffRelayAwaiting`).
   * On the SUCCESSOR: the predecessor's managed id (`handoffFrom`). See `handoff-relay.ts`.
   */
  handoffTo?: string
  /** DSL.TIPO-SESSAO — the row this one REPLACED by a reopen (a new managed id for the same work): a leader's team follows it. */
  supersedes?: string
  handoffFrom?: string
  /** The SUCCESSOR's generation (predecessor's + 1), shown in the ⓘ panel — the title never carries it. */
  handoffSeq?: number
  /** Kill owns the final flush from this instant; periodic passes must never re-send it. */
  handoffRelayClosing?: string
  handoffRelayedAt?: string
  handoffRelayAwaiting?: boolean
  /** HANDOFF.CALC: this leader's context after its first ~15 calls — a sample of the successor base F. */
  handoffBaseTokens?: number
  label?: string
  /**
   * When the label was written, epoch ms — so a name typed HERE can be compared with one typed
   * inside the session.
   *
   * A harness records its own name too (`/rename` in Claude Code), and the two can disagree. The
   * only non-arbitrary way to settle that is recency, which needs both sides to say WHEN — this is
   * our side. Absent on a row renamed before agentop recorded it, which `pickTitle` handles rather
   * than treating as "long ago". See `harness-session-file.ts`.
   */
  labelSince?: number
  /**
   * The title the HARNESS last CONFIRMED receiving as a `/rename` (`renameInHarness` → `sent`). The
   * label is written first and unconditionally, so `label` alone cannot say whether the harness half
   * happened; the no-op guard (`isRenameNoop`) skips a repeat only when this equals the label.
   */
  renameSent?: string
  note?: string
  /**
   * The piece of work this session belongs to.
   *
   * A free string rather than an id: a task is whatever the person says it is, and making them
   * create one before they can name one is how a grouping feature goes unused. Several sessions
   * carrying the same task are that task's sessions, and can be reopened together.
   */
  task?: string
  /**
   * The Task and Attempt this session was started under — see `task-model.ts`.
   *
   * Stamped at SPAWN, the one moment the association is a fact rather than a guess, and carried by
   * every path that mints a new managedId for the same work: resume, attach, takeover, openTask,
   * adoption. The same discipline `conversationId` follows, for the same reason — a session filed
   * under the wrong task makes every number wrong without looking wrong.
   *
   * `task` (the free-text name) stays beside these and keeps working, and a name typed before this
   * existed resolves through `legacyTaskId`.
   */
  taskId?: string
  /**
   * The SUBTASK this session is filed under, when it is filed under one.
   *
   * **A session is filed under a task OR under one of its subtasks, never both.** `task-attach.ts`
   * is the only thing that decides the pair, and the invariant it keeps is that a set `subtaskId`
   * means `taskId` is that subtask's OWN task. The parent is stored all the same, because the
   * delivery's cost must keep including the work — direct sessions plus every subtask's IS the
   * delivery — but the two are ONE attachment read through `filedUnder`, never two. Reading them
   * as two is the double-count that rule exists to prevent.
   */
  subtaskId?: string
  /**
   * The agentistics context, HELD for a harness with no system channel that was started with no
   * first message. Sending it alone would make the assistant answer it, so it waits and is
   * prepended to the first real prompt (`promptSession`), then cleared.
   */
  pendingContext?: string
  /** Who wrote this session's FIRST prompt when a VERIFIED agentop session did (`@agentistics/core` `promptOrigin.ts`): the chat draws that turn as a system card, not as the owner's bubble. Absent = the owner's. */
  promptOrigin?: import('@agentistics/core').PromptOrigin
  /**
   * The managed id of the session that STARTED this one (`AGENTOP_MANAGED_ID` of the caller, or an
   * explicit `parent` on the HTTP spawn). Recorded at spawn, the one moment it is a fact; a reopen
   * inherits it. It is what the child is told to report to (`agentistics_session_message`).
   */
  parentSessionId?: string
  /**
   * The parent's CONVERSATION id, when it was known at spawn. A managed id changes on every reopen of
   * the parent; the conversation does not, so this is the link that survives. Resolved to the live
   * row at read/send time.
   */
  parentConversationId?: string
  attemptId?: string
  /**
   * The last time this session was OBSERVED ALIVE, epoch ms — stamped at creation, then refreshed by
   * the poller's heartbeat for every session the backend reports as running.
   *
   * It exists so that "these fell together" can be answered at all. A machine that reboots takes the
   * backend with it, so nothing about a `lost` row says whether it was open at the time: `createdAt`
   * is equally true of a session abandoned three weeks ago, and `BackendSession.lastActivityMs` only
   * exists for a session the backend still has. See `crash-group.ts`.
   *
   * Absent on a row written by a build that predates it, and on one this process has never seen
   * alive. Absent is never guessed at — it simply keeps the row out of a crash group until the next
   * heartbeat stamps it.
   */
  lastSeenMs?: number
  /**
   * A pending request to END this session once it is provably quiet (ATOMIC SPAWN §2.2) — written by
   * `agentop session retire` / a hand-off, carried out by the server's hub (`retire-runner.ts`) through
   * the pure `retire-plan.ts`. A stored request rather than a wait in the caller, because the session
   * asked to retire is usually the caller, mid-tool-call. Persisted so it survives a server restart.
   * Cleared when it is carried out or cancelled; kept with `expiredAt` once the deadline passed.
   */
  retire?: RetireRequest
  /**
   * This worker has no leader (the session that started it ended with no successor): since when, and whether somebody was
   * already told — so a notice goes out ONCE, restarts included. Written and cleared by the sweep in
   * `orphan-worker-notice.ts`.
   */
  orphanNotice?: import('./orphan-worker-notice').OrphanEntry
  /**
   * When this session was FINISHED, ISO — set instead of deleting the entry.
   *
   * Killing used to remove the registry row outright, so a session you ended vanished from the
   * screen and took with it the only record of which conversation it was: the store had not caught
   * up yet, so there was nothing to offer as reopenable either. A session you finish is still a
   * thing that happened, and reopening it is the ordinary next thing to want.
   */
  endedAt?: string
  /** WHY a kill ended it, said by the caller. Only `final` lets cleanup treat its worktree as abandoned. */
  endReason?: KillEndReason
  /**
   * The harness's own conversation id this session drives, when it is known exactly.
   *
   * Known for a session that was REOPENED from a conversation — we handed the id to the CLI, so
   * there is no guessing left. Absent for one started fresh, because the conversation is created by
   * the harness and is not reported back.
   *
   * It exists because the fallback is a guess that cannot tell two sessions apart:
   * `conversationForProcess` matches on harness and directory, so every session in one repository
   * resolves to the same conversation. A crash that left five rows `lost` here handed three of them
   * the same one, and the fleet came back with a single session listed three times under one name.
   */
  conversationId?: string
  /**
   * HOW `conversationId` was established — see `LinkProvenance` in `task-model.ts`.
   *
   * `assigned` the CLI was handed the id at spawn; `observed` the poller claimed it at first
   * sighting. A rollup must be able to tell them apart, and on the record alone they look
   * identical. A MISSING value reads as `assigned`: every link written before this field existed
   * was one.
   */
  conversationLink?: 'assigned' | 'observed'
  /** WHERE the link came from (LIVE.1). Absent reads by `conversationLink` — see `conversationLinkOf`. */
  conversationLinkVia?: ConversationLinkReason
  /**
   * The repository this session's directory belonged to WHEN IT STARTED.
   *
   * Recorded because `repo-facts.ts` can only answer by running git in the directory, and the
   * directory does not always survive the session: `ExitWorktree --remove` and `git worktree
   * remove` leave the row registered at a path that names nothing. Every probe then fails, the
   * grouping falls through to the last path segment, and a removed worktree appears as a PROJECT
   * of its own beside the project it was a worktree of — a name invented from a path that resolves
   * to nothing, which is the same error as a confident `0` for a metric nobody can produce.
   *
   * Spawn is the one moment the answer is certain, because the directory is provably there — the
   * session is being started in it. Absent on a row written by a build that predates this, and on
   * one started outside a repository; `resolveRepoFacts` treats absence as "nothing recorded",
   * never as "no repository", so an older row simply behaves as it always did.
   */
  repo?: RepoFacts
  /**
   * The name the user gave this session FROM INSIDE the harness (Claude Code's `/rename`), captured
   * while the session was alive so it OUTLIVES the process.
   *
   * A title is an identity: whatever a session is called while it runs, it stays called after it
   * ends. But that name lives only in the harness's own `~/.claude/sessions/<pid>.json`, which Claude
   * DELETES when the process exits — so a session that showed a `/rename` name while running lost it
   * the instant it finished, the displayed title fell back to a different source, and `CTRL+F` could
   * no longer find the row by the name it had a second earlier. The poller persists the LIVE,
   * non-derived name here (via `chosenName`) the moment it sees it, so the title is stable across the
   * running -> finished transition. Only a name a PERSON typed is stored: a harness-invented
   * `agentistics-77` never reaches this field, so it can never displace an agentop label. See
   * `pickTitle` and `harness-session-file.ts`.
   *
   * Absent for a session that was never `/rename`d, and on a row written by a build predating this —
   * both read exactly as they did before (the live file, when present, still wins).
   */
  harnessName?: string
  /** When `harnessName` was set inside the harness, epoch ms — the recency side of the title
   *  contest, mirrored from the harness's own `nameSince` so `pickTitle` settles it the same way
   *  whether the session is alive (live file) or finished (this persisted copy). Absent on a claude
   *  older than 2.1.232, which writes the name with no timestamp. */
  harnessNameSince?: number
  /**
   * SESSAO.AVISO-NA-THREAD — the newest message typed INTO this session by someone else (`last-message.ts`),
   * persisted here so "its last turn only reacted to a notice" survives a server restart. `kind` is the
   * message kind (`notice`, `handback`, …); absent = a person's own prompt.
   */
  lastMessage?: { at: string; from?: string; kind?: string }
  /** Notices held while this session was idle, typed in front of its next prompt (`notice-queue.ts`). */
  queuedNotices?: import('./notice-queue').QueuedNotice[]
  /**
   * F2.0 — the structured driver this session ran under (`acp`, `claude-stream-json`, …), stamped when
   * it was hosted over its harness's protocol. A web reopen of such a row runs structured again; a row
   * without it (terminal-born) reopens as a TUI.
   */
  structuredDriver?: string
}

/**
 * A row as the BOARD's readers see it: a fleet `ManagedSession`, or a synthetic row the board builds
 * per read (a historical link — still a `ManagedSession` — or a NATIVE session, whose harness is the
 * native runtime `'agentistics'`, a `RunHarness` and never a `HarnessId`; see `task-native.ts`).
 * Only the board's read side takes it: everything that probes, reopens, attaches to or ships a fleet
 * session keeps `ManagedSession`, so a native row can never reach it by type.
 */
export type BoardRow = Omit<ManagedSession, 'harness'> & { harness: HarnessId | 'agentistics' }

/**
 * What a session is doing right now.
 *
 * There is deliberately no `idle`. An interactive assistant whose process is alive and whose screen
 * has stopped moving is, by construction, waiting for the person in front of it — there is no third
 * thing it could be doing. What genuinely cannot always be known is WHY it is waiting, and that
 * uncertainty lives in `AttentionRules.approval` being absent for a harness nobody has probed, which
 * the UI states in words. A state word is the wrong place to put it: `idle` reads as "nothing to do
 * here" on exactly the session that is blocked on a permission prompt.
 */
export type SessionActivity =
  | 'working'
  | 'waiting-approval'
  | 'waiting'
  | 'exited'

/** The screen markers of ONE harness, read from real frames. See `attention-rules.ts`. */
export interface AttentionRules {
  /** A frame matching one of these is a question the session is blocked on. */
  approval: RegExp[]
  /**
   * Proof the session is working, even if it did not redraw between two polls.
   *
   * Optional because it does not always exist: codex draws the same footer and the same ghost
   * placeholder while streaming output as it does while sitting idle. For such a harness movement
   * is the only working signal there is, and claiming otherwise would be a guess.
   */
  working?: RegExp[]
  /**
   * The MAIN agent is producing, right now.
   *
   * Distinct from `working`, and the distinction is the whole point: claude prints `esc to
   * interrupt` whenever ANYTHING is interruptible — a background subagent included — so a session
   * that has already answered you and is waiting still carries it. Reading that as `working` told
   * a person nothing was needed from them when something was. Measured on a live session:
   *
   *   waiting, subagents running   `⏵⏵ auto mode on · esc to interrupt · ← 6 agents`
   *   the agent actually producing `· Jitterbugging… (37s · ↓ 1.7k tokens · thought for 17s)`
   *
   * The whimsical verb changes every frame; what does not is the elapsed time and the token
   * counter, so that is what is matched.
   *
   * Optional, like `working`: a harness that does not draw one is not given a guess. Where it is
   * absent the old behaviour stands exactly.
   */
  mainWorking?: RegExp[]
  /**
   * A dialog that draws NO footer at all, recognised instead by the line DIRECTLY above its option
   * block. claude's `AskUserQuestion` review step is the case (`Ready to submit your answers?` /
   * `❯ 1. Submit answers` / `2. Cancel`, nothing below — claude 2.1.309, 2026-10-23): with only
   * footers to go on, the last step of every multi-question form read as plain `waiting`, the card
   * vanished, and the composer would have typed into the dialog. Matched only against the
   * `within` non-blank lines above a block `readDialog` anchored at the bottom of the screen, so a
   * quotation of the sentence elsewhere on screen does not count. `marker` reads a NUMBERLESS block
   * (`❯ Trust and continue` / `Exit`): kimi 2.2.0's folder-trust prompt moved its footer to the TOP,
   * under the title (2026-10-23), so that dialog has no last-line footer either.
   */
  menuHeaders?: { re: RegExp; within: number; marker?: true }[]
  /** Provenance — the exact CLI version the frames came from, and the date. */
  probed: string
}

export interface SessionBackend {
  readonly id: 'tmux' | 'pty'
  /** Why this backend cannot run here, already localized. Absent when it can. */
  unavailable(): Promise<string | undefined>
  /**
   * Start the session. Resolves once the session EXISTS — not once its first prompt has landed.
   *
   * An `initialPrompt` is delivered as a FOLLOW-UP: the harness has to draw its input box before a
   * prompt can be typed into it, and waiting for that held every caller for the whole of the CLI's
   * startup. `delivery` is that follow-up, for the rare caller that must wait; ignoring it is the
   * normal case and never leaves an unhandled rejection.
   */
  spawn(req: BackendSpawn): Promise<{ delivery?: Promise<void> } | void>
  list(): Promise<BackendSession[]>
  /** Newest-last lines of the last rendered frame, trailing blanks removed. */
  capture(id: string, lines: number): Promise<string[]>
  /**
   * OPTIONAL: `capture` for several sessions at once, one frame per id (PERF.SLOW). A backend whose
   * capture costs a process per pane (tmux) answers the whole fleet poll with one; an absent method
   * means the poll captures pane by pane, exactly as before.
   */
  captureMany?(ids: string[], lines: number): Promise<Map<string, string[]>>
  /**
   * An ANSI-PRESERVING read of the pane — its rendered lines with colour/attribute escapes intact,
   * plus the geometry and cursor beside them — for the browser terminal channel.
   *
   * Distinct from `capture` on purpose: `capture` strips escapes because its callers pattern-match
   * the text (readiness, approval detection), and a frame full of SGR codes would break those
   * regexes. This one KEEPS them, because a terminal that loses its colours is a worse copy of the
   * one a person would have got from `tmux attach`.
   *
   * `null` — never a throw — when the session is GONE (tmux no longer has it): the caller ends the
   * stream cleanly rather than crashing. A pane that has merely EXITED still returns a capture with
   * `info.alive === false`, so the last frame stays readable and is honestly marked dead.
   */
  captureTerminal(id: string, lines: number): Promise<TerminalCapture | null>
  /**
   * Type `text` into the session and submit it — what a person does at the keyboard.
   *
   * A capability of its own rather than something only `spawn` may do. It was already implemented
   * (kimi and copilot have no interactive prompt flag, so their opening line is TYPED IN), but it was
   * buried inside the spawn path, so the one thing the backend could do that nothing else could ask
   * for was talking to a session that already exists.
   *
   * `false` when the backend could not deliver it. Never a throw: a session that ended between the
   * poll and the keystroke is an ordinary outcome, not an error to crash a caller with.
   */
  sendText(id: string, text: string): Promise<boolean>
  /** Codex's bracketed-paste composer path; absent on older/non-tmux backends. */
  sendTextReliable?(id: string, text: string, harness: string): Promise<boolean>
   /**
   * Type literal text into the session WITHOUT submitting — the first half of `sendText`, exposed on
   * its own for the browser's key-by-key write channel (`input-web.ts`), where an implicit `Enter`
   * would turn every keystroke into a submitted turn.
   *
   * Uses the SAME `sendKeysLiteralArgs` builder `sendText` uses, minus the trailing named `Enter`, so
   * this exposes an existing path rather than adding a mechanism. `false` when the backend could not
   * deliver it; never a throw, for the same reason as `sendText`.
   */
  /**
   * Answer a dialog's FREE-TEXT option: the digit, a look at what it did, then the words.
   *
   * One call and not three because `writeToPane` locks per pane — three locked calls leave two gaps
   * another writer can land in. `opened` is the caller's: whether a field appeared needs the
   * harness's rules and its dialog parser, and it runs inside the lock. `no-field` means the digit
   * did not open one, so nothing further was typed.
   */
  sendChoiceText?(
    id: string, key: string, text: string, opened: (frame: string[]) => boolean,
  ): Promise<'sent' | 'no-field' | 'failed'>
  /**
   * Answer a NUMBERLESS dialog: move the cursor onto the row, LOOK, and only then confirm.
   *
   * There is no digit to type on claude's trust prompt (`❯ No, exit` / `  Yes, I trust this
   * folder`), so the only way to reach the other row is to move onto it — and a count of arrow
   * presses is an assumption about a widget nobody has driven in that exact dialog. `landed` is the
   * caller's check, run on the frame AFTER the moves and BEFORE the confirm: it answers "is the
   * highlighted row the one the person picked". `wrong-row` means it was not, and NOTHING was
   * confirmed — the dialog is left exactly as it was found, which is the one outcome that is always
   * recoverable.
   *
   * One call and not three for the same reason `sendChoiceText` is one: `writeToPane` locks per
   * pane, and three locked calls leave two gaps another writer can land in.
   *
   * `confirm` is a named key, or `{ literal }` — TEXT typed onto the landed row with no return: a
   * multi-select's write-your-own box opens its field when the cursor reaches it, and a return
   * there would leave the form (claude 2.1.309, 2026-10-23).
   */
  sendMoveChoice?(
    id: string, keys: readonly string[], confirm: string | { literal: string }, landed: (frame: string[]) => boolean,
  ): Promise<'sent' | 'wrong-row' | 'failed'>
  sendTextRaw(id: string, text: string): Promise<boolean>
  /**
   * Restore the conversation to the point BEFORE the prompt `text` (its `occurrence`-th appearance
   * counted from the most recent, 0 = latest) by driving the harness's OWN rewind menu — see
   * `claude-rewind.ts`. Clears the prompt the harness puts back into its input box afterwards, so the
   * next message is not typed after it. Optional: only a harness whose menu was measured has it.
   */
  rewindTo?(id: string, text: string, occurrence: number): Promise<RewindOutcome>
  /**
   * Submit the messages the harness is holding in its OWN queue now, instead of when the running
   * turn ends — claude's `ctrl+x ctrl+s`, then Esc if that did not drain the queue in time. Every
   * queued message goes, in order: that is the harness's rule and the one the product wants ("send
   * now" on the second also sends the first). The outcome says what really happened, read off the
   * screen — see `@agentistics/core`'s `sendNow.ts`.
   */
  sendQueuedNow?(id: string): Promise<SendNowOutcome>
  /**
   * Press ONE named key — the backend's own vocabulary (`Enter`, `Escape`).
   *
   * Separate from `sendText` because the two are opposites and confusing them fails silently: sent
   * as text, `Enter` is five characters typed into the assistant's prompt.
   */
  sendKey(id: string, key: string): Promise<boolean>
  /**
   * Deliver a whole clipboard PASTE as one atomic write — never decomposed into a `text` + `Enter`
   * per line the way a typed chunk is. Uses tmux's own `set-buffer` + `paste-buffer -p` (bracketed
   * paste), the same primitive a real terminal client uses when pasting into an attached pane, so a
   * multi-line paste lands as one input the harness or shell treats as a paste rather than as a
   * burst of submitted lines. `false` when the backend could not deliver it; never a throw, for the
   * same reason as `sendTextRaw`.
   */
  sendPaste(id: string, text: string): Promise<boolean>
  /**
   * Kill the session and report whether it is confirmed GONE afterwards. "Already gone" (the
   * session finished or was removed between `list` and this call) counts as success — the caller
   * asked for the outcome, not for one particular command to have run. A `false` means the backend
   * could not confirm the session is gone, so a caller that deletes its registry entry on `true`
   * alone never turns a still-running session into one nothing can name again.
   */
  kill(id: string): Promise<boolean>
  /**
   * The argv a caller execs to attach. Returned rather than executed: the attach needs the real
   * tty, which it can only have after the caller has released it.
   */
  attachCommand(id: string): string[]
  /** The real detach keystroke, read from the backend — never assumed to be `Ctrl-b`. */
  detachHint(): Promise<string>
  /** Map of managed session ID to OS pane process ID, where available. */
  listPanePids?(): Promise<Map<string, number>>
  /**
   * A5.4 — the session's state as the BACKEND knows it (an ACP agent states it; a terminal does not).
   * When it answers, the poller uses it instead of reading the frame. Absent / undefined: read the frame.
   */
  activityOf?(id: string): SessionActivity | undefined
  /** A5.4 — the open dialog's option labels, numbered from 1, when the backend knows them. */
  dialogOf?(id: string): string[] | undefined
  /**
   * F2.0 — a STRUCTURED session's open request as its protocol states it (`null`: none open);
   * `undefined` for every session that is not structured (tmux, A5.4's ACP). The approve path asks
   * this FIRST and answers through `answer` — no keystroke reaches anything.
   */
  attentionOf?(id: string): StructuredAttention | null | undefined
  /**
   * F4.D — a STRUCTURED session's permission mode as its protocol states it (`null`: not stated yet);
   * `undefined` for every session that is not structured, whose mode is read off the footer instead.
   */
  modeOf?(id: string): SessionMode | null | undefined
  /** F4.D — the modes a structured session can be set to directly (the chip's menu); undefined: none. */
  modesOf?(id: string): SessionMode[] | undefined
  /** F4.D — set a structured session's mode THROUGH its driver, by id, no cycling. False: refused / unknown id.
   *  `key` (1.21): the caller's idempotency key, handed to the driver and recorded with the call. */
  setMode?(id: string, modeId: string, key?: string): Promise<boolean>
  /**
   * 1.20 — a STRUCTURED session's model as its protocol states it, with the models it can switch to
   * mid-conversation; `undefined` for a session whose driver offers no switch.
   */
  modelsOf?(id: string): { current: string | null; options: Array<{ id: string; label: string }> } | undefined
  /** A structured session's live protocol usage gauge, absent when the driver states none. */
  usageOf?(id: string): { contextTokens?: number; contextWindow?: number } | null | undefined
  /** A structured session's live protocol title, absent when the driver states none. */
  titleOf?(id: string): string | null | undefined
  /** 1.20 — switch a structured session's model THROUGH its driver. A refusal carries the driver's sentence. */
  setModel?(id: string, modelId: string, key?: string): Promise<StructuredSetModel>
  /** F2.0 — answer a structured session's open request through its driver. False: refused / stale. `key` as `setMode`. */
  answer?(id: string, a: StructuredAnswer, key?: string): Promise<boolean>
  /**
   * 1.21 (ADAPTER.LIMITES E7) — a structured session's keyed members, through its driver (which runs them through its
   * action ledger and records them itself). `null`: not a structured session here, or its driver has no such member.
   */
  submitRequest?(id: string, r: StructuredSubmit): Promise<StructuredSubmitReceipt | null>
  amendRequest?(id: string, requestId: string, text: string, key: string): Promise<StructuredAmendResult | null>
  cancelRequest?(id: string, requestId: string, key: string): Promise<StructuredCancelReceipt | null>
  /** 1.21 — where a request is now (a READ); `null` as above. */
  requestStateOf?(id: string, requestId: string): StructuredRequestState | null
  /** 1.21 — what the session can do with an amend / a cancel / after a crash: its driver's declaration, `TUI_LIMITS` otherwise. */
  limitsOf?(id: string): StructuredLimits
  /**
   * F2.0 — a structured session's own chat channel (the protocol, not a file), for the adapter chat
   * stream; `undefined` for any other session.
   */
  chatOf?(id: string): { chat: HarnessChat; conversationId: string } | undefined
  /** Cancel the turn in flight of a STRUCTURED session through its driver; false for any other session. */
  cancelTurn?(id: string): boolean
  /**
   * F2.0b — "open in terminal" on a live STRUCTURED session: end its child, then resume the same
   * conversation as a TUI under the same managed id. `not-structured` for every other session.
   */
  toTerminal?(id: string): Promise<{ ok: true } | { ok: false; why: 'not-structured' | 'no-conversation' | 'no-resume' | 'still-running' | 'spawn-failed' | 'hermes-structured-only' }>
  /**
   * F2.0b — whether this session is RUNNING over its harness's protocol right now (one this process
   * drives, or one a surviving relay still owns). The web's "open in terminal" is offered on exactly
   * these rows; `undefined`/false for every other session, a TUI that came back from `toTerminal` included.
   */
  isStructured?(id: string): boolean
  /** Apply a server-request transport restriction to an existing structured session and its recovery. */
  requireStructured?(id: string): boolean
  /** F2.0b — recover surviving/CLI-born structured sessions (owner process only; concurrent calls share recovery). */
  reattach?(): Promise<void>
}

/** What a rewind did. `not-found`: the prompt is not in the menu; `unexpected`: the harness drew a
 *  screen nobody measured after the choice, and the driver cancelled rather than guess. */
export type RewindOutcome = 'done' | 'no-menu' | 'not-found' | 'unexpected' | 'failed'
