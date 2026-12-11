/**
 * host.ts — what the host gives an engine.
 *
 * **Everything machine-specific arrives through `EngineHostServices`.** An engine reads no path, no
 * credential and no environment of this machine on its own, and imports nothing from the public
 * tree but this package (and the core vocabulary): whatever else it needs is handed over here as a
 * value.
 *
 * **Nothing in this object is a secret.** A provider key belongs to the engine's own store; the host
 * passes only the floor that protects such stores (`protectedGlobs`) and — since 1.5 — the vault that
 * SEALS it (`secrets`), which takes and returns bytes and never hands over the key.
 */
import type { CapabilityName, EngineEvent, EngineSessionActivity, HarnessId } from './mirrors'
import type { ReuseSurface } from './reuse'
import type { EngineStructuredSessions, StructuredMcpServer, StructuredSessionHandle } from './structured'

/** Where an append's answer is read. A host's richer result is assignable to it. */
export interface ProviderAppendResult {
  /** Rows actually inserted. */
  written: number
  /** Events whose id was already there — a duplicate is NOT a loss. */
  duplicates: number
}

/** Where engine events go. Implemented by the host; the engine never opens a journal itself. */
export interface ProviderJournalSink<E extends EngineEvent = EngineEvent> {
  append(events: readonly E[]): Promise<ProviderAppendResult>
}

/** The part of the host's journal status an engine reads. */
export interface JournalStatus {
  state: 'open' | 'disabled' | 'closed'
  /** Present exactly when `state === 'disabled'`. */
  reason?: string
}

/** A question to a person. The engine never answers one for them. */
export interface PersonQuestion {
  id: string
  kind: 'permission' | 'question'
  text: string
  options: { label: string; description?: string }[]
  allowFreeText?: boolean
}

export type PersonAnswer =
  | { answered: true; choice?: number; text?: string }
  /** Nobody answered. A permission question left unanswered is a DENIAL, never an approval. */
  | { answered: false; reason: 'cancelled' | 'timeout' | 'unavailable' }

/** Implemented by the host (the cockpit, the web, a test). */
export interface PersonAsker {
  ask(q: PersonQuestion, signal?: AbortSignal): Promise<PersonAnswer>
}

/**
 * Flags an engine honours, read by the host. `live` (1.4): the file-tail and the attention producer
 * — `AGENTISTICS_JOURNAL` AND `AGENTISTICS_JOURNAL_LIVE`. A host older than 1.4 does not know the
 * name, so an engine asks it only of a host whose `apiVersion` says 1.4 or later.
 */
export type EngineFlag = 'provider' | 'ingest' | 'live' | 'flows'

/** A deterministic host operation exposed to the experimental flow runtime (1.16). */
export interface EngineFlowOpContext {
  step: string
  flow?: string
  runId?: string
  signal?: AbortSignal
}
export type EngineFlowOp = (input: unknown, context: EngineFlowOpContext) => unknown | Promise<unknown>

/** What the screen showed when a session started waiting on a person (1.4). Counts and kinds, NO text. */
export interface FleetDialog {
  kind: 'approval' | 'question' | 'select' | 'confirm' | 'unknown'
  optionCount?: number
  hasFreeText?: boolean
}

/**
 * One CONFIRMED change of a managed session's activity (1.4). The host applies the event channel's
 * rule (`events/event-plan.ts`) before delivering it: a state counts only once seen on two consecutive
 * polls, and a first sighting is never a transition — so a one-frame repaint never reaches an engine.
 * Carries no screen text.
 */
export interface FleetTransition {
  managedId: string
  harness: HarnessId
  /** The EXACT conversation link, or absent. Never the harness-and-directory guess. */
  conversationId?: string
  from: EngineSessionActivity
  to: EngineSessionActivity
  /** ISO time of the poll that confirmed it. */
  at: string
  /** Present on a transition INTO `waiting-approval` when the dialog could be read. */
  dialog?: FleetDialog
  /** Set when the host's own answer route sent the choice (1-based option index). */
  answeredHere?: { choice: number }
}

/** A session of another harness an engine asks the host to start for one of its agents (1.7, B6.2). */
export interface EngineDelegateSpawn {
  harness: HarnessId
  /** Absolute. */
  cwd: string
  /** The whole brief: the session sees nothing else. */
  prompt: string
  /** Always explicit: an agent never inherits its parent's model. */
  model: string
  effort?: 'low' | 'medium' | 'high'
  /** The session's name in the fleet. */
  label: string
  /** File it on the board at start (R1: no unfiled session). A filing that fails stops the session. */
  taskId?: string
  subtaskId?: string
  /** The native session asking — recorded on the start, never used to widen anything. */
  requestedBy: string
}

/**
 * - `not_allowed`: the person has not allowed agents to start this harness (superskill R2 — the
 *   HOST decides, default deny); the sentence says where to allow it.
 * - `unavailable`: this machine cannot start it (not installed, no fleet backend, a central).
 * - `memory_budget`: the machine's admission refused it.
 * - `filing_failed`: it started but could not be filed, so it was stopped.
 * - `refused`: any other refusal of the start (bad cwd, model unsupported), in the sentence.
 */
export type EngineDelegateRefusal = 'not_allowed' | 'unavailable' | 'memory_budget' | 'filing_failed' | 'refused'

export type EngineDelegateSpawnResult =
  | { ok: true; managedId: string }
  | { ok: false; code: EngineDelegateRefusal; sentence: string }

/**
 * 1.31 — a session that is the OWNER'S OWN, opened by an engine on the owner's behalf (the owner started it from an
 * engine surface, never an agent): a managed session of the host, so it shows in the fleet while it lives and, once
 * stopped, among the ended ones, where it reopens with its whole conversation. No consent list, no `requestedBy`, no
 * task. Only the host decides where it runs; the engine says WHAT it is (`instructions`, `mcp`) and speaks through the
 * returned handle.
 */
export interface EngineOwnerSessionSpawn {
  harness: HarnessId
  /** Absolute. */
  cwd: string
  model: string
  effort?: 'low' | 'medium' | 'high'
  /** The session's name in the fleet. */
  label: string
  /** The opening context, through the harness's official channel (same shape as `StructuredSpawn.instructions`). */
  instructions?: { text: string; block: string }
  /** Extra MCP servers for the session. Never carries a secret in `env`. */
  mcp?: readonly StructuredMcpServer[]
  /** The language of the owner's screen, for the sentences a driver writes into the chat. */
  lang?: 'en' | 'pt'
}

/** `unavailable`: this host cannot run one (no structured driver for the harness, harness not installed); `memory_budget`: admission refused it; `refused`: any other refusal, in the sentence. */
export type EngineOwnerSessionRefusal = 'unavailable' | 'memory_budget' | 'refused'

export type EngineOwnerSessionResult =
  | {
    ok: true
    managedId: string
    /**
     * The door on the session. It is the OWNER's: `send` and `submit` are typed WITHOUT the
     * `[from agentistics · surface]` header, so the words read in the conversation as what the owner said.
     * `follow` and `cancel` are the usual ones. It dies when the session ends (`fleet.stop`, or the process going).
     */
    session: StructuredSessionHandle
  }
  | { ok: false; code: EngineOwnerSessionRefusal; sentence: string }

/** 1.26 — a leader's successor the book asks the host to start (`EngineBookHost.spawnSuccessor`). */
export interface EngineBookSuccessorSpawn {
  /** The verified leader being replaced (a managed id). The successor inherits its folder and filing. */
  predecessorId: string
  taskId: string
  /** The successor's whole opening brief: the book's summary, bookmark and how to take over. */
  prompt: string
  /** Absent: the predecessor's own harness / the host's choice of model and account. */
  harness?: string
  model?: string
  account?: string
}

export interface EngineBookWorkState {
  currentWork?: { subtaskId?: string; source: 'board' | 'wait' | 'session' | 'idle'; pageIds: string[] }
  nextStep?: { source: 'wait' | 'queue' | 'takeover' | 'none'; id?: string; pageIds: string[] }
  lastHandbacks?: Array<{ sessionId: string; pageId: string; at: string }>
  open?: {
    sessions?: Array<{ id: string; role: 'leader' | 'worker'; state: string; subtaskId?: string; harness: string }>
    waits?: Array<{ id: string; until?: string; on: string }>
    queue?: Array<{ subtaskId: string; title: string; phase: string }>
    unsaved?: Array<{ path: string; branch: string }>
  }
  /** Present when the host supplied live board data; absent means the engine used its safe fallback. */
  source?: 'host' | 'fallback'
}

export type EngineBookSuccessorResult =
  | { ok: true; sessionId: string }
  | { ok: false; sentence: string }

/**
 * 1.26 — the host's side of a book takeover. The HOST spawns, stops and retires sessions; the engine only orders it
 * from the takeover run. A refusal is a value, never a throw the engine has to guess at.
 */
export interface EngineBookHost {
  /** Starts the successor through the host's own hand-off spawn path (`agentop session --handoff` semantics). */
  spawnSuccessor(req: EngineBookSuccessorSpawn): Promise<EngineBookSuccessorResult>
  /** Stops a session outright (an unconfirmed or partial successor). */
  stop(sessionId: string): Promise<{ closed: boolean }>
  /** Retires the predecessor the way `retirePredecessor` does: it is closed once it goes quiet. */
  retire(predecessorId: string, successorId: string): Promise<{ retired: boolean }>
  /** Re-parents the predecessor's live workers after the book successor is confirmed. */
  reparentWorkers?(predecessorId: string, successorId: string): Promise<{ moved: number }>
  /** Supplies board/fleet inputs for the bookmark; absent hosts use idle/none. */
  workState?(taskId: string): Promise<EngineBookWorkState | undefined>
  isAlive(sessionId: string): Promise<boolean>
  /** The board task a managed session is filed on, if any. */
  taskOf(sessionId: string): Promise<string | undefined>
  /** Does `token` prove `id` under the host's session-identity key? Checks only; the host never mints one here. */
  verifySession(id: string, token: string): Promise<boolean>
}

/** The host's fleet, as an engine may follow it (1.4) — and, from 1.7, delegate to (B6.2). */
export interface EngineFleet {
  /** Confirmed transitions only. Returns unsubscribe. A callback that throws is logged, never fatal. */
  subscribe(cb: (t: FleetTransition) => void): () => void
  /**
   * 1.7 — the harnesses an agent may start here: installed AND allowed by the person. OPTIONAL
   * (with `spawn`, `lastReply`, `stop`): a host before 1.7 offers no delegation.
   */
  delegateHarnesses?(): Promise<readonly HarnessId[]>
  /** 1.7 — starts a managed session for an engine's agent; consent and admission are the host's. */
  delegateSpawn?(req: EngineDelegateSpawn): Promise<EngineDelegateSpawnResult>
  /** 1.7 — the session's latest assistant reply (its handback), and whether it is still live. */
  lastReply?(managedId: string): Promise<{ ok: true; text: string; live: boolean } | { ok: false; reason: string }>
  /**
   * 1.31 (optional) — opens a session that is the OWNER's own (see `EngineOwnerSessionSpawn`). A host without it offers
   * no such session: the engine keeps whatever private conversation it had before.
   */
  openOwnerSession?(req: EngineOwnerSessionSpawn): Promise<EngineOwnerSessionResult>
  /** 1.7 — ends a session this engine started (an owner session too: it then shows among the ended ones and reopens). */
  stop?(managedId: string): Promise<void>
}

/**
 * Mirrors the host's `AuditAction` — must stay EQUAL (1.2; it was `string` before, which let an
 * engine write an action no audit reader knows). An engine audits only through `audit()`, so the
 * whole union is named: a narrower one would have to be widened every time the engine learns a
 * verb, which is a contract bump for no change of meaning.
 */
export type EngineAuditAction =
  | 'login.success' | 'login.failure' | 'login.mfa_challenge' | 'login.mfa_failure'
  | 'logout' | 'password.change' | 'password.reset_cli'
  | 'mfa.enable' | 'mfa.disable' | 'mfa.disable_refused' | 'mfa.recovery_used' | 'mfa.recovery_regenerated'
  | 'password.recover' | 'password.recover_failure' | 'password.reset_requested'
  | 'account.create' | 'account.update' | 'account.delete'
  | 'password.reset_admin'
  | 'team.create' | 'team.update' | 'team.delete'
  | 'token.mint' | 'token.rotate' | 'token.revoke'
  | 'machine.update'
  | 'machine.session_action'
  | 'repo.register' | 'repo.unregister'
  | 'config.update' | 'bootstrap.consume'
  | 'capability.denied' | 'authz.denied' | 'rate.blocked'
  | 'host.misdirected'
  | 'stepup.granted' | 'stepup.failure' | 'stepup.missing'
  | 'fleet.input.open' | 'fleet.input.denied'
  | 'shell.input.open' | 'shell.input.denied'
  | 'shell.override.enabled'
  | 'upgrade.started' | 'upgrade.denied'
  | 'provider.set' | 'provider.remove'
  // The vault (engine-api 1.5): a plaintext secret sealed, one still waiting because the vault could
  // not open, and one whose migration failed. meta names the purpose and the logical name ONLY —
  // never a value, a length or a fragment. Written to the machine's own `vault/audit.jsonl`.
  | 'vault.migrated' | 'vault.plaintext-pending' | 'vault.migration-failed'
  // NAVEGADOR S3 (host-only, additive): the person locked/unlocked a session's browser padlock.
  | 'browser.lock' | 'browser.unlock'

/** Mirrors the host's audit input. The host's builder still redacts secret-shaped fields. */
export interface EngineAuditEvent {
  action: EngineAuditAction
  actorId?: string
  targetId?: string
  ip: string
  meta?: Record<string, unknown>
}

/** Mirrors the host's notification payload. */
/** One state change of a native session (1.7, H17). */
export interface EngineNativeSessionEvent {
  sessionId: string
  /** `waiting-approval`: the runtime asked the person; `waiting`: a run ended; `working`: one started. */
  kind: 'working' | 'waiting' | 'waiting-approval'
  from?: 'working' | 'waiting' | 'waiting-approval'
  /** Absolute. */
  cwd: string
  label?: string
  /** The board task the session is filed on, when it is. */
  taskId?: string
  /** ISO. */
  at: string
}

export interface EngineNotification {
  type: 'error' | 'warning' | 'info' | 'success'
  code?: string
  meta?: Record<string, unknown>
  title?: string
  message?: string
}

/**
 * The part of the host's admission-control budget an engine reads — the SAME measurement the host's
 * own spawn gate (`admitSpawn`) decides from, so an engine and the host can never disagree about
 * whether this machine has room.
 *
 * 1.3: `unmeasured` and `budget.alarm`. Up to 1.2 an unmeasurable machine was reported as
 * `{ max: 0, used: 0, left: 0, percent: 0 }` — indistinguishable from a MEASURED machine with no
 * room — and the swap alarm was not carried at all, although it is the rule that refuses first: the
 * freeze admission control exists for happened with RAM reading free and swap at 97%.
 *
 * An engine starting a session applies the host's rule, in this order:
 * 1. `unmeasured: true` → admit, and SAY memory could not be checked (never a silent pass, never a
 *    refusal: `/proc` is Linux-only). `budget` is all zeros then and carries no meaning.
 * 2. `budget.alarm === 'swap'` → refuse, whatever `left` says.
 * 3. more sessions asked for than `left` → refuse, and say how many would fit.
 */
export interface EngineSpawnBudget {
  budget: {
    max: number
    used: number
    left: number
    percent: number
    /**
     * Why the budget is alarming, absent when it is not (1.3). `swap` — the machine is already
     * thrashing, and refuses a spawn regardless of `left`; `sessions` — `left` is nearly spent.
     */
    alarm?: 'sessions' | 'swap'
  }
  /**
   * `true` when this machine could not be measured (1.3). Explicit, because a measured `max: 0` is a
   * real answer ("nothing fits") and must never read as "not measured".
   */
  unmeasured: boolean
}

/**
 * One answer of the board (1.7). `body` is what the matching `/api/tasks` route answers with; a
 * refusal carries the route's own `reason` and its HTTP-equivalent `status` (404 for a thing that
 * does not exist, 409 for a claim someone else holds, 422/400 for a request the board will not do).
 * Never thrown.
 */
export type EngineBoardAnswer =
  | { ok: true; body: unknown }
  | { ok: false; status: number; reason: string; body?: unknown }

/** The board's operations an engine may call (1.7). Every write names its actor and session. */
export interface EngineBoard {
  list(): Promise<EngineBoardAnswer>
  get(ref: string): Promise<EngineBoardAnswer>
  next(q: { actor?: string; limit?: number }): Promise<EngineBoardAnswer>
  activity(q: { ref?: string; limit?: number }): Promise<EngineBoardAnswer>
  create(t: { title: string; detail?: string; actor: string; sessionId: string }): Promise<EngineBoardAnswer>
  /** Add (`title`, `isGroup`) or edit (`id` + columns) a subtask — the `/subtasks` route's body. */
  subtask(ref: string, payload: Record<string, unknown>, by: { actor: string; sessionId: string }): Promise<EngineBoardAnswer>
  comment(ref: string, c: { body: string; author: string; sessionId: string; subtaskId?: string }): Promise<EngineBoardAnswer>
  status(ref: string, s: { status: string; actor: string; sessionId: string; reason?: string; blockedBy?: string[]; allowOpenSubtasks?: boolean }): Promise<EngineBoardAnswer>
  claim(ref: string, c: { by: string; sessionId: string; leaseMs?: number; note?: string; takeover?: boolean; release?: boolean }): Promise<EngineBoardAnswer>
  /**
   * Files the session produced (verification screenshots, EVID.1), stored in the host's attachment
   * store and posted as ONE comment. The engine has read the bytes under its own policy; the host
   * checks kind and size again and never reads a path.
   */
  attach(ref: string, a: { files: Array<{ name: string; bytes: Uint8Array }>; author: string; sessionId: string; subtaskId?: string; note?: string }): Promise<EngineBoardAnswer>
}

/**
 * What a native session has cost so far, as the ENGINE states it (1.7) — the only party that holds
 * its model calls. `null` / absent = not measured, never zero (the board's own rule).
 */
export interface NativeSessionUsage {
  /** Model calls folded in. */
  responses: number
  /** The person's messages (the board's "rounds"). */
  rounds: number
  /** Input + output + cache tokens, when every response reported them; `null` otherwise. */
  tokens: number | null
  /** Dollars; `null` when no response could be priced. */
  costUSD: number | null
  /** True when EVERY priced response was priced by what its provider stated (not a rate table). */
  costMeasured: boolean
  /** The model of the last response, when one named it. */
  model?: string
  /** When this snapshot was taken, ISO. */
  updatedAt: string
  /**
   * H24 (optional): per model, when the session ran on more than one (a mid-session switch). Same
   * money rules per model as the total; an unpriceable model reads `costUSD: null`.
   */
  byModel?: Record<string, { responses: number; tokens: number | null; costUSD: number | null }>
}

/** A native session filed on the task board. */
export interface NativeSessionLink {
  id: string
  sessionId: string
  taskId: string
  subtaskId?: string
  linkedAt: string
  /** The session's label, for the board's session list (1.7). */
  label?: string
  /** The session's working directory (1.7). */
  cwd?: string
  /** The engine's latest usage snapshot (1.7). Absent = nothing reported yet. */
  usage?: NativeSessionUsage
}

export type FileResult = { ok: true; id: string } | { ok: false; reason: string }

/** Mirrors the host's bounded body reader — an engine never calls `req.json()`. */
export type ReadJsonLimited = <T>(
  req: Request,
  maxBytes: number,
) => Promise<{ ok: true; value: T } | { ok: false; error: 'too_large' | 'invalid_json' }>

/** Mirrors the host's error sanitiser — a client gets a code and a ref, never the message. */
export type SafeError = (
  err: unknown,
  opts: { verbose: boolean },
) => { body: { error: string; ref: string }; logLine: string }

/**
 * The host's browser-provenance policy: the extra origins it allows (`AGENTISTICS_ALLOWED_ORIGINS`)
 * and whether it runs as a dev server (no embedded dashboard — Vite's origin is then same-site). An
 * engine route that runs a provenance check STRICTER than the host's CSRF gate reads both here
 * rather than re-deriving them from the environment.
 */
export interface EngineOriginPolicy {
  allowedOrigins: string[]
  dev: boolean
}

/**
 * Why the vault would not seal or open. `purpose` — the engine asked for a purpose outside
 * `engine/…`; the others are the vault's own states (docs/security.md § "Secrets at rest").
 */
export type VaultRefusal = 'uninitialized' | 'locked' | 'protector-lost' | 'wrong-machine' | 'tampered' | 'purpose'

export type SealResult = { ok: true; sealed: Uint8Array } | { ok: false; code: VaultRefusal; sentence: string }
export type OpenResult = { ok: true; plaintext: Uint8Array } | { ok: false; code: VaultRefusal; sentence: string }

/**
 * 1.5 — the machine's vault, as an engine may use it. The engine keeps owning its file layout (names,
 * atomic writes, the mode check); the host owns the key. AES-256-GCM under a per-purpose HKDF subkey
 * of the machine's data key, so a blob sealed for `engine/provider-key` cannot be opened as the
 * host's GitHub token even before the AAD check.
 *
 * 1.6 — `open()` returns a fresh `Uint8Array` per call and the engine MUST `fill(0)` it after use and
 * never cache it (per-use decrypt, SECRETS.4 §5.2). The new locked causes come back as
 * `code: 'locked'` + `lockedBy`; `VaultRefusal` is deliberately NOT widened.
 */
export interface EngineSecretsStatus {
  state: 'open' | 'locked' | 'uninitialized' | 'unavailable'
  protector: string | null
  sentence: string | null
  /** 1.6 — why it is locked (only while `state === 'locked'`). Absent on a 1.5 host. */
  lockedBy?: 'start' | 'auto-lock' | 'user' | 'stepup-frozen' | 'presence-lost'
  /** 1.6 — ms until auto-lock while open; `null` when there is no auto-lock. Absent on a 1.5 host. */
  autoLockInMs?: number | null
}

export interface EngineSecrets {
  /** Never throws. `sentence` is the refusal for any state but `open`. */
  status(): EngineSecretsStatus
  /**
   * 1.6 — called on every state change; returns an unsubscribe. Absent on a 1.5 host: an engine that
   * wants to wait for an unlock then falls back to asking `status()` when it next needs a secret.
   */
  onStateChange?(cb: (state: EngineSecretsStatus) => void): () => void
  /** `purpose` MUST start with `engine/` — the host refuses any other (`code: 'purpose'`). */
  seal(purpose: `engine/${string}`, name: string, plaintext: Uint8Array): Promise<SealResult>
  open(purpose: `engine/${string}`, name: string, sealed: Uint8Array): Promise<OpenResult>
}

/**
 * 1.23 — secrets sealed to THIS MACHINE, independent of the vault's lock state. For values an engine
 * must be able to use unattended, 100% of the time (a model-provider API key, a voice-service key):
 * they stay encrypted at rest, but opening one never needs the person to unlock anything. The vault
 * (`EngineSecrets`) stays for values handed to models during a session.
 *
 * The wrapping key is a random machine key kept by the platform's silent protector (macOS Keychain,
 * Windows DPAPI — also from WSL —, Secret Service, systemd-creds), never by the vault. When none
 * answers, the host falls back to a weaker, explicit mode (`strength: 'file'`: a 0600 key file bound to
 * the machine id) and says so in `status()`; it NEVER stores plaintext. The envelope is the same as
 * `EngineSecrets` (AES-256-GCM, per-purpose subkey, AAD binds purpose + name + machine key id), so a
 * blob copied to another machine refuses with `wrong-machine`. `open()` returns a fresh `Uint8Array`
 * per call: the engine MUST `fill(0)` it after use and never cache it. `VaultRefusal` is not widened:
 * `uninitialized` = no protector available, `protector-lost` = the machine key cannot be unwrapped any
 * more; `locked` is never returned.
 */
export interface EngineMachineSecretsStatus {
  /** `true` when a machine key is (or can be) held; `false` = nothing can be sealed right now. */
  available: boolean
  /** The protector as the person knows it ("Windows (DPAPI, reached from WSL)"); `null` when unavailable or not yet checked. */
  protector: string | null
  /** `os` = an operating-system keystore holds the machine key; `file` = the weaker explicit fallback; `null` = unavailable. */
  strength: 'os' | 'file' | null
  /** Why it is unavailable, or what the weaker mode means; `null` otherwise. Never carries a value. */
  sentence: string | null
}

export interface EngineMachineSecrets {
  /** Never throws, never blocks: the last known state (`available: false` until `ready()` has settled once). */
  status(): EngineMachineSecretsStatus
  /** Settles the protector choice (probing may take about a second) and returns the status. Never throws. */
  ready(): Promise<EngineMachineSecretsStatus>
  /** `purpose` MUST start with `engine/` — any other is refused (`code: 'purpose'`). */
  seal(purpose: `engine/${string}`, name: string, plaintext: Uint8Array): Promise<SealResult>
  open(purpose: `engine/${string}`, name: string, sealed: Uint8Array): Promise<OpenResult>
}

export interface EngineMemoryFact {
  chainId: string
  factId: string
  scope: 'repo' | 'person'
  repoKey?: string
  category: 'decision' | 'convention' | 'pitfall' | 'preference' | 'other'
  /** `null` when the statement is no longer in the content store. */
  statement: string | null
  origin: 'person' | 'model' | 'derived'
  validFrom: string
  /** `null` = current; set when a later version closed it. */
  validTo: string | null
  sessionId: string | null
  supersedes?: string
}

export interface EngineMemory {
  recall(q: { repoKey: string | null }): Promise<EngineMemoryFact[]>
  list(): Promise<EngineMemoryFact[]>
  forget(chainId: string): Promise<{ ok: true; versions: number } | { ok: false; reason: 'not-found' | 'journal-unavailable' }>
}

/**
 * An answer the host already holds for a model call, by its deterministic invocation id (INV.1).
 * Only what the loop needs to carry on; never a raw body or a credential.
 */
export interface EngineCachedInvocation {
  messageId: string
  servedModel: string
  /** The provider's usage as the runtime's own `ProviderUsage` (`@agentistics/core`). */
  usage: unknown
  usageAnomalies?: unknown[]
  stopReason: unknown
  /**
   * `reasoning` (B9.1, 1.8): the model's reasoning — an Anthropic thinking block keeps the `signature`
   * (or `redactedData`) it must be resent with, so a replayed answer can continue a tool turn. A host
   * stores the parts as JSON and hands them back unchanged.
   */
  content: ReadonlyArray<
    | { type: 'text'; text: string }
    | { type: 'tool_use'; id: string; name: string; input: unknown }
    | { type: 'reasoning'; text: string; signature?: string; redactedData?: string }
    | { type: 'other'; rawType: string }
  >
  requestId?: string
}

export interface EngineInvocationCache {
  /** `null`/`undefined` = nothing held. A hint: a throw is a miss and the call is simply made. */
  get(invocationId: string): Promise<EngineCachedInvocation | null | undefined>
}

/**
 * 1.11 — VAULT.PERSONAL §8.3: a native session's agent USES the personal secrets its person granted to
 * that session, without the model ever seeing a value. The host holds the grants (memory only, gesture
 * to create, gone on lock); the engine asks at TOOL CALL time and never stores what it gets.
 */
export interface EngineVaultRefs {
  /**
   * OBSOLETE: the legacy env overlay. Hosts return ONLY secrets that do not require "Sempre confirmar".
   * Confirmable secrets must be requested through `use`.
   */
  env(sessionId: string): Promise<Record<string, string>>
  /**
   * The secrets THIS command cites, each decided through the host's use gate now. A refused reference
   * never appears in `env`; a malformed or unknown reference is refused too.
   */
  use?(sessionId: string, refs: string[], ctx: { command: string; callId: string }): Promise<{
    env: Record<string, string>
    refused: { ref: string; code: string; sentence: string }[]
  }>
  /** Notify the engine when a session's grant is revoked or the vault locks (`'*'`). */
  onRevoke?(cb: (sessionId: string | '*') => void): () => void
  /**
   * The text with this session's granted values — and their base64/url/hex forms — replaced by
   * `«vault:NAME»`. Unchanged (no work) for a session without a grant. Call it on every tool OUTPUT
   * before the model, the history, the journal or the UI stream sees it.
   */
  scrub(sessionId: string, text: string): Promise<string>
}

export interface EngineHostServices<E extends EngineEvent = EngineEvent> {
  /** Where things live. The engine reads no config of its own. */
  paths: {
    dataDir: string
    defaultDataDir: string
    contentDir: string
    home: string
    /** The env-override-resolved roots the host owns. */
    harnessRoots: Partial<Record<HarnessId, string>>
    /**
     * OpenCode's database FILE, as the host resolved it (1.2). `OPENCODE_DB_PATH` may point it
     * outside `harnessRoots.opencode`, so `<root>/opencode.db` is not the same answer.
     */
    opencodeDbPath: string
  }
  /** The public journal. `null` = journal off or unwritable — the engine must cope. */
  journal: {
    sink(): Promise<ProviderJournalSink<E> | null>
    status(): JournalStatus
    /**
     * ART.2 (1.8, optional): the journal's RARE events of these types (the artifact store's metadata),
     * oldest first, for one session when `sessionId` is given — read through the host's rare-event
     * side table, never a walk of the whole journal. Absent: the engine keeps no artifact index.
     */
    readRare?(types: readonly string[], opts?: { sessionId?: string }): Promise<readonly unknown[]>
  }
  /**
   * The machine's policy floor as GLOBS (1.3): `protectedGlobs(rules)` over the backup plan's
   * `secret` rows, in the dialect `floor.ts` defines (`~/`, `*`, `**`). This is the floor an engine
   * must enforce — a `contains` row (`.key`) has no single path, only a glob.
   */
  protectedGlobs: readonly string[]
  /**
   * 1.2 — DEPRECATED, kept for an engine built against 1.2: the same floor as ABSOLUTE paths
   * (`$HOME` joined with each row), plus, since 1.3, the absolute form of every glob in
   * `protectedGlobs` — so an engine that widens each entry into `<p>`, `<p>*`, `<p>*\/**` globs gets
   * the `contains` rows too. An engine built against 1.3 reads `protectedGlobs` instead.
   */
  protectedPaths: readonly string[]
  /** The host's exposure capabilities, read — never re-derived. */
  caps: Readonly<Record<CapabilityName, boolean>>
  /** A central never runs the runtime. */
  isCentral(): boolean
  flag(name: EngineFlag): boolean
  /** Optional experimental flows surface. Absent on hosts before contract 1.16. */
  flows?: { ops: Readonly<Record<string, EngineFlowOp>> }
  /** 1.17, optional: act on the session a surface was opened from (`structured.ts`). Absent on an older host. */
  structuredSessions?: EngineStructuredSessions
  audit(event: EngineAuditEvent): void
  readJsonLimited: ReadJsonLimited
  safeError: SafeError
  spawnBudget(): Promise<EngineSpawnBudget>
  notify(n: EngineNotification): void
  /**
   * 1.7 (H17), optional: a NATIVE session's own state change, into the host's event channel (the
   * inbox `agentop events` reads, and its desktop/peer delivery). Facts only — no question text, no
   * tool input. Fire-and-forget: never throws, never delays the run. Absent on an older host, and a
   * native session is then simply not in that channel.
   */
  events?: { nativeSession(e: EngineNativeSessionEvent): void }
  /**
   * B6.6 (1.8, optional): memory — facts folded from the journal's `memory.*` events. The HOST enforces
   * the scope on the read path (`recall` answers one repository's facts and the person's, §24.6 rule 3)
   * and forgetting deletes the statements. Writes are the engine's own `memory.noted` events through
   * `journal.sink()`, their statements in `paths.contentDir`. Absent on an older host: no memory.
   */
  memory?: EngineMemory
  /**
   * B6.4 (1.8, optional): the origins this host's own server answers on (`http://127.0.0.1:<port>`, …).
   * The engine's browser runtime never drives them — a page the model opens must not reach the
   * product's own API. Absent: the engine assumes the default port.
   */
  serverOrigins?: readonly string[]
  /**
   * B8.8 (1.8, optional): an environment variable the PERSON named in a declaration (`{env:VAR}` in an
   * MCP server's env or headers). The engine reads no environment of its own; it asks for exactly the
   * names a declaration references. Absent: such a reference reads as unset.
   */
  environment?: { get(name: string): string | undefined }
  lang(): 'en' | 'pt'
  /** The board, for filing native sessions. The ONLY write into a public store an engine gets. */
  tasks: {
    fileNative(link: Omit<NativeSessionLink, 'id' | 'linkedAt'>): Promise<FileResult>
    unfileNative(sessionId: string): Promise<void>
    /**
     * The task board's own operations, in process (1.7, B6.5): what a native session's `board.*`
     * tools call. OPTIONAL: absent on an older host, and a 1.7 engine then offers no board tools.
     * The host runs each operation through the SAME functions its `/api/tasks` routes use, so a
     * refusal is the route's own `reason`; the engine's policy has already judged the call (reads
     * free, writes under the session's grant), and every write lands in the board's own activity log under its actor.
     */
    board?: EngineBoard
    /**
     * 1.7 — refresh the usage snapshot of a session ALREADY filed; never files, moves or unfiles one
     * (a person's filing is not the engine's to change). Absent on an older host.
     */
    reportNativeUsage?(sessionId: string, usage: NativeSessionUsage): Promise<void>
  }
  /**
   * The public functions an engine reuses (1.2: the full `ReuseSurface`). A 1.1 host passed `{}`;
   * an engine built against 1.2 never loads on one (`apiCompatible`), and still checks completeness
   * (`missingReuseMembers`) rather than trusting a value it did not type-check.
   */
  readers: ReuseSurface
  /** The host's browser-provenance policy (1.2). */
  originPolicy(): EngineOriginPolicy
  /**
   * The machine's vault (1.5). OPTIONAL: a host before 1.5 has none, and an engine that finds it
   * absent REFUSES to store a secret ("This agentop is too old to store keys encrypted — update it
   * (agentop upgrade).") and may only read a legacy plaintext one it already has, read-only. It never
   * writes a new plaintext secret.
   */
  secrets?: EngineSecrets
  /**
   * 1.23 — secrets sealed to this machine, usable with the vault locked (`EngineMachineSecrets`). OPTIONAL: a host
   * before 1.23 has none, and an engine then keeps its unattended keys wherever it kept them before.
   */
  machineSecrets?: EngineMachineSecrets
  now(): Date
  /**
   * The contract version THIS host speaks (1.4) — `ENGINE_API_VERSION` of the engine-api it was built
   * with. Absent on an older host, which is how an engine knows not to read a 1.4 member or ask a 1.4
   * flag. Optional: an engine built against 1.3 never reads it.
   */
  apiVersion?: string
  /** The fleet's confirmed transitions (1.4). Absent = the host offers none (an engine copes). */
  fleet?: EngineFleet
  /**
   * 1.32 (J.5 D1b, optional) — how a managed session runs, so the ENGINE can enforce the pack-suggestion rule: only an
   * `interactive` session may show a card; `no-questions` (approval mode), `away` (autonomous mode in force) and
   * `worker-brief` (a worker opened by a leader) must load the pack instead. null: not a managed session / unknown.
   * Absent: the engine fails closed (no suggestions).
   */
  sessionMode?(sessionId: string): Promise<'interactive' | 'no-questions' | 'away' | 'worker-brief' | null>
  /**
   * 1.26 (optional) — what the hand-off book needs of the host for a leader takeover (`EngineBookHost`). Absent on
   * an older host: the engine starts no successor and answers a takeover with 501.
   */
  book?: EngineBookHost
  /**
   * 1.7 — the port this host's own API server listens on (`PORT`), so an engine can WRITE it into a
   * harness's exporter configuration (`agentop ingest install claude --channel otlp`). Never for the
   * engine to call the host over loopback: the host's services are this object.
   */
  serverPort?(): number | null
  /**
   * 1.7 — INV.1 (additive, optional): the host's held answers by invocation id — the
   * Cloud's egress proxy. Absent on every host today. Asked before a RESUMED run re-sends a call;
   * a hit is journaled `model.completed {replayed: true}`.
   */
  invocationCache?: EngineInvocationCache
  /**
   * 1.8 — grants of the person's own secrets to native sessions (VAULT.PERSONAL §8.3). OPTIONAL: a host
   * before 1.8 has none, and an engine then offers no vault references to its sessions (a `vault://`
   * reference in a command stays literal and fails visibly) — it never resolves one itself.
   */
  vaultRefs?: EngineVaultRefs
  /**
   * 1.22 (V-CONTRATO, optional) — the roots an opaque `ChatHistoryRef.accountRef` authorizes: the isolation
   * environment that account passes to its own child (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, …). `null` for an
   * account the host does not know. Absent on an older host: every `accountRef` is then `unknown-account` —
   * an engine NEVER reads a named account's history from the default roots.
   */
  chatAccounts?: EngineChatAccounts
  /**
   * 1.34 (optional) — whether this machine is signed in to the Cloud, for an engine that serves what the Cloud
   * publishes. Read-only: no token, key or e-mail crosses. Absent on an older host.
   */
  cloud?: EngineCloud
}

/** 1.34 — see `EngineHostServices.cloud`. */
export interface EngineCloud {
  status(): Promise<{ connected: boolean; cloudUrl?: string; appVersion: string }>
  /** A sign-in or sign-out happened (a pairing was written or removed). Returns the unsubscribe. */
  onChange(fn: () => void): () => void
}

/** 1.22 — see `EngineHostServices.chatAccounts`. */
export interface EngineChatAccounts {
  envOf(accountRef: string): Readonly<Record<string, string>> | null
}
