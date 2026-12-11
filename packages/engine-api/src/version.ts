/**
 * version.ts — the semver of THIS contract, not of either product.
 *
 * A major bump is a breaking change to a type or a function here. Growing `ReuseSurface`, adding an
 * optional member or a new reserved prefix is a minor bump.
 */

/**
 * 1.1.0 — an integration may declare its `entityIds` (the derivations the journal's store import
 * shares with its replay), and a route's `handle` receives the request's `EngineRequestContext`.
 * Both optional, so an engine built against 1.0 still loads.
 */
/**
 * 1.2.0 — `ReuseSurface` carries the 48 public functions an engine reuses (it was empty), the host
 * names its origin policy (`originPolicy()`) and OpenCode's database file (`paths.opencodeDbPath`),
 * and `EngineAuditEvent.action` is the host's `AuditAction` union instead of `string`. An engine
 * built against 1.1 still loads: it reads none of the new members.
 */
/**
 * 1.3.0 — the policy floor arrives as GLOBS (`protectedGlobs`, derived by the pure `protectedGlobs()`
 * in `floor.ts`), because an absolute path cannot express a backup-plan `contains` row (`.key`); and
 * `EngineSpawnBudget` carries the swap `alarm` and an explicit `unmeasured` flag. An engine built
 * against 1.2 still loads: `protectedPaths` is kept, and now also carries the globs in absolute form.
 */
/**
 * 1.4.0 — LIVE.3: the host's CONFIRMED fleet transitions (`EngineHostServices.fleet`, the event
 * channel's two-consecutive-polls rule already applied), the contract version the host speaks
 * (`apiVersion`, so an engine can tell a 1.4 host from an older one before asking it a 1.4 question),
 * and the `live` flag (`AGENTISTICS_JOURNAL` + `AGENTISTICS_JOURNAL_LIVE`). All optional, so an
 * engine built against 1.3 still loads and an engine built against 1.4 still runs on a host that
 * offers none of them.
 */
/**
 * 1.5.0 — the machine's vault: `EngineHostServices.secrets` (optional), through which an engine
 * seals and opens ITS OWN secrets (purposes `engine/…`) without ever holding the data key. Optional,
 * so a 1.5 engine still loads on an older host — and refuses to STORE a provider key there rather
 * than write it in plain text. `EngineAuditAction` gains `vault.migrated`, `vault.plaintext-pending`
 * and `vault.migration-failed`, so the engine reports its own migration (S1, provider keys — the
 * engine is that file's ONLY owner; the host never touches `provider-keys/`) through `host.audit`,
 * which writes them to the machine's `vault/audit.jsonl`.
 */
/**
 * 1.6.0 — SECRETS.4: `EngineSecrets.status()` may carry `lockedBy` and `autoLockInMs`, and
 * `EngineSecrets.onStateChange` (all optional) lets an engine wait for an unlock instead of polling.
 * `VaultRefusal` is NOT widened (a wider returned union breaks an exhaustive switch — a major): the
 * new causes arrive as `code: 'locked'` with the sentence and `lockedBy`. An engine built against 1.5
 * still loads; a 1.6 engine on a 1.5 host sees `undefined` for each new member and must cope.
 */
/**
 * 1.7.0 — B6.5: `tasks.board` (optional), the task board's own operations in process — list, get,
 * next, activity, create, subtask, comment, status, claim and attach — so a native session's board
 * tools reach the board without an HTTP loopback or a second auth path. An engine built against 1.6
 * still loads; a 1.7 engine on an older host finds `board` absent and offers no board tools.
 * Also (B6.2): `fleet.delegateHarnesses / delegateSpawn / lastReply / stop` (optional) — an engine's
 * agent may run as a session of another harness, started by the HOST, which alone decides whether the
 * person allowed that harness (default deny) and files the session on the board.
 * Also (A5.2): \`/v1/traces\` joins \`RESERVED_PREFIXES\` (guarded \`localTranscripts\` like the other OTLP
 * routes). An engine registers it only on a host that speaks 1.7 — an older host refuses an
 * unreserved prefix at load.
 * Also (A5.4): `Engine.acp` (optional) drives an ACP-speaking harness for the host's fleet, and the host
 * offers `serverPort()` (optional) for an engine to write into a harness's exporter config.
 * Also (UI.2/UI.3): native sessions filed on the board carry their cost: `NativeSessionLink` gains `label`,
 * `cwd` and `usage` (`NativeSessionUsage`, the engine's own snapshot), and `tasks.reportNativeUsage`
 * refreshes that snapshot for a session already filed. All optional, so a 1.6 engine still loads and
 * a 1.7 engine on an older host files with no cost (the board then says "not measured").
 * Also (INV.1): `invocationCache` (optional) — the host's held answers by deterministic invocation id,
 * asked before a resumed run re-sends a model call; a hit is journaled `model.completed {replayed}`.
 * Absent on every host today, and then every call is simply made.
 * Also (H17): `events.nativeSession` (optional) — a native session's own state change (asked the
 * person / a run ended / a run started) into the host's event channel and its desktop delivery.
 * 1.8.0 — ES.6h: the `code` tab's contract. `CodeHost` (opaque until now) gains OPTIONAL typed members (`CodeHostPort`:
 * availability, defaults, tasks, start/resume, an event subscription, submit/answer/cancel/end; `code-host.ts`) and
 * `asCodePort()` reads them. An engine built against 1.7 still loads (its handle is simply not a port: the tab says
 * so); a 1.8 engine on an older host is offered no `code` tab. The port's later members are optional too (the
 * TUI's P3–P5 screens): `cycleMode` (CD-15), `recentSessions` (HM-04/SS-01), `rename` (SS-08), `promptHistory`
 * (CD-18), `answer`'s `reason` (CD-08), the `mode`/`rules` events and the tool/usage timing fields — a 1.8
 * engine without them still satisfies the port and the tab degrades (says so, or shows nothing extra).
 * Also (VAULT.PERSONAL §8.3): `EngineHostServices.vaultRefs` (optional) — a native session's env overlay
 * for the personal secrets its person granted it, and a scrubber for every tool output. Optional, so a
 * 1.8 engine loads on an older host (it offers no references there) and an older engine never reads it.
 * Also (the native harness queue, B6/ART/H24): `journal.readRare` (ART.2, the artifact store's index),
 * `memory` (B6.6), `serverOrigins` (B6.4, the browser never drives the host's own API), `environment`
 * (B8.8, the names a declaration references), the route `transport` / `localSocket` (B4.6), the `reasoning` part of a stored assistant message
 * (B9.1) and `NativeSessionUsage.byModel` (H24). All optional: a 1.7 engine never reads them, and a
 * 1.8 engine on an older host runs without memory, artifacts index or vault references.
 */
/**
 * 1.9.0 — ENGINE.MAP F1.1: the chat channel (`chat.ts`). `HarnessIntegration.chat` (or `chatAbsent`,
 * the one sentence why not) serves a conversation's turns, in-flight text and state from ONE
 * incremental cursor per source, never journaled: `resolve(ref) → ChatSourceRef | null` and
 * `follow(src, max, on) → unsubscribe` with `HarnessChatDelta`s `window | append | grow | live | state |
 * fork`, each harness DECLARING which of state / attention / live / fork it can say (`ChatDeclaration`).
 * `EngineChatTurn` mirrors core's `ChatTurn`, which moved to `@agentistics/core` so host and engine share
 * it; `applyHarnessChatDeltas` is the one definition of how a receiver applies the deltas;
 * `manifest.provides.chat` lists who serves one. All optional: a 1.8 engine still loads (it serves no
 * chat and the host keeps its own readers), and a 1.9 engine on a 1.8 host is simply never asked.
 */
/**
 * 1.10.0 — ENGINE.MAP F2.0: STRUCTURED sessions (`structured.ts`). `Engine.structured` (optional) is ONE
 * backend for every harness with an official machine protocol, driven by a per-harness DRIVER (`acp`,
 * `claude-stream-json`, `codex-app-server`, `agy-stream-json`; a driver not written yet is a `stub` that
 * refuses every start in a sentence). A driver DECLARES per harness what it carries (assigned id, resume,
 * model, effort, MCP, the opening context `instructions` channel, live text, permissions, questions,
 * cancel); a session states its activity and the open request, answers by option number / free text,
 * and follows on the chat seam (`HarnessChatDelta`). `structuredRegistry` / `stubDriver` / `answerFits`
 * are the pure helpers. All optional: a 1.9 engine still loads (the host keeps `Engine.acp` and tmux),
 * and a 1.10 engine on a 1.9 host is simply never asked. F2.0b (same minor — 1.10 had not shipped):
 * `StructuredSpawn.transport` lets the host own WHERE the child runs (a relay that survives a restart);
 * a driver that ignores it still works, its child simply dies with the server.
 */
/**
 * 1.11.0 — VAULT.PERSONAL E1: native vault references gain optional `use` (per-command, per-reference
 * authorization) and `onRevoke` (grant/vault-lock notifications). The legacy `env` member remains for
 * older engines but hosts must return only non-confirmable secrets from it.
 */
/**
 * 1.12.0 — spawn-atomic S1: `ChatTurn.task.ended` (optional) says why a background task is over
 * without a `<task-notification>` (`stopped` | `never-started` | `session-ended`). Absent means a
 * notification settled it or it is still running. Engine → host only, so a 1.11 engine never sets it.
 */
/**
 * 1.13.0 — multi-select questions on STRUCTURED sessions: `StructuredAttention.multiSelect` and
 * `StructuredAnswer.choices` (several options in one answer); `answerFits` validates them and answers a
 * `choices` on a single-select request with `not-multi`. `StructuredAttention.step` says where a
 * question sits in a form of several (`{ at, of }`). Additive both ways: a 1.12 host never sends
 * `choices` (a lone `choice` still fits a multi-select request), and a 1.12 engine never states
 * `multiSelect`.
 */
/**
 * 1.14.0 — AGY.MULTICHILD: `StructuredTransport.launch` may be called AGAIN once the driver has
 * `kill()`ed the previous pipe (a harness with no interrupt ends its child on cancel and resumes the
 * conversation in a new one). Each call is a GENERATION: the host starts the new child only after the
 * old one exited, keeps the session alive between the two, and a re-attach hands the re-created driver
 * the same sequence. A launch while the previous child runs and was not killed throws. Behaviour only,
 * no type changes: a 1.13 engine never relaunches, and a 1.13 host broke a relaunching driver (its
 * second child was never read), so an engine that relaunches needs a 1.14 host.
 */
/**
 * 1.15.0 — ENGINE.EXT: engine-owned surfaces. `/api/engine/x` joins `RESERVED_PREFIXES` (guarded
 * `localShell`): a route there may also serve static assets and accept a WebSocket (`EngineRoute.upgrade`,
 * only after the guard, auth, Host allowlist and origin check; the host owns the frame cap, the
 * connection limits and the closing, `ENGINE_SOCKET_LIMITS`). `manifest.surfaces` announces buttons the
 * host draws (`session-header`, `nay-dock`, `app-bar`) whose `module` — a same-origin path under `/api/engine/x/` —
 * the host imports on click and mounts into a frame it owns (`full` or `side`, switchable by the surface, kept mounted across navigation). All optional: a 1.14 engine still loads,
 * and a 1.15 engine on an older host is refused at load (an unreserved prefix), so it runs as community.
 */
/**
 * 1.16.0 — deterministic experimental flows. The optional `flows` host flag and read-only host
 * operations let an official engine persist and inspect bounded workflow runs. Older hosts omit
 * the surface; an engine built against 1.16 refuses to load there rather than guessing.
 */
/**
 * 1.17.0 — `EngineHostServices.structuredSessions.get(id)` (optional): a surface follows, adds a turn to
 * and cancels the turn of the session it was opened from (or one the engine started), through a handle the
 * host invalidates when the surface unmounts or the session ends. Older hosts omit it; an engine that needs
 * it refuses to load there rather than guessing.
 */
/**
 * 1.18.0 — surfaces may be announced in the shared composer (an icon-only button; `icon` required) and may
 * carry host-mapped icon names, a `layout` (`full`, `side` or `inline` above the session composer), a
 * `frameless` flag, and an active state (`activeIcon`, `activeLabel`, `activeTone`). Also the `rail` placement (an
 * icon entry in the app's navigation that opens the surface as a `page`, on its own route), and three mount
 * context members: `keepAlive` (stay mounted off screen instead of unmounting), `setIndicator` (a pill in the
 * top bar on every screen, judged by the pure `surfaceIndicatorRefusals`) and `onIndicatorEnd`, plus the optional `openSession(sessionId)` (navigate the app to a session without a
 * reload; `false` for an invalid id). An engine
 * built against 1.18 is refused by an older host, like every minor bump.
 * Also (OpenCode in the app, optional): `StructuredSpawn.forkOf` (open a FORK of a conversation),
 * `StructuredDeclaration.fork`, and `StructuredStart`'s `blocked` (a refusal the harness's own version causes,
 * which the host tells the person instead of falling back). An engine built against 1.17 never sets them.
 */
/** 1.19.0 — floating surfaces, floatOnLeave, and engine sections inside the Nay panel's Sessions tab. */
/**
 * 1.20.0 — a structured session's MODEL mid-conversation and a STALLED turn (OpenCode parity, optional):
 * `StructuredSession.models()` / `model()` / `setModel(id)` (the protocol's own switch, answered with a
 * `StructuredSetModel`), `stalled()` (a read the host acts on by cancelling the turn, never the driver), and
 * `StructuredSpawn.lang` (the screen's language for the sentences a driver writes into the chat). An engine
 * built against 1.19 never calls them; one built against 1.20 is refused by an older host, like every minor bump.
 */
/**
 * 1.21.0 — ADAPTER.LIMITES (optional, additive): a structured session's directed update, cancel receipt and
 * exactly-once actions. `StructuredSession.submit()` (a request the CALLER names) / `amend()` / `cancelRequest()` /
 * `requestState()`, an optional trailing `idempotencyKey` on `answer` / `setMode` / `setModel`, and the
 * declaration members `amend`, `cancelReceipt` and `reconcile`. Receipts carry a closed refusal list, `replayed`,
 * `durable` and (for a crash with no evidence) `in-doubt`. The host journals the action as `action.claimed` /
 * `action.settled`. The surface door `StructuredSessionHandle` gains the same keyed members (optional, the session
 * the socket declared only) and `limits()`; `TUI_LIMITS` states what a terminal session can (E7). An engine built
 * against 1.20 still loads on a 1.21 host (a lower minor is compatible) and simply never sees the new members; one
 * built against 1.21 is refused by an older host, like every minor bump.
 */
/**
 * 1.22.0 — V-CONTRATO: the chat seam's whole conversation, paged (`chat.ts`). `HarnessChat` gains OPTIONAL
 * `status` / `history` / `search` (`HarnessChatHistory`), `ChatDeclaration.history`, the discriminated
 * `ChatSourceStatus` (`ready | pending | absent | error(code, reason)`, so an empty conversation is never
 * mistaken for a missing one), opaque cursors bound to a snapshot and a `sourceEpoch`, an opaque `accountRef`
 * (`ChatHistoryRef`) the host maps to its authorized roots through `EngineHostServices.chatAccounts`
 * (optional), and `manifest.provides.chatHistory`. Pure helpers: `chatPageLimit` (100, cap 500),
 * `chatSearchLimit`, `chatSearchVerdict` (never "no results" for an incomplete scan), `chatStatusOf`,
 * `chatHasHistory`. `resolve` and `follow` are unchanged. Every new member is served BY the engine (or absent
 * on the host), so an engine built against 1.22 may NEGOTIATE down and announce 1.21 to a 1.21 host, without
 * history; a 1.21 engine loads on a 1.22 host and is simply never asked for history.
 */
/**
 * 1.23.0 — MACHINE-SECRETS: `EngineHostServices.machineSecrets` (optional), `EngineMachineSecrets` /
 * `EngineMachineSecretsStatus`: seal and open bytes under a key held by the machine's silent protector, so
 * a provider key works with the vault locked and is still encrypted at rest. Additive only: an engine
 * built against 1.22 loads on a 1.23 host and never sees it; one built against 1.23 is refused by an older
 * host like every minor bump, or negotiates down and keeps its keys where they were.
 */
/**
 * 1.24.0 — SURFACE.BETA: `EngineSurface.beta` (optional boolean). The host draws its own beta tag beside the
 * surface's entry; a non-boolean is refused (`bad-beta`). Same minor: `SurfaceMountContext.lang` is live and the optional
 * `onLangChange(fn)` tells a mounted surface the app's language changed (a keep-alive page redraws, never remounts). Additive only: a host that predates it ignores the
 * field, so an engine built against 1.24 still works there (the entry just carries no tag).
 * Same minor (OPENCODE.TRAVA-FORM, 2.200.8): the `grow` chat delta's optional `back` (grow the turn that many places before
 * the last, so a note appended while a tool runs is never overwritten) and `EngineChatTurn.tools[].output` (what the call
 * printed, trimmed by the source). Both additive: an older host ignores them — it keeps growing the last turn, which is the
 * pre-fix behaviour, and shows no output — so they ride 1.24 rather than refusing a mixed fleet.
 */
/**
 * 1.25.0 — LIVRO.SEAMS: `Engine.book` (optional, `EngineBook`) and the `book` verb in `EngineCommand.verb`. The engine
 * serves the local hand-off book over `/api/book/*` (`handleHttp`), `agentop book` (`executeCli`) and the flow-op
 * transport behind `/api/flow/op/:name` (`invokeFlowOpTransport`). The HOST authenticates: every call carries an
 * `EngineBookContext` whose actor comes only from a verified session proof, else an unverified local user — never the
 * owner. The engine opens the book lazily, so an engine without a book call creates no files. Additive only: a host
 * that predates it never reads `book`; an engine built against 1.25 negotiates down to an older host without it.
 */
/**
 * 1.26.0 — LIVRO.SEAMS (slice 2): `EngineHostServices.book` (optional, `EngineBookHost`) — the host's side of a
 * book takeover: start a leader's successor through the host's own hand-off spawn path, stop an unconfirmed one,
 * retire the predecessor the way `retirePredecessor` does, say whether a session is alive and which task it is
 * filed on, and CHECK a session-identity proof (never mint one). Additive only: an engine built against 1.25 never
 * reads it; on a host without it the engine answers a takeover with 501 and spawns nothing.
 */
/**
 * 1.27.0 — LIVRO.SEAMS (slice 3a): `EngineBook.start` (optional) — the long-lived server asks the book to reconcile
 * its durable passages once at boot; a one-shot CLI never calls it. Additive only: an engine without it is simply
 * never reconciled, and a host that predates it never calls it.
 */
/**
 * 1.28.0 — LIVRO.SEAMS (slice 3b): `EngineBookHost.reparentWorkers` and `workState` (optional) — after a successor
 * confirms, the host moves the predecessor's live workers to that successor before retiring the predecessor, and
 * supplies live board/session state to the book bookmark. Owner-order pages still come only from the canonical
 * pedidos of the owner-request flow (no new book door). Additive only: older hosts simply omit these capabilities.
 */
/**
 * 1.29.0 — `Engine.holds` (optional, `EngineHolds`): the host asks, before it stops a session, whether something live the
 * engine runs is using it (`observe` → none | held + the engine's own sentence | unknown), and may tell it once that a
 * successor takes over (`handoff`). Additive only: an engine without `holds` has none, and a host that predates it never asks.
 * Also `Engine.presentation` (optional, `EnginePresentation.chatTurns`) — a pass the host runs over every chat turn before
 * a person sees it, so the engine may strip transport metadata and drop a turn left empty. Absent: identity.
 */
/**
 * 1.30.0 — `EngineManifest.mcpTools` (optional, `EngineMcpTool[]`, `mcp-tools.ts`): MCP tools the engine declares
 * (`agentistics_x_<name>`, a risk R/W, a GET/POST route under `/api/engine/x/`). The host lists the valid ones at
 * `GET /api/engine/mcp-tools` and the MCP server proxies calls to the declared route. `checkEngine` refuses a bad
 * name, a path outside the prefix, a duplicate, or tools with no `/api/engine/x` route. Additive only.
 */
/**
 * 1.31.0 — `EngineFleet.openOwnerSession` (optional), `EngineOwnerSessionSpawn` / `EngineOwnerSessionResult`: an engine
 * opens a managed session that is the OWNER's own (no consent list, no `requestedBy`, no task), with its own opening
 * context and MCP servers, spoken to through a handle that types the owner's words WITHOUT the surface header, and ended
 * with `fleet.stop` — so it appears among the ended sessions and reopens with its whole conversation. Additive only: a
 * host that predates it offers no such member, and an engine built against 1.30 never asks.
 */
/**
 * 1.32.0 — J.5 D1/D3 (capability packs): `EngineManifest.packs` (id + when, the opaque briefing block),
 * `Engine.packs` (`catalog()`, `turnLine(ids, lang)`, `check(text)`) and the `pack` verb (`agentop pack check|catalog`).
 * The packs' TEXT never crosses this contract: it is served by the engine's own MCP tool to a verified session.
 * Additive only: a 1.31 engine declares none; a 1.32 engine on a 1.31 host still serves its MCP tools there.
 * Same minor (D1b, not shipped yet): `EnginePacks.userTurn / activeAll / suggestions`, `EnginePackCatalogEntry.stages`,
 * `EnginePackActive`, and the host's optional `sessionMode(id)` (the engine refuses pack suggestions without it).
 */
/** 1.33.0 — optional harnessProviders configuration and runtime environment. */
/**
 * 1.34.0 — `Engine.hostSlot` (the module the local web app loads to fill its host slot, judged like a surface
 * module and needing the `/api/engine/x` route), `Engine.cloudProxyAllows` (which calls `/api/cloud/proxy`
 * may repeat) and `EngineHostServices.cloud` (signed-in state, no secret). Additive only: a 1.33 engine
 * declares neither, and on an older host a 1.34 engine finds `host.cloud` absent.
 */
export const ENGINE_API_VERSION = '1.34.0'

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

function parse(v: string): [number, number, number] | null {
  const m = SEMVER.exec(v.trim())
  if (!m) return null
  return [Number(m[1]), Number(m[2]), Number(m[3])]
}

/**
 * PURE. May a host built against `host` load an engine built against `engine`?
 *
 * Same major, and the engine's minor no newer than the host's: an engine built against 1.3 may use
 * something a 1.2 host does not provide. A version that does not parse is REFUSED — a load that
 * cannot be shown compatible is not one.
 */
export function apiCompatible(host: string, engine: string): boolean {
  const h = parse(host)
  const e = parse(engine)
  if (!h || !e) return false
  return h[0] === e[0] && e[1] <= h[1]
}
