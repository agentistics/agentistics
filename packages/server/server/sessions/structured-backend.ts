/**
 * structured-backend.ts — F2.0: ONE structured-session backend for every harness, as a COMPOSITE
 * `SessionBackend` over tmux. It generalises A5.4's `acp-backend.ts` (which is now this module with the
 * flag off and nothing but ACP).
 *
 * Routing (`structured-route.ts`, pure):
 * - a WEB-born spawn, flag `adapter-chat` ON, a READY driver for the harness (`Engine.structured`, or a
 *   1.9 engine's `Engine.acp` adapted) → started over the harness's protocol;
 * - A5.4's opt-in (`preferences.acpHarnesses` + `Engine.acp`) → exactly as before;
 * - everything else → tmux only when the request permits localShell; otherwise refused.
 *
 * Fallback, both ends: a structured start that is refused goes to tmux with the SAME request; a
 * structured session whose driver FAILS mid-life (`onExit({kind:'failed'})`) is resumed in tmux by its
 * conversation id under the SAME managed id (`provider.resumeSpawn`), so the row continues as a TUI.
 * Requests with localShell=false never take either terminal fallback; their durable record retains
 * that policy through reattachment and failed recovery.
 *
 * What each verb means for a structured session:
 * - `capture` / `captureTerminal` — the driver's rendered view (never journaled);
 * - `sendText` — the next prompt; `sendKey('<digit>')` / `sendChoiceText` / `answer` — the open
 *   request, answered THROUGH THE DRIVER (no keystroke reaches anything); `Escape` / `C-c` — cancel;
 * - `activityOf` / `dialogOf` / `attentionOf` — what the protocol states;
 * - `chatOf` — the session's own chat channel (turns, `live` text, `state`) for the adapter chat stream;
 * - `kill` — end it; `attachCommand` — no terminal to attach to, said in a sentence.
 */
import { stopSessionProcesses } from './session-reaper-io'
import { redactSecrets } from '@agentistics/core'
import { CAPS } from '../exposure'
import type {
  EngineAcp, EngineAcpSession, EngineStructured, HarnessChat, HarnessChatDelta, HarnessId,
  StructuredAnswer, StructuredAttention, StructuredDeclaration, StructuredDriverId, StructuredExit,
  StructuredSession, StructuredSpawn, StructuredStart, StructuredSubmit,
} from '@agentistics/engine-api'
import { answerFits, limitsOf, TUI_LIMITS } from '@agentistics/engine-api'
import { SPAWN_SPECS } from './spawn-spec'
import { prepareHarnessProviderEnv, type ProviderEnvEngine } from './harness-provider-env'
import { assertFolderReviewed, ensureClaudeProjectTrusted } from './claude-trust'
import { forkUnavailableNotice, harnessBlockedNotice, lacksProvider, providerMissingNotice } from './harness-notice'
import { provisionMark, provisionNote } from './provision-trace'
import { SessionNotice } from './action-error'
import type { DurableStore, DurableTransport, SavedSpawn } from './structured-durable'
import { pidAlive } from './structured-durable'
import {
  HERMES_STRUCTURED_ONLY_NOTICE, modeNeedsProtocolSentence, routableDriver, routeSpawn, structuredOrigin, whyNotStructured,
  type NotStructuredWhy, type SpawnRoute,
} from './structured-route'
import type { BackendSession, BackendSpawn, SessionActivity, SessionBackend, TerminalCapture } from './types'

/** The loaded engine's `harnessProviders` (1.33), or null (harness-provider-env.ts is pure and is handed it). */
async function providerEngine(): Promise<ProviderEnvEngine | null> {
  try { return (await import('../engine/load')).engine()?.harnessProviders ?? null } catch { return null }
}

/** Which harness an argv starts — by its binary's base name against the spawn specs. */
export function harnessOfArgv(argv: readonly string[]): HarnessId | null {
  const bin = (argv[0] ?? '').split(/[\\/]/).pop() ?? ''
  for (const [h, spec] of Object.entries(SPAWN_SPECS)) if (spec && spec.bin === bin) return h as HarnessId
  return null
}

export interface StructuredProvider {
  /** Persist only after terminal creation succeeds. */
  onProvisionFallback?(id: string, fallback: import('./types').ProvisionFallback): Promise<void>
  /** `Engine.structured` (1.10), or null. */
  structured(): Promise<EngineStructured | null>
  /** `Engine.acp` (1.7), or null — A5.4's opt-in path, and a 1.9 engine's only structured driver. */
  acp(): Promise<EngineAcp | null>
  /** `preferences.acpHarnesses`, read fresh each spawn. */
  allowed(): Promise<readonly string[]>
  /** SESSAO.PROVISIONAMENTO-VISIVEL — why the engine is absent (`EngineStatus.reason`), null when it is present. Absent = unknown. */
  engineAbsent?(): Promise<string | null>
  /** `featureOn('adapter-chat')`, read each spawn. Absent = on (F4.A); '0' turns it off. */
  flagOn?(): boolean
  /** The tmux spawn that resumes `conversationId` under the same managed id; null = no resume possible. */
  resumeSpawn?(req: BackendSpawn, conversationId: string): Promise<BackendSpawn | null>
  /**
   * The protocol stated the conversation id. Reported once — unless it answers `'retry'` (the link
   * was refused for a reason that can pass: a contended lock, a holder that may end), and then it is
   * reported again on a later `list()`, after `retryMs` when given.
   */
  onConversation?(id: string, conversationId: string): void | Promise<void | { retry: true; retryMs?: number }>
  /** 1.20 — the person's screen language (`StructuredSpawn.lang`); absent = English. */
  lang?(): Promise<'en' | 'pt'>
  /** A session is now hosted over its protocol (route `structured` only). */
  onStarted?(id: string, driver: StructuredDriverId): void
  /** Persist a normal end BEFORE its durable/live records disappear. */
  onEnded?(id: string, endedAt?: string): Promise<unknown>
  /**
   * The registry says this session ENDED (`endedAt`). A closed session is never brought back by
   * itself: a child that dies under it is not relaunched, structured or in tmux. Measured 03/11 — the
   * claude of two EXITED leaders was stopped by pid and a fresh relay was up three minutes later.
   * Absent = never closed (the old behaviour). A read that fails answers false.
   */
  closed?(id: string): Promise<boolean>
  /** A structured session fell back to tmux (or could not), for the log / the row's note. */
  onFallback?(id: string, outcome: { reason: string; resumed: boolean; structured?: boolean }): void
  /**
   * F3.3 — before a structured start: what the tmux backend does before every pane (the session-identity
   * key the agentistics MCP proves its session with, `session-identity.ts`). Absent = nothing.
   */
  prepare?(): Promise<void>
  /**
   * F2.0b — where a structured child lives so it SURVIVES the server (`structured-durable.ts`). Absent:
   * the driver spawns its child itself and it dies with this process (F2.0's behaviour).
   */
  durable?: DurableStore
  /**
   * The model the session's registry row records. A live switch changes the row, not the spawn request this
   * process (or the durable relay) kept, so everything that brings a session back asks here. Null = none.
   */
  modelOf?(id: string): Promise<string | null>
  /** F2.0b — the conversation a row is linked to, from the registry (for a session this process does not drive). */
  conversationOf?(id: string): Promise<string | null>
  /**
   * THE FLOOR OF THE TERMINAL POLICY: does this PROFILE give host power (`CAPS.localShell`)? Absent reads the
   * process's own exposure profile, so a caller that forgets `BackendSpawn.localShell` (it is opt-in, per
   * request: `undefined` used to mean "terminal allowed") still cannot reach tmux on a server without it.
   * `BackendSpawn.localShell === false` can only narrow further. Injectable so the policy is tested.
   */
  localShell?(): boolean
  /** F2.0b — a session was re-attached after a restart (or could not be), for the log. */
  onReattach?(id: string, outcome: { ok: true } | { ok: false; reason: string; resumed: boolean }): void
  /**
   * INCIDENTE.SERVER 06/12 — how long ONE re-attach may take (driver start + replay of the record) before it
   * is abandoned WITHOUT ending the child. Default `REATTACH_DEADLINE_MS`. Injectable for tests.
   */
  reattachDeadlineMs?: number
  /** How long `list()` waits for a re-attach in flight before answering without it. Default `REATTACH_LIST_WAIT_MS`. */
  reattachListWaitMs?: number
  /** INCIDENTE.P4 — how long a structured START (driver prepare, provider env, `reg.start`) may take. Default `START_DEADLINE_MS`. */
  startDeadlineMs?: number
  /** INCIDENTE.P4 — how long the driver prepare / provider-env step of a start may take. Default `START_PREPARE_MS`. */
  startPrepareMs?: number
}

/**
 * INCIDENTE.SERVER 06/12 — the fleet must never wait on a re-attach without a bound. `list()` used to
 * `await reattaching`, and a re-attach's replay (`rt.done`) had no deadline: one relay whose replay never
 * finished hung EVERY fleet poll for the life of the server, and with it `/api/fleet`, session messages,
 * `fleet act` and the UI ("last known list, waiting for this machine"). Measured on the incident machine: a
 * boot whose re-attach took 28 s held the first poll for 28 s; one that never finished held it forever.
 */
export const REATTACH_DEADLINE_MS = 45_000
export const REATTACH_LIST_WAIT_MS = 2_000
/**
 * INCIDENTE.P4 — a START had no bound at all: `provider.prepare`, `prepareHarnessProviderEnv` and `reg.start` were awaited
 * bare, so one that never resolved held the spawn (and its id in `starting`) forever. `reg.start` gets MORE than the
 * engine's own 90 s ACP opening, so the engine's refusal sentence arrives first and wins; this is the backstop.
 */
export const START_DEADLINE_MS = 120_000
export const START_PREPARE_MS = 60_000
/** After a re-attach is abandoned, the next try waits this long (it is retried, never forgotten). */
export const REATTACH_RETRY_MS = 60_000

/** Resolves `p`, or `null` once `ms` passed — the loser keeps running, its result is simply not waited for. */
function withinMs<T>(p: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<null>(r => { timer = setTimeout(() => r(null), ms) })
  return Promise.race([p, late]).finally(() => clearTimeout(timer))
}

/** F2.0b — what `toTerminal` did. */
export type ToTerminalOutcome =
  | { ok: true }
  | { ok: false; why: 'not-structured' | 'no-conversation' | 'no-resume' | 'still-running' | 'spawn-failed' | 'hermes-structured-only' }

/**
 * F2.0b — the session as the host drives it, with every call RECORDED (`calls.jsonl`) so a re-attach
 * can make the same calls on a re-created driver. A call is recorded after it returns: its writes are
 * then queued, not yet sent, so the record is on disk before the bytes leave this process.
 */
export function recordingSession(s: StructuredSession, t: Pick<DurableTransport, 'record'>): StructuredSession {
  return {
    id: s.id, driver: s.driver, harness: s.harness,
    conversationId: () => s.conversationId(),
    activity: () => s.activity(),
    attention: () => s.attention(),
    screen: n => s.screen(n),
    lastActivityMs: () => s.lastActivityMs(),
    // Optional members are forwarded only where the driver has them — absent stays absent.
    ...(s.usage ? { usage: () => s.usage!() } : {}),
    ...(s.title ? { title: () => s.title!() } : {}),
    ...(s.modes ? { modes: () => s.modes!() } : {}),
    ...(s.mode ? { mode: () => s.mode!() } : {}),
    // MODE.EVERYWHERE — setting a mode WRITES to the child, so it is recorded (before the write leaves,
    // like every call here) and a re-attach makes it again in the same place.
    ...(s.setMode ? { setMode: (id: string, key?: string) => { t.record({ op: 'setMode', id, ...(key ? { key } : {}) }); return s.setMode!(id, key) } } : {}),
    ...(s.models ? { models: () => s.models!() } : {}),
    ...(s.model ? { model: () => s.model!() } : {}),
    // 1.20 — a model switch WRITES to the child (set_config_option), so it is recorded like setMode.
    ...(s.setModel ? { setModel: (id: string, key?: string) => { t.record({ op: 'setModel', id, ...(key ? { key } : {}) }); return s.setModel!(id, key) } } : {}),
    // A read: the host acts on it through `cancel()` below, which is what gets recorded.
    ...(s.stalled ? { stalled: () => s.stalled!() } : {}),
    prompt(text) { const ok = s.prompt(text); if (ok) t.record({ op: 'prompt', text }); return ok },
    answer(a, key) {
      const ok = s.answer(a, key)
      if (ok) t.record({ op: 'answer', ...(key ? { key } : {}), ...(a.choice !== undefined ? { choice: a.choice } : {}), ...(a.text !== undefined ? { text: a.text } : {}), ...(a.requestId !== undefined ? { requestId: a.requestId } : {}) })
      return ok
    },
    cancel() { s.cancel(); t.record({ op: 'cancel' }) },
    // 1.21 (ADAPTER.LIMITES E7) — the keyed members are NOT recorded here: the driver records each one itself, through
    // this same transport, after its ledger claimed the key and right before the write (claim → record → write, spec
    // §4.2). Recording here would put the record BEFORE the claim (E1 open point 1) and a replay would then make writes
    // for keys nobody claimed. `requestState` is a read.
    ...(s.submit ? { submit: (r: StructuredSubmit) => s.submit!(r) } : {}),
    ...(s.amend ? { amend: (requestId: string, text: string, key: string) => s.amend!(requestId, text, key) } : {}),
    ...(s.cancelRequest ? { cancelRequest: (requestId: string, key: string) => s.cancelRequest!(requestId, key) } : {}),
    ...(s.requestState ? { requestState: (requestId: string) => s.requestState!(requestId) } : {}),
    follow: (max, on) => s.follow(max, on),
    onExit: cb => s.onExit(cb),
    dispose: () => s.dispose(),
  }
}

const toActivity = (a: string): SessionActivity => (a === 'starting' ? 'working' : a as SessionActivity)

const LEGACY_ATTACH = 'This session is driven over ACP: there is no terminal to attach to. Use the fleet to prompt it.'
const STRUCTURED_ATTACH = 'This session is driven over its harness\'s protocol: there is no terminal to attach to. Use the fleet to prompt it, or open it in a terminal (a resume of the same conversation).'

const ACP_ABSENT = (h: string) => `the 1.9 engine drives ${h} over ACP without stating this`
/** What a 1.9 engine's bare ACP handle can say, honestly: little beyond prompt / answer / cancel. */
export function acpLegacyDeclaration(h: HarnessId): StructuredDeclaration {
  const no = { absent: ACP_ABSENT(h) }
  return {
    assignId: no, resume: no, model: no, effort: no, mcp: no,
    instructions: { channel: 'first-message', reason: `the 1.9 ACP handle takes no context field for ${h}` },
    live: no, permissions: { via: 'ACP session/request_permission' }, questions: no, cancel: { via: 'ACP session/cancel' },
  }
}

/**
 * A 1.7–1.9 engine's `EngineAcpSession` as a `StructuredSession`. `conversationId` stays null (that
 * handle never said which store id it was), so nothing is ever recorded from it; `follow` states the
 * session's state only (no turns: the files remain the source of those for a 1.9 engine).
 */
export function acpSessionAsStructured(s: EngineAcpSession, harness: HarnessId, pollMs = 500): StructuredSession {
  const attention = (): StructuredAttention | null => {
    const d = s.dialog()
    return d ? { requestId: 'acp', kind: 'permission', options: d.options.map((label, i) => ({ id: String(i + 1), label })) } : null
  }
  const exitCbs = new Set<(e: StructuredExit) => void>()
  let exitTimer: ReturnType<typeof setInterval> | null = null
  let exited = false
  const fireExit = (e: StructuredExit) => { if (exited) return; exited = true; if (exitTimer) clearInterval(exitTimer); for (const cb of exitCbs) cb(e) }
  return {
    id: s.id, driver: 'acp', harness,
    conversationId: () => null,
    activity: () => s.activity(),
    attention,
    screen: n => s.screen(n),
    lastActivityMs: () => s.lastActivityMs(),
    prompt: t => s.prompt(t),
    answer(a) {
      const fit = answerFits(attention(), a)
      if (!fit.ok || a.choice === undefined || a.text !== undefined) return false
      return s.answer(a.choice)
    },
    cancel: () => s.cancel(),
    follow(_max, on) {
      let last = ''
      const tick = () => {
        const working = s.activity() === 'working' || s.activity() === 'starting'
        const att = attention()
        const key = `${working}|${att ? att.options.join('\u0000') : ''}`
        if (key === last) return
        last = key
        on({ kind: 'state', working, ...(att ? { attention: { kind: 'permission', options: att.options.map(o => o.label) } } : {}) })
      }
      on({ kind: 'window', turns: [], older: false })
      tick()
      const t = setInterval(tick, pollMs) as { unref?: () => void }
      t.unref?.()
      return () => clearInterval(t as ReturnType<typeof setInterval>)
    },
    onExit(cb) {
      exitCbs.add(cb)
      if (!exitTimer && !exited) {
        exitTimer = setInterval(() => { if (s.activity() === 'exited') fireExit({ kind: 'ended' }) }, pollMs)
        ;(exitTimer as { unref?: () => void }).unref?.()
      }
      return () => { exitCbs.delete(cb) }
    },
    dispose() { s.dispose(); fireExit({ kind: 'disposed' }) },
  }
}

/** Held in a constant: `chatNote.test.ts` greps server sources for chat-note literals of this shape. */
const LEGACY_DRIVER_NOTE = 'engine 1.7–1.9 ACP handle'

/** A 1.9 engine's `Engine.acp` as the structured registry the composite asks. */
export function acpAsStructured(acp: EngineAcp): EngineStructured {
  const has = (h: HarnessId) => acp.harnesses().includes(h)
  return {
    drivers: () => [{ id: 'acp', status: 'ready', harnesses: acp.harnesses(), note: LEGACY_DRIVER_NOTE }],
    driverFor: h => (has(h) ? 'acp' : null),
    declares: h => (has(h) ? acpLegacyDeclaration(h) : null),
    async start(req): Promise<StructuredStart> {
      if (!has(req.harness)) return { ok: false, reason: `${req.harness} is not driven over ACP here.` }
      const first = req.instructions && !req.resumeId
        ? [req.instructions.block, req.initialPrompt].filter(Boolean).join('\n\n')
        : req.initialPrompt
      const r = await acp.start({ id: req.id, harness: req.harness, cwd: req.cwd, ...(first ? { initialPrompt: first } : {}) }).catch((e: unknown) => ({ ok: false as const, reason: e instanceof Error ? e.message : 'start failed' }))
      return r.ok ? { ok: true, session: acpSessionAsStructured(r.session, req.harness) } : r
    },
  }
}

/**
 * The variable every session agentop starts carries — `session-identity.ts`'s `SESSION_ID_ENV`, named
 * here (not imported: that module reads the data dir at import). The tmux backend sets it on the pane;
 * a structured child gets it the same way, so the agentistics MCP it starts proves the same session
 * (F3.3, measured: an MCP started by `claude -p` saw the variable its parent was given through env(1)).
 */
export const STRUCTURED_SESSION_ENV = 'AGENTOP_MANAGED_ID'

/** PURE. The driver request for a spawn routed `structured`. */
export function structuredSpawnOf(req: BackendSpawn, harness: HarnessId): StructuredSpawn {
  const i = req.structured
  const prompt = i ? i.prompt : req.initialPrompt?.text
  return {
    id: req.id, harness, cwd: req.cwd,
    ...(i?.model ? { model: i.model } : {}),
    ...(i?.effort ? { effort: i.effort } : {}),
    ...(i?.conversationId && !i.resumeId && !i.forkOf ? { conversationId: i.conversationId } : {}),
    ...(i?.resumeId ? { resumeId: i.resumeId } : {}),
    ...(i?.forkOf ? { forkOf: i.forkOf } : {}),
    ...(i?.mode ? { mode: i.mode } : {}),
    ...(prompt ? { initialPrompt: prompt } : {}),
    ...(i?.instructions && !i.resumeId && !i.forkOf ? { instructions: i.instructions } : {}),
    ...(i?.mcp?.length ? { mcp: i.mcp } : {}),
    ...(i?.lang ? { lang: i.lang } : {}),
    env: { [STRUCTURED_SESSION_ENV]: req.id, ...(req.env ?? {}) },
  }
}

/** PURE. What a re-attach needs to start the same driver again (no transport, no secret). */
export function savedOf(req: BackendSpawn, harness: HarnessId, spawn: StructuredSpawn): SavedSpawn {
  const { transport: _t, ...rest } = spawn
  return {
    v: 1, harness, spawn: rest,
    backend: { id: req.id, cwd: req.cwd, localShell: req.localShell, ...(req.env ? { env: req.env } : {}), ...(req.unsetEnv ? { unsetEnv: req.unsetEnv } : {}), ...(req.structured ? { structured: req.structured } : {}) },
    driverPid: process.pid,
  }
}

/** A structured session's own chat channel: resolve is the session itself, follow is the protocol's. */
function sessionChat(s: StructuredSession, declares: StructuredDeclaration | null): HarnessChat {
  const feat = (from: string | undefined, absent: string) => (from ? { from } : { absent })
  return {
    declares: {
      state: { from: `${s.driver} protocol` },
      attention: feat(declares?.permissions.via ?? declares?.questions.via, `${s.driver} states no requests for ${s.harness}`),
      live: feat(declares?.live.via, `${s.driver} streams no text for ${s.harness}`),
      fork: { absent: 'a structured session is its own source' },
    },
    resolve: async () => ({ harness: s.harness, conversationId: s.conversationId() ?? s.id, sourceRef: `structured:${s.driver}:${s.id}` }),
    follow: (_src, max, on: (d: HarnessChatDelta) => void) => s.follow(max, on),
  }
}

interface Live {
  s: StructuredSession
  route: Exclude<SpawnRoute, 'tmux'>
  createdMs: number
  req: BackendSpawn
  declares: StructuredDeclaration | null
  reported: boolean
  /** Not before this instant, a refused link is reported again (`onConversation` answered retry). */
  retryAt?: number
  off: () => void
}

export type StructuredBackend = SessionBackend & {
  /** Managed ids hosted structurally, with their route. */
  structuredSessions(): Array<{ id: string; route: Exclude<SpawnRoute, 'tmux'>; driver: StructuredDriverId }>
  /**
   * F2.0b — take back every structured session whose child outlived the previous server: replay its
   * record into a re-created driver, then continue live. Called at boot and before sending to a
   * CLI-born session this server has not adopted yet; concurrent calls share the recovery.
   */
  reattach(): Promise<void>
  /**
   * F2.0b — "open in terminal" on a LIVE structured session: end its child cleanly, then resume the
   * SAME conversation as a TUI in tmux under the SAME managed id. Works from any process (a session
   * this process does not drive is ended through its relay). A web reopen later runs structured again.
   */
  toTerminal(id: string): Promise<ToTerminalOutcome>
  /**
   * 1.20 — cancel every structured turn its driver says can never finish by itself (`StructuredSession.stalled`:
   * opencode retrying a provider that does not answer, forever). The cancel goes through the RECORDED session, as
   * the person's Stop would; the driver then writes why into the chat. Runs on a timer; returns the ids it cancelled.
   */
  sweepStalled(): string[]
}

/** 1.20 — how often `sweepStalled` runs. opencode's back-off reaches its third attempt in ~14 s. */
export const STALL_SWEEP_MS = 10_000

export function withStructured(base: SessionBackend, provider: StructuredProvider): StructuredBackend {
  const live = new Map<string, Live>()
  const of = (id: string) => live.get(id)?.s
  const structuredOnly = (id: string) => { const l = live.get(id); return l && l.route === 'structured' ? l : undefined }
  const sweepStalled = (): string[] => {
    const out: string[] = []
    for (const [id, l] of live) {
      if (l.route !== 'structured' || !l.s.stalled || l.s.activity() !== 'working') continue
      let why: string | null = null
      try { why = l.s.stalled() } catch { why = null }
      if (why) { l.s.cancel(); out.push(id) }
    }
    return out
  }
  const sweepTimer = setInterval(() => { if (live.size > 0) sweepStalled() }, STALL_SWEEP_MS) as { unref?: () => void }
  sweepTimer.unref?.()

  const report = (id: string, l: Live) => {
    if (l.reported) return
    if (l.retryAt !== undefined && Date.now() < l.retryAt) return
    const c = l.s.conversationId()
    if (!c) return
    l.reported = true
    void Promise.resolve(provider.onConversation?.(id, c)).then(r => {
      if (!r || live.get(id) !== l) return
      l.retryAt = Date.now() + (r.retryMs ?? 0)
      l.reported = false
    }, () => {})
  }

  const durable = provider.durable
  /** FAIL CLOSED: no terminal when the profile has no `localShell`, whatever the request carries; a request may only narrow. */
  const profileShell = (): boolean => provider.localShell?.() ?? CAPS.localShell
  const terminalDenied = (id: string, req: BackendSpawn): boolean =>
    !profileShell() || req.localShell === false || durable?.saved(id)?.backend.localShell === false
  /** The ONLY way this backend reaches tmux. */
  const spawnTerminal = (req: BackendSpawn): ReturnType<SessionBackend['spawn']> => {
    if (!profileShell() || req.localShell === false) return Promise.reject(new Error('Structured chat is unavailable for this harness or mode; terminal fallback requires localShell.'))
    return base.spawn(req)
  }
  /** Ended ON PURPOSE (a kill, "open in terminal" — from any process): its exit is not a failure. */
  const endedOnPurpose = (id: string) => !!durable && (durable.ending(id) !== null || durable.saved(id) === null)

  /** The canonical mode a session was last SET to from the chip: a relaunch after an unplanned exit resumes in it, not in the start mode. */
  const modeSetTo = new Map<string, NonNullable<NonNullable<BackendSpawn['structured']>['mode']>>()

  /** Structured relaunches per id, so a child that dies at once every time ends in tmux, not in a loop. */
  const relaunches = new Map<string, number[]>()
  const RELAUNCH_MAX = 3
  const RELAUNCH_WINDOW_MS = 5 * 60_000

  /**
   * FALLBACK.STRUCTURED — a structured child that died unexpectedly (or could not be re-attached)
   * comes back STRUCTURED: the same conversation, resumed by id under the same managed id. Never the
   * first prompt again, never the opening context (a resume carries neither).
   */
  const relaunchStructured = async (id: string, req: BackendSpawn, conv: string): Promise<boolean> => {
    const i = req.structured
    if (!i || !(provider.flagOn?.() ?? false)) return false
    const now = Date.now()
    const recent = (relaunches.get(id) ?? []).filter(t => now - t < RELAUNCH_WINDOW_MS)
    if (recent.length >= RELAUNCH_MAX) return false
    relaunches.set(id, [...recent, now])
    const reg = await provider.structured().catch(() => null)
    if (!reg || reg.driverFor(i.harness) === null) return false
    const { prompt: _p, instructions: _i, conversationId: _c, ...rest } = i
    const kept = modeSetTo.get(id)
    if (kept) rest.mode = kept
    const { initialPrompt: _ip, ...bare } = req
    return startVia({ ...bare, structured: { ...rest, resumeId: conv } }, 'structured', i.harness, reg, null).catch(() => false)
  }

  /** The request that brings `id` back, on the model it was last switched to rather than the one it started with. */
  const onRecordedModel = async (id: string, req: BackendSpawn): Promise<BackendSpawn> => {
    const model = await provider.modelOf?.(id).catch(() => null)
    return model && req.structured ? { ...req, structured: { ...req.structured, model } } : req
  }

  /**
   * INCIDENTE.P4 — one fall-back per id at a time. A caller that gave up WAITING (a re-attach window) leaves the work
   * running; the next window must join it, never open the same conversation a second time.
   */
  const fallingBack = new Map<string, Promise<boolean>>()
  const fallBack = (id: string, req: BackendSpawn, conv: string | null, reason: string): Promise<boolean> => {
    const running = fallingBack.get(id)
    if (running) return running
    const p = fallBackNow(id, req, conv, reason).finally(() => { if (fallingBack.get(id) === p) fallingBack.delete(id) })
    fallingBack.set(id, p)
    return p
  }
  const fallBackNow = async (id: string, req: BackendSpawn, conv: string | null, reason: string): Promise<boolean> => {
    reason = redactSecrets(reason)
    req = await onRecordedModel(id, req)
    if (durable?.saved(id)?.backend.localShell === false) req = { ...req, localShell: false }
    if (await (provider.closed?.(id) ?? Promise.resolve(false)).catch(() => false)) {
      provider.onFallback?.(id, { reason: `${reason}; the session is closed — not relaunched`, resumed: false })
      return false
    }
    if (conv && await relaunchStructured(id, req, conv)) {
      provider.onFallback?.(id, { reason, resumed: true, structured: true })
      return true
    }
    if (terminalDenied(id, req)) {
      provider.onFallback?.(id, { reason: `${reason}; terminal fallback requires localShell`, resumed: false })
      return false
    }
    const resume =conv && provider.resumeSpawn ? await provider.resumeSpawn(req, conv).catch(() => null) : null
    let resumed = false
    if (resume) resumed = await spawnTerminal({ ...resume, id }).then(() => true, () => false)
    provider.onFallback?.(id, { reason, resumed })
    return resumed
  }

  const onExit = (id: string, l: Live) => async (e: StructuredExit) => {
    if (live.get(id) !== l) return
    if (e.kind !== 'failed') {
      // Disposed also covers switching to terminal; that continues under this SAME id.
      if (e.kind === 'ended') {
        // Keep the evidence for the next poll/boot if persistence failed (or spawn has not filed
        // the registry row yet). Deleting it here would turn this known end back into a fall.
        try { if (await provider.onEnded?.(id) === false) return } catch { return }
      }
      if (durable && l.route === 'structured') { live.delete(id); l.off(); durable.remove(id) }
      return
    }
    live.delete(id)
    l.off()
    if (durable && l.route === 'structured') {
      const purposeful = endedOnPurpose(id)
      durable.remove(id)
      if (purposeful) return
    }
    const conv = l.s.conversationId() ?? l.req.structured?.resumeId ?? l.req.structured?.conversationId ?? null
    await fallBack(id, l.req, conv, e.reason)
  }

  /** Relays THIS process is starting right now: on disk and alive, not yet `live` — never adopted from under it. */
  const starting = new Set<string>()
  /** The reason the LAST structured start of an id was refused (read once by `spawn`, then dropped). */
  const refusals = new Map<string, string>()

  async function startVia(req: BackendSpawn, route: Exclude<SpawnRoute, 'tmux'>, harness: HarnessId, reg: EngineStructured, acp: EngineAcp | null): Promise<boolean> {
    starting.add(req.id)
    try { return await startViaNow(req, route, harness, reg, acp) } finally { starting.delete(req.id) }
  }

  async function startViaNow(req: BackendSpawn, route: Exclude<SpawnRoute, 'tmux'>, harness: HarnessId, reg: EngineStructured, acp: EngineAcp | null): Promise<boolean> {
    const refuseStart = (reason: string): false => {
      provisionMark('driver-start', `refused: ${reason}`)
      refusals.set(req.id, reason)
      console.warn(`[sessions] structured start of ${req.id} (${harness}, ${route}) refused: ${reason}`)
      return false
    }
    if (route === 'structured') {
      const prepareMs = provider.startPrepareMs ?? START_PREPARE_MS
      const prepared = await withinMs((async () => {
        await provider.prepare?.().catch(() => {})
        provisionMark('driver-prepare')
        // HARNESS.CONFIG-PELA-INTERFACE: the provider env a relayed OpenCode/Hermes child needs, read before the sync launch.
        await prepareHarnessProviderEnv(harness, await providerEngine())
        provisionMark('driver-env')
        return 'ready' as const
      })(), prepareMs)
      if (prepared === null) return refuseStart(`the ${harness} driver did not get ready within ${Math.round(prepareMs / 1000)} s; nothing was started`)
    }
    // F2.0b — a structured child is launched through a relay that outlives this process.
    // The asking screen's language wins (QA F2); the server's stored preference is only the fallback.
    const lang = route === 'structured' && !req.structured?.lang && provider.lang ? await provider.lang().catch(() => 'en' as const) : undefined
    const sspawn = route === 'structured' ? { ...structuredSpawnOf(req, harness), ...(lang === 'pt' ? { lang } : {}) } : null
    const transport: DurableTransport | null = sspawn && durable
      ? durable.create(req.id, savedOf(req, harness, sspawn))
      : null
    const started: Promise<StructuredStart> = route === 'structured'
      ? reg.start({ ...sspawn!, ...(transport ? { transport } : {}) }).catch((e: unknown) => ({ ok: false as const, reason: e instanceof Error ? e.message : 'start failed' }))
      // A5.4, exactly as before: id, harness, cwd and the initial prompt's text.
      : acp!.start({ id: req.id, harness, cwd: req.cwd, ...(req.initialPrompt ? { initialPrompt: req.initialPrompt.text } : {}) })
        .then(x => (x.ok ? { ok: true as const, session: acpSessionAsStructured(x.session, harness) } : x), () => ({ ok: false as const, reason: 'start failed' }))
    const startMs = provider.startDeadlineMs ?? START_DEADLINE_MS
    const timedOut = await withinMs(started, startMs)
    let r: StructuredStart
    if (timedOut === null) {
      // Refuse with a sentence and end ONLY this opening's own relay. A start that resolves later is disposed, never
      // adopted: it is not in `live`, so it can neither become an orphan session nor reach any other id.
      void started.then(late => { if (late.ok) try { late.session.dispose() } catch { /* gone */ } })
      r = { ok: false, reason: `the ${harness} driver did not answer within ${Math.round(startMs / 1000)} s; the start was abandoned` }
    } else r = timedOut
    if (!r.ok) {
      const reason = redactSecrets(r.reason)
      provisionMark('driver-start', `refused: ${reason}`)
      // SESSAO.PROVISIONAMENTO-VISIVEL — a refusal is ALWAYS said, never only turned into a quiet tmux start.
      refusals.set(req.id, reason)
      console.warn(`[sessions] structured start of ${req.id} (${harness}, ${route}) refused: ${reason}`)
      // A relay may have started before the refusal: end it, and leave nothing on disk.
      if (transport && durable) { durable.markEnding(req.id, 'refused'); await durable.terminate(req.id).catch(() => false); durable.remove(req.id) }
      // The harness's own build is the wall: a TUI would meet the same one, so tell the person instead of falling back.
      if (r.blocked) throw harnessBlockedNotice(harness, r.blocked)
      return false
    }
    provisionMark('driver-start', 'started')
    const session = transport ? recordingSession(r.session, transport) : r.session
    const l: Live = { s: session, route, createdMs: Date.now(), req, declares: route === 'structured' ? reg.declares(harness) : null, reported: false, off: () => {} }
    live.set(req.id, l)
    l.off = r.session.onExit(e => { void onExit(req.id, l)(e) })
    if (route === 'structured') { provider.onStarted?.(req.id, r.session.driver); report(req.id, l) }
    return true
  }

  /** One recovery at a time; a later CLI spawn can add a relay after boot. `list()` waits on it. */
  let reattaching: Promise<void> | null = null
  /**
   * Set by the first `reattach()` — only the SERVER calls it (`reattachStructuredSessions`), so only the server
   * adopts. A CLI process lists the same relays and must never take one over on its way out.
   */
  let adopting = false
  /** Another LIVE process drives this relay (a CLI still finishing its spawn): not ours to take. */
  /** INCIDENTE.SERVER 06/12 — ids whose re-attach was abandoned, and when they may be tried again. */
  const reattachRetryAt = new Map<string, number>()
  const drivenElsewhere = (id: string): boolean => {
    // A fork / reopen this very process is still starting: its relay is alive before its session is `live`.
    if (starting.has(id)) return true
    // An abandoned re-attach waits its turn: retrying on every poll would re-run a stuck replay every 5 s.
    const retryAt = reattachRetryAt.get(id)
    if (retryAt !== undefined && Date.now() < retryAt) return true
    const pid = durable?.saved(id)?.driverPid
    return typeof pid === 'number' && pid !== process.pid && pidAlive(pid)
  }

  async function reattachOne(id: string, reg: EngineStructured | null): Promise<void> {
    if (!durable || live.has(id)) return
    const saved = durable.saved(id)
    const rt = durable.replay(id)
    const req: BackendSpawn = saved
      ? { id, cwd: saved.backend.cwd, localShell: saved.backend.localShell, argv: [], ...(saved.backend.env ? { env: saved.backend.env } : {}), ...(saved.backend.unsetEnv ? { unsetEnv: saved.backend.unsetEnv } : {}), ...(saved.backend.structured ? { structured: saved.backend.structured as BackendSpawn['structured'] } : {}) }
      : { id, cwd: '', argv: [] }
    const giveUp = async (reason: string, s?: StructuredSession) => {
      reason = redactSecrets(reason)
      // INCIDENTE.P4 — every step is bounded by ONE budget, so `reattachOne` (and `reattaching`) always ends. A step
      // that overruns is left running: a fall-back in flight is joined by the next window (see `fallBack`), never repeated.
      const giveUpUntil = Date.now() + (provider.reattachDeadlineMs ?? REATTACH_DEADLINE_MS)
      const left = () => Math.max(0, giveUpUntil - Date.now())
      durable.markEnding(id, 'reattach-failed')
      s?.dispose()
      await withinMs(durable.terminate(id).catch(() => false), left())
      durable.remove(id)
      const asked = await withinMs(Promise.resolve(provider.conversationOf?.(id)).catch(() => null), left())
      const conv = asked ?? saved?.spawn.resumeId ?? null
      const back = saved ? await withinMs(fallBack(id, req, conv, reason).catch(() => false), left()) : false
      provider.onReattach?.(id, { ok: false, reason: back === null ? `${reason}; the fall-back is still running and is not repeated` : reason, resumed: back === true })
    }
    // A re-attach that does not finish in time is ABANDONED, never given up on: the child is alive and
    // working, only our replay of its record is slow or stuck — ending it (giveUp terminates the relay)
    // would kill a live session for a bookkeeping delay. It is detached, left running, listed as alive
    // (`elsewhere`) and retried after `REATTACH_RETRY_MS`. The budget starts HERE, before the provider-env
    // preparation (OpenCode/Hermes read state and open secrets there) — it is part of the same 45 s.
    const deadline = Date.now() + (provider.reattachDeadlineMs ?? REATTACH_DEADLINE_MS)
    const abandon = (s?: StructuredSession) => {
      try { rt?.detach() } catch { /* already gone */ }
      try { s?.dispose() } catch { /* already gone */ }
      reattachRetryAt.set(id, Date.now() + REATTACH_RETRY_MS)
      provider.onReattach?.(id, { ok: false, reason: 'the re-attach did not finish in time; the session keeps running and is retried later', resumed: false })
    }
    if (saved) {
      const prepared = await withinMs(
        providerEngine().then(hp => prepareHarnessProviderEnv(saved.harness, hp)).then(() => 'ready' as const, () => 'ready' as const),
        Math.max(0, deadline - Date.now()),
      )
      if (prepared === null) { abandon(); return }
    }
    if (!saved || !rt || !reg) { await giveUp(!reg ? 'no structured driver in this build' : 'nothing to re-attach to'); return }
    const started = reg.start({ ...saved.spawn, transport: rt }).catch((e: unknown) => ({ ok: false as const, reason: e instanceof Error ? e.message : 'start failed' }))
    const r = await withinMs(started, Math.max(0, deadline - Date.now()))
    if (r === null) { abandon(); void started.then(late => { if (late.ok) try { late.session.dispose() } catch { /* gone */ } }); return }
    // OPENCODE.READOCAO-TRAVA — a refused start over a replay that already failed says the replay's own sentence (why it diverged), not the driver's "no session".
    if (!r.ok) { const d = await Promise.race([rt.done, Promise.resolve(null)]); await giveUp(d && !d.ok ? d.why : r.reason); return }
    rt.bind(r.session)
    const outcome = await withinMs(rt.done, Math.max(0, deadline - Date.now()))
    if (outcome === null) { abandon(r.session); return }
    if (!outcome.ok) { await giveUp(outcome.why, r.session); return }
    reattachRetryAt.delete(id)
    const session = recordingSession(r.session, rt)
    const l: Live = { s: session, route: 'structured', createdMs: Date.now(), req, declares: reg.declares(saved.harness), reported: false, off: () => {} }
    live.set(id, l)
    l.off = r.session.onExit(e => { void onExit(id, l)(e) })
    report(id, l)
    provider.onReattach?.(id, { ok: true })
  }

  const backend: StructuredBackend = {
    ...base,
    id: base.id,
    structuredSessions: () => [...live].map(([id, l]) => ({ id, route: l.route, driver: l.s.driver })),
    sweepStalled,
    reattach() {
      if (!durable) return Promise.resolve()
      adopting = true
      reattaching ??= (async () => {
        // Each provider call is bounded: a hung `onEnded` or `structured()` must not keep `reattaching` pending forever.
        const budget = provider.reattachDeadlineMs ?? REATTACH_DEADLINE_MS
        // Dead ids are independent: one stuck `onEnded` neither holds the others nor the live re-attaches below.
        await Promise.all(durable.dead().map(async id => {
          const endedAt = durable.endedAt?.(id)
          if (endedAt) {
            // A throw, a `false` or an overrun all mean "not handed over": keep the record, try again next window.
            try {
              const handed = await withinMs(Promise.resolve(provider.onEnded?.(id, endedAt)), budget)
              if (handed === null || handed === false) return
            } catch { return }
          }
          durable.remove(id)
        }))
        const ids = durable.alive().filter(id => !live.has(id) && !drivenElsewhere(id))
        if (ids.length === 0) return
        // `structured()` overrunning is NOT "no driver in this build" (that would give up — and end — live sessions):
        // skip this window entirely, touch no child, and retry on the next one.
        // A rejection keeps its old meaning (no driver → null); only an overrun is skipped.
        const settled = await withinMs(
          Promise.resolve(provider.structured()).then(r => ({ reg: r }), () => ({ reg: null as EngineStructured | null })),
          budget,
        )
        if (settled === null) return
        const reg = settled.reg
        await Promise.all(ids.map(id => reattachOne(id, reg).catch(() => {})))
      })().finally(() => { reattaching = null })
      return reattaching
    },
    async toTerminal(id) {
      const l = live.get(id)
      const durableAlive = !l && !!durable && durable.isAlive(id)
      if (!(l && l.route === 'structured') && !durableAlive) return { ok: false, why: 'not-structured' }
      const saved = l ? null : durable!.saved(id)
      const req: BackendSpawn | null = l ? l.req
        : saved ? { id, cwd: saved.backend.cwd, localShell: saved.backend.localShell, argv: [], ...(saved.backend.env ? { env: saved.backend.env } : {}), ...(saved.backend.unsetEnv ? { unsetEnv: saved.backend.unsetEnv } : {}), ...(saved.backend.structured ? { structured: saved.backend.structured as BackendSpawn['structured'] } : {}) } : null
      if (!req) return { ok: false, why: 'not-structured' }
      if (terminalDenied(id, req)) return { ok: false, why: 'no-resume' }
      if (req.structured?.harness === 'hermes') return { ok: false, why: 'hermes-structured-only' }
      const conv = l?.s.conversationId() ?? (await provider.conversationOf?.(id).catch(() => null)) ?? req.structured?.resumeId ?? null
      if (!conv) return { ok: false, why: 'no-conversation' }
      // MODE.EVERYWHERE — the mode it is in NOW (the chip may have changed it since the start).
      const nowMode = l?.s.mode?.()?.canonical
      const switched = await onRecordedModel(id, req)
      const asked: BackendSpawn = nowMode && switched.structured ? { ...switched, structured: { ...switched.structured, mode: nowMode } } : switched
      const resume = provider.resumeSpawn ? await provider.resumeSpawn(asked, conv).catch(() => null) : null
      if (!resume) return { ok: false, why: 'no-resume' }
      // End the child FIRST and wait until it is gone: two processes must never write one conversation.
      durable?.markEnding(id, 'terminal')
      if (l) { live.delete(id); l.off(); l.s.dispose() }
      if (durable && !await durable.terminate(id).catch(() => false)) return { ok: false, why: 'still-running' }
      durable?.remove(id)
      const ok = await spawnTerminal({ ...resume, id }).then(() => true, () => false)
      return ok ? { ok: true } : { ok: false, why: 'spawn-failed' }
    },
    async spawn(req) {
      await assertFolderReviewed(req.cwd)
      const harness = req.structured?.harness ?? harnessOfArgv(req.argv)
      const claudeConfigRoot = req.env?.CLAUDE_CONFIG_DIR
      if (harness === 'claude' && claudeConfigRoot) await ensureClaudeProjectTrusted(claudeConfigRoot, req.cwd)
      const flagOn = provider.flagOn?.() ?? false
      const origin = req.structured?.origin
      // Only ask what this route needs: flag off and not web → never touch `structured()`.
      const wantsStructured = flagOn && structuredOrigin(origin) && harness !== null
      const acp = await provider.acp().catch(() => null)
      let reg = wantsStructured
        ? (await provider.structured().catch(() => null)) ?? (acp ? acpAsStructured(acp) : null)
        : null
      const acpDriven = !!(acp && harness && acp.harnesses().includes(harness))
      const mode = req.structured?.mode
      let startModes = reg && harness ? reg.declares(harness)?.startModes : undefined
      let route = routeSpawn({
        flagOn, ...(origin ? { origin } : {}), harness,
        driver: reg && harness ? routableDriver(harness, reg.driverFor(harness)) : null,
        acpDriven,
        acpOptIn: acpDriven ? await provider.allowed().catch((): readonly string[] => []) : [],
        ...(mode ? { mode } : {}),
        ...(startModes ? { startModes } : {}),
      })
      // SESSAO.PROVISIONAMENTO-VISIVEL — a web/background spawn that will not run structured says WHY, every time.
      const fresh = !req.structured?.resumeId && !req.structured?.forkOf
      const noted = (why: NotStructuredWhy | null, r: SpawnRoute, detail?: string) => {
        provisionNote({ route: r, ...(why ? { fallbackReason: detail ? `${why}: ${detail}` : why } : {}) })
        provisionMark('route', why ? `${r} (${why}${detail ? `: ${detail}` : ''})` : r)
        if (why && why !== 'flag-off' && why !== 'engine-absent') console.warn(`[sessions] ${origin ?? 'terminal'} spawn ${req.id} (${harness}) will not run structured: ${why}${detail ? ` — ${detail}` : ''}; route ${r}`)
      }
      const engineAbsent = wantsStructured && reg === null ? await (provider.engineAbsent?.() ?? Promise.resolve(null)).catch(() => null) : null
      const engineFailure = engineAbsent === 'load-failed' || engineAbsent === 'api-mismatch' ? `Structured engine could not load (${redactSecrets(engineAbsent)}).` : ''
      let why = route === 'structured' ? null : whyNotStructured({
        flagOn, ...(origin ? { origin } : {}), harness,
        engineLoaded: reg !== null,
        engineAbsent,
        driver: reg && harness ? reg.driverFor(harness) : null,
        ...(mode ? { mode } : {}),
        ...(startModes ? { startModes } : {}),
      })
      noted(why, route, engineAbsent ?? undefined)
      let fallback: import('./types').ProvisionFallback | undefined
      const fallbackOf = (reason: 'no-engine' | 'refused', firstRefusal: string, secondRefusal?: string): import('./types').ProvisionFallback => ({
        reason, firstRefusal, ...(secondRefusal ? { secondRefusal } : {}), at: new Date().toISOString(),
        en: `Chat could not start (${firstRefusal}${secondRefusal ? `; ${secondRefusal}` : ''}). The session opened in the terminal instead.`,
        pt: `O chat não pôde iniciar (${firstRefusal}${secondRefusal ? `; ${secondRefusal}` : ''}). A sessão foi aberta no terminal.`,
      })
      // The production engine loader caches failures; another lookup cannot recover it.
      if (why === 'no-engine' && origin === 'web' && fresh && harness) fallback = fallbackOf('no-engine', engineAbsent ?? 'engine unavailable')
      if ((!profileShell() || req.localShell === false) && route !== 'structured' && !fallback) throw new Error(`Structured chat is unavailable for this harness or mode; terminal fallback requires localShell.${engineFailure ? ` ${engineFailure}` : ''}`)
      // A FORK is never "the same request, the usual way": the TUI spawn knows nothing of it and would open a fresh
      // conversation. It goes only to a structured driver whose declaration offers `fork`; every other road — no such
      // route, an engine older than 1.18 (its declaration has no `fork`), a refused start — is a notice, not a fallback.
      const forkOf = req.structured?.forkOf
      if (forkOf) {
        if (!harness) throw forkUnavailableNotice(null)
        if (route !== 'structured' || !reg || !reg.declares(harness)?.fork?.via) throw forkUnavailableNotice(harness)
        if (await startVia(req, route, harness, reg, acp)) return {}
        throw forkUnavailableNotice(harness)
      }
      if (route !== 'tmux' && harness) {
        refusals.delete(req.id)
        if (await startVia(req, route, harness, reg ?? acpAsStructured(acp!), acp)) return {}
        const detail = refusals.get(req.id)
        refusals.delete(req.id)
        noted('refused', 'tmux', detail)
        // No provider is not a hiccup a retry mends, and Hermes has no terminal to fall back to: say it, offer the fix.
        if (harness === 'hermes' && detail && lacksProvider(detail)) throw providerMissingNotice(harness)
        if (origin === 'web' && fresh) {
          provisionMark('retry', `refused: ${detail ?? 'unknown'}`)
          if (await startVia(req, route, harness, reg ?? acpAsStructured(acp!), acp)) { refusals.delete(req.id); provisionNote({ route, fallbackReason: undefined }); return {} }
          const second = refusals.get(req.id)
          refusals.delete(req.id)
          fallback = fallbackOf('refused', detail ?? 'start failed', second)
          noted('refused', 'tmux', second)
        }
        if (harness === 'hermes') {
          // The person is on the Sessions page already: the reason, never "runs only as a structured chat".
          const reason = fallback ? [...new Set([fallback.firstRefusal, fallback.secondRefusal].filter(Boolean))].join('; ') : detail ?? 'start failed'
          if (lacksProvider(reason)) throw providerMissingNotice(harness)
          throw new SessionNotice(`Hermes could not start: ${reason}`, `O Hermes não conseguiu iniciar: ${reason}`)
        }
        if (req.modeNeedsProtocol) throw new Error(`${modeNeedsProtocolSentence(harness, req.modeNeedsProtocol)} ${fallback ? [fallback.firstRefusal, fallback.secondRefusal].filter(Boolean).join('; ') : detail ?? 'start failed'}`)
      }
      if (harness === 'hermes') {
        if (engineFailure) throw new SessionNotice(`${HERMES_STRUCTURED_ONLY_NOTICE} ${engineFailure}`, `O Hermes funciona apenas como chat estruturado (ACP); abra e responda pela página de sessões do aplicativo web. O motor estruturado não carregou (${engineAbsent}).`)
        throw new Error(HERMES_STRUCTURED_ONLY_NOTICE)
      }
      // MODE.EVERYWHERE — the TUI argv cannot carry this mode (its CLI has no flag for it): refused in a
      // sentence, never started in another mode than the one asked for.
      if (req.modeNeedsProtocol) throw new Error(`${modeNeedsProtocolSentence(harness, req.modeNeedsProtocol)}${engineFailure ? ` ${engineFailure}` : ''}`)
      let result: Awaited<ReturnType<SessionBackend['spawn']>>
      try { result = await spawnTerminal(req) } catch (e) {
        if (!fallback) throw e
        const terminal = e instanceof Error ? e.message : String(e)
        throw new SessionNotice(`Structured start failed (${fallback.firstRefusal}${fallback.secondRefusal ? `; ${fallback.secondRefusal}` : ''}); terminal start failed (${terminal}).`, `O início estruturado falhou (${fallback.firstRefusal}${fallback.secondRefusal ? `; ${fallback.secondRefusal}` : ''}); o terminal também falhou (${terminal}).`)
      }
      if (fallback) {
        try { await provider.onProvisionFallback?.(req.id, fallback) }
        catch (e) { console.warn(`[sessions] could not record provisioning fallback for ${req.id}: ${redactSecrets(e instanceof Error ? e.message : String(e))}`) }
      }
      return result
    },
    async list() {
      // Bounded: a re-attach in flight delays the poll at most this long. What it has not adopted yet is
      // listed below as `elsewhere` (alive) — a row the next poll completes, never a hung fleet.
      if (reattaching) await withinMs(reattaching, provider.reattachListWaitMs ?? REATTACH_LIST_WAIT_MS)
      const rows = await base.list()
      const mine: BackendSession[] = [...live].map(([id, l]) => {
        if (l.route === 'structured') report(id, l)
        return { id, createdMs: l.createdMs, attached: false, alive: l.s.activity() !== 'exited', lastActivityMs: l.s.lastActivityMs() }
      })
      // F2.0b — a structured child this process does not drive (another process owns it, or the
      // re-attach has not run here) is still RUNNING: it must not read as lost.
      const known = new Set([...rows.map(r => r.id), ...mine.map(r => r.id)])
      const elsewhere: BackendSession[] = durable
        ? durable.alive().filter(id => !known.has(id)).map(id => ({ id, createdMs: Date.now(), attached: false, alive: true, lastActivityMs: durable.lastActivityMs(id) }))
        : []
      // A `--bg` CLI spawn's driver ended with the CLI: nobody reads its protocol, so its row had no mode, no
      // model list, no chat and no state until a prompt happened to recover it. The server adopts it on the poll.
      if (adopting && !reattaching && elsewhere.some(e => !drivenElsewhere(e.id))) void backend.reattach().catch(() => {})
      return [...rows, ...mine, ...elsewhere]
    },
    async capture(id, lines) { const s = of(id); return s ? s.screen(lines) : base.capture(id, lines) },
    async captureMany(ids, lines) {
      const out = new Map<string, string[]>()
      const rest: string[] = []
      for (const id of ids) { const s = of(id); if (s) out.set(id, s.screen(lines)); else rest.push(id) }
      if (rest.length > 0) {
        const got = base.captureMany ? await base.captureMany(rest, lines) : null
        for (const id of rest) out.set(id, got?.get(id) ?? await base.capture(id, lines))
      }
      return out
    },
    async captureTerminal(id, lines): Promise<TerminalCapture | null> {
      const s = of(id)
      if (!s) return base.captureTerminal(id, lines)
      const shown = s.screen(lines)
      return { lines: shown, info: { cols: 120, rows: Math.max(1, shown.length), cursorX: 0, cursorY: Math.max(0, shown.length - 1), alive: s.activity() !== 'exited', historySize: 0 } }
    },
    async sendText(id, text) { const s = of(id); return s ? s.prompt(text) : base.sendText(id, text) },
    async sendTextRaw(id, text) { return of(id) ? false : base.sendTextRaw(id, text) },
    async sendPaste(id, text) { return of(id) ? false : base.sendPaste(id, text) },
    async sendKey(id, key) {
      const s = of(id)
      if (!s) return base.sendKey(id, key)
      if (/^[1-9]$/.test(key)) return s.answer({ choice: Number(key) })
      if (key === 'Escape' || key === 'C-c') { s.cancel(); return true }
      return false
    },
    async kill(id) {
      const l = live.get(id)
      const relayed = !!durable && (l ? l.route === 'structured' : durable.isAlive(id))
      if (!l && !relayed) return base.kill(id)
      if (relayed) durable!.markEnding(id, 'killed')
      if (l) { live.delete(id); l.off(); l.s.dispose() }
      if (!relayed) return true
      const gone = await durable!.terminate(id).catch(() => false)
      if (gone) durable!.remove(id)
      // The relay ends its child's process GROUP; a child whose relay had already died, and anything
      // that left the group, still carries the session's marker (`session-reaper.ts`).
      const rest = await stopSessionProcesses(id)
      return gone && rest.stuck.length === 0
    },
    attachCommand(id) {
      const l = live.get(id)
      if (!l && durable?.isAlive(id)) {
        const saved = durable.saved(id)
        if (saved?.harness === 'hermes') return ['sh', '-c', `echo "${HERMES_STRUCTURED_ONLY_NOTICE}"`]
        return ['sh', '-c', `echo "${STRUCTURED_ATTACH}"`]
      }
      if (!l) return base.attachCommand(id)
      if (l.req.structured?.harness === 'hermes') return ['sh', '-c', `echo "${HERMES_STRUCTURED_ONLY_NOTICE}"`]
      return ['sh', '-c', `echo "${l.route === 'acp-legacy' ? LEGACY_ATTACH : STRUCTURED_ATTACH}"`]
    },
    activityOf(id) { const s = of(id); return s ? toActivity(s.activity()) : base.activityOf?.(id) },
    dialogOf(id) {
      const s = of(id)
      if (!s) return base.dialogOf?.(id)
      return s.attention()?.options.map(o => o.label)
    },
    isStructured(id) { return structuredOnly(id) !== undefined || (!!durable && durable.isAlive(id)) },
    requireStructured(id) {
      const l = live.get(id)
      if (!structuredOnly(id) && !durable?.isAlive(id)) return false
      // Persist before dispatch: an old local session may fail while handling this public prompt,
      // including when another process owns its driver. Its recovery must keep using a protocol.
      if (durable?.saved(id) && durable.requireStructured?.(id) !== true) return false
      if (l) l.req.localShell = false
      return true
    },
    attentionOf(id) { const l = structuredOnly(id); return l ? l.s.attention() : base.attentionOf?.(id) },
    modeOf(id) { const l = structuredOnly(id); return l ? (l.s.mode?.() ?? null) : base.modeOf?.(id) },
    modesOf(id) { const l = structuredOnly(id); return l ? (l.s.modes ? [...l.s.modes()] : undefined) : base.modesOf?.(id) },
    async setMode(id, modeId, key) {
      const l = structuredOnly(id)
      if (!l) return base.setMode?.(id, modeId) ?? false
      const ok = (await l.s.setMode?.(modeId, key)) ?? false
      const now = ok ? l.s.mode?.()?.canonical : undefined
      if (now) modeSetTo.set(id, now)
      return ok
    },
    modelsOf(id) {
      const l = structuredOnly(id)
      if (!l) return base.modelsOf?.(id)
      if (!l.s.models || !l.s.setModel) return undefined
      return { current: l.s.model?.() ?? null, options: l.s.models().map(m => ({ id: m.id, label: m.label })) }
    },
    usageOf(id) {
      const l = structuredOnly(id)
      if (!l) return base.usageOf?.(id)
      const usage = l.s.usage?.() ?? null
      return usage ? { ...(usage.contextTokens !== undefined ? { contextTokens: usage.contextTokens } : {}), ...(usage.contextWindow !== undefined ? { contextWindow: usage.contextWindow } : {}) } : null
    },
    titleOf(id) {
      const l = structuredOnly(id)
      return l ? (l.s.title?.() ?? null) : base.titleOf?.(id)
    },
    async setModel(id, modelId, key) {
      const l = structuredOnly(id)
      if (!l) return base.setModel ? base.setModel(id, modelId) : { ok: false, reason: 'this session has no model switch' }
      if (!l.s.setModel) return { ok: false, reason: 'this session has no model switch' }
      return l.s.setModel(modelId, key).catch((e: unknown) => ({ ok: false as const, reason: e instanceof Error ? e.message : 'set model failed' }))
    },
    async answer(id, a: StructuredAnswer, key?: string) { const l = structuredOnly(id); return l ? l.s.answer(a, key) : (base.answer?.(id, a) ?? false) },
    // 1.21 (E7) — the keyed members go to the (recording) session's driver; it claims, records and writes.
    async submitRequest(id, r) { const s = structuredOnly(id)?.s; return s?.submit ? s.submit(r) : null },
    async amendRequest(id, requestId, text, key) { const s = structuredOnly(id)?.s; return s?.amend ? s.amend(requestId, text, key) : null },
    async cancelRequest(id, requestId, key) { const s = structuredOnly(id)?.s; return s?.cancelRequest ? s.cancelRequest(requestId, key) : null },
    requestStateOf(id, requestId) { const s = structuredOnly(id)?.s; return s?.requestState ? s.requestState(requestId) : null },
    limitsOf(id) {
      const l = live.get(id)
      // A protocol session says what its driver declares (A5.4's ACP handle declares nothing: each member reads absent);
      // any other — a terminal (tmux) session — what a TUI can.
      return l ? limitsOf(l.declares, l.s.driver) : TUI_LIMITS
    },
    cancelTurn(id) { const l = structuredOnly(id); if (!l) return false; l.s.cancel(); return true },
    chatOf(id) {
      const l = structuredOnly(id)
      if (!l) return base.chatOf?.(id)
      return { chat: sessionChat(l.s, l.declares), conversationId: l.s.conversationId() ?? id }
    },
  }
  // Optional verbs: a structured session answers a free-text option through its driver; the rest it
  // has none of. A tmux session keeps its own.
  if (base.sendTextReliable) backend.sendTextReliable = (id, text, harness) => {
    const s = of(id)
    return s ? Promise.resolve(s.prompt(text)) : base.sendTextReliable!(id, text, harness)
  }
  if (base.sendChoiceText) {
    backend.sendChoiceText = (id, k, t, opened) => {
      const s = of(id)
      if (!s) return base.sendChoiceText!(id, k, t, opened)
      if (!/^[1-9]$/.test(k)) return Promise.resolve('failed' as const)
      return Promise.resolve(s.answer({ choice: Number(k), text: t }) ? 'sent' as const : 'failed' as const)
    }
  }
  if (base.sendMoveChoice) backend.sendMoveChoice = (id, keys, confirm, landed) => (of(id) ? Promise.resolve('failed' as const) : base.sendMoveChoice!(id, keys, confirm, landed))
  if (base.rewindTo) backend.rewindTo = (id, text, occurrence) => (of(id) ? Promise.resolve('failed' as const) : base.rewindTo!(id, text, occurrence))
  if (base.sendQueuedNow) backend.sendQueuedNow = id => (of(id) ? Promise.resolve('nothing' as const) : base.sendQueuedNow!(id))
  return backend
}
