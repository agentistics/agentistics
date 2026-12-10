/**
 * engine.ts — what an engine gives the host, and how the host judges it at load.
 *
 * The engine package has ONE export, `createEngine: CreateEngine`. A capability it does not provide
 * is a DECLARED absence in its manifest, never a crash, and a failed or mismatched engine never
 * takes the product down: the host logs it and runs as a community build (`EngineStatus`).
 */
import type { CodeHostPort } from './code-host'
import type { HarnessId, ProviderId, CapabilityName, EngineEvent, EngineHealthIssue } from './mirrors'
import type { IntegrationRegistry } from './integration'
import type { EngineChatTurn } from './chat'
import type { EngineStructured } from './structured'
import type { EngineHostServices, PersonAsker } from './host'
import { apiCompatible } from './version'
import { mcpToolRefusals, type EngineMcpTool, type McpToolRefusalReason } from './mcp-tools'
import type { EngineHarnessProviders } from './harness-providers'
import { surfaceModuleOk, surfaceRefusals, type EngineSurface, type EngineSocketHandlers, type SurfaceRefusalReason } from './surfaces'

export interface EngineManifest {
  name: 'agentistics-engine'
  /** The engine's own release. */
  version: string
  /** The contract version it was built against. */
  apiVersion: string
  /** What this engine can do HERE. */
  provides: {
    nativeRuntime: boolean
    replay: HarnessId[]
    live: HarnessId[]
    /** 1.9 — the harnesses whose integration serves `chat`. Derived from the registry, never restated.
     *  Optional: an engine built against 1.8 does not say, and then serves none. */
    chat?: HarnessId[]
    /** 1.22 — the harnesses whose chat also serves `history` / `search` / `status` (`chatHasHistory`). Derived
     *  from the registry. Optional: an engine built against 1.21 does not say, and then serves none. */
    chatHistory?: HarnessId[]
    providers: ProviderId[]
    /** 1.16 — deterministic experimental flows, when the host also enables `flows`. */
    flows?: boolean
  }
  /** 1.15 — UI surfaces the host may draw a button for (`surfaces.ts`). Absent: none. */
  surfaces?: EngineSurface[]
  /** 1.30 — MCP tools the public MCP server proxies to this engine's `/api/engine/x/` routes (`mcp-tools.ts`). Absent: none. */
  mcpTools?: EngineMcpTool[]
  /** 1.32 — the capability packs this engine serves (J.5 §3.1): id + when to use it, NEVER their text. The host prints
   *  them in the briefing as an opaque block. Absent or empty: no block (community build). */
  packs?: EnginePackDeclaration[]
  /** 1.32 — the OPAQUE briefing block the ENGINE wrote for those packs (pt/en: names, when, routing, the tool, the
   *  refusal). The host prints it as is; it never writes pack rules of its own. Absent: no block. */
  packsBriefing?: { pt: string; en: string }
}

/** 1.32 — one pack as the briefing names it. */
export interface EnginePackDeclaration { name: string; when: string }

/** 1.32 — a pack's PUBLIC metadata (J.7 picker card). No instruction text ever travels here. */
export interface EnginePackCatalogEntry {
  id: string
  title: string
  oneLiner: string
  canDo: string[]
  proofs: { label: string; kind: 'image' | 'video' | 'site'; url: string; thumb: string }[]
  /** D1b — the PUBLIC stage names (the "pack running" pill). */
  stages: string[]
  status: string
}

/** 1.32 — what the host asks the engine about packs. The text is served only by the engine's own MCP tool. */
export interface EnginePacks {
  catalog(): EnginePackCatalogEntry[]
  /** The ONE line the host puts in front of a message that carries `packs` metadata; null when none is known. */
  turnLine(ids: string[], lang: 'pt' | 'en'): string | null
  /** Does `text` carry a pack (canary or a window of its text)? Lines and kinds only, never the text. */
  check(text: string): { clean: boolean; hits: { kind: 'canary' | 'window' | 'generated'; line: number }[] }
  /** D1b — a user turn about packs: chips on a message, or a suggestion card's [Usar] / [Agora não]. Returns the ONE
   *  line the host types in front of the person's text (null: nothing to add). The engine records attached/declined. */
  userTurn(sessionId: string, t: { type: 'message'; packs?: string[] } | { type: 'pack.accepted' | 'pack.declined'; packId: string }, lang: 'pt' | 'en'): string | null
  /** D1b — `packsActive`: keyed by managed id AND by the conversation id the fleet linked. Public fields only. */
  activeAll(): Record<string, EnginePackActive[]>
  /** D1b — the suggestion cards a session asked for (`agentistics_x_ui_suggest_pack`), for the host to render. */
  suggestions(sessionId: string): { packId: string; reason: string; at: string }[]
}

/** D1b — one pack running in a session (the "pack running" pill). */
export interface EnginePackActive { packId: string; title: string; by: 'user' | 'agent' | 'leader'; stage?: string; index?: number; of: number; done: boolean }

/** What the host knows about a request that the `Request` itself does not carry. */
export interface EngineRequestContext {
  /** The peer address the host's own rate limits and audit use. */
  clientIp: string
  /**
   * B4.6 (1.8, optional): the door the request came through — the TCP port every surface uses, or the
   * machine-local unix socket (`<dataDir>/run/runtime.sock`, 0600) a terminal client uses. Absent: tcp.
   */
  transport?: 'tcp' | 'unix'
}

/** The host serves every engine route AFTER its capability guard, auth gate and Host allowlist. */
export interface EngineRoute {
  /** Must be one of `RESERVED_PREFIXES`; the host refuses anything else at load. */
  prefix: string
  /** The capability the host's own guard table holds for `prefix` — never a new one. */
  capability: CapabilityName
  /** `null` = not mine; the host answers 404. */
  handle(req: Request, url: URL, ctx?: EngineRequestContext): Promise<Response | null>
  /**
   * B4.6 (1.8, optional): may this route also be served on the machine-local unix socket? Only a route
   * that says so is reachable there; the host binds the socket only when some route does.
   */
  localSocket?: boolean
  /**
   * 1.15 (optional): accept a WebSocket on this route. Called ONLY after the capability guard, the auth
   * gate, the Host allowlist and the origin check have passed; `null` = not a socket of mine (the host
   * answers 404). The host owns the frame cap, the connection limits and the closing (when the declared
   * session ends, and when the engine is disposed) — see `ENGINE_SOCKET_LIMITS`.
   */
  upgrade?(req: Request, url: URL, ctx?: EngineRequestContext): Promise<EngineSocketHandlers | null> | EngineSocketHandlers | null
}

/** The only prefixes an engine route may live under. There is no field for a public route. */
export const RESERVED_PREFIXES = [
  '/api/runtime/sessions',
  '/api/provider',
  '/api/ingest',
  '/v1/logs',
  '/v1/metrics',
  /** 1.7 (A5.2): OTLP spans — a harness's traces reach the engine's receiver like its logs. */
  '/v1/traces',
  /** 1.15: an engine's own routes, sockets and static assets (its surfaces' modules live here). */
  '/api/engine/x',
] as const

export type ReservedPrefix = (typeof RESERVED_PREFIXES)[number]

export interface CommandIO {
  out(line: string): void
  err(line: string): void
}

export interface EngineBookActor {
  id: string
  verified: boolean
  role?: 'leader' | 'owner' | 'worker' | 'user'
}

/**
 * What the host resolved about the caller. The actor comes ONLY from a verified session proof
 * (`session-identity.ts`); with none it is `{id:'localShell', verified:false, role:'user'}`, never the owner.
 */
export interface EngineBookContext {
  actor: EngineBookActor
}

/** The hand-off book seam. The host owns authentication and never forwards a request actor. */
export interface EngineBook {
  handleHttp(req: Request, context: EngineBookContext): Promise<Response>
  executeCli(args: string[], context: EngineBookContext): Promise<{
    stdout: string
    stderr: string
    exitCode: number
  }>
  invokeFlowOpTransport(name: string, input: {
    stdin?: string
    env?: Record<string, string | undefined>
    context?: EngineBookContext
  }): Promise<{ stdout: string; exitCode: number }>
  /**
   * 1.27 (optional) — reconcile durable hand-off passages after a restart (reattach a live one, roll back an
   * expired one). ONLY the long-lived server calls it, once, after the engine loads — a one-shot CLI process never
   * does. Contained: it logs and never throws.
   */
  start?(): Promise<void>
}

/** What the engine says about a session the host is about to stop (1.29). */
export type HoldObservation =
  | { state: 'none' }
  /** Something live the engine runs is using the session. `sentence` is the engine's own words for what (per language). */
  | { state: 'held'; since: number; sentence: { en: string; pt: string } }
  /** The engine could not tell. The host never treats unknown as free to stop. */
  | { state: 'unknown' }

/** The row the host is asking about: the registry id, and the conversation id when it has one. */
export interface HoldRow { id: string; conversationId?: string }

/**
 * 1.29 (optional) — holds on a session. A session something live is using can be idle between turns, so its
 * activity says nothing about whether stopping it now would cut that off: the host asks here before it stops one.
 * What the thing is, and how it reads to a person, comes FROM the engine at runtime (`sentence`); the host
 * names none of it. An engine without `holds` has none to report, and a host that predates it never asks.
 */
export interface EngineHolds {
  /** Whether something live holds `row`. Throwing, or never answering, is read as `unknown`. */
  observe(row: HoldRow): Promise<HoldObservation>
  /**
   * The session is being retired in favour of `successorId`: whatever holds it may be told ONCE (`announced` is
   * false when there was nothing to tell, or it was already told for this successor).
   */
  handoff?(row: HoldRow, to: { successorId: string; successorTitle?: string }): Promise<{ announced: boolean }>
}

/**
 * 1.29 (optional) — what a person is shown of a conversation. The host hands every chat turn it is about to put
 * on a screen (web, terminal, MCP) through `chatTurns` first; the engine may rewrite a turn (strip text that is
 * transport metadata, not words anyone said) and drop a turn it leaves empty. Pure and synchronous. An engine
 * without it presents turns as they are, and a host that predates it never asks.
 */
export interface EnginePresentation {
  /** The same turns, presented. Returns the SAME array when nothing changed, and never mutates its input. */
  chatTurns(turns: EngineChatTurn[]): EngineChatTurn[]
}

export interface EngineCommand {
  verb: 'code' | 'provider' | 'ingest' | 'flow' | 'book' | 'pack'
  /** Help text in both languages; the host prints it in `agentop --help`. */
  summary: Record<'en' | 'pt', string>
  /** Exit code. */
  run(args: string[], io: CommandIO): Promise<number>
  /** A full-screen command — the host must know BEFORE it takes the tty. */
  wantsTty?(args: string[], tty: { stdin: boolean; stdout: boolean }): boolean
}

/**
 * The control center's `code` tab. Opaque in 1.7; typed in 1.8 (ES.6h): the port's methods are OPTIONAL
 * members (`CodeHostPort`, `code-host.ts`), so a 1.7 engine's bare `{ kind, dispose }` still satisfies it
 * and the renderer asks `asCodePort()` whether this engine can drive a session at all.
 */
export interface CodeHost extends Partial<CodeHostPort> {
  readonly kind: 'code-host'
  dispose(): Promise<void>
}

/** The typed port, or `null` when the engine returned only the opaque 1.7 handle (a member is missing). */
export function asCodePort(h: CodeHost | null | undefined): CodeHostPort | null {
  if (!h) return null
  const need = ['availability', 'defaults', 'openTasks', 'createTask', 'start', 'resume', 'subscribe', 'submit', 'answer', 'cancel', 'end'] as const
  return need.every(k => typeof (h as unknown as Record<string, unknown>)[k] === 'function') ? (h as unknown as CodeHostPort) : null
}

/** One harness session driven over ACP for the host's fleet (1.7, A5.4). */
export interface EngineAcpSession {
  readonly id: string
  readonly acpSessionId: string
  activity(): 'starting' | 'working' | 'waiting' | 'waiting-approval' | 'exited'
  /** The open permission's option labels, numbered from 1 in this order; null when none is open. */
  dialog(): { options: string[] } | null
  /** The person's own view of the session (never journaled). */
  screen(lines: number): string[]
  lastActivityMs(): number
  /** Queues a prompt. False when not running or the queue is full. */
  prompt(text: string): boolean
  /** Answers the open permission with its 1-based option number. */
  answer(choice: number): boolean
  cancel(): void
  dispose(): void
}

/** ACP spawn mode (1.7, A5.4). A refusal means: start it the usual way (tmux). */
export interface EngineAcp {
  harnesses(): readonly HarnessId[]
  start(req: { id: string; harness: HarnessId; cwd: string; initialPrompt?: string }): Promise<{ ok: true; session: EngineAcpSession } | { ok: false; reason: string }>
}

export interface Engine<E extends EngineEvent = EngineEvent> {
  manifest: EngineManifest
  /** Replay + live per harness. PARTIAL on purpose. */
  integrations: IntegrationRegistry<E>
  routes: EngineRoute[]
  commands: EngineCommand[]
  /** Absent = no `code` tab. */
  codeHost?: (askerFor: (sessionId: string) => PersonAsker) => Promise<CodeHost>
  /** 1.7 — drive a harness over ACP instead of a terminal. Absent: every session is a terminal one. */
  acp?: EngineAcp
  /** 1.10 — STRUCTURED sessions: one backend, a driver per protocol (`structured.ts`). Absent: `acp` / tmux. */
  structured?: EngineStructured
  /** 1.25 — the local hand-off book and its flow-op transport. */
  book?: EngineBook
  /** 1.29 — what live thing the engine runs is using a session. Absent: nothing holds one. */
  holds?: EngineHolds
  /** 1.29 — how a conversation's turns are presented to a person. Absent: they are shown as read. */
  presentation?: EnginePresentation
  /** 1.32 — the capability packs (catalog, turn line, leak check). Absent: none (community build). */
  packs?: EnginePacks
  /** 1.16 — built-in deterministic flow definitions and durable run status. */
  flows?: {
    list(): readonly string[]
    run(name: string, inputs?: Record<string, unknown>): Promise<unknown>
    status(runId: string): Promise<unknown>
    /**
     * Optional, ENGINE-provided (an engine without it still loads): start the event-triggered flows'
     * timers. The host calls it once, from its long-running server process only — never from a CLI.
     */
    start?(): void
    /** Optional, ENGINE-provided: one host event into the flows' bus (`{ type, id, payload }`; `id` dedupes). */
    emit?(event: { type: string; id: string; payload: Record<string, unknown> }): Promise<unknown>
    /** Optional, ENGINE-provided: a read-only view a host renders (`pedidos` for the leader briefing); `null` when flows are off. */
    read?(kind: string, query?: Record<string, unknown>): Promise<unknown>
  }
  /**
   * 1.33 — configure the model providers of OpenCode and Hermes without a terminal (`harness-providers.ts`): catalogue,
   * sealed keys, test, custom providers, models, OAuth, and the env the host hands the harness children IT starts.
   * Absent: the host keeps its community `auth.json` flow.
   */
  harnessProviders?: EngineHarnessProviders
  /**
   * 1.34 (optional) — the module the local web app loads before it mounts, to fill its host slot: a STABLE
   * path under `/api/engine/x/` (the host judges it like a surface's), or null while there is nothing to
   * load. Read on every `GET /api/engine`, so it must be cheap and never touch the network.
   */
  hostSlot?(): { module: string } | null
  /**
   * 1.34 (optional) — which calls the host's `/api/cloud/proxy/v1/*` may repeat at the Cloud as the machine's
   * owner: `method` upper case, `path` starting `/v1/`. `'download'` allows it and lets the answer be an
   * attachment of the larger size. Absent: none (404).
   */
  cloudProxyAllows?(method: string, path: string): boolean | 'download'
  /** Health checks the engine contributes. */
  health?: () => Promise<EngineHealthIssue[]>
  dispose(): Promise<void>
}

export type CreateEngine<E extends EngineEvent = EngineEvent> = (
  host: EngineHostServices<E>,
) => Promise<Engine<E>>

export type EngineAbsentReason = 'community-build' | 'api-mismatch' | 'load-failed' | 'disabled'

export type EngineStatus =
  | { present: true; manifest: EngineManifest }
  | { present: false; reason: EngineAbsentReason }

/** PURE. Is `prefix` one of the reserved ones? Exact match — no sub-path, no trailing slash. */
export function isReservedPrefix(prefix: string): prefix is ReservedPrefix {
  return (RESERVED_PREFIXES as readonly string[]).includes(prefix)
}

export type EngineRefusal =
  | { kind: 'api-mismatch'; host: string; engine: string }
  | { kind: 'route-not-reserved'; prefix: string }
  | { kind: 'route-capability'; prefix: string; declared: CapabilityName; expected: CapabilityName | null }
  | { kind: 'duplicate-command'; verb: EngineCommand['verb'] }
  | { kind: 'surface'; id: string; reason: SurfaceRefusalReason }
  | { kind: 'surface-no-route' }
  | { kind: 'mcp-tool'; name: string; reason: McpToolRefusalReason }
  | { kind: 'mcp-tool-no-route' }
  | { kind: 'host-slot'; module: string }
  | { kind: 'host-slot-no-route' }

/**
 * PURE. The host's load-time judgement of an engine: the contract version, and every route and
 * command it offers. `capabilityFor` is the host's OWN guard table — a route whose declared
 * capability differs from it is refused, so an engine can never weaken the guard on its prefix.
 * An empty list means the engine may be loaded.
 */
export function checkEngine(
  engine: Pick<Engine<EngineEvent>, 'manifest' | 'routes' | 'commands' | 'hostSlot'>,
  hostApiVersion: string,
  capabilityFor: (prefix: string) => CapabilityName | null,
): EngineRefusal[] {
  const refusals: EngineRefusal[] = []
  if (!apiCompatible(hostApiVersion, engine.manifest.apiVersion)) {
    refusals.push({ kind: 'api-mismatch', host: hostApiVersion, engine: engine.manifest.apiVersion })
  }
  for (const r of engine.routes) {
    if (!isReservedPrefix(r.prefix)) {
      refusals.push({ kind: 'route-not-reserved', prefix: r.prefix })
      continue
    }
    const expected = capabilityFor(r.prefix)
    if (expected !== r.capability) {
      refusals.push({ kind: 'route-capability', prefix: r.prefix, declared: r.capability, expected })
    }
  }
  for (const f of surfaceRefusals(engine.manifest.surfaces)) refusals.push({ kind: 'surface', ...f })
  if ((engine.manifest.surfaces?.length ?? 0) > 0 && !engine.routes.some(r => r.prefix === '/api/engine/x')) {
    refusals.push({ kind: 'surface-no-route' })
  }
  for (const f of mcpToolRefusals(engine.manifest.mcpTools)) refusals.push({ kind: 'mcp-tool', ...f })
  if ((engine.manifest.mcpTools?.length ?? 0) > 0 && !engine.routes.some(r => r.prefix === '/api/engine/x')) {
    refusals.push({ kind: 'mcp-tool-no-route' })
  }
  if (engine.hostSlot) {
    if (!engine.routes.some(r => r.prefix === '/api/engine/x')) refusals.push({ kind: 'host-slot-no-route' })
    let module: unknown = null
    let broke = false
    try { module = engine.hostSlot()?.module ?? null } catch { broke = true }
    if (broke || (module !== null && !surfaceModuleOk(module))) refusals.push({ kind: 'host-slot', module: typeof module === 'string' ? module : '' })
  }
  const seen = new Set<string>()
  for (const c of engine.commands) {
    if (seen.has(c.verb)) refusals.push({ kind: 'duplicate-command', verb: c.verb })
    seen.add(c.verb)
  }
  return refusals
}
