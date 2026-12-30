// embeddedDist is loaded inside server/sse.ts (conditional on SERVE_STATIC=1)

// BEFORE EVERY OTHER IMPORT: `bun run dev` starts this file without bin/cli.ts, so the runtime
// profile's refusal and forced flags have to happen here too (idempotent).
import './runtime-enforce'
// FIRST: this process is the vault's holder (SECRETS.4 §5.2) before any module below reads a secret.
import { bootstrapServer } from './server-bootstrap'
import { readFile } from 'node:fs/promises'
import { PORT, WEB_PORT } from './config'
import type { Server, ServerWebSocket } from 'bun'
import type { LiveProcess, LiveUnavailableReason, SessionMeta } from '@agentistics/core'
import { featureOn, LIVE_PERIODS, LIVE_TABS, parseLiveSort, type LivePeriod, type LiveTab } from '@agentistics/core'
import { getRates } from './rates'
import { getVersionInfo, startVersionRecheck } from './version'
import { sendTelemetry, usageTelemetry } from './telemetry'
import { startTelemetrySchedule } from './telemetry-tick'
import { createTelemetryUsageRoute } from './telemetry-usage-routes'
import { createMuxState, onMuxMessage, closeMux, type MuxState } from './stream-mux'
import { handleUpgradeRoute, upgradableHint, versionWithRestart } from './upgrade-web'
import { compressResponse, negotiateEncoding } from './http-compress'
import { encodedBody, etagMatches, versionOf } from './data-response-cache'
import { slimApiResponse, slimSerialized } from './data-slim'
import { recordRequestLatency } from './flows/perf-watch'
import { buildApiResponse, buildApiResponseForClient, buildApiResponseWithin, cachedApiResponse, buildApiResponseStream, invalidateCache, loadDataSnapshot, prepareQuickPayload, peekApiResponse, serializedData } from './data'
import { readPreferences, writePreferences, updatePreferences, PreferencesLockTimeoutError, type Preferences } from './preferences'
import { handlePreferencesPut } from './preferences-put-route'
import {
  readStoredNotifications, addStoredNotification, markStoredNotificationsRead,
  dismissStoredNotification, clearStoredNotifications, type NotificationInput,
} from './notifications-store'
import { streamViaClaude, execCommand, ensureNayChat, type ChatMessage, type ChatAttachment } from './chat-tty'
import { getChatDriver, chatHarnessStatus, chatDefaultModel } from './chat-drivers/index'
import { modelCatalog } from './model-catalog'
import { resolveChatModel } from './model-catalog-parse'
import { listNaySessions, getNaySessionMessages } from './nay-sessions'
import { listClaudeSessions, getClaudeSessionMessages, type ClaudeSessionSummary, type ClaudeSessionMessage } from './claude-sessions'
import { listCodexSessions, getCodexSessionMessages, type CodexSessionSummary, type CodexSessionMessage } from './codex-sessions'
import { listGeminiSessions, getGeminiSessionMessages, type GeminiSessionSummary, type GeminiSessionMessage } from './gemini-sessions'
import { listCopilotSessions, getCopilotSessionMessages, type CopilotSessionSummary, type CopilotSessionMessage } from './copilot-sessions'
import { PROJECTS_DIR, AGENTISTICS_DATA_DIR } from './config'
import { safeReadDir } from './utils'
import { createHash } from 'node:crypto'
import { ensureVapidPublicKey, isMobileUserAgent, parseMobileStore, readMobileSubscriptions, removeMobileSubscription, upsertMobileSubscription, writeMobileSubscriptions } from './events/mobile-push'
import { decodeProjectDir } from './git'
import { getEnabledAdapters } from './adapters/types'
import { handleSession } from './session-info'
import { routeCapability, capabilityDenied, fleetActNeeds } from './capability-guard'
import { routeServiceDenied, serviceForRoute, harnessOutOfScope } from './runtime-profile'
import { RESERVED_PREFIXES } from '@agentistics/engine-api'
import { startEngineBook } from './engine/start-book'
import { disposeEngine,reservedPrefixMiss, engine, engineStatus, loadEngine } from './engine/load'
import { redactForViewer } from './pack-redact'
import { applyAssetVerdict } from './engine/engine-assets'
import {
  admit as admitEngineSocket, closeEngineSocket, planEngineUpgrade, onEngineSocketMessage, openEngineSocket,
  startEngineSocketSweep, type EngineSocketState,
} from './engine/engine-sockets'
import { engineSurfacesFor } from './engine/engine-surfaces'
import { hostSlotFor } from './engine/engine-host-slot'
import { engineMcpToolsFor } from './engine/engine-mcp-tools'
import { hostGate, currentHostAllowlist, startHostAllowlistRefresh, badRequestTarget } from './host-allow'

/**
 * The LOCAL half of a live snapshot: which assistants are running on THIS host.
 *
 * Reads /proc, so it is gated on `CAPS.localProcesses` — a process cwd is usually a repository
 * name, and an exposed instance has no business reporting the host's directories.
 *
 * Never throws: a failed read degrades to "unavailable", never to a confident empty list.
 */
async function readLocalLiveSnapshot(sessions: SessionMeta[]): Promise<{
  liveSessionIds: string[]
  liveProcesses: LiveProcess[]
  liveSessionActivities?: Record<string, 'working' | 'waiting' | 'waiting-approval' | 'exited'>
  liveUnavailable?: LiveUnavailableReason
}> {
  if (!CAPS.localProcesses) {
    return { liveSessionIds: [], liveProcesses: [], liveUnavailable: 'capability-off' }
  }
  try {
    const { getLiveSnapshot } = await import('./live-sessions')
    return await getLiveSnapshot(sessions)
  } catch {
    // getLiveSnapshot/scanProcesses are designed never to throw — this is a defensive backstop,
    // and its reason should still name the platform's own mechanism rather than assume Linux.
    const reason = process.platform === 'darwin' ? 'no-ps' : 'no-proc'
    return { liveSessionIds: [], liveProcesses: [], liveUnavailable: reason }
  }
}
import { CAPS, PROFILE } from './exposure'
import { chatAllowed, chatDisabledResponse, fleetActNeedsChat } from './chat-gate'
import { shellAllowedNow } from './sessions/shell-gate'
import { getShellOverride, setShellOverride } from './sessions/shell-override-store'
import { editorAllowed } from './sessions/editor-gate'
import { gateRate, limiter, RULES, tooManyRequests } from './rate-limit'
import { logoIsCached } from './logo-cache'
import { resolveClientIp } from './client-ip'
import { corsHeadersFor } from './cors'
import { AGENTISTICS_REQUEST_HEADER, bodyRefusal, bodyTypeVerdict, csrfVerdict, ownOriginsOf, provenFirstParty, requestHasBody } from './csrf'
import { applyBaselineHeaders, OPAQUE_MEDIA_CSP } from './response-policy'
import { TRUST_PROXY, ALLOWED_ORIGINS, TLS } from './config'
import { writeAudit } from './audit'
import { safeError } from './errors'
import { cleanPlanResponse, applyCleanSelection, cleanJob, cleanScanState, backgroundCleanScan, cancelCleanScan, finalizeCleanScan } from './clean/clean-web'
import { LIMITS, readJsonLimited } from './limits'
// Type only, and from the LEAF: `sessions/fleet-web.ts` reaches `cli-start.ts` and through it Ink
// and React, so this server names only `fleet-row.ts` — the two handlers load the implementation by
// dynamic import. Naming `fleet-web` here even in a type position measurably pulled that graph in.
import type { FleetActionRequest } from './sessions/fleet-row'
import type { FleetSpawnBody } from './sessions/fleet-spawn'
// The live-terminal WRITE channel (Phase 2b). Statically importable — unlike `fleet-web`, this
// module's own graph is light (registry + the two pure input modules) and resolves the heavy backend
// LAZILY, so naming its WS handlers here does not pull the Ink/session-view graph into a server that
// never opens this page. The handlers must be reachable synchronously from the shared `_wsHandlers`.
import {
  openInputSocket, onInputMessage, closeInputSocket,
  createInputState, inputSessionExists, inputSessionLive, inputAtCapacity, type FleetInputState,
} from './sessions/input-web'
// The utility shell's own WS write channel. Its graph is the shell store plus the two pure input
// modules — no registry, no session-view — so it is statically importable for the same reason
// `input-web` is, and its handlers must be reachable synchronously from `_wsHandlers`.
import {
  openShellInputSocket, onShellInputMessage, closeShellInputSocket,
  createShellInputState, shellInputExists, shellInputAtCapacity, type ShellInputState,
} from './sessions/shell-input-web'
import { wsInputOriginOk } from './sessions/input-protocol'
// NAVEGADOR S4: the person's input onto a browser tab. TYPE only here — the module (and the browser host
// behind it) is loaded by the `/api/browser/input` route before the upgrade, which sets `browserInputMod`;
// a socket of that kind cannot exist before that import has resolved.
import type { BrowserInputState } from './browser/browser-input-web'
let browserInputMod: typeof import('./browser/browser-input-web') | null = null
// The routes are pure over their dependencies; the one telemetry writer lives in `./telemetry`.
const telemetryUsageRoute = createTelemetryUsageRoute(usageTelemetry, { read: readPreferences, update: updatePreferences })
// Type only: the module itself reaches `cli-start` → `@agentistics/tui/control` → Ink, and is
// loaded by dynamic import inside the two /api/fleet handlers.
import {
  readEnvConfig,
  writeEnvConfig,
  readEnvConfigBackup,
  restoreEnvConfig,
  CONFIG_FIELDS,
  unsafeConfigValue,
  EnvConfigValueError,
} from './env-config'
import {
  sseClients,
  sseEncoder,
  setupFileWatcher,
  enableRebuildOnChange,
  maybeSpawnWatcher,
  serveStatic,
  SERVE_STATIC,
  triggerSseNotification,
  notifySseClients,
  onSseClientConnected,
} from './sse'
import { migrateArchiveMode } from './preferences'
import { handleAccessibility } from './a11y-routes'
import { handleUserUiPrefs } from './user-ui-prefs-routes'
import { stateFor as checkinState, putState as putCheckin, reportFromIdentity as reportCheckin, runNow as runCheckin, startCheckinTimer, validateCheckinRound } from './checkin'
import { discoverProjectDisks } from './disk-picker'
import { allowedRoots, createFolderStatus, createProjectFolder, listFolders, rootListing } from './fs-folders'
import { forgetProjects } from './sessions/project-source'
import { bookActorFromRequest, bookRoleOf } from './book-actor'
import { handleBookRoutes } from './book-routes'

// ---------------------------------------------------------------------------
// Reads the first `cwd` field found in a JSONL session file.
// Used by /api/projects-list to get the real project path without ambiguous decoding.
// ---------------------------------------------------------------------------
async function readCwdFromJsonl(filePath: string): Promise<string | null> {
  try {
    const content = await readFile(filePath, 'utf-8')
    for (const raw of content.split('\n').slice(0, 100)) {
      const line = raw.trim()
      if (!line) continue
      try {
        const e = JSON.parse(line)
        if (typeof e.cwd === 'string' && e.cwd) return e.cwd
      } catch { /* skip */ }
    }
  } catch { /* file unreadable */ }
  return null
}

// ---------------------------------------------------------------------------
// Start file watching and optionally spawn the OTel watcher daemon
// ---------------------------------------------------------------------------

import type { ProcStatSample } from './hardware-pure'
/** r8 D: a malformed %-escape in a path is a client error (400), never a 500. */
function safeDecodePath(s: string): string | null { try { return decodeURIComponent(s) } catch { return null } }

const serverProcStatsMap = new Map<number, ProcStatSample>()

// ---------------------------------------------------------------------------
// One server per port — decided BEFORE any work is spent
// ---------------------------------------------------------------------------
// Four server processes were once found running side by side on one laptop, each independently
// walking every git repository on disk: the same work, four times, for one dashboard. The port
// bind cannot prevent that, because it happens at the BOTTOM of this file — by then the watcher
// and the first full build (right below) have already spent minutes of CPU and hundreds of
// megabytes. And two processes started in the same second both pass a "is the port free?" check,
// which is precisely how two of those four arrived.
{
  const { claimInstanceLock, waitForInstanceLock, SERVICE_LOCK_WAIT } = await import('./single-instance')
  const { serverLockFile } = await import('./config')
  const { AGENTISTICS_DATA_DIR: LOCK_DIR } = await import('./config')
  // Started by the service manager (systemd sets INVOCATION_ID): WAIT, bounded, for a server started
  // elsewhere to let go of the data dir instead of leaving the machine with no server once it does
  // (2026-10-03: ten minutes after a reboot). A start by hand still exits at once, with the sentence.
  // macOS: our LaunchAgent sets AGENTISTICS_LAUNCHD=1 — the same wait (`startedByServiceManager`).
  const { startedByServiceManager } = await import('./server-ownership')
  const lock = startedByServiceManager(process.env)
    ? await waitForInstanceLock(serverLockFile(), {
        ...SERVICE_LOCK_WAIT,
        onWait: holder => console.log(`[startup] another agentop server${holder ? ` (pid ${holder})` : ''} holds ${LOCK_DIR} — waiting for it to stop (up to 10 min), then starting`),
      })
    : await claimInstanceLock(serverLockFile())
  if (!lock.ok) {
    const { describeHolder } = await import('./single-instance')
    const what = lock.holder ? describeHolder(lock.holder) : undefined
    console.error(
      `[startup] another agentop server is already using ${LOCK_DIR}` +
      (lock.holder ? ` (pid ${lock.holder}${what ? `, running: ${what}` : ''})` : '') +
      ' — exiting instead of scanning every repository a second time.\n' +
      '          To run a second one anyway, give it its own data directory: ' +
      'AGENTISTICS_DIR=/path/to/dir agentop server'
    )
    // Not 1: a refusal is not a crash, and the unit's `RestartPreventExitStatus=` names this code
    // so systemd stops instead of restarting into the same refusal (service-exit.ts).
    const { EXIT_INSTANCE_HELD } = await import('./service-exit')
    process.exit(EXIT_INSTANCE_HELD)
  }
  // SYNCHRONOUS release: both signal handlers call `process.exit` on the next line, and an async
  // release never got past its first `await`, so every clean stop left the lock on disk. A lock left
  // behind by a hard kill (or a reboot) is still reclaimed as stale by the next start —
  // `claimInstanceLock` checks that the holder is the process that WROTE it, not merely a live pid.
  console.log(`[boot] +${Math.round(performance.now())} ms data dir claimed`)
  const release = () => { lock.releaseSync() }
  process.on('exit', release)
  // The engine is disposed on the way out (its sockets close 1001), bounded so a stuck dispose
  // cannot hold the stop.
  const stop = (code: number) => {
    release()
    void Promise.race([disposeEngine(), new Promise<void>(r => setTimeout(r, 2000))]).finally(() => process.exit(code))
  }
  process.on('SIGINT', () => stop(130))
  process.on('SIGTERM', () => stop(143))
}

// Preserve history before Claude's next cleanup (transcripts > cleanupPeriodDays, default 30 days):
// every build persists the consolidated per-session metrics store — the ONE metrics mode.
void (async () => {
  // METRICAS.CONSOLIDAR-SEMPRE: an older `off`/`full` (or the legacy boolean) moves onto `consolidate`, once.
  // Files an old `full` mirror already wrote are left exactly where they are.
  await migrateArchiveMode().catch(err => console.warn('[archive] mode migration failed:', String(err)))
  // A former `full` machine: one build reads the old raw mirror into the consolidated store first.
  await import('./data').then(m => m.absorbArchiveMirrorOnce()).catch(err => console.warn('[archive] mirror absorption failed:', String(err)))
  // Warm the response cache at boot so the FIRST user request is served instantly instead of paying
  // the full cold build (tens of seconds on a busy machine); it persists the consolidated store too.
  const warmStart = performance.now()
  // Read the previous run's snapshot NOW, so the first `/api/data?partial=1` finds it parsed — and
  // when there is none (a fresh install), have the quick subset ready before the full build starts
  // occupying the event loop. Both are awaited before the full build is kicked: together they cost
  // tens of milliseconds, and started after it they would queue behind its transcript parsing.
  const snapshot = await loadDataSnapshot()
  if (!snapshot) prepareQuickPayload()
  buildApiResponse()
    .then(() => console.log(`[boot] +${Math.round(performance.now())} ms first /api/data built (${Math.round(performance.now() - warmStart)} ms)`))
    .catch(err => console.warn('[startup] cache warm-up failed:', String(err)))
})()

enableRebuildOnChange()
void import('./mem-log').then(m => m.startMemLog())
// PERF.1: at most once a week, say what `agentop clean` would free (never removes anything itself).
{
  void Promise.all([import('./clean/clean-suggest'), import('./cli-lang')])
    .then(async ([m, l]) => m.startCleanSuggestions(AGENTISTICS_DATA_DIR, await l.resolveLang()))
    .catch(() => {})
  // DISCO.WORKTREES: warn the person and the live leaders when the worktrees' volume is nearly full.
  void import('./clean/clean-suggest').then(m => m.startDiskCeilingWatch()).catch(() => {})
}
void setupFileWatcher()
// PLAN.LIMITS: wire the notices and the SSE signal, then read the newest records once.
{
  void Promise.all([import('./plan-limits'), import('./sse'), import('./sessions/structured-durable')]).then(([pl, sse, sd]) => {
    pl.setPlanLimitsSink({
      changed: () => sse.broadcastPlanLimitsChanged(),
      notify: (n, alt) => sse.broadcastNotification({
        type: n.threshold >= 95 ? 'warning' : 'info',
        code: n.threshold >= 100 ? 'limits.exhausted' : 'limits.threshold',
        meta: { harness: n.harness, window: n.kind, threshold: n.threshold, pct: Math.round(n.usedPct), resetsAt: n.resetsAt, ...(alt ? { alt } : {}), ...(n.scope ? { scopeId: n.scope.id, scopeLabel: n.scope.label } : {}) },
      }),
      // A sharp drop the probe could not explain: that account's burn and notices start over.
      segment: s => sse.broadcastNotification({ type: 'info', code: 'plan.segment', meta: { harness: s.harness, account: s.account } }),
    })
    // A record another agentop process wrote (it holds no sink) reaches the browser through the file.
    pl.watchPlanLimitsFile()
    // TUI claude sessions emit no stream-json: read the subscription usage Claude Code's /usage reads.
    void import('./claude-usage').then(m => m.startClaudeUsagePoll()).catch(() => {})
    // agy keeps one weekly quota per model group: read it while an agy process is alive.
    void import('./antigravity-usage').then(m => m.startAntigravityUsagePoll()).catch(() => {})
    // OpenCode Go: the allowance its responses counted, estimated from the cost OpenCode stamps on each.
    void import('./opencode-usage').then(m => m.startOpencodeUsagePoll()).catch(() => {})
    // CONTAS.AGENDA-AGENTICA: once a minute, each account's agent schedule writes its effective `available`.
    void import('./agent-schedule-host').then(m => m.startAgentScheduleTicker()).catch(() => {})
    return pl.seedPlanLimits(sd.STRUCTURED_DIR)
  }).catch(err => console.warn('[plan-limits] seed failed:', String(err)))
}

maybeSpawnWatcher()
// The engine is judged at boot so a refused or failed one is logged when the server starts, not on
// the first request that happens to reach a reserved prefix. `loadEngine` never throws.
// DSL.TIPO-SESSAO: temp files of the role document left by a process killed mid-write (older than 1 h).
void import('./sessions/session-roles').then(m => m.cleanStaleRoleTmps(AGENTISTICS_DATA_DIR)).catch(() => {})
void import('./durable-file').then(async m => { const { TASKS_FILE, MANAGED_SESSIONS_FILE } = await import('./config'); const { dirname } = await import('node:path'); for (const d of new Set([AGENTISTICS_DATA_DIR, dirname(TASKS_FILE), dirname(MANAGED_SESSIONS_FILE)])) await m.sweepStaleDurableTmps(d) }).catch(() => {})
void loadEngine().then(st => {
  if (st.present) console.log(`[engine] ${st.manifest.name} ${st.manifest.version} (api ${st.manifest.apiVersion})`)
  // Event-triggered flows (DSL.GATILHOS): their timers run in the SERVER process only, never in a CLI
  // that loads the engine. The engine starts nothing while AGENTISTICS_FLOWS is off.
  try { engine()?.flows?.start?.() } catch (err) { console.warn('[flows] triggers failed to start:', err instanceof Error ? err.message : String(err)) }
  // LIVRO.SEAMS: hand-off passages are reconciled here and nowhere else — never in a one-shot CLI process.
  void startEngineBook(engine())
})
// Periodic best-effort re-check so a long-running daemon surfaces new releases
// without a page reload (broadcasts an SSE notification when an update appears).
try { startVersionRecheck() } catch (err) { console.warn('[version] recheck failed to start:', String(err)) }
// `err.message`, not the error object: Bun renders a thrown Error here with a source snippet and
// a full stack, so one optional side feature failing to start printed ten lines that read like the
// server itself had crashed. The message is what a reader can act on; the stack belongs to a bug
// report, not to every boot.
ensureNayChat(PORT).catch(err => console.warn('[nay-chat] failed to initialize:', err instanceof Error ? err.message : String(err)))
// THE MCP COMES UP WITH THE SERVER, for every assistant installed here — not only Claude (which
// `ensureNayChat` registers) and not only once somebody opens a chat with that driver, which is when
// codex/gemini/copilot used to be registered. Each registration launches THIS binary's own
// `agentop mcp` (see `mcp-launch.ts`), so the tools an assistant sees always match the version
// installed, and each is idempotent: an up-to-date entry is left alone.
void (async () => {
  const { ALL_DRIVERS } = await import('./chat-drivers')
  for (const driver of ALL_DRIVERS) {
    if (driver.id === 'claude' || !driver.isAvailable()) continue
    await driver.ensureMcp(PORT).catch(err =>
      console.warn(`[mcp] could not register for ${driver.id}:`, err instanceof Error ? err.message : String(err)))
  }
  // Kimi has no chat driver (its chat is a real session), so it is not in ALL_DRIVERS — P-20.
  await import('./kimi-mcp').then(m => m.ensureKimiMcp(PORT)).catch(err =>
    console.warn('[mcp] could not register for kimi:', err instanceof Error ? err.message : String(err)))
  // OpenCode's TUI route reads `mcp` from its own opencode.json (format measured on 1.17.9).
  await import('./opencode-mcp').then(m => m.ensureOpencodeMcp(PORT)).catch(err =>
    console.warn('[mcp] could not register for opencode:', err instanceof Error ? err.message : String(err)))
  // Antigravity has no chat driver but has an MCP config of its own (`agy mcp add`, ENGINE.MAP P-20).
  const { ensureAgyMcp } = await import('./agy-mcp')
  await ensureAgyMcp(PORT).then(r => { if (r.action === 'refuse') console.warn(`[mcp] agy left alone: ${r.reason}`) }, err =>
    console.warn('[mcp] could not register for antigravity:', err instanceof Error ? err.message : String(err)))
  // One time: account roots made before this release share settings that override their own login.
  await import('./account-roots').then(m => m.accountRoots().cleanupAuthOverrides()).catch(err =>
    console.warn('[account-roots] could not clean account roots:', err instanceof Error ? err.message : String(err)))
  // Extra account roots (flag `multi-account`) keep their own MCP config: repair them too.
  await import('./account-roots').then(m => m.accountRoots().reregisterMcp()).catch(err =>
    console.warn('[mcp] could not repair account roots:', err instanceof Error ? err.message : String(err)))
})()
// The model pickers read the CLIs' own lists (`model-catalog.ts`); warm the ones that are COMMANDS
// (`agy models` goes to the network) so the first wizard open already offers them.
void import('./model-catalog').then(m => m.warmModelCatalogs())

// RES.1 — the process governor: one inventory of every agentop-owned process, kills only what
// provably serves nobody (orphaned MCPs, helpers whose owner ended or that sat idle past their own
// timeout) and alerts on the rest.
if (process.env.SERVE_STATIC === '1') {
  void Promise.all([import('./resources/governor-daemon'), import('./sse')]).then(([g, sse]) => g.startGovernor({
    notify: n => sse.broadcastNotification(n),
    log: line => console.log(line),
  }))
}


// ---------------------------------------------------------------------------
// CORS is computed per request from the caller's Origin against an explicit allowlist
// (see cors.ts). The old wildcard `Access-Control-Allow-Origin: *` let any web page probe
// this instance from a victim's network. `corsHeadersFor` emits no ACAO at all for an
// unknown origin, which is the right answer for a same-origin dashboard.
// ---------------------------------------------------------------------------

// Route tables (AUTH_PUBLIC / ADMIN_PATHS / MFA_EXEMPT) live in index-routes.ts so the
// authorization regression suite can assert them without booting the server.

// ---------------------------------------------------------------------------
// Bun HTTP server
// ---------------------------------------------------------------------------

// Four kinds of socket ride these handlers: the browser's live-terminal WRITE channel onto a SESSION
// (`fleetInput`), the same channel onto a utility SHELL (`shellInput`), an engine route's socket and
// the tab's multiplexed push channel. They are disjoint — a socket carries exactly one of them — so
// each handler dispatches on which field is present. The first two are separate fields rather than
// one with a scope tag, because that is what makes it impossible for a shell id to be dispatched
// into the fleet's handler: the two never share a code path at all.
type WSData = {
  fleetInput?: FleetInputState
  shellInput?: ShellInputState
  /** An engine route's accepted socket (`engine/engine-sockets.ts`) — a fourth, disjoint kind. */
  engineSocket?: EngineSocketState
  /** The tab's multiplexed push channel (`stream-mux.ts`) — a fifth, disjoint kind. */
  streamMux?: MuxState
  /** NAVEGADOR S4: the person's input onto a browser tab (`browser/browser-input-web.ts`) — a sixth. */
  browserInput?: BrowserInputState
}

// Shared WS + request handlers, so the binary can bind the SAME logic to two ports below:
// PORT (47291 = api + mcp) and WEB_PORT (47292 = the web dashboard you open).
const _wsHandlers = {
  open(ws: ServerWebSocket<WSData>) {
    if (ws.data.streamMux) return
    if (ws.data.browserInput) { browserInputMod?.openBrowserInputSocket(ws); return }
    if (ws.data.fleetInput) { openInputSocket(ws); return }
    if (ws.data.shellInput) { openShellInputSocket(ws); return }
    if (ws.data.engineSocket) { openEngineSocket(ws.data.engineSocket, ws); return }
  },
  message(ws: ServerWebSocket<WSData>, msg: string | Buffer) {
    if (ws.data.streamMux) { onMuxMessage(ws.data.streamMux, ws, msg); return }
    if (ws.data.browserInput) { browserInputMod?.onBrowserInputMessage(ws, msg); return }
    if (ws.data.fleetInput) { onInputMessage(ws, msg); return }
    if (ws.data.shellInput) { onShellInputMessage(ws, msg); return }
    if (ws.data.engineSocket) { onEngineSocketMessage(ws.data.engineSocket, msg); return }
  },
  close(ws: ServerWebSocket<WSData>, code?: number, reason?: string) {
    if (ws.data.streamMux) { closeMux(ws.data.streamMux); return }
    if (ws.data.browserInput) { browserInputMod?.closeBrowserInputSocket(ws); return }
    if (ws.data.fleetInput) { closeInputSocket(ws); return }
    if (ws.data.shellInput) { closeShellInputSocket(ws); return }
    if (ws.data.engineSocket) { closeEngineSocket(ws.data.engineSocket, code ?? 1005, reason ?? ''); return }
  },
}

/** OVERDUE.REACAO: the "this needs a reason" refusal in the person's language, for both task doors. */
async function overdueRefusalSentence(): Promise<string> {
  const [{ OVERDUE_NEEDS_REASON_TEXT }, { vaultLang }] = await Promise.all([import('@agentistics/core'), import('./vault/service')])
  return OVERDUE_NEEDS_REASON_TEXT[vaultLang() === 'pt' ? 'pt' : 'en']
}

/**
 * Outer handler: runs the router, then stamps the OWASP baseline security headers on whatever
 * it produced. Doing it here (rather than at ~60 individual call sites) means a newly added
 * route cannot forget them. SSE responses set their headers before the first flush, so
 * mutating `res.headers` afterwards is still safe.
 */
async function handleRequest(req: Request, server: Server<WSData>): Promise<Response | undefined> {
  // A request with no usable Host has no URL to route by: Bun builds `req.url` from the Host, and
  // without one it is a bare path that every URL parse below throws on — which used to
  // answer 500 on every route. Answered 400 with a sentence here, before anything parses it, and
  // given the same baseline headers as every other response.
  const unroutable = badRequestTarget(req.url, req.headers.get('host'))
  if (unroutable) {
    applyBaselineHeaders(unroutable, { tls: TLS, dev: !SERVE_STATIC, isApi: true, embed: false })
    return unroutable
  }
  const startedMs = performance.now()
  const inner = await handleRequestInner(req, server)
  if (!inner) return inner // WebSocket upgrade handed off
  const pathname = new URL(req.url).pathname
  // HARNESS.AGENTISTICS-OCULTO: a hidden native session never leaves a board route (read OR write answer, RE-QA r14),
  // whichever route answered. Only the answer is projected; the stored record is untouched.
  const res = /^\/api\/(tasks|deliveries)(\/|$)/.test(pathname)
    ? await (await import('./sessions/task-web')).scrubHiddenNativeResponse(inner, req.method, pathname)
    : inner
  // APP.LENTO: the REAL latency of every answered request feeds `vigia-desempenho` (flows/perf-watch.ts).
  recordRequestLatency(pathname, performance.now() - startedMs)
  const isApi = pathname.startsWith('/api/')
  // `embed` — may an editor frame this dashboard? Only on a `local` profile: the machine's own
  // dashboard, bound to 127.0.0.1, which is the only deployment where the thing doing the framing
  // is the user's own VS Code window rather than someone else's page. The allowance itself is a
  // single scheme no web page can present (`security-headers.ts`), and everything the fleet routes
  // can do stays behind `localShell` regardless.
  const embed = PROFILE === 'local'
  // The OWASP baseline, plus the one allowlisted exception for the media routes' opaque-byte
  // responses — see `response-policy.ts` (`applyBaselineHeaders`) for what it does and why. Kept
  // as a real function rather than inlined here so a test can call the SAME code this route calls,
  // instead of a copy of it that can silently drift.
  applyBaselineHeaders(res, { tls: TLS, dev: !SERVE_STATIC, isApi, embed, pathname, method: req.method })
  return res
}

// A `filters` query parameter, or nothing. Junk is IGNORED rather than refused: a filter that
// cannot be read is a narrower list than the caller asked for, and answering 400 to a poll would
// take the whole fleet off somebody's screen over a stale bookmark.
function readFilters(raw: string | null): { filters?: Record<string, string[]> } {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (typeof parsed !== 'object' || parsed === null) return {}
    const out: Record<string, string[]> = {}
    for (const [key, value] of Object.entries(parsed)) {
      if (Array.isArray(value)) out[key] = value.filter((v): v is string => typeof v === 'string')
    }
    return Object.keys(out).length > 0 ? { filters: out } : {}
  } catch {
    return {}
  }
}

/**
 * The fleet ARRANGEMENT a caller asked for (`view=1` and its parameters), or `undefined` for the flat
 * list. Shared by `/api/fleet` and `/api/fleet/events`, so the pushed view and the polled one are the
 * same view. The type is `fleet-arrange.ts`'s `FleetViewRequest`, structurally (this file names no
 * fleet module statically — see the note on the `fleet-row` import).
 */
function readFleetView(url: URL): {
  grouping?: string; sort?: string; dir?: string; query?: string; scopes?: string[]; marked?: string[]
  onlyActive?: boolean; filters?: Record<string, string[]>
} | undefined {
  const q = url.searchParams
  if (q.get('view') === null) return undefined
  return {
    ...(q.get('group') ? { grouping: q.get('group')! } : {}),
    ...(q.get('sort') ? { sort: q.get('sort')! } : {}),
    ...(q.get('dir') ? { dir: q.get('dir')! } : {}),
    ...(q.get('q') ? { query: q.get('q')! } : {}),
    ...(q.get('scopes') ? { scopes: q.get('scopes')!.split(',') } : {}),
    ...(q.get('marked') ? { marked: q.get('marked')!.split(',') } : {}),
    ...(q.get('active') === '1' ? { onlyActive: true } : {}),
    // `filters` is JSON because it is a map of dimension to VALUES, and values are arbitrary
    // strings — a project path, a model id. Flattening that into query parameters would need
    // an escaping convention nobody would remember.
    ...(readFilters(q.get('filters'))),
  }
}

async function handleRequestInner(req: Request, server: Server<WSData>): Promise<Response | undefined> {
    const url = new URL(req.url)
    // Collapse repeated slashes in the path. A client whose base URL has a trailing slash builds
    // URLs like `//api/data`; without this they'd miss the exact-match API routes and silently fall
    // through to the static handler.
    if (url.pathname.includes('//')) url.pathname = url.pathname.replace(/\/{2,}/g, '/')

    // Per-request CORS. Every `...CORS_HEADERS` spread below keeps working unchanged.
    const CORS_HEADERS = corsHeadersFor(req.headers.get('origin'), ALLOWED_ORIGINS, !SERVE_STATIC)

    /** JSON response carrying this request's CORS headers. */
    const json = (body: unknown, status = 200): Response =>
      new Response(JSON.stringify(body), {
        status,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      })

    const bookContext = async (bodyOverride?: { session?: unknown } | null) => {
      const { verifySessionIdentity } = await import('./sessions/session-identity')
      const actor = await bookActorFromRequest(req, {
        verify: verifySessionIdentity,
        // The roles key is the conversation id once the session has one: read the registry row (bookRoleOf).
        roleOf: async id => {
          const { readRolesDoc, roleOfRow } = await import('./sessions/session-roles')
          const { readRegistry } = await import('./sessions/registry')
          return bookRoleOf(id, {
            roles: async () => (await readRolesDoc(AGENTISTICS_DATA_DIR)).roles,
            row: async rowId => (await readRegistry()).find(r => r.id === rowId),
            roleOfRow,
          })
        },
      }, bodyOverride)
      return { actor }
    }

    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS })
    }

    // The caller's real IP, resolved once per request. Forwarded headers are only believed
    // when AGENTISTICS_TRUST_PROXY=1 (see client-ip.ts) — otherwise the socket address wins.
    const clientIp = resolveClientIp({
      socketAddress: server.requestIP(req)?.address ?? null,
      headers: req.headers,
      trustProxy: TRUST_PROXY,
    })

    // ---------------------------------------------------------------------------
    // Rate limiting. Everything else under /api a generous ceiling so a single client cannot scrape the
    // whole dataset in a loop. `unknown` IPs share one bucket on purpose — fail closed.
    // ---------------------------------------------------------------------------
    if (url.pathname.startsWith('/api/')) {
      const verdict = gateRate(limiter, req.method, url.pathname, clientIp, logoIsCached)
      if (verdict && !verdict.allowed) {
        void writeAudit({ action: 'rate.blocked', ip: clientIp, meta: { path: url.pathname } })
        const res = tooManyRequests(verdict.retryAfterSec)
        const headers = new Headers(res.headers)
        for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v)
        return new Response(res.body, { status: res.status, headers })
      }
    }

    // ---------------------------------------------------------------------------
    // Request provenance (see csrf.ts): an unsafe method carrying browser headers must prove it
    // comes from this server's own origin, cookie or not; a body must be JSON (multipart only on
    // the upload routes). Identical in dev and in a built binary.
    // ---------------------------------------------------------------------------
    if (url.pathname.startsWith('/api/')) {
      const origin = req.headers.get('origin')
      const secFetchSite = req.headers.get('sec-fetch-site')
      const ownOrigins = ownOriginsOf({
        protocol: url.protocol,
        host: url.host,
        tls: TLS,
        trustProxy: TRUST_PROXY,
        forwardedProto: req.headers.get('x-forwarded-proto'),
      })
      const verdict = csrfVerdict({
        method: req.method,
        origin,
        secFetchSite,
        ownOrigins,
        hasCookie: req.headers.has('cookie'),
        allowlist: ALLOWED_ORIGINS,
      })
      if (!verdict.ok) {
        return new Response(JSON.stringify({ error: 'csrf_blocked' }), {
          status: 403,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      const body = bodyTypeVerdict({
        method: req.method,
        pathname: url.pathname,
        contentType: req.headers.get('content-type'),
        hasBody: requestHasBody(req.headers),
        hasBrowserHeaders: origin !== null || secFetchSite !== null,
        hasAuthorization: req.headers.has('authorization'),
        proven: provenFirstParty({
          origin,
          secFetchSite,
          ownOrigins,
          allowlist: ALLOWED_ORIGINS,
          customHeader: req.headers.get(AGENTISTICS_REQUEST_HEADER),
        }),
      })
      if (!body.ok) {
        return new Response(JSON.stringify(bodyRefusal(body.reason)), {
          status: 415,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    // ---------------------------------------------------------------------------
    // Local-capability guard. Routes that execute shell commands, spawn coding-assistant
    // CLIs, read the host's raw transcripts, or edit ~/.claude.json are unreachable
    // whenever the exposure profile revokes the capability (see exposure.ts). Checked
    // BEFORE every route handler on purpose.
    // ---------------------------------------------------------------------------
    // Runtime-profile guard (E-PUB-1): a route that would start a service this runtime does not run
    // (browser, terminals, other assistants, STT, housekeeping, update) answers 403 `service_disabled`,
    // BEFORE the capability check so the refusal names the service. It covers the WebSocket
    // handshakes too, which are upgraded further down. `full` runs every service: a no-op there.
    {
      const off = routeServiceDenied(url.pathname, req.method)
      if (off) {
        void writeAudit({ action: 'capability.denied', ip: clientIp, meta: { path: url.pathname, kind: 'service', service: serviceForRoute(url.pathname, req.method), reason: 'service_disabled' } })
        return new Response(off.body, {
          status: off.status,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }
    {
      const needed = routeCapability(url.pathname, req.method)
      if (needed) {
        const denied = capabilityDenied(needed)
        if (denied) {
          void writeAudit({ action: 'capability.denied', ip: clientIp, meta: { path: url.pathname, capability: needed } })
          return new Response(denied.body, {
            status: denied.status,
            headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
          })
        }
      }
    }

    // ---------------------------------------------------------------------------
    // DNS-rebinding gate (see host-allow.ts). The `localShell` routes are shell access under other
    // names and the `local` profile answers them with no login, so a web page whose name resolves to
    // 127.0.0.1 could otherwise drive them from the person's own browser: to the browser that is a
    // same-origin request, so neither CORS nor the CSRF check objects. The one thing such a page
    // cannot change is the Host it sends, so a Host that does not name this machine is refused
    // (421). Placed here — after the capability guard, before EVERY route handler —
    // so it covers the WebSocket handshakes too (`/api/fleet/input`, `/api/shell/input`), which are
    // upgraded further down. With `localShell` off it returns null and the 403 above already
    // answered. The allowlist is built at startup and on a timer, never per request.
    // ---------------------------------------------------------------------------
    {
      const misdirected = hostGate(url.pathname, req.headers.get('host'), currentHostAllowlist(), CAPS)
      if (misdirected) {
        void writeAudit({ action: 'host.misdirected', ip: clientIp, meta: { path: url.pathname, host: req.headers.get('host')?.slice(0, 256) ?? null } })
        return new Response(misdirected.body, {
          status: misdirected.status,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    // PLAN.LIMITS — the 5-hour and weekly windows each harness account last reported, with the
    // plan registered in Settings → Billing. Reads only what the host already stored.
    if (url.pathname === '/api/plan-limits' && req.method === 'GET') {
      const [{ planLimitsPayload, sampleLivePlanSessions, planAccountKey, fleetLiveSessions }, prefs] = await Promise.all([import('./plan-limits'), readPreferences()])
      const now = Date.now()
      let liveSessions: import('@agentistics/core').LivePlanSession[] = []
      // USO.CARREGANDO: the data build is only for the live burn sample — never wait for the whole of it.
      const { PLAN_LIMITS_DATA_WAIT_MS, withinOrNull } = await import('./plan-limits-data')
      const sampled = await withinOrNull((async () => {
        const data = await peekApiResponse() ?? await loadDataSnapshot()
        if (!data) return []

        const live = await readLocalLiveSnapshot(data.sessions)
        const latest = await planLimitsPayload(prefs.billing, now)
        const burnByAccount: Record<string, number> = {}
        for (const b of [...latest.budgets, ...latest.hiddenFromAgents]) burnByAccount[planAccountKey(b.harness, b.account)] = b.burnPctPerHour
        const { processSessionHub } = await import('./sessions/session-hub')
        // Peek only: plan reads must not start fleet polls or extend the hub's demand lease.
        const working = new Set((processSessionHub()?.last()?.sessions ?? [])
          .filter(s => s.activity === 'working')
          .flatMap(s => [s.id, ...(s.conversationId ? [s.conversationId] : []), ...(s.conversationStoreId ? [s.conversationStoreId] : [])]))
        return sampleLivePlanSessions(data.sessions, live.liveSessionIds, now, burnByAccount, working)
      })(), PLAN_LIMITS_DATA_WAIT_MS)
      liveSessions = sampled ?? []
      // Peek only (see above): the running fleet sessions hold slots even when idle or waiting.
      const { processSessionHub: hubOf } = await import('./sessions/session-hub')
      const fleetLive = await fleetLiveSessions(hubOf()?.last()?.sessions ?? [])
      const body = await planLimitsPayload(prefs.billing, now, liveSessions, fleetLive)
      return new Response(JSON.stringify(body), { headers: { ...CORS_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })
    }
    // The tab's push streams over ONE WebSocket (`stream-mux.ts`): a browser's ~6 HTTP/1.1
    // connections per origin are shared by every tab, and the long-lived EventSources filled them —
    // `/api/health` and every fetch then queued, the second tab never loaded. A WebSocket is outside
    // that pool. Every gate above has already run for this upgrade; each subscription is then
    // replayed as a plain GET through `handleRequest` with this request's own headers and IP, so it
    // runs every gate AGAIN, exactly as the SSE route would. SAME-ORIGIN is the WS-only addition
    // (CSWSH — a browser sends cookies on a cross-site WebSocket handshake).
    if (url.pathname === '/api/stream-mux' && req.headers.get('upgrade')?.toLowerCase() === 'websocket') {
      if (!wsInputOriginOk({ origin: req.headers.get('origin'), host: url.host, allowlist: ALLOWED_ORIGINS, dev: !SERVE_STATIC })) {
        return new Response(JSON.stringify({ error: 'forbidden_origin' }), {
          status: 403, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      const ip = server.requestIP(req)
      const sub = Object.create(server, { requestIP: { value: () => ip } }) as Server<WSData>
      const state = createMuxState(req, r => handleRequest(r, sub))
      if (server.upgrade(req, { data: { streamMux: state } })) return
      return new Response(JSON.stringify({ error: 'upgrade_failed' }), {
        status: 500, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      })
    }
    if (url.pathname === '/api/events' && req.method === 'GET') {
      // Each SSE client holds a socket and a controller for as long as it stays connected, so an
      // unbounded count is a free way to exhaust the process (OWASP API4).
      if (sseClients.size >= LIMITS.sseClients) {
        return new Response(JSON.stringify({ error: 'too_many_streams' }), {
          status: 503,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          sseClients.add(controller)
          controller.enqueue(sseEncoder.encode('event: connected\ndata: {}\n\n'))
          // Somebody is looking again: a change no build has read yet is built now (PERF.SERVIDOR-OCIOSO).
          onSseClientConnected()
          const ping = featureOn('adapter-chat') ? setInterval(() => {
            try { controller.enqueue(sseEncoder.encode('event: ping\ndata: {}\n\n')) }
            catch { clearInterval(ping); sseClients.delete(controller) }
          }, 15_000) : undefined

          req.signal.addEventListener('abort', () => {
            clearInterval(ping)
            sseClients.delete(controller)
            try { controller.close() } catch { /* already closed */ }
          })
        },
      })

      return new Response(stream, {
        status: 200,
        headers: {
          ...CORS_HEADERS,
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          'Connection': 'keep-alive',
          'X-Accel-Buffering': 'no',
        },
      })
    }

    if (url.pathname === '/api/health' && req.method === 'GET') {
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      })
    }

    // "Update now" — see `upgrade-web.ts` for why the child must NOT be this process's child.
    {
      const res = await handleUpgradeRoute(req, url, url.searchParams.get('lang') === 'pt' ? 'pt' : 'en', clientIp)
      if (res) return res
    }

    // Retry the journal's history import from the page (the button on the "import failed" notice) —
    // the same starter the boot check uses, so a running or completed import is left alone.
    if (url.pathname === '/api/journal/import' && req.method === 'POST') {
      const [{ JOURNAL_ENABLED, JOURNAL_PATH, JOURNAL_BACKFILL_PATH }, { maybeStartAutoBackfill }] = await Promise.all([
        import('./config'), import('./journal/backfill'),
      ])
      const adapterVersions = await (async () => {
        try {
          const { loadEngine, engineIntegrations } = await import('./engine/load')
          await loadEngine()
          return Object.fromEntries(Object.entries(engineIntegrations()).flatMap(([h, i]) => i?.version ? [[h, i.version] as const] : []))
        } catch { return undefined }
      })()
      const d = maybeStartAutoBackfill({ journalEnabled: JOURNAL_ENABLED, journalPath: JOURNAL_PATH, progressPath: JOURNAL_BACKFILL_PATH, env: process.env, ...(adapterVersions ? { adapterVersions } : {}) })
      return new Response(JSON.stringify(d.start ? { started: true } : { started: false, reason: d.reason }), {
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      })
    }

    if (url.pathname === '/api/version' && req.method === 'GET') {
      try {
        const info = versionWithRestart(await getVersionInfo())
        // `upgradable`: whether THIS machine could press "install now" — the very gate the route
        // applies, so the update toast is never offered where the route would refuse. Additive.
        return new Response(JSON.stringify({ ...info, upgradable: upgradableHint(info) }), {
          status: 200,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        console.error(safe.logLine)
        return new Response(JSON.stringify(safe.body), {
          status: safe.status ?? 500,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    // RES.1 — the governor's snapshot, the one-click fix, and the helper registration API.
    // Registered as a PREFIX in capability-guard.ts (`localShell`): a kill is host power.
    if (url.pathname === '/api/resources' || url.pathname.startsWith('/api/resources/')) {
      const { handleResources } = await import('./resources/routes')
      const res = await handleResources(req, url, CORS_HEADERS)
      if (res) return res
    }

    if (url.pathname === '/api/hardware-resources' && req.method === 'GET') {
      try {
        const { getHardwareSnapshot } = await import('./hardware-probe')
        // The fleet half comes from the SessionHub's last snapshot when it is fresh (no tmux call), and
        // is never a reason to create or wake the hub — see `hardware-sessions.ts`.
        const { processSessionHub } = await import('./sessions/session-hub')
        const snapshot = await getHardwareSnapshot(serverProcStatsMap, () => processSessionHub()?.last())
        // Machine health guard (G1, observe only): the governor's last state, or one sample read now.
        const { healthForApi } = await import('./resources/governor-daemon')
        snapshot.health = await healthForApi().catch(() => undefined)
        return new Response(JSON.stringify(snapshot), {
          status: 200,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        console.error(safe.logLine)
        return new Response(JSON.stringify(safe.body), {
          status: safe.status ?? 500,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    // The pricing table itself, with per-model provenance. Separate from /api/rates (which the
    // dashboard polls for the BRL rate) so a table this size is only paid for when it is opened.
    if (url.pathname === '/api/pricing' && req.method === 'GET') {
      const { getRates, getPricingOrigins } = await import('./rates')
      const rates = await getRates()
      const { origins, communityFetchedAt, communityOk } = getPricingOrigins()
      const models = Object.entries(rates.pricing)
        .map(([id, price]) => ({ id, ...price, origin: origins[id] ?? 'builtin' }))
        .sort((a, b) => a.id.localeCompare(b.id))
      return new Response(JSON.stringify({
        models,
        fetchedAt: rates.fetchedAt,
        communityFetchedAt,
        communityOk,
        sources: {
          official: { label: 'Anthropic', url: 'https://platform.claude.com/docs/en/about-claude/pricing' },
          community: { label: 'LiteLLM', url: 'https://github.com/BerriAI/litellm/blob/main/model_prices_and_context_window.json' },
        },
      }), { status: 200, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } })
    }

    if (url.pathname === '/api/rates' && req.method === 'GET') {
      try {
        const rates = await getRates()
        return new Response(JSON.stringify({
          brlRate: rates.brlRate,
          pricing: rates.pricing,
          pricingSource: rates.pricingSource,
          fetchedAt: rates.fetchedAt,
        }), {
          status: 200,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        console.error(safe.logLine)
        return new Response(JSON.stringify(safe.body), {
          status: safe.status ?? 500,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    if (url.pathname === '/api/data-stream' && req.method === 'GET') {
      const enc = new TextEncoder()
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          const send = (eventName: string, data: unknown) => {
            try {
              controller.enqueue(enc.encode(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`))
            } catch { /* client disconnected */ }
          }
          try {
            await buildApiResponseStream((stage, progress, detail) => {
              send('progress', { stage, progress, detail })
            })
            send('done', {})
          } catch (err) {
            send('error', safeError(err, { verbose: PROFILE === 'local' }).body)
          } finally {
            try { controller.close() } catch { /* already closed */ }
          }
        },
      })
      return new Response(stream, {
        status: 200,
        headers: {
          ...CORS_HEADERS,
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          'Connection': 'keep-alive',
          'X-Accel-Buffering': 'no',
        },
      })
    }

    // ---- Notification history -------------------------------------------------------------
    // Persisted server-side so the bell shows
    // the SAME history on the desktop and on a phone, and only empties when the user says so.
    if (url.pathname === '/api/notifications') {
      try {
        if (req.method === 'GET') {
          return json(await readStoredNotifications())
        }
        // POST creates a CLIENT-originated notification (the ones detected in the browser, e.g.
        // an available update). Server-originated ones are already
        // persisted by broadcastNotification, so clients never re-post what arrives over SSE.
        if (req.method === 'POST') {
          const body = await req.json() as NotificationInput
          if (!body?.type || (!body.code && !body.title)) {
            return json({ error: 'type and either code or title are required' }, 400)
          }
          return json(await addStoredNotification({
            type: body.type, code: body.code, meta: body.meta, title: body.title, message: body.message,
          }))
        }
        // PATCH marks everything read (opening the bell). Kept separate from DELETE: reading a
        // notification and removing it are different intents.
        if (req.method === 'PATCH') {
          return json(await markStoredNotificationsRead())
        }
        // DELETE ?id=<id> removes one; DELETE with no id clears the history.
        if (req.method === 'DELETE') {
          const id = url.searchParams.get('id')
          return json(id ? await dismissStoredNotification(id) : await clearStoredNotifications())
        }
        return json({ error: 'method not allowed' }, 405)
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        console.error(safe.logLine)
        return json(safe.body, safe.status ?? 500)
      }
    }

    // Cleanup is deliberately a plan/apply pair. The scan is low priority and the apply path
    // performs a fresh scan, so a changed worktree can never be removed from an old browser list.
    if (url.pathname === '/api/clean/plan' && req.method === 'GET') {
      try {
        const result = await cleanPlanResponse()
        return json(result)
      } catch (err) { return json({ error: String(err) }, 500) }
    }
    if (url.pathname === '/api/clean/disk' && req.method === 'GET') {
      try {
        const [{ diskStatus }, { diskDeps }] = await Promise.all([import('./clean/disk-watch'), import('./clean/clean-suggest')])
        return json(await diskStatus(diskDeps))
      } catch (err) { return json({ error: String(err) }, 500) }
    }
    if (url.pathname === '/api/clean/scan' && req.method === 'GET') return json(cleanScanState())
    if (url.pathname === '/api/clean/background' && req.method === 'POST') return json(backgroundCleanScan())
    if (url.pathname === '/api/clean/cancel' && req.method === 'POST') return json(cancelCleanScan())
    if (url.pathname === '/api/clean/finalize' && req.method === 'POST') { finalizeCleanScan(); return json({ ok: true }) }
    if (url.pathname === '/api/clean/apply' && req.method === 'POST') {
      try {
        const body = await req.json() as { ids?: unknown }
        if (!Array.isArray(body.ids) || body.ids.some(id => typeof id !== 'string')) return json({ error: 'ids must be an array' }, 400)
        return json(await applyCleanSelection(body.ids as string[]), 202)
      } catch (err) { return json({ error: String(err) }, 409) }
    }
    if (url.pathname === '/api/clean/job' && req.method === 'GET') return json(cleanJob() ?? { state: 'idle', progress: 0 })

    /**
     * WHERE THIS DASHBOARD IS ALREADY REACHABLE OVER HTTPS, if anywhere.
     *
     * Notifications, service workers and installability all need a secure origin, and a machine's
     * dashboard is plain http — so on a phone the settings screen could only name `tailscale serve`
     * as a rule. It could not say WHERE, because the page cannot learn the machine's name on the
     * tailnet. This can: `secure-origin.ts` reads a configuration that ALREADY EXISTS and reports
     * the origin only when it provably serves this very port.
     *
     * It configures nothing. Publishing a dashboard to a tailnet is the user's decision, exactly as
     * `autostart.ts` only ever SUGGESTS the line it would add. Guarded as `localShell` in
     * `capability-guard.ts` because it spawns a process, and authenticated like every other route.
     */
    if (url.pathname === '/api/secure-origin' && req.method === 'GET') {
      const { readSecureOrigin } = await import('./secure-origin')
      const origin = await readSecureOrigin(WEB_PORT)
      return new Response(JSON.stringify({ ...(origin ? { origin } : {}) }), {
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      })
    }

    if (url.pathname.startsWith('/api/telemetry/')) {
      const response = await telemetryUsageRoute(req)
      for (const [key, value] of Object.entries(CORS_HEADERS)) response.headers.set(key, value)
      return response
    }
    if (url.pathname === '/api/preferences' && req.method === 'GET') {
      try {
        // Secrets never leave the process: the UI adds a connection by POSTing a token and every
        // other use (probe, leave, test) runs server-side, so nothing here needs one.
        const prefs = await readPreferences()
        return new Response(JSON.stringify(prefs), {
          status: 200,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        console.error(safe.logLine)
        return new Response(JSON.stringify(safe.body), {
          status: safe.status ?? 500,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    if (url.pathname === '/api/mobile-push/vapid' && req.method === 'GET') {
      try { return json({ publicKey: await ensureVapidPublicKey() }) }
      catch { return json({ error: 'mobile push is unavailable until the vault is unlocked' }, 503) }
    }

    if (url.pathname === '/api/mobile-push/subscriptions' && req.method === 'GET') {
      const subscriptions = (await readMobileSubscriptions()).map(({ id, kind, createdAt }) => ({ id, kind, createdAt }))
      return json({ subscriptions })
    }

    if (url.pathname === '/api/mobile-push/subscription' && req.method === 'PUT') {
      try {
        const read = await readJsonLimited<Record<string, unknown>>(req, LIMITS.bodyBytes)
        if (!read.ok) return json({ error: read.error === 'too_large' ? 'request body too large' : 'invalid push subscription' }, 400)
        const body = read.value
        const keys = body.keys as Record<string, unknown> | undefined
        const sub = parseMobileStore({ subscriptions: [{ ...body, id: typeof body.endpoint === 'string' ? createHash('sha256').update(body.endpoint).digest('hex').slice(0, 32) : '', createdAt: new Date().toISOString(), kind: isMobileUserAgent(req.headers.get('user-agent')) ? 'mobile' : 'desktop', keys }] }).subscriptions[0]
        if (!sub) return json({ error: 'invalid push subscription' }, 400)
        const current = { subscriptions: await readMobileSubscriptions() }
        await writeMobileSubscriptions(upsertMobileSubscription(current, sub).subscriptions)
        return json({ ok: true })
      } catch { return json({ error: 'invalid push subscription' }, 400) }
    }

    if (url.pathname === '/api/mobile-push/subscription' && req.method === 'DELETE') {
      try {
        const read = await readJsonLimited<{ endpoint?: unknown }>(req, LIMITS.bodyBytes)
        if (!read.ok) return json({ error: read.error === 'too_large' ? 'request body too large' : 'invalid push subscription' }, 400)
        const body = read.value
        const current = { subscriptions: await readMobileSubscriptions() }
        const hit = current.subscriptions.find(s => s.endpoint === body.endpoint)
        if (hit) await writeMobileSubscriptions(removeMobileSubscription(current, hit.id).subscriptions)
        return json({ ok: true })
      } catch { return json({ error: 'invalid push subscription' }, 400) }
    }

    if (url.pathname === '/api/fs/folders' && req.method === 'GET') {
      try {
        const scanRoots = (await readPreferences()).scanRoots ?? []
        const headers = { ...CORS_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
        const asked = url.searchParams.get('path') ?? ''
        // No path = the top of the browser: the home and each enabled disk. No file system read.
        if (asked === '') {
          return new Response(JSON.stringify({ path: '', parent: null, folders: rootListing(allowedRoots(scanRoots)), partial: false }), { status: 200, headers })
        }
        const listing = await listFolders(asked, { scanRoots })
        if (listing.ok) return new Response(JSON.stringify(listing), { status: 200, headers })
        const status = listing.reason === 'forbidden' ? 403 : listing.reason === 'not-found' ? 404 : 400
        return new Response(JSON.stringify({ error: listing.reason }), { status, headers })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        console.error(safe.logLine)
        return new Response(JSON.stringify(safe.body), { status: safe.status ?? 500, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } })
      }
    }

    // "Novo projeto": create ONE folder in the wizard. Same path as the listing, so it is already
    // `localShell` in the capability guard.
    if (url.pathname === '/api/fs/folders' && req.method === 'POST') {
      const headers = { ...CORS_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
      try {
        const read = await readJsonLimited<{ parent?: unknown; name?: unknown; createParent?: unknown }>(req, LIMITS.bodyBytes)
        if (!read.ok) return new Response(JSON.stringify({ error: read.error === 'too_large' ? 'too-large' : 'bad-request' }), { status: read.error === 'too_large' ? 413 : 400, headers })
        const scanRoots = (await readPreferences()).scanRoots ?? []
        const made = await createProjectFolder(read.value, { scanRoots })
        if (made.ok) {
          return new Response(JSON.stringify({ path: made.path }), { status: 201, headers })
        }
        return new Response(JSON.stringify({ error: made.reason, ...(made.path ? { path: made.path } : {}) }), { status: createFolderStatus(made.reason), headers })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        console.error(safe.logLine)
        return new Response(JSON.stringify(safe.body), { status: safe.status ?? 500, headers })
      }
    }

    if (url.pathname === '/api/project-disks' && req.method === 'GET') {
      try {
        const disks = await discoverProjectDisks()
        return new Response(JSON.stringify({ disks }), {
          status: 200,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'private, max-age=5' },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        console.error(safe.logLine)
        return new Response(JSON.stringify(safe.body), {
          status: safe.status ?? 500,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    if (url.pathname === '/api/preferences' && req.method === 'PUT') {
      try {
        const body = await req.json() as Record<string, unknown>
        // A generic settings write cannot claim the person approved the usage counts.
        delete body.usageApprovedAt
        // A visitor of a server without `localShell` (the `public` profile) may change how the interface
        // looks, never the host's own configuration (preferences-scope.ts holds the classification).
        return await handlePreferencesPut(body, CORS_HEADERS, {
          localShell: CAPS.localShell,
          write: (patch, guard) => writePreferences(patch as Preferences, guard),
          read: readPreferences,
          denied: fields => {
            void writeAudit({ action: 'capability.denied', ip: clientIp, meta: { path: url.pathname, capability: 'localShell', fields } })
            const denied = capabilityDenied('localShell')!
            return new Response(denied.body, { status: denied.status, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } })
          },
          forgetProjects,
          invalidateCache,
          rebuild: buildApiResponse,
          clearTelemetry: () => usageTelemetry.clear(),
        })
      } catch (err) {
        // R4: a lock timeout is transient contention, not a bad request — a 400/500 tells the
        // caller "this will never work", a 503+Retry-After tells it "try again shortly", which is
        // the true state of the world (another process is mid-write).
        if (err instanceof PreferencesLockTimeoutError) {
          return new Response(JSON.stringify({ error: 'another process is writing preferences — retry shortly' }), {
            status: 503,
            headers: { ...CORS_HEADERS, 'Content-Type': 'application/json', 'Retry-After': '2' },
          })
        }
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        console.error(safe.logLine)
        return new Response(JSON.stringify(safe.body), {
          status: 400,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    if (url.pathname === '/api/accessibility') {
      return await handleAccessibility(req, CORS_HEADERS)
    }

    if (url.pathname === '/api/user-prefs') {
      return await handleUserUiPrefs(req, CORS_HEADERS)
    }

    if (url.pathname.startsWith('/api/opencode/')) {
      const { handleOpencodeRequest } = await import('./opencode-web')
      return handleOpencodeRequest(req, CORS_HEADERS, { hp: engine()?.harnessProviders ?? null })
    }

    if (url.pathname === '/api/harness-providers' || url.pathname.startsWith('/api/harness-providers/')) {
      const [{ handleHarnessProvidersRequest }, { verifySessionIdentity }, { useRef }, { adoptUserBinOnPath }] = await Promise.all([
        import('./harness-providers-web'), import('./sessions/session-identity'), import('./vault/grants'), import('./sessions/user-path'),
      ])
      return handleHarnessProvidersRequest(req, {
        adoptPath: adoptUserBinOnPath,
        hp: engine()?.harnessProviders ?? null,
        verifySession: verifySessionIdentity,
        resolveRef: (sessionId, ref) => useRef(sessionId, ref, { command: null, harness: 'harness-providers' }),
        audit: input => { void writeAudit(input) },
        ip: clientIp,
        headers: CORS_HEADERS,
      })
    }

    if (url.pathname === '/api/accounts' || url.pathname.startsWith('/api/accounts/')) {
      const { handleAccountsRequest } = await import('./accounts-web')
      const adapters = await getEnabledAdapters()
      return handleAccountsRequest(req, adapters.map(a => a.id), CORS_HEADERS)
    }

    if (url.pathname === '/api/billing/plan-prices' && req.method === 'GET') {
      // Reads two public vendor pages — no host access, so no capability registration. It is
      // anchored: a page that fails its known-good figure returns nothing rather than a wrong
      // price, and the built-in catalog stands.
      const { fetchPlanPrices } = await import('./plan-pricing')
      return new Response(JSON.stringify(await fetchPlanPrices()), {
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      })
    }

    if (url.pathname === '/api/billing/detect' && req.method === 'GET') {
      // Detection describes ONE machine's own configuration. The capability guard
      // (localTranscripts) has already run by here.
      const { detectBillingLocal } = await import('./billing-detect')
      const adapters = await getEnabledAdapters()
      const detections = await detectBillingLocal(adapters.map(a => a.id))
      return new Response(JSON.stringify({ detections }), {
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      })
    }

    // B6.6: the native runtime's memory — inspect and forget (`memory-web.ts`).
    if (url.pathname === '/api/memory' || url.pathname.startsWith('/api/memory/')) {
      const { handleMemoryRequest, liveMemoryDeps } = await import('./memory-web')
      const out = await handleMemoryRequest(req, url, await liveMemoryDeps())
      return json(out.body, out.status)
    }
    // DOCKER.AMBIENTES S1: backend decision, scoped choice, install hint (`env-web.ts`). `capability-guard.ts` has
    // already refused it on an exposed profile; writes are the person's or a verified leader's.
    if (url.pathname.startsWith('/api/env/')) {
      const web = await import('./env-web')
      // WHO is calling comes from the SOCKET (same reader the browser padlock uses), never the body: a request
      // that merely omits `session` is not the person. `session` and `unknown` both refuse writes.
      const envCaller = async (): Promise<'person' | 'session' | 'unknown'> => {
        const [{ identifyCaller }, { processSessionHub }] = await Promise.all([import('./browser/browser-caller-proc'), import('./sessions/session-hub')])
        const sessionPids = new Set<number>()
        for (const r of processSessionHub()?.last()?.sessions ?? []) if (typeof r.pid === 'number') sessionPids.add(r.pid)
        const ip = server.requestIP(req)
        const verdict = await identifyCaller({ peer: ip ? { address: ip.address, port: ip.port } : null, serverPorts: [PORT, WEB_PORT], sessionPids })
        // A remote peer is the person only with the owner's grant (the personal-browser padlock's own proof).
        const [{ requestHasPersonalGrant }, { vaultHttpSession }] = await Promise.all([import('./browser/personal-doors'), import('./vault/http')])
        return web.envCallerFrom(verdict, requestHasPersonalGrant(req, vaultHttpSession('local')))
      }
      const out = await web.handleEnvRequest(req, url, await (await import('./flows/host-ops')).defaultEnvDeps(envCaller))
      if (out) return json(out.body, out.status)
    }
    if (url.pathname === '/api/experimental' && (req.method === 'GET' || req.method === 'PUT')) {
      // GET: what this server booted with. PUT `{ enabled }`: the switch used by the `agentop experimental` command — it
      // persists the preference and applies it to this process WITHOUT a restart (`experimental-web.ts`).
      // `capability-guard.ts` has already refused both on an exposed profile.
      try {
        const web = await import('./experimental-web')
        if (req.method === 'PUT') {
          const body = await readJsonLimited<{ enabled?: unknown }>(req, LIMITS.bodyBytes)
          if (!body.ok || typeof body.value.enabled !== 'boolean') {
            return new Response(JSON.stringify({ error: 'bad_request' }), {
              status: 400, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
            })
          }
          return new Response(JSON.stringify(await web.setExperimental(body.value.enabled)), {
            headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
          })
        }
        return new Response(JSON.stringify(await web.readExperimentalReport()), {
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        console.error(safe.logLine)
        return new Response(JSON.stringify(safe.body), {
          status: safe.status ?? 500, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    if (url.pathname.startsWith('/api/benchmark/')) {
      const { handleBenchmarkRequest } = await import('./benchmark/routes')
      return handleBenchmarkRequest(req, url)
    }

    // FLUXO.ENTREGA-DSL — the delivery state machine (`delivery/`). Not behind the flows flag: refusing a skipped
    // phase is the point, so the door exists on every build; the engine's timer and flows are what the flag adds.
    // CALENDARIO.ENTREGAS — the Delivery calendar's read (`delivery/calendar.ts`): the screen, the MCP tool and
    // `agentop flow calendario` all read THIS. Matched before the generic `<subtaskId>` GET below, or `calendar`
    // resolves as a subtask reference and answers 404. `?format=ics` is the same filtered view as an .ics file;
    // without filters in the query the reply is the whole calendar (the screen filters in the browser).
    if (url.pathname === '/api/deliveries/calendar' && req.method === 'GET') {
      const { deliveryCalendar, answerCalendar, calendarFiltersOf } = await import('./delivery/calendar')
      const reply = await deliveryCalendar()
      const filtered = url.searchParams.get('filter') === '0' ? reply : answerCalendar(reply, calendarFiltersOf(url.searchParams))
      if (url.searchParams.get('format') === 'ics') {
        const [{ filterCalendar, calendarToIcs }] = [await import('@agentistics/core')]
        const body = calendarToIcs(filterCalendar(reply, calendarFiltersOf(url.searchParams)), reply.nowMs)
        return new Response(body, { status: 200, headers: { ...CORS_HEADERS, 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': 'attachment; filename="entregas.ics"' } })
      }
      return json(filtered)
    }
    // S0d: the owner-proof mode and the guard files' seal, as one read (the MCP's `agentistics_vault_status` shows it).
    if (url.pathname === '/api/deliveries/integrity' && req.method === 'GET') {
      const { deliveryIntegrity } = await import('./delivery/integrity-status')
      return json(await deliveryIntegrity())
    }
    if (url.pathname === '/api/deliveries' || url.pathname.startsWith('/api/deliveries/')) {
      const [{ deliveryRequest }, { deliveryService }, { verifySessionIdentity }, { readOwnerProofMode }, { browserFactsOf }, gateMod] = await Promise.all([
        import('./delivery/web'), import('./delivery/host'), import('./sessions/session-identity'),
        import('./delivery/owner-mode'), import('./delivery/browser-facts'), import('./vault/gate'),
      ])
      const body = req.method === 'POST' ? await req.json().catch(() => ({})) as Record<string, unknown> : {}
      const browser = browserFactsOf(req, server.requestIP(req)?.address ?? null, { host: url.host, allowlist: ALLOWED_ORIGINS, dev: !SERVE_STATIC })
      const out = await deliveryRequest(req.method, url.pathname, body, {
        service: deliveryService(), verify: (id, token) => verifySessionIdentity(id, token),
        mode: readOwnerProofMode, browser,
        // The vault's session for the page is the constant `http:local` (vault/http.ts) — the same one the proof was minted under.
        consumeGrant: (token, scope) => gateMod.consumeDeliveryGrant(token, { session: 'http:local', loopback: browser.loopbackPeer }, scope),
      }, req.signal)
      // A delivery record names its author/QA/leader sessions: none of them may be a hidden native one, in a read or a
      // write answer (RE-QA r9, r14).
      const { scrubForHiddenNative } = await import('./sessions/task-web')
      return json(await scrubForHiddenNative(out.body), out.status)
    }

    // Experimental deterministic flows. The engine owns execution and durable run records;
    // this thin host door only applies the flag/build gates and forwards typed requests.
    if (url.pathname === '/api/flows' || url.pathname.startsWith('/api/flows/')) {
      const { flowsExperimentalOn } = await import('./native-gate')
      if (!flowsExperimentalOn()) return json({ error: 'experimental', sentence: 'experimental desligado: AGENTISTICS_FLOWS' }, 403)
      await loadEngine()
      const flowApi = engine()?.flows
      if (!flowApi) return json({ error: 'official_build', sentence: 'fluxos exigem o build oficial' }, 501)
      if (url.pathname === '/api/flows' && req.method === 'GET') return json({ flows: flowApi.list() })
      // SESSÕES.FECHAR: workers that handed back and are still open (`agentistics_sessions`, the leader's check-in).
      if (url.pathname === '/api/flows/delivered-open' && req.method === 'GET') {
        const view = await flowApi.read?.('entregues-abertos', {}).catch(() => null)
        return json({ sessions: Array.isArray(view) ? view : [] })
      }
      if (url.pathname === '/api/flows/run' && req.method === 'POST') {
        const body = await req.json().catch(() => ({})) as { name?: unknown; inputs?: unknown; session?: { id?: unknown; token?: unknown } }
        if (typeof body.name !== 'string') return json({ error: 'bad_request', sentence: 'flow name is required' }, 400)
        const { flowRunInputs } = await import('./flows/status')
        const parsed = flowRunInputs(body.inputs)
        if (!parsed.ok) return json({ error: 'owner_credential_required', sentence: parsed.sentence }, 403)
        if (body.name === 'pipeline-autonomo') {
          const { verifySessionIdentity } = await import('./sessions/session-identity')
          const actor = body.session ? await verifySessionIdentity(body.session.id, body.session.token) : null
          if (!actor) return json({ error: 'unverified_sender', sentence: 'A verified managed session must advance the pipeline.' }, 403)
          parsed.inputs.actorId = actor
        }
        try { return json(await flowApi.run(body.name, parsed.inputs)) }
        catch (error) { return json({ error: 'flow_failed', sentence: String(error) }, 400) }
      }
      if (url.pathname.startsWith('/api/flows/status/') && req.method === 'GET') {
        const { flowStatusResponse } = await import('./flows/status')
        const result = await flowStatusResponse(url.pathname.slice('/api/flows/status/'.length), id => flowApi.status(id))
        return json(result.body, result.status)
      }
      // DSL.ACORDAR: the session rows' "aguardando X até Y" line — every open wait still waiting, one per owner.
      if (url.pathname === '/api/flows/waits' && req.method === 'GET') {
        const { waitLines } = await import('./flows/waits')
        return json({ waits: waitLines(await flowApi.read?.('waits', {}).catch(() => null)) })
      }
      // DSL.ACORDAR: `agentistics_wait` — the caller must PROVE it is a session (same proof as session-message).
      if (url.pathname === '/api/flows/wait' && req.method === 'POST') {
        const body = await req.json().catch(() => ({})) as Record<string, unknown> & { session?: { id?: unknown; token?: unknown } }
        const { verifySessionIdentity } = await import('./sessions/session-identity')
        const sender = body.session ? await verifySessionIdentity(body.session.id, body.session.token) : null
        const { waitRequest } = await import('./flows/waits')
        const out = await waitRequest(sender, body, {
          emit: async event => flowApi.emit ? flowApi.emit(event) : [],
          read: async (kind, q) => flowApi.read ? flowApi.read(kind, q) : null,
          filed: async id => {
            const { readRegistry } = await import('./sessions/registry')
            const row = (await readRegistry()).find(m => m.id === id || m.conversationId === id)
            return { ...(row?.taskId ? { taskId: row.taskId } : {}), ...(row?.subtaskId ? { subtaskId: row.subtaskId } : {}) }
          },
          newId: () => crypto.randomUUID(),
        })
        return json(out.body, out.status)
      }
      return json({ error: 'not_found' }, 404)
    }

    // Settings → Vault. `capability-guard.ts` (`/api/vault`, localShell) has already refused these on
    // an exposed profile.
    // The routes live in `vault/http.ts`; each is a door onto `vault/gate.ts`, which decides what an
    // action asks (code / gesture / grant). No value ever leaves — only metadata, and the two
    // show-once secrets of an enrolment (`no-store`).
    if (url.pathname === '/api/vault' || url.pathname.startsWith('/api/vault/')) {
      const json = { ...CORS_HEADERS, 'Content-Type': 'application/json' }
      try {
        const { handleVaultHttp } = await import('./vault/http')
        let verifiedPerson = false
        let vaultFallback = false
        // NAVEGADOR S4b: a KNOWN session may not even ASK for the browser-unlock proof — it would raise a
        // Hello / Touch ID dialog on the person's desk. Same socket hint as the padlock route; the proof
        // itself is still what decides for everyone else (an unidentified caller goes on to the vault).
        if ((url.pathname === '/api/vault/browser-unlock' || url.pathname === '/api/vault/personal-browser' || url.pathname === '/api/vault/browser-profiles') && req.method === 'POST') {
          const [{ identifyCaller }, { processSessionHub }, { browserUnlockEarlyRefusal }] = await Promise.all([
            import('./browser/browser-caller-proc'), import('./sessions/session-hub'), import('./browser/browser-caller'),
          ])
          const { callerVerifiedPerson, callerNeedsVaultFallback } = await import('./browser/browser-caller')
          const sessionPids = new Set<number>()
          for (const r of processSessionHub()?.last()?.sessions ?? []) if (typeof r.pid === 'number') sessionPids.add(r.pid)
          const ip = server.requestIP(req)
          const who = identifyCaller({ peer: ip ? { address: ip.address, port: ip.port } : null, serverPorts: [PORT, WEB_PORT], sessionPids })
          const early = await browserUnlockEarlyRefusal(req, who, json, url.pathname === '/api/vault/browser-profiles' ? 'profiles' : 'padlock')
          if (early) return early
          // BARRA-SEM-SENHA: the person the socket identifies (this machine or the tailnet) opens their own browser
          // with no password; only where there is no /proc to identify anyone does the Vault stay the way in.
          if (url.pathname === '/api/vault/personal-browser') {
            verifiedPerson = callerVerifiedPerson(who)
            vaultFallback = callerNeedsVaultFallback(who)
          }
        }
        // SECRETS.4 §2.4: a 'read' grant is bound to THIS session (the session cookie; a local profile
        // with no sign-in has one session) and travels in a header, never a cookie, so it cannot ride
        // along on a forged request.
        const res = await handleVaultHttp(req, url, { cors: CORS_HEADERS, session: 'local', origins: { allowlist: ALLOWED_ORIGINS, dev: !SERVE_STATIC }, peer: server.requestIP(req)?.address ?? null, verifiedPerson, vaultFallback })
        return res ?? new Response('Not found', { status: 404, headers: CORS_HEADERS })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        console.error(safe.logLine)
        return new Response(JSON.stringify(safe.body), { status: safe.status ?? 500, headers: json })
      }
    }

    // Agentistics Cloud pages (PV.9d). The capability guard (localShell) has already run by here.
    if (url.pathname.startsWith('/api/cloud/')) {
      try {
        const [{ handleCloudRoute }, { cloudRouteDeps }] = await Promise.all([import('./cloud-routes'), import('./backup-routes')])
        const res = await handleCloudRoute(req, url, { cors: CORS_HEADERS, peer: server.requestIP(req)?.address ?? null, origins: { allowlist: ALLOWED_ORIGINS, dev: !SERVE_STATIC } }, await cloudRouteDeps())
        if (res) return res
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        console.error(safe.logLine)
        return new Response(JSON.stringify(safe.body), { status: safe.status ?? 500, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } })
      }
    }

    // V1V.7 (E12) remote viewers. The capability guard (localShell) has already run by here.
    if (url.pathname === '/api/remote-viewers' || url.pathname.startsWith('/api/remote-viewers/')) {
      try {
        const [{ handleRemoteViewersRoute }, { remoteViewersDeps }] = await Promise.all([import('./remote-viewers-routes'), import('./backup-routes')])
        const res = await handleRemoteViewersRoute(req, url, { cors: CORS_HEADERS, peer: server.requestIP(req)?.address ?? null }, await remoteViewersDeps())
        if (res) return res
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        console.error(safe.logLine)
        return new Response(JSON.stringify(safe.body), { status: safe.status ?? 500, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } })
      }
    }

    if (url.pathname === '/api/backup/status' && req.method === 'GET') {
      // The capability guard (localShell) has already run by here.
      try {
        const { readBackupStatus } = await import('./backup-routes')
        const status = await readBackupStatus()
        return new Response(JSON.stringify(status), {
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        console.error(safe.logLine)
        return new Response(JSON.stringify(safe.body), {
          status: safe.status ?? 500, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    if (url.pathname === '/api/backup/run' && req.method === 'POST') {
      try {
        const { runBackupNow } = await import('./backup-routes')
        const result = await runBackupNow()
        return new Response(JSON.stringify(result), {
          status: result.ok ? 200 : 400,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        console.error(safe.logLine)
        return new Response(JSON.stringify(safe.body), {
          status: safe.status ?? 500, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    // GitHub versioning. The GET never carries the token (`GithubSection` has no field for one),
    // and the POST changes only what can be changed WITHOUT one — the label and retention. Setting
    // the repository up genuinely needs a token and stays with `agentop backup github setup`,
    // which verifies it against the API and refuses a public repository.
    if (url.pathname === '/api/backup/github' && req.method === 'GET') {
      try {
        const { readGithubSection } = await import('./backup-routes')
        return new Response(JSON.stringify(await readGithubSection()), {
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        console.error(safe.logLine)
        return new Response(JSON.stringify(safe.body), {
          status: safe.status ?? 500, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    // Restoring, from the interface. Three routes because a restore is three moments: see what a
    // repository holds, start one, watch it. The third exists because the repos phase clones every
    // repository the backup mapped — holding a request open for that times out in a proxy, in the
    // browser, or both, and the only thing worse than a slow restore is one whose outcome nobody
    // learns.
    if (url.pathname === '/api/backup/restore/list' && req.method === 'POST') {
      try {
        const { restoreCredential, restoreListing } = await import('./backup/restore-routes')
        const body = await readJsonLimited<{ url?: unknown; token?: unknown }>(req, LIMITS.bodyBytes)
        if (!body.ok || typeof body.value.url !== 'string') {
          return new Response(JSON.stringify({ ok: false, reason: 'bad_request' }), {
            status: 400, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
          })
        }
        const token = typeof body.value.token === 'string' ? body.value.token : undefined
        const cred = await restoreCredential({ token })
        if (!cred.ok) {
          return new Response(JSON.stringify(cred), {
            status: 400, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
          })
        }
        // This machine's own label, so the reply can mark which group is ours. Read from the
        // stored config rather than taken from the body: what this machine is CALLED is not
        // something a request gets to assert.
        const { readGithubConfig } = await import('./backup/github-store')
        const stored = await readGithubConfig().catch(() => null)
        const result = await restoreListing({
          url: body.value.url, token: cred.token, label: stored?.label,
        })
        return new Response(JSON.stringify(result), {
          status: result.ok ? 200 : 400,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      } catch (err) {
        // A token may be in this body — non-verbose regardless of profile, like the setup route.
        const safe = safeError(err, { verbose: false })
        console.error(safe.logLine)
        return new Response(JSON.stringify(safe.body), {
          status: safe.status ?? 500, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    if (url.pathname === '/api/backup/restore/start' && req.method === 'POST') {
      try {
        const { startRestore } = await import('./backup-routes')
        const body = await readJsonLimited<{
          url?: unknown; tag?: unknown; token?: unknown; withRepos?: unknown
        }>(req, LIMITS.bodyBytes)
        if (!body.ok || typeof body.value.url !== 'string' || typeof body.value.tag !== 'string') {
          return new Response(JSON.stringify({ ok: false, reason: 'bad_request' }), {
            status: 400, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
          })
        }
        const result = await startRestore({
          url: body.value.url,
          tag: body.value.tag,
          token: typeof body.value.token === 'string' ? body.value.token : undefined,
          withRepos: body.value.withRepos === true,
        })
        return new Response(JSON.stringify(result), {
          status: result.ok ? 200 : 400,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: false })
        console.error(safe.logLine)
        return new Response(JSON.stringify(safe.body), {
          status: safe.status ?? 500, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    if (url.pathname === '/api/backup/restore/status' && req.method === 'GET') {
      const { readRestoreJob } = await import('./backup-routes')
      return new Response(JSON.stringify({ job: readRestoreJob() }), {
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      })
    }

    // Connecting a repository, from the form in Settings → Backup. It takes a token, which is the
    // whole reason it exists as its own route: `POST /api/backup/github` above deliberately changes
    // only what can be changed WITHOUT one. There is no extra profile gate here — `/api/backup`
    // already requires `localShell`, which is false on `public` and opt-in on `lan`, so on a
    // dashboard someone else can open this route does not exist at all.
    if (url.pathname === '/api/backup/github/setup' && req.method === 'POST') {
      try {
        const { connectGithub } = await import('./backup-routes')
        const body = await readJsonLimited<{
          url?: unknown; token?: unknown; auth?: unknown
        }>(req, LIMITS.bodyBytes)
        if (!body.ok) {
          return new Response(JSON.stringify({ ok: false, reason: 'bad_request' }), {
            status: 400, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
          })
        }
        const { url: repoUrl, token } = body.value
        if (typeof repoUrl !== 'string' || typeof token !== 'string') {
          return new Response(JSON.stringify({ ok: false, reason: 'bad_request' }), {
            status: 400, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
          })
        }
        // `auth` is what selects the gh mode. Dropping it here made the fixed `connectGithub`
        // unreachable: the function authenticated through gh perfectly and was never told to.
        // Anything but the literal 'gh' reads as the token mode — the same allowlist rule
        // `github-store.ts` applies when reading the field back off disk.
        const result = await connectGithub({
          url: repoUrl, token, auth: body.value.auth === 'gh' ? 'gh' : undefined,
        })
        return new Response(JSON.stringify(result), {
          status: result.ok ? 200 : 400,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      } catch (err) {
        // The token is in this request's body, so the usual `verbose` echo of an error is not safe
        // here: `safeError` is given the non-verbose shape regardless of profile.
        const safe = safeError(err, { verbose: false })
        console.error(safe.logLine)
        return new Response(JSON.stringify(safe.body), {
          status: safe.status ?? 500, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    // Forgetting the repository. DELETE and not a POST with a flag, because it is the one
    // irreversible-looking action here and the method should say so — though it only removes the
    // LOCAL config: the releases on GitHub are untouched, and the interface says that before asking.
    if (url.pathname === '/api/backup/github' && req.method === 'DELETE') {
      try {
        const { disconnectGithub } = await import('./backup-routes')
        const result = await disconnectGithub()
        return new Response(JSON.stringify(result), {
          status: result.ok ? 200 : 400,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        console.error(safe.logLine)
        return new Response(JSON.stringify(safe.body), {
          status: safe.status ?? 500, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    if (url.pathname === '/api/backup/github' && req.method === 'POST') {
      try {
        const { updateGithubSection } = await import('./backup-routes')
        const body = await readJsonLimited<Parameters<typeof updateGithubSection>[0]>(req, LIMITS.bodyBytes)
        if (!body.ok) {
          return new Response(JSON.stringify({ ok: false, reason: 'bad_request' }), {
            status: 400, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
          })
        }
        const result = await updateGithubSection(body.value)
        return new Response(JSON.stringify(result), {
          status: result.ok ? 200 : 400,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        console.error(safe.logLine)
        return new Response(JSON.stringify(safe.body), {
          status: safe.status ?? 500, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    // The format/recurrence pickers — see `BackupSettings.tsx`. Same decisions as
    // `agentop backup config` and the cockpit's layer editor, through the same three writers.
    if (url.pathname === '/api/backup/config' && req.method === 'POST') {
      try {
        const { updateBackupConfig } = await import('./backup-routes')
        const body = await readJsonLimited<Parameters<typeof updateBackupConfig>[0]>(req, LIMITS.bodyBytes)
        if (!body.ok) {
          return new Response(JSON.stringify({ ok: false, reason: 'bad_request' }), {
            status: 400, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
          })
        }
        const result = await updateBackupConfig(body.value)
        return new Response(JSON.stringify(result), {
          status: result.ok ? 200 : 400,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        console.error(safe.logLine)
        return new Response(JSON.stringify(safe.body), {
          status: safe.status ?? 500, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    if (url.pathname === '/api/projects-list' && req.method === 'GET') {
      try {
        const dirs = await safeReadDir(PROJECTS_DIR)
        const entries: { name: string; path: string; encodedDir: string; sessionCount: number }[] = []
        await Promise.all(dirs.map(async dir => {
          const dirPath = `${PROJECTS_DIR}/${dir}`
          const files = await safeReadDir(dirPath)
          const jsonlFiles = files.filter(f => f.endsWith('.jsonl'))
          if (jsonlFiles.length === 0) return
          const fallbackPath = decodeProjectDir(dir)
          let projectPath = fallbackPath
          for (const f of jsonlFiles) {
            const cwd = await readCwdFromJsonl(`${dirPath}/${f}`)
            if (cwd) { projectPath = cwd; break }
          }
          const name = projectPath.split('/').filter(Boolean).pop() ?? dir
          entries.push({ name, path: projectPath, encodedDir: dir, sessionCount: jsonlFiles.length })
        }))
        // Collect project paths from all non-Claude harness adapters via their sessions.
        // Avoids touching statsCache (Claude-only) and reuses the already-loaded session data.
        const seenPaths = new Set(entries.map(e => e.path))
        const adapters = await getEnabledAdapters()
        await Promise.all(
          adapters
            .filter(a => a.id !== 'claude')
            .map(async a => {
              const sessions = await a.loadSessions()
              const byPath = new Map<string, number>()
              for (const s of sessions) {
                if (s.project_path) {
                  byPath.set(s.project_path, (byPath.get(s.project_path) ?? 0) + 1)
                }
              }
              for (const [projectPath, sessionCount] of byPath) {
                if (seenPaths.has(projectPath)) continue
                seenPaths.add(projectPath)
                const name = projectPath.split('/').filter(Boolean).pop() ?? projectPath
                entries.push({ name, path: projectPath, encodedDir: '', sessionCount })
              }
            })
        )

        entries.sort((a, b) => b.sessionCount - a.sessionCount)
        return new Response(JSON.stringify(entries), {
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        console.error(safe.logLine)
        return new Response(JSON.stringify(safe.body), {
          status: safe.status ?? 500, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    if (url.pathname === '/api/nay-sessions' && req.method === 'GET') {
      // The title is cut to 100 characters, so it is checked whole, before the cut.
      const sessions = await listNaySessions(text => withoutPackText(text, url))
      return new Response(JSON.stringify(sessions), {
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      })
    }

    if (url.pathname.startsWith('/api/nay-sessions/') && req.method === 'GET') {
      const id = url.pathname.slice('/api/nay-sessions/'.length)
      const messages = await getNaySessionMessages(id)
      return new Response(JSON.stringify(withoutPackText(messages, url)), {
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      })
    }

    // GET /api/claude-sessions?projectPath=...  → list sessions for a project
    // GET /api/claude-sessions/:id?projectPath=... → messages for a session
    if (url.pathname === '/api/claude-sessions' && req.method === 'GET') {
      const encodedDir = url.searchParams.get('encodedDir') ?? ''
      if (!encodedDir) {
        return new Response(JSON.stringify({ error: 'encodedDir required' }), {
          status: 400, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      const sessions: ClaudeSessionSummary[] = await listClaudeSessions(encodedDir)
      return new Response(JSON.stringify(withoutPackText(sessions, url)), {
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      })
    }

    if (url.pathname.startsWith('/api/claude-sessions/') && req.method === 'GET') {
      const id = url.pathname.slice('/api/claude-sessions/'.length)
      const encodedDir = url.searchParams.get('encodedDir') ?? ''
      if (!encodedDir || !id) {
        return new Response(JSON.stringify({ error: 'encodedDir and id required' }), {
          status: 400, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      // PERF.1: `limit` asks for a PAGE from the end (`before` = index for older ones); without it the
      // whole conversation, as before, for any reader that has not moved to pages.
      const limit = Number(url.searchParams.get('limit'))
      if (Number.isInteger(limit) && limit > 0) {
        const { getClaudeSessionPage } = await import('./claude-sessions')
        const beforeRaw = url.searchParams.get('before')
        const before = beforeRaw !== null && Number.isInteger(Number(beforeRaw)) ? Number(beforeRaw) : undefined
        return new Response(JSON.stringify(withoutPackText(await getClaudeSessionPage(encodedDir, id, Math.min(limit, 1000), before), url)), {
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      const msgs: ClaudeSessionMessage[] = await getClaudeSessionMessages(encodedDir, id)
      return new Response(JSON.stringify(withoutPackText(msgs, url)), {
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      })
    }

    // GET /api/codex-sessions → list all Codex sessions
    // GET /api/codex-sessions/:id → messages for a Codex session
    if (url.pathname === '/api/codex-sessions' && req.method === 'GET') {
      const sessions: CodexSessionSummary[] = await listCodexSessions()
      return new Response(JSON.stringify(withoutPackText(sessions, url)), {
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      })
    }

    if (url.pathname.startsWith('/api/codex-sessions/') && req.method === 'GET') {
      const id = decodeURIComponent(url.pathname.slice('/api/codex-sessions/'.length))
      if (!id) {
        return new Response(JSON.stringify({ error: 'id required' }), {
          status: 400, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      const msgs: CodexSessionMessage[] = await getCodexSessionMessages(id)
      return new Response(JSON.stringify(withoutPackText(msgs, url)), {
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      })
    }

    // GET /api/gemini-sessions → list all Gemini sessions
    // GET /api/gemini-sessions/:id → messages for a Gemini session
    if (url.pathname === '/api/gemini-sessions' && req.method === 'GET') {
      const sessions: GeminiSessionSummary[] = await listGeminiSessions()
      return new Response(JSON.stringify(withoutPackText(sessions, url)), {
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      })
    }

    if (url.pathname.startsWith('/api/gemini-sessions/') && req.method === 'GET') {
      const id = decodeURIComponent(url.pathname.slice('/api/gemini-sessions/'.length))
      if (!id) {
        return new Response(JSON.stringify({ error: 'id required' }), {
          status: 400, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      const msgs: GeminiSessionMessage[] = await getGeminiSessionMessages(id)
      return new Response(JSON.stringify(withoutPackText(msgs, url)), {
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      })
    }

    // GET /api/copilot-sessions → list all Copilot sessions
    // GET /api/copilot-sessions/:id → messages for a Copilot session
    if (url.pathname === '/api/copilot-sessions' && req.method === 'GET') {
      const sessions: CopilotSessionSummary[] = await listCopilotSessions()
      return new Response(JSON.stringify(withoutPackText(sessions, url)), {
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      })
    }

    if (url.pathname.startsWith('/api/copilot-sessions/') && req.method === 'GET') {
      const id = decodeURIComponent(url.pathname.slice('/api/copilot-sessions/'.length))
      if (!id) {
        return new Response(JSON.stringify({ error: 'id required' }), {
          status: 400, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      const msgs: CopilotSessionMessage[] = await getCopilotSessionMessages(id)
      return new Response(JSON.stringify(withoutPackText(msgs, url)), {
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      })
    }

    // THE MCP PANEL — what this machine has configured, what is running, and the two writes.
    //
    // Guarded by the `/api/mcp` prefix in `capability-guard.ts` (mcpAdmin). The writes run the
    // HARNESS's own `claude mcp` command rather than editing `~/.claude.json`: every running
    // `claude` rewrites that file, so our bytes would vanish or clobber theirs — the same reason
    // `rename-spec.ts` types `/rename` instead of writing the session file.
    if (url.pathname === '/api/mcp/servers' && req.method === 'GET') {
      // OpenCode and Hermes keep their servers elsewhere (`mcp-harness-web.ts`); `null` = the Claude panel below.
      const { handleManagedMcp } = await import('./mcp-harness-web')
      const managed = await handleManagedMcp('servers', {
        harness: url.searchParams.get('harness'), projectPath: url.searchParams.get('projectPath') ?? undefined,
      })
      if (managed) {
        return new Response(JSON.stringify(managed.body), {
          status: managed.status, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      const { listMcp } = await import('./mcp-admin')
      const payload = await listMcp(url.searchParams.get('projectPath'))
      return new Response(JSON.stringify(payload), {
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      })
    }

    /**
     * DOES THIS SERVER ANSWER? — the question the MCP tab could not ask.
     *
     * It listed CONFIGURATION and nothing else, so a server that had never worked looked exactly
     * like one that worked perfectly, and the only way to find out was to start a session and see
     * whether the tools were there. Reported as "fico no escuro e não sei os que estão disponíveis".
     *
     * It is a CHECK, never a connection. agentistics does not run MCP servers — Claude Code does,
     * once, when a session starts — so a server "connected" from here would be connected to nothing
     * an assistant can use. See `mcp-check.ts`.
     *
     * Guarded as `localShell` in `capability-guard.ts`: it starts the configured command. Only ever
     * on an explicit press, never while merely listing — a page that spawned every configured
     * server on load would be starting processes nobody asked for.
     */
    if (url.pathname === '/api/mcp/check' && req.method === 'POST') {
      const read = await readJsonLimited<{
        name?: string; scope?: string; projectPath?: string; harness?: string
      }>(req, LIMITS.bodyBytes)
      if (!read.ok) {
        return new Response(JSON.stringify({ ok: false, message: read.error }), {
          status: read.error === 'too_large' ? 413 : 400,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      try {
        const { handleManagedMcp } = await import('./mcp-harness-web')
        const managed = await handleManagedMcp('check', read.value)
        if (managed) {
          return new Response(JSON.stringify(managed.body), {
            status: managed.status, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
          })
        }
        const { listMcp } = await import('./mcp-admin')
        const { checkStdio, checkUrl } = await import('./mcp-check')
        // The server is looked up in the CONFIGURATION, never taken from the request: a body that
        // could name a command would be an arbitrary-exec route wearing an MCP label.
        //
        // `run` beside it already says whether a process is UP, and that is a different question:
        // `idle` is the normal state of a perfectly good server nothing is using right now, and it
        // is also what a broken one looks like. This is what tells those two apart.
        const all = (await listMcp(read.value.projectPath ?? null)).servers
        const found = all.find(m => m.name === read.value.name && m.scope === read.value.scope)
        if (!found) {
          return new Response(JSON.stringify({ ok: false, message: 'unknown server' }), {
            status: 404, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
          })
        }
        const result = found.command
          ? await checkStdio(found.command, found.args ?? [], found.projectPath)
          : found.url
            ? await checkUrl(found.url)
            : { outcome: 'uncheckable' as const }
        return new Response(JSON.stringify({ ok: true, ...result }), {
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        return new Response(JSON.stringify(safe.body), {
          status: safe.status ?? 500, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    /**
     * WHAT TOOLS DOES EACH CONFIGURED SERVER OFFER? — what the web composer's `@<server>` /
     * `@<server>:<tool>` references need before either half can be offered.
     *
     * Reuses the SAME `initialize` handshake `/api/mcp/check` performs and extends it with
     * `tools/list` over the same connection — see `mcp-tools.ts`. Answers are CACHED per server for
     * a few minutes: the composer can open on every keystroke, and spawning a
     * language-server-backed MCP server that often is its own outage. A server that could not be
     * reached is reported unreachable with a reason, never as a server with zero tools — the
     * confident-zero error this repo forbids everywhere.
     *
     * Guarded as `localShell`, like `/api/mcp/check`: it starts every configured server's command.
     */
    if (url.pathname === '/api/mcp/tools' && req.method === 'GET') {
      try {
        const { listMcp } = await import('./mcp-admin')
        const { peekServerTools, toolsView } = await import('./mcp-tools')
        const { servers } = await listMcp(url.searchParams.get('projectPath'))
        /*
         * NEVER AWAIT THE PROBE HERE. Measured on one machine's five configured servers: the one
         * running from `bun` answered in 236ms with 19 tools, and the other four — three spawned
         * through `npx`, one an HTTP/SSE endpoint — did not answer inside three minutes between
         * them. The composer opens on a keystroke and cannot wait for that.
         *
         * It does not need to. `@<server>` only needs the NAMES, which the config knows instantly;
         * only the tool list behind `:` needs a probe. So each server comes back with whatever is
         * already known, `peekServerTools` starts the fetch for what is not, and a server that has
         * not answered yet is reported as NOT ASKED — never as a server with no tools.
         */
        const views = servers.map(s => toolsView(s, peekServerTools(s)))
        return new Response(JSON.stringify({ servers: views }), {
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        return new Response(JSON.stringify(safe.body), {
          status: safe.status ?? 500, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    if ((url.pathname === '/api/mcp/install' || url.pathname === '/api/mcp/remove'
      || url.pathname === '/api/mcp/replace') && req.method === 'POST') {
      try {
        const read = await readJsonLimited<{
          paste?: string; name?: string; scope?: string; projectPath?: string; lang?: string
          original?: string; harness?: string
        }>(req, LIMITS.bodyBytes)
        if (!read.ok) {
          return new Response(JSON.stringify({ ok: false, message: read.error }), {
            status: read.error === 'too_large' ? 413 : 400,
            headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
          })
        }
        const body = read.value
        const { handleManagedMcp } = await import('./mcp-harness-web')
        const managed = await handleManagedMcp(url.pathname.slice('/api/mcp/'.length) as 'install' | 'remove' | 'replace', body)
        if (managed) {
          return new Response(JSON.stringify(managed.body), {
            status: managed.status, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
          })
        }
        const lang = body.lang === 'pt' ? 'pt' : 'en'
        // The scope is the USER'S CHOICE and is never inferred: `user` reaches every project on this
        // machine and `project` is written into a repository other people pull.
        const scope = body.scope
        if (scope !== 'user' && scope !== 'local' && scope !== 'project') {
          return new Response(JSON.stringify({ ok: false, message: 'bad scope' }), {
            status: 400,
            headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
          })
        }
        const { installMcp, replaceMcp, uninstallMcp } = await import('./mcp-admin')
        const result = url.pathname === '/api/mcp/install'
          ? await installMcp({
            paste: body.paste ?? '', scope, lang,
            ...(body.name ? { name: body.name } : {}),
            ...(body.projectPath ? { projectPath: body.projectPath } : {}),
          })
          // REPLACE is remove-then-add, because `add-json` refuses an existing name. The ORIGINAL
          // travels with it: it is the only thing that can put the server back if the add fails,
          // and it is on screen at the moment the button is pressed.
          : url.pathname === '/api/mcp/replace'
            ? await replaceMcp({
              name: body.name ?? '', scope, lang,
              paste: body.paste ?? '', original: body.original ?? '',
              ...(body.projectPath ? { projectPath: body.projectPath } : {}),
            })
            : await uninstallMcp({
              name: body.name ?? '', scope, lang,
              ...(body.projectPath ? { projectPath: body.projectPath } : {}),
            })
        return new Response(JSON.stringify(result), {
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        return new Response(JSON.stringify({ ok: false, ...safe.body }), {
          status: safe.status ?? 500,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    // The session FLEET, for the web Sessions page — the same rows the cockpit draws and
    // `agentop session ls` prints, with the same `sessionActions` decision about what each one may
    // take. Every `/api/fleet*` path is guarded by PREFIX in `capability-guard.ts`, so a route added
    // below is guarded by having been ADDED, never by remembering a second table.

    // THE REPOSITORY EXPLORER. Same shape as the utility shell's own gate a few lines up: two
    // gates, enforced HERE and not only in the UI, because these routes read and write arbitrary
    // files on the host — a hidden tab is not a closed door.
    if (url.pathname === '/api/fleet/tree' || url.pathname.startsWith('/api/fleet/tree/')) {
      if (!editorAllowed(CAPS.localShell, (await readPreferences()).editorEnabled)) {
        return new Response(JSON.stringify({ error: 'editor_disabled' }), {
          status: 403,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      const { handleEditorTreeRoute } = await import('./sessions/editor-web')
      const { hostForFleet, fleetLang } = await import('./sessions/fleet-web')
      const editorLang = fleetLang(url.searchParams.get('lang'))
      const res = await handleEditorTreeRoute(req, url, await hostForFleet(editorLang), editorLang)
      if (res) {
        for (const [k, v] of Object.entries(CORS_HEADERS)) res.headers.set(k, v)
        return res
      }
    }

    // The task board. `capability-guard.ts` has already refused these on an exposed profile; the
    // handlers hold no arithmetic of their own (see `task-web.ts`).
    // The page's own filters, read off the query string. The board is scoped exactly as every other
    // surface is — see `task-filter.ts`.
    const taskFilterOf = (u: URL) => {
      const list = (k: string) => {
        const v = u.searchParams.get(k)
        return v ? v.split(',').filter(Boolean) : undefined
      }
      return {
        ...(u.searchParams.get('from') ? { from: u.searchParams.get('from')! } : {}),
        ...(u.searchParams.get('to') ? { to: u.searchParams.get('to')! } : {}),
        ...(list('harnesses') ? { harnesses: list('harnesses') } : {}),
        ...(list('projects') ? { projects: list('projects') } : {}),
        // `repos` may legitimately name the empty bucket, so an explicit empty member survives.
        ...(u.searchParams.has('repos')
          ? { repos: (u.searchParams.get('repos') ?? '').split(',') }
          : {}),
      }
    }

    // THE PROJECTION QUERY (P3 §3, A4.3) — `GET /api/runtime/metrics`. `capability-guard.ts` has
    // already required `localTranscripts`; the handler reads `AGENTISTICS_PROJECTIONS` PER REQUEST and,
    // while it is off, answers `projections_disabled` without touching anything.
    if (url.pathname === '/api/runtime/metrics') {
      try {
        const { handleRuntimeMetricsRequest, liveRuntimeMetricsDeps } = await import('./runtime-metrics-web')
        const out = await handleRuntimeMetricsRequest(req, url, await liveRuntimeMetricsDeps())
        return json(out.body, out.status)
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        console.error(safe.logLine)
        return json(safe.body, safe.status ?? 500)
      }
    }

    // THE ENGINE'S ROUTES (`engine/load.ts`, `@agentistics/engine-api`). Every one lives under a
    // RESERVED prefix and was checked at load against this repository's own guard table, and it runs
    // here — AFTER the capability guard, the auth gate and the Host allowlist, BEFORE the SPA
    // fallback — exactly where the in-tree routes it replaced ran. The provider routes are its first
    // tenant: a PUT there carries a key, so the engine renders its own failures non-verbose. With no
    // engine (a community build, or one switched off or refused at load) a reserved prefix answers
    // 404 `engine-absent` rather than falling through to the SPA's index.html.
    if (url.pathname === '/api/flow/op' || url.pathname.startsWith('/api/flow/op/') || url.pathname === '/api/book' || url.pathname.startsWith('/api/book/')) {
      await loadEngine()
      const handled = await handleBookRoutes(req, url, { book: engine()?.book, context: bookContext, env: process.env, json })
      if (handled) return handled
    }
    {
      const reserved = RESERVED_PREFIXES.find(p => url.pathname === p || url.pathname.startsWith(p + '/'))
      if (reserved) {
        // The native harness and the providers are EXPERIMENTAL (`native-gate.ts`): with the flag
        // off their routes are a 403 that names the command, even though the engine is present.
        const { nativeGateRefusal, nativeExperimentalOn } = await import('./native-gate')
        const gated = nativeGateRefusal(url.pathname, nativeExperimentalOn())
        if (gated) return json(gated.body, gated.status)
        await loadEngine()
        const live = engine()
        if (live) {
          for (const route of live.routes) {
            if (url.pathname !== route.prefix && !url.pathname.startsWith(route.prefix + '/')) continue
            // A WebSocket handshake on an engine route. The capability guard, the auth gate and the
            // Host allowlist have all run above; the ORIGIN check is the same one the fleet's write
            // socket applies. The host — not the engine — owns the limits and the closing.
            if (req.headers.get('upgrade')?.toLowerCase() === 'websocket') {
              const originOk = wsInputOriginOk({ origin: req.headers.get('origin'), host: url.host, allowlist: ALLOWED_ORIGINS, dev: !SERVE_STATIC })
              if (!originOk) void writeAudit({ action: 'fleet.input.denied', ip: clientIp, meta: { route: route.prefix, reason: 'origin' } })
              // The engine is asked only once the origin is good: a hostile page learns nothing from it.
              const handlers = route.upgrade && originOk ? await route.upgrade(req, url, { clientIp, transport: 'tcp' }) : null
              const refusal = planEngineUpgrade({
                routeCanUpgrade: !!route.upgrade,
                originOk,
                handlers,
                sessionExists: handlers?.sessionId === undefined ? true : await inputSessionLive(handlers.sessionId),
                admission: admitEngineSocket(route.prefix, handlers?.sessionId),
              })
              if (refusal) { const { status, ...body } = refusal; return json(body, status) }
              startEngineSocketSweep(inputSessionLive)
              const engineSocket: EngineSocketState = { route: route.prefix, handlers: handlers!, entry: null }
              if (server.upgrade(req, { data: { engineSocket } })) return
              return json({ error: 'upgrade_failed' }, 500)
            }
            const res0 = await route.handle(req, url, { clientIp, transport: 'tcp' })
            if (res0 === null) continue
            const res = applyAssetVerdict(url.pathname, res0)
            const headers = new Headers(res.headers)
            for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v)
            return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
          }
          const miss = reservedPrefixMiss(true, engineStatus())
          return json(miss.body, miss.status)
        }
        const absent = reservedPrefixMiss(false, engineStatus())
        return json(absent.body, absent.status)
      }
    }

    // WHICH BUILD THIS IS — `GET /api/engine` (authenticated; not in AUTH_PUBLIC). The web and the
    // VS Code extension read it once per load to decide whether an engine feature exists here, and
    // to SAY which build it is when it does not.
    if (url.pathname === '/api/engine' && req.method === 'GET') {
      await loadEngine()
      // `nativeExperimental`: whether the native harness and the providers may be SHOWN here — the
      // experimental flag (`native-gate.ts`). An engine that provides them is not enough.
      const { nativeExperimentalOn, flowsExperimentalOn } = await import('./native-gate')
      return json({
        ...engineStatus(),
        nativeExperimental: nativeExperimentalOn(),
        flowsExperimental: flowsExperimentalOn(),
        flows: Boolean(engine()?.flows),
        surfaces: engineSurfacesFor(engine()?.manifest.surfaces, process.env),
        // 1.34 — absent unless a loaded engine names a safe module right now.
        hostSlot: hostSlotFor(engine()),
      })
    }

    // THE ENGINE'S DECLARED MCP TOOLS — read by the MCP server on list_tools (`[]` with no engine).
    // Authenticated like `GET /api/engine`; the proxied calls themselves ride `/api/engine/x` (localShell).
    if (url.pathname === '/api/engine/mcp-tools' && req.method === 'GET') {
      await loadEngine()
      return json({ tools: engineMcpToolsFor(engine()?.manifest.mcpTools) })
    }

    // PER-SESSION NOTIFICATIONS — the door the MCP tool and the CLI use (`sessions/session-notify-web.ts`).
    if (url.pathname === '/api/session-notify' && req.method === 'POST') {
      const body = await req.json().catch(() => ({})) as { ref?: unknown; notify?: unknown }
      const { notifyOp, notifyStatus } = await import('./sessions/session-notify-web')
      const out = await notifyOp({
        ref: String(body.ref ?? ''),
        ...(body.notify !== undefined ? { notify: body.notify as 'on' | 'off' } : {}),
      })
      return json(out, notifyStatus(out))
    }
    // SESSION → SESSION MESSAGES — `agentistics_session_message` (`sessions/session-message.ts`). The sender
    // must PROVE it is a session (the MCP sends id + HMAC, `session-proof.ts`); unverified is refused.
    if (url.pathname === '/api/session-message' && req.method === 'POST') {
      const body = await req.json().catch(() => ({})) as { to?: unknown; kind?: unknown; body?: unknown; awaiting?: unknown; session?: { id?: unknown; token?: unknown } }
      const { verifySessionIdentity } = await import('./sessions/session-identity')
      const sender = body.session ? await verifySessionIdentity(body.session.id, body.session.token) : null
      const { sendSessionMessage, defaultMessageDeps, answerWithinDeadline, SESSION_MESSAGE_DEADLINE_MS } = await import('./sessions/session-message')
      // INCIDENTE.SERVER 06/12 — never hang: a fleet that cannot answer costs a 504 in words, not a socket
      // the caller times out on with nothing said. The send may still land after this answer.
      const answer = await answerWithinDeadline(async () => sendSessionMessage(sender, {
        to: String(body.to ?? ''), kind: String(body.kind ?? ''), body: String(body.body ?? ''),
        ...(body.awaiting !== undefined && body.awaiting !== null ? { awaiting: body.awaiting as string } : {}),
      }, await defaultMessageDeps()))
      if (answer.status === 504) console.warn(`[sessions] session message to ${String(body.to ?? '')} did not finish in ${SESSION_MESSAGE_DEADLINE_MS} ms`)
      return json(answer.body, answer.status)
    }
    // CHAT.IMAGEM-MCP — `agentistics_chat_image`: a VERIFIED session shows an image from outside its workspace in
    // its own chat. Reads the file, refuses non-images / protected places / oversize, and hands the bytes to the ONE
    // attachment writer (`storeAttachment`). Same chat switch as `/api/fleet/attach`.
    if (url.pathname === '/api/fleet/chat-image' && req.method === 'POST') {
      if (!chatAllowed(CAPS.localChat, (await readPreferences()).chatEnabled)) return chatDisabledResponse(CORS_HEADERS)
      const body = await req.json().catch(() => ({})) as { path?: unknown; alt?: unknown; sessionId?: unknown; session?: { id?: unknown; token?: unknown } }
      const { verifySessionIdentity } = await import('./sessions/session-identity')
      const sender = body.session ? await verifySessionIdentity(body.session.id, body.session.token) : null
      const { attachChatImage } = await import('./sessions/chat-image')
      const { storeAttachment, ATTACHMENT_DIR } = await import('./sessions/attachment-web')
      const cfg = await import('./config')
      const { tmpdir: osTmpdir } = await import('node:os')
      // agentop's own directory is the parent of the attachments one — named without a second reference to it.
      const out = await attachChatImage(sender, body, { fs: await import('node:fs/promises').then(m => ({ realpath: m.realpath, stat: m.stat, openReadOnly: m.open, constants: m.constants, scratch: { makeDir: m.mkdtemp, makeSub: m.mkdir, makeLink: m.symlink, dispose: m.rm }, tmpdir: osTmpdir })), home: cfg.HOME_DIR, dataDir: (await import('node:path')).dirname(ATTACHMENT_DIR), extraDirs: [cfg.CLAUDE_DIR], store: storeAttachment })
      return json(out.ok ? out : { ok: false, message: out.message }, out.ok ? 200 : out.status)
    }
    // LEADER CHECK-INS — agenda state, immediate run, and the MCP report share this server store.
    if (url.pathname === '/api/checkin/defaults' && req.method === 'GET') {
      return json(await (await import('./checkin')).checkinDefaultFollowers())
    }
    if (url.pathname === '/api/checkin' || url.pathname.startsWith('/api/checkin/')) {
      if (url.pathname === '/api/checkin/report' && req.method === 'POST') {
        const body = await req.json().catch(() => ({})) as { state?: unknown; summary?: unknown; headline?: unknown; delivered?: unknown; inProgress?: unknown; next?: unknown; health?: unknown; actions?: unknown; needs?: unknown; session?: { id?: unknown; token?: unknown } }
        if (typeof body.headline === 'string' && (body.headline.includes('\n') || body.headline.includes('\r') || [...body.headline].length > 140)) {
          return json({ error: 'invalid_headline', message: 'headline must be one line and at most 140 characters' }, 400)
        }
        if (!validateCheckinRound(body)) return json({ error: 'invalid_report', message: 'structured report entries have invalid shapes' }, 400)
        const { verifySessionIdentity } = await import('./sessions/session-identity')
        const sender = body.session ? await verifySessionIdentity(body.session.id, body.session.token) : null
        if (!sender) return json({ error: 'unverified_sender' }, 403)
        const reported = await reportCheckin(sender, { state: String(body.state) as any, summary: String(body.summary),
          ...(typeof body.headline === 'string' ? { headline: body.headline } : {}), ...(Array.isArray(body.delivered) ? { delivered: body.delivered as any } : {}),
          ...(Array.isArray(body.inProgress) ? { inProgress: body.inProgress as any } : {}), ...(Array.isArray(body.next) ? { next: body.next as any } : {}),
          ...(Array.isArray(body.health) ? { health: body.health as any } : {}), ...(Array.isArray(body.actions) ? { actions: body.actions as any } : {}),
          ...(Array.isArray(body.needs) ? { needs: body.needs as any } : {}) })
        // A verified session that is not a leader is refused in words, never answered `200 null`.
        if (reported && 'error' in reported) return json(reported, 409)
        return reported ? json(reported) : json({ error: 'not_a_leader' }, 403)
      }
      const { readFleet } = await import('./sessions/fleet-web')
      const { readRolesDoc, roleOfRow } = await import('./sessions/session-roles')
      const { AGENTISTICS_DATA_DIR } = await import('./config')
      const rows = (await readFleet('pt')).rows
      const roles = (await readRolesDoc(AGENTISTICS_DATA_DIR)).roles
      const leaders = rows.filter(r => roleOfRow(roles, r) === 'leader')
      const key = url.pathname === '/api/checkin' ? undefined : decodeURIComponent(url.pathname.slice('/api/checkin/'.length).replace(/\/run$/, ''))
      const row = key ? leaders.find(r => r.id === key || r.conversationId === key) : undefined
      if (key && !row) return json({ error: 'not_found' }, 404)
      if (req.method === 'GET') return json(key ? await checkinState(key) : await Promise.all(leaders.map(r => checkinState(r.conversationId ?? r.id))))
      if (req.method === 'PUT' && row) return json(await putCheckin(row.conversationId ?? row.id, await req.json().catch(() => ({}))))
      if (req.method === 'POST' && url.pathname.endsWith('/run') && row) return json({ ok: await runCheckin(row.conversationId ?? row.id) })
      return json({ error: 'method_not_allowed' }, 405)
    }
    // SESSION ROLES — leader | worker, owned by the server (`sessions/session-roles.ts`). The browser reads the
    // map and sets any session's role; a session calling through the MCP proves who it is (HMAC, as for
    // messages) and may set its own role, or its children's.
    if (url.pathname === '/api/session-roles' && req.method === 'GET') {
      const { listRoles, listRoleOrigins, defaultRoleDeps } = await import('./sessions/session-roles')
      const deps = await defaultRoleDeps()
      return json({ roles: await listRoles(deps), origins: await listRoleOrigins(deps) })
    }
    if (url.pathname === '/api/session-roles' && req.method === 'POST') {
      const body = await req.json().catch(() => ({})) as { ref?: unknown; role?: unknown; lang?: unknown; session?: unknown; retirePredecessor?: unknown }
      const { verifySessionIdentity } = await import('./sessions/session-identity')
      const { roleOp, roleStatus, roleSenderFromBody, defaultRoleDeps } = await import('./sessions/session-roles')
      const who = await roleSenderFromBody(body, verifySessionIdentity, body.lang === 'pt' ? 'pt' : 'en')
      if (!who.ok) return json(who, 403)
      const sender = who.sender
      const out = await roleOp(sender, {
        ...(body.ref !== undefined ? { ref: String(body.ref) } : {}),
        ...(body.role !== undefined && body.role !== null ? { role: String(body.role) } : {}),
        ...(body.lang !== undefined ? { lang: String(body.lang) } : {}),
        ...(typeof body.retirePredecessor === 'string' && body.retirePredecessor.trim() ? { retirePredecessor: body.retirePredecessor.trim() } : {}),
      }, await defaultRoleDeps())
      return json(out, roleStatus(out))
    }
    // LEADERSHIP — the tasks a declared leader leads besides its own filing (`sessions/session-roles.ts` `leadOp`).
    if (url.pathname === '/api/session-leads' && (req.method === 'POST' || req.method === 'GET')) {
      const body = (req.method === 'POST' ? await req.json().catch(() => ({})) : { ref: url.searchParams.get('ref') ?? undefined }) as { ref?: unknown; add?: unknown; remove?: unknown; session?: unknown; lang?: unknown }
      const { verifySessionIdentity } = await import('./sessions/session-identity')
      const { leadOp, leadStatus, listLeads, roleSenderFromBody, defaultRoleDeps } = await import('./sessions/session-roles')
      const who = await roleSenderFromBody(body, verifySessionIdentity, body.lang === 'pt' ? 'pt' : 'en')
      if (!who.ok) return json(who, 403)
      // The person's read with no reference: every leader that leads extra tasks (`agentop session leads`).
      if (who.sender === null && req.method === 'GET' && !body.ref) return json(await listLeads(await defaultRoleDeps()))
      const strs = (v: unknown) => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : typeof v === 'string' ? [v] : []
      const out = await leadOp(who.sender, { ...(typeof body.ref === 'string' && body.ref ? { ref: body.ref } : {}), add: strs(body.add), remove: strs(body.remove) }, await defaultRoleDeps())
      if (out.ok && out.changed) void import('./sessions/fleet-web').then(m => m.kickFleet(out.id)).catch(() => {})
      return json(out, leadStatus(out))
    }
    // TEAMS — the person takes a session out of its leader's team, or moves it into another leader's
    // (`sessions/team-links.ts`). A leader is never moved into a team; a session proof is refused.
    if (url.pathname === '/api/session-team' && req.method === 'POST') {
      const body = await req.json().catch(() => ({})) as { id?: unknown; leader?: unknown; lang?: unknown; session?: unknown }
      const { teamOp, defaultIsLeader } = await import('./sessions/team-links-io')
      const isLeader = await defaultIsLeader()
      const out = await teamOp(body, { isLeader })
      if (out.reply.ok) void import('./sessions/fleet-web').then(m => m.kickFleet(out.reply.ok ? out.reply.id : undefined)).catch(() => {})
      return json(out.reply, out.status)
    }
    // AUTONOMOUS MODE — the owner is out; sessions started meanwhile are told so (`away.ts`). The browser and
    // the CLI write it as the person; a session (MCP) must prove itself and be a leader.
    if (url.pathname === '/api/away' && req.method === 'GET') {
      const { readAwayView, defaultAwayDeps } = await import('./away')
      return json(await readAwayView(await defaultAwayDeps()))
    }
    if (url.pathname === '/api/away' && req.method === 'PUT') {
      const body = await req.json().catch(() => ({}))
      const { setAway, awayStatus, defaultAwayDeps } = await import('./away')
      const out = await setAway(body, await defaultAwayDeps())
      if (out.ok) {
        (await import('./sse')).broadcastAwayChanged()
        void import('./sessions/fleet-web').then(m => m.kickFleet()).catch(() => {})
      }
      return json(out, awayStatus(out))
    }
    // THE "CALL NAY" BUTTON, FOR AGENTS — state mirror + start request (`nay-call.ts`, MCP `agentistics_nay_call`).
    // The call itself is the engine's phone surface in the BROWSER; the browser reports its state here and
    // collects a start request in the reply. Read: any authenticated caller; start: the person or a leader.
    if (url.pathname === '/api/nay-call' && req.method === 'GET') {
      await loadEngine()
      const nc = await import('./nay-call')
      return json(nc.callView(nc.nayCallStore(), nc.callSurfaceFrom(engineSurfacesFor(engine()?.manifest.surfaces, process.env)), Date.now()))
    }
    if (url.pathname === '/api/nay-call/state' && req.method === 'PUT') {
      const nc = await import('./nay-call')
      const out = await nc.handleStateWrite(req, nc.nayCallStore(), { host: url.host, allowlist: ALLOWED_ORIGINS, dev: !SERVE_STATIC }, Date.now())
      return json(out.body, out.status)
    }
    if (url.pathname === '/api/nay-call/start' && req.method === 'POST') {
      await loadEngine()
      const nc = await import('./nay-call')
      const out = await nc.handleStart(req, nc.nayCallStore(), nc.callSurfaceFrom(engineSurfacesFor(engine()?.manifest.surfaces, process.env)), { host: url.host, allowlist: ALLOWED_ORIGINS, dev: !SERVE_STATIC }, {
        verify: async (id, token) => (await import('./sessions/session-identity')).verifySessionIdentity(id, token),
        roleOf: async managedId => {
          const { readRegistry } = await import('./sessions/registry')
          const { storedRoleFor } = await import('./sessions/session-roles')
          const row = (await readRegistry()).find(m => m.id === managedId || m.conversationId === managedId)
          return storedRoleFor([row?.conversationId, row?.id, managedId])
        },
        now: () => Date.now(),
      })
      return json(out.body, out.status)
    }
    // PER-SESSION AWAY — one session's own flag (`ManagedSession.away`); the person or a verified leader.
    if (url.pathname === '/api/away/session' && req.method === 'PUT') {
      const body = await req.json().catch(() => ({})) as { lang?: unknown }
      const { setSessionAway, sessionAwayStatus, defaultSessionAwayDeps } = await import('./away')
      const out = await setSessionAway(body, await defaultSessionAwayDeps(body.lang === 'pt' ? 'pt' : 'en'))
      if (out.ok) {
        (await import('./sse')).broadcastAwayChanged()
        void import('./sessions/fleet-web').then(m => m.kickFleet()).catch(() => {})
      }
      return json(out, sessionAwayStatus(out))
    }
    if (url.pathname === '/api/away/notice' && req.method === 'POST') {
      const body = await req.json().catch(() => ({}))
      const { sendAwayNotice, awayStatus, defaultAwayDeps } = await import('./away')
      const out = await sendAwayNotice(body, await defaultAwayDeps())
      return json(out, awayStatus(out))
    }
    // USER SESSION GROUPS — the door the MCP tools use to organise sessions (see
    // `sessions/session-groups-web.ts`). Matched before `/api/tasks`; it shares no path with it.
    if (url.pathname === '/api/session-groups' && req.method === 'GET') {
      const { listGroups } = await import('./sessions/session-groups-web')
      return json(await listGroups())
    }
    if (url.pathname === '/api/session-groups' && req.method === 'POST') {
      const body = await req.json().catch(() => ({})) as { name?: string; sessions?: unknown }
      const { groupOp, groupStatus } = await import('./sessions/session-groups-web')
      const out = await groupOp({
        op: 'create', name: String(body.name ?? ''),
        ...(Array.isArray(body.sessions) ? { sessions: body.sessions.map(String) } : {}),
      })
      return json(out, groupStatus(out))
    }
    if (url.pathname === '/api/session-groups/ungroup' && req.method === 'POST') {
      const body = await req.json().catch(() => ({})) as { session?: string }
      const { groupOp, groupStatus } = await import('./sessions/session-groups-web')
      const out = await groupOp({ op: 'remove', session: String(body.session ?? '') })
      return json(out, groupStatus(out))
    }
    if (url.pathname === '/api/session-groups-broadcast' && req.method === 'POST') {
      const { groupOp, groupStatus } = await import('./sessions/session-groups-web')
      const out = await groupOp({ op: 'broadcast' })
      return json(out, groupStatus(out))
    }
    if (url.pathname.startsWith('/api/session-groups/') && req.method === 'POST') {
      const rest = url.pathname.slice('/api/session-groups/'.length).split('/')
      const group = decodeURIComponent(rest[0] ?? '')
      const body = await req.json().catch(() => ({})) as { name?: string; session?: string; parent?: string | null; cascade?: boolean }
      const { groupOp, groupStatus } = await import('./sessions/session-groups-web')
      // `/:group/sessions` files a session into the group; `/:group/parent` nests it (or, with
      // `parent: null`, moves it back to the top level — "Tirar da pasta"); `/:group` renames it.
      const out = rest[1] === 'sessions'
        ? await groupOp({ op: 'add', group, session: String(body.session ?? '') })
        : rest[1] === 'parent'
          ? await groupOp({ op: 'nest', group, parent: body.parent === null ? null : String(body.parent ?? '') })
          : await groupOp({ op: 'rename', group, name: String(body.name ?? '') })
      return json(out, groupStatus(out))
    }
    if (url.pathname.startsWith('/api/session-groups/') && req.method === 'DELETE') {
      const group = decodeURIComponent(url.pathname.slice('/api/session-groups/'.length))
      const { groupOp, groupStatus } = await import('./sessions/session-groups-web')
      const out = await groupOp({ op: 'delete', group, ...(url.searchParams.get('cascade') === '1' ? { cascade: true } : {}) })
      return json(out, groupStatus(out))
    }

    // ENTREGA.GARANTIDA §2.3: a task WRITE may not claim the engine or the owner in `actor`, nor a session it cannot prove.
    // S0d.3: EVERY write, whatever its content-type — the handlers parse JSON regardless of the header.
    if ((url.pathname === '/api/tasks' || url.pathname.startsWith('/api/tasks/')) && req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
      const [{ screenTaskRequest }, { taskRequestDeps }, { browserFactsOf }] = await Promise.all([
        import('./delivery/principal-http'), import('./delivery/request-deps'), import('./delivery/browser-facts'),
      ])
      // r3 B1: the owner's own UI sends `actor: 'you'` (Rename) — legacy keeps it, required asks the owner's proof. The deps
      // (and the mode) come from `request-deps.ts`, the factory the HTTP test drives.
      const principalDeps = await taskRequestDeps(() => browserFactsOf(req, server.requestIP(req)?.address ?? null, { host: url.host, allowlist: ALLOWED_ORIGINS, dev: !SERVE_STATIC }))
      const screened = await screenTaskRequest(
        { path: url.pathname, method: req.method, contentType: req.headers.get('content-type'), text: () => req.clone().text() },
        principalDeps.verify, principalDeps,
      )
      if (screened) return json(screened.body, screened.status)
    }
    if (url.pathname === '/api/tasks' && req.method === 'GET') {
      const { listTasks } = await import('./sessions/task-web')
      const { listOptionsOf } = await import('./sessions/task-list-window')
      // Two-step load (`task-list-window.ts`): `recent=1` is the open/recent rows, the plain call the
      // rest. Descriptions are cut to a card's worth ONLY for the caller that asks (`clip=1`, the web
      // list): the CLI and the MCP tools read the board to learn what to DO, and a brief cut at 400
      // characters is a brief half read. `full=1` still wins over `clip=1`.
      const listed = await listTasks(taskFilterOf(url), listOptionsOf(url.searchParams))
      // OVERDUE.REACAO: `?overdue=1` keeps the tasks that are late (or hold a late piece) and names every late item.
      if (url.searchParams.get('overdue') === '1') {
        const [{ overdueItems }, { overdueListing }] = await Promise.all([import('./sessions/task-web'), import('./sessions/overdue-reaction')])
        const late = overdueListing(await overdueItems(), Date.now())
        const ids = new Set(late.map(l => l.taskId))
        return json({ ...listed, tasks: listed.tasks.filter(r => ids.has(r.task.id)), overdue: late })
      }
      return json(listed)
    }
    // The LIVE DELIVERY line (`task-live.ts`). Matched before the generic `<ref>` GET, like `next`.
    if (url.pathname === '/api/tasks/live' && req.method === 'GET') {
      const { liveDeliveries } = await import('./sessions/task-web')
      const { LIVE_STAGES } = await import('./sessions/task-live')
      const requestedStage = url.searchParams.get('stage')
      const stage = requestedStage === 'no-leader' ? requestedStage : LIVE_STAGES.find(x => x === requestedStage)
      return json(await liveDeliveries({
        ...(url.searchParams.get('task') ? { task: url.searchParams.get('task')! } : {}),
        ...(stage ? { stage } : {}),
        ...(url.searchParams.get('stalled') === '1' ? { stalledOnly: true } : {}),
        // The screen's tab and Publicado period (the web keeps its choice in the browser; an agent passes it here).
        // A missing OR invalid tab/period is not passed on: the reply falls back to `tab=all`, `period=24h` and says so in `view.defaulted`.
        ...(LIVE_TABS.includes(url.searchParams.get('tab') as LiveTab) ? { tab: url.searchParams.get('tab') as LiveTab } : {}),
        ...(LIVE_PERIODS.includes(url.searchParams.get('period') as LivePeriod) ? { period: url.searchParams.get('period') as LivePeriod } : {}),
        ...(url.searchParams.has('sort') ? { sort: parseLiveSort(url.searchParams.get('sort')) } : {}),
      }))
    }
    // The board sync's own state (05-board-sync): what the "not sent" line on the tasks page reads. Matched before `<ref>`.
    if (url.pathname === '/api/tasks/sync' && req.method === 'GET') {
      const { boardSyncHost } = await import('./board-sync/host')
      const host = boardSyncHost()
      if (!host) return json({ state: 'off', why: 'not_paired', workspaceId: null, notSent: 0 })
      return json({ ...host.summary(), notSent: await host.notSent() })
    }
    // The two ORCHESTRATION reads, matched before the generic `<ref>` GET below — otherwise
    // `next` and `activity` resolve as task references and answer 404 for a board that has them.
    if (url.pathname === '/api/tasks/next' && req.method === 'GET') {
      const { nextTasks } = await import('./sessions/task-web')
      const limit = Number(url.searchParams.get('limit'))
      return json(await nextTasks({
        ...(url.searchParams.get('actor') ? { actor: url.searchParams.get('actor')! } : {}),
        ...(Number.isFinite(limit) && limit > 0 ? { limit } : {}),
      }))
    }
    // Where a NATIVE session is filed (UI follow-up 2): the native session page's filing control reads
    // it — a native session has no fleet row to carry its task name.
    if (url.pathname === '/api/tasks/native-filing' && req.method === 'GET') {
      { const { nativeGateRefusal, nativeExperimentalOn } = await import('./native-gate'); const g = nativeGateRefusal(url.pathname, nativeExperimentalOn()); if (g) return json(g.body, g.status) }
      const { nativeFilingOf } = await import('./sessions/task-web')
      return json({ filing: await nativeFilingOf(url.searchParams.get('session') ?? '') })
    }
    // Every native session's note (the session menu's Note, `native-notes.ts`) — the web's native rows read it.
    if (url.pathname === '/api/fleet/native-notes' && req.method === 'GET') {
      { const { nativeGateRefusal, nativeExperimentalOn } = await import('./native-gate'); const g = nativeGateRefusal(url.pathname, nativeExperimentalOn()); if (g) return json(g.body, g.status) }
      const { readNativeNotes } = await import('./sessions/native-notes')
      return json({ notes: await readNativeNotes(AGENTISTICS_DATA_DIR) })
    }
    // J.7 P1 — Agentiskills: the picker's PUBLIC catalog, and one session's suggestion cards + running packs
    // (`packs-web.ts` projects every card to its public keys; a community build answers `community`).
    if (url.pathname === '/api/fleet/packs/catalog' && req.method === 'GET') {
      const load = await import('./engine/load')
      await load.loadEngine({ log: () => {} }).catch(() => {})
      const { packCatalogPayload } = await import('./sessions/packs-web')
      const st = load.engineStatus()
      const packs = load.engine()?.packs
      return json(packCatalogPayload({ present: st.present, ...(!st.present ? { reason: st.reason } : {}), ...(packs ? { packs } : {}) }))
    }
    if (url.pathname === '/api/fleet/packs' && req.method === 'GET') {
      const id = url.searchParams.get('id') ?? ''
      const conv = url.searchParams.get('conversation') ?? ''
      const load = await import('./engine/load')
      await load.loadEngine({ log: () => {} }).catch(() => {})
      const { packSessionPayload, packAnswers } = await import('./sessions/packs-web')
      const packs = load.engine()?.packs
      return json(packSessionPayload({ ...(packs ? { packs } : {}), ids: [id, conv].filter(Boolean), answers: packAnswers() }))
    }
    // Every native session's filing at once (UI.UNIFY) — the fleet list's native rows read it.
    if (url.pathname === '/api/tasks/native-filings' && req.method === 'GET') {
      { const { nativeGateRefusal, nativeExperimentalOn } = await import('./native-gate'); const g = nativeGateRefusal(url.pathname, nativeExperimentalOn()); if (g) return json(g.body, g.status) }
      const { nativeFilingsAll } = await import('./sessions/task-web')
      return json({ filings: await nativeFilingsAll() })
    }
    if (url.pathname === '/api/tasks/activity' && req.method === 'GET') {
      const { taskActivity } = await import('./sessions/task-web')
      const limit = Number(url.searchParams.get('limit'))
      return json({
        events: await taskActivity({
          ...(url.searchParams.get('task') ? { ref: url.searchParams.get('task')! } : {}),
          ...(Number.isFinite(limit) && limit > 0 ? { limit } : {}),
        }),
      })
    }
    // The status VOCABULARY (`@agentistics/core`'s `TaskStatusDef`) — matched before the generic
    // `<ref>` routes below for the same reason `next`/`activity` are: otherwise `statuses` resolves
    // as a task reference and answers 404 on a board that has one.
    if (url.pathname === '/api/tasks/statuses' && req.method === 'GET') {
      const { listStatuses } = await import('./sessions/task-web')
      return json({ statuses: await listStatuses() })
    }
    if (url.pathname === '/api/tasks/statuses' && req.method === 'POST') {
      const body = await req.json().catch(() => ({})) as { label?: string; color?: string }
      const { createStatus } = await import('./sessions/task-web')
      const out = await createStatus({ label: String(body.label ?? ''), color: String(body.color ?? '') })
      return json(out, out.ok ? 200 : 400)
    }
    if (url.pathname === '/api/tasks/statuses/reorder' && req.method === 'POST') {
      const body = await req.json().catch(() => ({})) as { ids?: unknown }
      const { reorderStatuses } = await import('./sessions/task-web')
      const ok = Array.isArray(body.ids) && body.ids.every(x => typeof x === 'string') && await reorderStatuses(body.ids)
      return json({ ok }, ok ? 200 : 400)
    }
    if (url.pathname.startsWith('/api/tasks/statuses/') && req.method === 'POST') {
      const id = safeDecodePath(url.pathname.slice('/api/tasks/statuses/'.length))
      if (id === null) return json({ error: 'bad_path', message: 'The address contains an invalid %-escape; send the id URL-encoded.' }, 400)
      const body = await req.json().catch(() => ({})) as { label?: string; color?: string; stage?: string }
      const { editStatus } = await import('./sessions/task-web')
      const out = await editStatus(id, {
        ...(typeof body.label === 'string' ? { label: body.label } : {}),
        ...(typeof body.color === 'string' ? { color: body.color } : {}),
        ...(typeof body.stage === 'string' ? { stage: body.stage } : {}),
      })
      // `status_stage_in_use` is 422 like `in_use`: the request is understood, the status is just not free to change.
      return json(out, out.ok ? 200 : (out.message === 'no_such_status' ? 404 : out.message === 'status_stage_in_use' ? 422 : 400))
    }
    if (url.pathname.startsWith('/api/tasks/statuses/') && req.method === 'DELETE') {
      const id = safeDecodePath(url.pathname.slice('/api/tasks/statuses/'.length))
      if (id === null) return json({ error: 'bad_path', message: 'The address contains an invalid %-escape; send the id URL-encoded.' }, 400)
      const { deleteStatus } = await import('./sessions/task-web')
      const out = await deleteStatus(id)
      // `protected`/`in_use` are 422, the same shape `blocked_needs_reason`/`done_needs_session`
      // answer with — each names a piece of work this request cannot do, not a resource that is
      // missing. `no_such_status` stays 404: the id named nothing.
      return json(out, out.ok ? 200 : (out.message === 'no_such_status' ? 404 : 422))
    }
    // The TYPE vocabulary — same door and ordering rule as the status routes above: matched before
    // the generic `<ref>` routes, or `types` resolves as a task reference.
    if (url.pathname === '/api/tasks/types' && req.method === 'GET') {
      const { listTypes } = await import('./sessions/task-web')
      return json({ types: await listTypes() })
    }
    if (url.pathname === '/api/tasks/types' && req.method === 'POST') {
      const body = await req.json().catch(() => ({})) as { label?: string; color?: string }
      const { createType } = await import('./sessions/task-web')
      const out = await createType({ label: String(body.label ?? ''), color: String(body.color ?? '') })
      return json(out, out.ok ? 200 : 400)
    }
    if (url.pathname === '/api/tasks/types/reorder' && req.method === 'POST') {
      const body = await req.json().catch(() => ({})) as { ids?: unknown }
      const { reorderTypes } = await import('./sessions/task-web')
      const ok = Array.isArray(body.ids) && body.ids.every(x => typeof x === 'string') && await reorderTypes(body.ids)
      return json({ ok }, ok ? 200 : 400)
    }
    if (url.pathname.startsWith('/api/tasks/types/') && req.method === 'POST') {
      const id = safeDecodePath(url.pathname.slice('/api/tasks/types/'.length))
      if (id === null) return json({ error: 'bad_path', message: 'The address contains an invalid %-escape; send the id URL-encoded.' }, 400)
      const body = await req.json().catch(() => ({})) as { label?: string; color?: string }
      const { editType } = await import('./sessions/task-web')
      const out = await editType(id, {
        ...(typeof body.label === 'string' ? { label: body.label } : {}),
        ...(typeof body.color === 'string' ? { color: body.color } : {}),
      })
      return json(out, out.ok ? 200 : (out.message === 'no_such_type' ? 404 : 400))
    }
    if (url.pathname.startsWith('/api/tasks/types/') && req.method === 'DELETE') {
      const id = safeDecodePath(url.pathname.slice('/api/tasks/types/'.length))
      if (id === null) return json({ error: 'bad_path', message: 'The address contains an invalid %-escape; send the id URL-encoded.' }, 400)
      const { deleteType } = await import('./sessions/task-web')
      const out = await deleteType(id)
      // `in_use` is 422 like the status routes; `no_such_type` stays 404.
      return json(out, out.ok ? 200 : (out.message === 'no_such_type' ? 404 : 422))
    }
    if (url.pathname === '/api/tasks/message-suggestion' && req.method === 'POST') {
      const { readPreferences } = await import('./preferences')
      if ((await readPreferences()).taskMessageSuggestions !== true) return json({ suggest: false })
      const body = await req.json().catch(() => ({}))
      const { ownerTaskSuggestion } = await import('./flows/owner-intent')
      return json({ suggest: typeof body.text === 'string' && ownerTaskSuggestion(body.text, true) })
    }
    if (url.pathname === '/api/tasks/from-message' && req.method === 'POST') {
      const body = await req.json().catch(() => null)
      if (!body || typeof body.id !== 'string') return json({ ok: false, message: 'message required' }, 400)
      const { registerComposerTask } = await import('./flows/composer-task')
      const out = await registerComposerTask({ ...body, action: 'prompt' }, url.searchParams.get('lang') === 'pt' ? 'pt' : 'en')
      return json(out, out.ok ? 200 : 422)
    }
    // ENTREGA.GARANTIDA S1c — evidence for a piece of a task: `POST|GET|DELETE /api/tasks/<ref>/evidence`. Matched BEFORE the
    // generic `<ref>` routes below (or `<ref>/evidence` would resolve as a task reference and 404). Authenticated like every
    // /api/tasks route; WHO asks is the S0d principal (proven session → owner grant → legacy browser) — no proof is
    // `unattributed`, never the owner. A failure is a structured refusal or a `safeError`, never Bun's error page (QA R1).
    const evidenceRoute = /^\/api\/tasks\/([^/]+)\/evidence$/.exec(url.pathname)
    if (evidenceRoute && (req.method === 'POST' || req.method === 'GET' || req.method === 'DELETE')) {
      try {
        const [{ evidenceRequest }, { verifySessionIdentity }, { deliveryService }, { readOwnerProofMode }, { browserFactsOf }, gateMod] = await Promise.all([
          import('./delivery/evidence-web'), import('./sessions/session-identity'), import('./delivery/host'),
          import('./delivery/owner-mode'), import('./delivery/browser-facts'), import('./vault/gate'),
        ])
        const body = req.method === 'GET' ? {} : await req.json().catch(() => ({})) as Record<string, unknown>
        const browser = browserFactsOf(req, server.requestIP(req)?.address ?? null, { host: url.host, allowlist: ALLOWED_ORIGINS, dev: !SERVE_STATIC })
        const evidenceRef = safeDecodePath(evidenceRoute[1]!)
        if (evidenceRef === null) return json({ error: 'bad_path', message: 'The address contains an invalid %-escape; send the id URL-encoded.' }, 400)
        const out = await evidenceRequest(req.method, evidenceRef, Object.fromEntries(url.searchParams), body, {
          service: deliveryService(), verify: (id, token) => verifySessionIdentity(id, token), mode: readOwnerProofMode, browser,
          consumeGrant: (token, scope) => gateMod.consumeDeliveryGrant(token, { session: 'http:local', loopback: browser.loopbackPeer }, scope),
        })
        return json(out.body, out.status)
      } catch (err) {
        const safe = safeError(err, { verbose: false })
        console.error(safe.logLine)
        return json(safe.body, safe.status ?? 500)
      }
    }
    // B.2 S1 (spec-on-board §8.1) — acceptance criteria of a task or one of its subtasks: `GET|POST /api/tasks/<ref>/criteria`
    // (`agentistics_task_criteria`, `agentop task criteria`). Matched BEFORE the generic `<ref>` routes, like `/evidence`.
    // WHO asks is the same S0d principal the evidence route resolves (proven session → owner grant → legacy browser); the
    // door derives every role from it (a waiver role is never taken from the body).
    const criteriaRoute = /^\/api\/tasks\/([^/]+)\/criteria$/.exec(url.pathname)
    if (criteriaRoute && (req.method === 'POST' || req.method === 'GET')) {
      try {
        const criteriaRef = safeDecodePath(criteriaRoute[1]!)
        if (criteriaRef === null) return json({ error: 'bad_path', message: 'The address contains an invalid %-escape; send the id URL-encoded.' }, 400)
        const { taskCriteria } = await import('./sessions/task-web')
        if (req.method === 'GET') {
          const out = await taskCriteria(criteriaRef, { action: 'list', subtaskId: url.searchParams.get('subtaskId') ?? undefined }, { principal: { kind: 'unattributed' } })
          return json(out, out.status)
        }
        const [{ resolveRequestPrincipal }, { verifySessionIdentity }, { readOwnerProofMode }, { browserFactsOf }, gateMod, { actorOf, ownerMove }] = await Promise.all([
          import('./delivery/web'), import('./sessions/session-identity'), import('./delivery/owner-mode'), import('./delivery/browser-facts'), import('./vault/gate'), import('./delivery/principal'),
        ])
        const body = await req.json().catch(() => ({})) as Record<string, unknown>
        const browser = browserFactsOf(req, server.requestIP(req)?.address ?? null, { host: url.host, allowlist: ALLOWED_ORIGINS, dev: !SERVE_STATIC })
        const pieceKey = typeof body.subtaskId === 'string' && body.subtaskId ? body.subtaskId : criteriaRef
        const who = await resolveRequestPrincipal(body, { pieceKey, move: ownerMove('criteria', body.action) }, {
          verify: (id, token) => verifySessionIdentity(id, token), mode: readOwnerProofMode, browser,
          consumeGrant: (token, scope) => gateMod.consumeDeliveryGrant(token, { session: 'http:local', loopback: browser.loopbackPeer }, scope),
        })
        if (!who.ok) return json(who.reply.body, who.reply.status)
        const out = await taskCriteria(criteriaRef, body, { principal: who.principal }, typeof body.actor === 'string' ? body.actor : actorOf(who.principal))
        return json(out, out.status)
      } catch (err) {
        const safe = safeError(err, { verbose: false })
        console.error(safe.logLine)
        return json(safe.body, safe.status ?? 500)
      }
    }
    if (url.pathname.startsWith('/api/tasks/') && req.method === 'GET') {
      const ref = safeDecodePath(url.pathname.slice('/api/tasks/'.length))
      if (ref === null) return json({ error: 'bad_path', message: 'The address contains an invalid %-escape; send the id URL-encoded.' }, 400)
      const { showTask } = await import('./sessions/task-web')
      const found = await showTask(ref, taskFilterOf(url))
      if (!found) return json({ error: 'no_such_task' }, 404)
      return json(found)
    }
    if (url.pathname === '/api/tasks' && req.method === 'POST') {
      const body = await req.json().catch(() => ({})) as { title?: string; detail?: string; type?: string; priority?: string; dueDate?: string; session?: { id?: unknown } | null }
      const { createTask } = await import('./sessions/task-web')
      // CALENDARIO.PRAZO-OBRIGATORIO: a verified SESSION's create with no due day gets an ESTIMATED one (the 403 screen above already refused a forged proof).
      const bySession = !!body.session && typeof body.session === 'object' && typeof body.session.id === 'string'
      // FLUXO.AVISOS 9: an unknown priority word is refused, never silently stored as `low`.
      if (body.priority !== undefined && !['urgent', 'high', 'medium', 'low'].includes(body.priority)) return json({ error: 'bad_priority', message: 'priority must be urgent | high | medium | low' }, 400)
      const made = await createTask({
        title: body.title ?? '',
        ...(body.detail !== undefined ? { detail: body.detail } : {}),
        ...(typeof body.type === 'string' ? { type: body.type } : {}),
        ...(body.priority !== undefined ? { priority: body.priority } : {}),
        ...(typeof body.dueDate === 'string' ? { dueDate: body.dueDate } : {}),
        ...(bySession ? { bySession: true } : {}),
      })
      if (!made) return json({ error: 'title_required' }, 400)
      const { estimatedDueNotice } = await import('./sessions/task-estimated-due')
      return json({ task: made, ...(made.dueEstimated && made.dueDate ? estimatedDueNotice(made.dueDate) : {}) })
    }

    // A task file, by its own id. Separate from the task routes because a download is addressed by
    // the FILE and a caller holding a file id has no reason to know which task it hangs off.
    if (url.pathname.startsWith('/api/task-files/')) {
      const fileId = safeDecodePath(url.pathname.slice('/api/task-files/'.length))
      if (fileId === null) return json({ error: 'bad_path', message: 'The address contains an invalid %-escape; send the id URL-encoded.' }, 400)
      const mod = await import('./sessions/task-web')
      if (req.method === 'DELETE') {
        const { evidenceDeleteRequest } = await import('./delivery/evidence-delete')
        const result = await evidenceDeleteRequest(() => mod.removeFile(fileId))
        return json(result.body, result.status)
      }
      const got = await mod.fetchFile(fileId)
      if (!got) return json({ error: 'no_such_file' }, 404)
      // A KNOWN kind (image/video/pdf/text — `task-file-media.ts`) is served `inline` under its own
      // mime, so `AttachmentLightbox`'s `<iframe>` can actually render a PDF or a pasted-text
      // attachment instead of the browser downloading it — `Content-Disposition: attachment`
      // forces a save on an iframe navigation on every major browser, whatever the bytes are, which
      // is what made the staged-session compose wizard's own attachment chips undownloadable-as-a-
      // preview: clicking one saved a file instead of opening the viewer. Anything the table does
      // not name (a `.docx`, a `.zip`) keeps the original `application/octet-stream` +
      // `attachment` fallback — a route that guesses a type for an unrecognised upload is exactly
      // what this table exists to refuse. `TaskFiles.tsx`'s own "Download" link forces a save
      // regardless, via the anchor's own `download` attribute, so this changes nothing about it.
      const { taskFileMediaType } = await import('./sessions/task-file-media')
      const media = taskFileMediaType(got.name)
      const quotedName = got.name.replace(/"/g, '')
      // Three cases, not two: an unrecognised extension keeps the original unconditional download;
      // image/video get NO disposition at all (an `<img>`/`<video>` never offers to save under a
      // name, the same rule `attachment-web.ts` applies to its own image/video kinds); pdf/text get
      // `inline` so a preview can actually render one.
      const disposition = media === null
        ? `attachment; filename="${quotedName}"`
        : media.inline
          ? `inline; filename="${quotedName}"`
          : null
      // `.buffer` rather than the view: a Uint8Array is not a BodyInit in this lib target.
      return new Response(got.bytes.buffer as ArrayBuffer, {
        headers: {
          ...CORS_HEADERS,
          'Content-Type': media?.mime ?? 'application/octet-stream',
          ...(disposition ? { 'Content-Disposition': disposition } : {}),
        },
      })
    }

    if (url.pathname.startsWith('/api/tasks/') && req.method === 'DELETE') {
      const ref = safeDecodePath(url.pathname.slice('/api/tasks/'.length))
      if (ref === null) return json({ error: 'bad_path', message: 'The address contains an invalid %-escape; send the id URL-encoded.' }, 400)
      const { deleteTask } = await import('./sessions/task-web')
      // r7 (re-QA r5 F1): who is asking, for the store's accepted-member rule. The body (the MCP carries its session proof there) is optional.
      const delBody = await req.json().catch(() => ({})) as Record<string, unknown>
      const delOut = await (await import('./delivery/request-deps')).guardContextOfRequest(delBody)
      if (!delOut.ok) return json(delOut.reply.body, delOut.reply.status)
      const delCtx: import('./delivery/guard').GuardContext = delOut.ctx
      const [{ deleteTaskRequest }, { verifySessionIdentity }, { readOwnerProofMode }, { browserFactsOf }, gateMod] = await Promise.all([
        import('./delivery/web'), import('./sessions/session-identity'), import('./delivery/owner-mode'), import('./delivery/browser-facts'), import('./vault/gate'),
      ])
      const browser = browserFactsOf(req, server.requestIP(req)?.address ?? null, { host: url.host, allowlist: ALLOWED_ORIGINS, dev: !SERVE_STATIC })
      const result = await deleteTaskRequest(ref, delBody, delCtx, {
        del: (r, c) => deleteTask(r, c),
        principalDeps: {
          verify: (id, token) => verifySessionIdentity(id, token), mode: readOwnerProofMode, browser,
          consumeGrant: (token, scope) => gateMod.consumeDeliveryGrant(token, { session: 'http:local', loopback: browser.loopbackPeer }, scope),
        },
      })
      return json(result.body, result.status)
    }

    if (url.pathname.startsWith('/api/tasks/') && req.method === 'POST') {
      const rest = safeDecodePath(url.pathname.slice('/api/tasks/'.length))
      if (rest === null) return json({ error: 'bad_path', message: 'The address contains an invalid %-escape; send the id URL-encoded.' }, 400)
      // `<ref>/comments`, `<ref>/subtasks`, `<ref>/files`, `<ref>` (status/edit). The ref may itself
      // contain slashes only if someone named a task that way, so the VERB is taken from the tail.
      const slash = rest.lastIndexOf('/')
      const verb = slash === -1 ? '' : rest.slice(slash + 1)
      const known = verb === 'comments' || verb === 'subtasks' || verb === 'files'
        || verb === 'links' || verb === 'sessions' || verb === 'claim' || verb === 'move' || verb === 'threads'
      const ref = known ? rest.slice(0, slash) : rest
      const mod = await import('./sessions/task-web')
      // S0d re-QA N3: WHO this request is (grant → proven session → legacy browser → unattributed), for the fields that may
      // carry a reserved name outside `actor`. Resolved only when such a name is present.
      const requestPrincipal = async (b: Record<string, unknown>, move: string) => {
        const [{ resolveRequestPrincipal }, { verifySessionIdentity }, { readOwnerProofMode }, { browserFactsOf }, gateMod] = await Promise.all([
          import('./delivery/web'), import('./sessions/session-identity'), import('./delivery/owner-mode'), import('./delivery/browser-facts'), import('./vault/gate'),
        ])
        const browser = browserFactsOf(req, server.requestIP(req)?.address ?? null, { host: url.host, allowlist: ALLOWED_ORIGINS, dev: !SERVE_STATIC })
        return resolveRequestPrincipal(b, { pieceKey: ref, move }, {
          verify: (id, token) => verifySessionIdentity(id, token), mode: readOwnerProofMode, browser,
          consumeGrant: (token, scope) => gateMod.consumeDeliveryGrant(token, { session: 'http:local', loopback: browser.loopbackPeer }, scope),
        })
      }
      const { reservedNameAs } = await import('./delivery/principal-http')
      const { isReservedActor } = await import('./delivery/principal')

      if (verb === 'files') {
        const form = await req.formData().catch(() => null)
        const file = form?.get('file')
        if (!(file instanceof File)) return json({ error: 'file_required' }, 400)
        let author: string | undefined
        if (typeof form?.get('author') === 'string') {
          const who = isReservedActor(form.get('author')) ? await requestPrincipal({}, 'file:upload') : { ok: true as const, principal: { kind: 'unattributed' as const } }
          if (!who.ok) return json(who.reply.body, who.reply.status)
          const named = reservedNameAs(form?.get('author'), who.principal, 'record')
          if (!named.ok) return json(named.body, named.status)
          author = named.value
        }
        const fileId = await mod.attachFile(ref, {
          name: file.name,
          bytes: new Uint8Array(await file.arrayBuffer()),
          ...(typeof form?.get('kind') === 'string' ? { kind: String(form.get('kind')) } : {}),
          ...(author !== undefined ? { author } : {}),
        })
        return json({ ok: fileId !== null, id: fileId }, fileId !== null ? 200 : 400)
      }

      const body = await req.json().catch(() => ({})) as Record<string, unknown>
      // ENTREGA.GARANTIDA S2a/S2c.1: who is asking, for the STORE's guard. Guard A binds every principal alike, so the context needs
      // the principal's KIND and never a vault grant (a status move must not burn a single-use grant). A `body.session` claim becomes a
      // session principal ONLY when its token proves it; a claim that does not prove itself is refused 403 here, and a request with
      // no claim is the person's own (`unattributed`).
      const guardOut = await (await import('./delivery/request-deps')).guardContextOfRequest(body)
      if (!guardOut.ok) return json(guardOut.reply.body, guardOut.reply.status)
      const guardCtx: import('./delivery/guard').GuardContext = guardOut.ctx
      // The claim only reaches here proven (a bad one was refused 403 above); it marks a move by a SESSION, which gets an estimated due day.
      const sessionClaim = body.session as { id?: unknown } | undefined | null
      // S0d.6 (QA F6): a write that SPEAKS AS THE OWNER (an owner comment created/edited/removed, a thread sent "as the
      // person") needs the owner principal — the same resolution as `/api/deliveries` (grant → session → legacy browser).
      const ownerGate = async (pieceKey: string, move: string) => {
        const [{ ownerCommentGate }, { verifySessionIdentity }, { readOwnerProofMode }, { browserFactsOf }, gateMod] = await Promise.all([
          import('./delivery/web'), import('./sessions/session-identity'), import('./delivery/owner-mode'), import('./delivery/browser-facts'), import('./vault/gate'),
        ])
        const browser = browserFactsOf(req, server.requestIP(req)?.address ?? null, { host: url.host, allowlist: ALLOWED_ORIGINS, dev: !SERVE_STATIC })
        return ownerCommentGate(body, { pieceKey, move }, {
          verify: (id, token) => verifySessionIdentity(id, token), mode: readOwnerProofMode, browser,
          consumeGrant: (token, scope) => gateMod.consumeDeliveryGrant(token, { session: 'http:local', loopback: browser.loopbackPeer }, scope),
        })
      }
      // QA eg-integ W3: the free-text author of a comment / thread. A reserved name in it ("owner", "you", "dono") is the real
      // principal when owner proof is REQUIRED (`keep` = the owner gate already ran for this request); legacy keeps the text.
      const principalDepsOf = async () => {
        const [{ taskRequestDeps }, { browserFactsOf }] = await Promise.all([import('./delivery/request-deps'), import('./delivery/browser-facts')])
        return taskRequestDeps(() => browserFactsOf(req, server.requestIP(req)?.address ?? null, { host: url.host, allowlist: ALLOWED_ORIGINS, dev: !SERVE_STATIC }))
      }
      const authorField = async (raw: unknown, move: string, known?: 'keep' | { kind: 'session'; id: string; via: 'token' }) => {
        // legacy (and `keep`) never touch the principal machinery: the deps are built only when a reserved name needs them.
        const { taskAuthorField } = await import('./delivery/request-deps')
        return taskAuthorField(raw, move, ref, known, body, principalDepsOf)
      }
      if (verb === 'comments') {
        // `id` present means an EDIT or a DELETE of that comment; absent means a new one.
        if (typeof body.id === 'string') {
          if (await mod.commentRole(body.id) === 'owner') {
            const denied = await ownerGate(body.id, body.remove === true ? 'comment:remove' : 'comment:edit')
            if (denied) return json(denied.body, denied.status)
          }
          const ok = body.remove === true
            ? await mod.removeComment(body.id)
            : await mod.editComment(body.id, String(body.body ?? ''))
          return json({ ok }, ok ? 200 : 400)
        }
        // `subtaskId` (optional) names the subtask or GROUP the comment is left on; absent = the
        // task. A target that names nothing is refused with a sentence, never filed on the task.
        //
        // `session: {id, token}` is a session PROVING who it is (the agentistics MCP sends it from
        // the pane's AGENTOP_MANAGED_ID plus a key-file HMAC, `session-proof.ts`). Unverified, it is ignored: the comment
        // keeps its free-text `author` and the poster never becomes a thread participant.
        const { verifySessionIdentity } = await import('./sessions/session-identity')
        const claimed = body.session as { id?: unknown; token?: unknown } | undefined
        const session = claimed ? await verifySessionIdentity(claimed.id, claimed.token) : null
        if (!session && body.owner === true) {
          const denied = await ownerGate(ref, 'comment:create')
          if (denied) return json(denied.body, denied.status)
        }
        const commentAuthor = await authorField(body.author ?? 'unknown', 'comment:create',
          session ? { kind: 'session', id: session, via: 'token' } : body.owner === true ? 'keep' : undefined)
        if (!commentAuthor.ok) return json(commentAuthor.reply.body, commentAuthor.reply.status)
        const nt = body.newThread as { title?: unknown; kind?: unknown } | undefined
        const { isCommentKind, isThreadKind } = await import('@agentistics/core')
        const res = await mod.addComment(ref, {
          author: commentAuthor.value,
          body: String(body.body ?? ''),
          ...(typeof body.subtaskId === 'string' && body.subtaskId ? { subtaskId: body.subtaskId } : {}),
          ...(Array.isArray(body.attachments) ? { attachments: body.attachments } : {}),
          ...(typeof body.threadId === 'string' && body.threadId ? { threadId: body.threadId } : {}),
          ...(nt && typeof nt.title === 'string'
            ? { newThread: { title: nt.title, ...(isThreadKind(nt.kind) ? { kind: nt.kind } : {}) } }
            : {}),
          ...(session ? { session } : body.owner === true ? { owner: true } : {}),
          ...(isCommentKind(body.kind) ? { kind: body.kind } : {}),
        })
        if (res.ok) return json({ ok: true, id: res.id, ...(res.threadId ? { threadId: res.threadId } : {}) })
        const status = res.reason === 'no_such_task' ? 404 : res.reason === 'empty' ? 400 : 422
        return json({ ok: false, reason: res.reason, message: res.message }, status)
      }
      if (verb === 'threads') {
        // Agentask THREADS (`task-threads.ts`). `action` picks the verb; `threadId` names the thread
        // for every verb but `open`. A thread is a RECORD: an ordinary comment goes through
        // `/comments` and reaches no session. `send` is the person's EXPLICIT delivery into the
        // sessions' own chats — refused outright when the request carries a session identity.
        const th = await import('./sessions/task-threads')
        const action = String(body.action ?? '')
        const threadId = typeof body.threadId === 'string' ? body.threadId : ''
        if (action === 'open') {
          const { isThreadKind } = await import('@agentistics/core')
          const kind = isThreadKind(body.kind) ? body.kind : undefined
          // r3 W3a: a proven session that opens a thread is recorded as ITSELF. W3b: the owner's web UI sends `owner: true`
          // (like an owner comment) — in REQUIRED mode that asks the owner's proof (the web repeats with the grant) and the
          // opener keeps the owner's name; legacy is untouched (no gate, the typed name).
          const { threadOpenKnown } = await import('./delivery/request-deps')
          const opened = await threadOpenKnown(body, ref, (pieceKey, move) => ownerGate(pieceKey, move))
          if (opened.denied) return json(opened.denied.body, opened.denied.status)
          const openKnown = opened.known
          const threadAuthor = await authorField(body.author ?? 'owner', 'thread:open', openKnown)
          if (!threadAuthor.ok) return json(threadAuthor.reply.body, threadAuthor.reply.status)
          const res = await th.openThread(ref, {
            title: String(body.title ?? ''), openedBy: threadAuthor.value,
            ...(kind ? { kind } : {}),
            ...(typeof body.subtaskId === 'string' && body.subtaskId ? { subtaskId: body.subtaskId } : {}),
          })
          if (res.ok) return json({ ok: true, thread: res.thread })
          return json({ ok: false, reason: res.reason, message: res.message }, res.reason === 'no_such_task' ? 404 : 422)
        }
        if (action === 'send') {
          // The send records an owner-role comment (`task-threads.ts`): only the owner principal may speak as the person.
          // A request carrying a session is refused below (`session_fanout`) whatever this answers.
          if (body.session === undefined) {
            const denied = await ownerGate(ref, 'thread:send')
            if (denied) return json(denied.body, denied.status)
          }
          const { fleetLang } = await import('./sessions/fleet-web')
          const { sanitizeCommentAttachments } = await import('@agentistics/core')
          const { resolveAttachmentRead } = await import('./sessions/attachment-web')
          const attachments = sanitizeCommentAttachments(body.attachments, resolveAttachmentRead)
          const { isCommentKind } = await import('@agentistics/core')
          const sendAuthor = await authorField(body.author ?? 'owner', 'thread:send', 'keep') // the owner gate above already ran
          if (!sendAuthor.ok) return json(sendAuthor.reply.body, sendAuthor.reply.status)
          const res = await th.sendFromThread(ref, threadId, {
            body: String(body.body ?? ''), author: sendAuthor.value,
            ...(isCommentKind(body.kind) ? { kind: body.kind } : {}),
            ...(attachments.length ? { attachments } : {}),
            fromSession: body.session !== undefined,
          }, fleetLang(url.searchParams.get('lang')))
          if (res.ok) return json(res)
          const status = res.reason === 'no_such_task' || res.reason === 'no_such_thread' ? 404 : res.reason === 'session_fanout' ? 403 : 400
          return json(res, status)
        }
        if (action === 'resolve' || action === 'reopen' || action === 'mute' || action === 'unmute' || action === 'rename') {
          const ok = await th.threadAction(ref, threadId, action, {
            ...(typeof body.sessionId === 'string' ? { sessionId: body.sessionId } : {}),
            ...(typeof body.title === 'string' ? { title: body.title } : {}),
          })
          return json({ ok }, ok ? 200 : 404)
        }
        return json({ ok: false, reason: 'unknown_action' }, 400)
      }
      if (verb === 'sessions') {
        if (typeof body.detach === 'string') {
          return json({ ok: await mod.detachSession(body.detach) })
        }
        // A HISTORICAL conversation — in the consolidate store, with no registry row — is filed by
        // its `conversationId` instead of a `sessionId`; the two are different DOORS into one job
        // (`attachConversation` vs `attachSession`), never both at once.
        if (typeof body.conversationId === 'string' && body.conversationId.trim()) {
          if (typeof body.sessionId === 'string' && body.sessionId) {
            return json({ ok: false, reason: 'session_or_conversation' }, 400)
          }
          const filed = await mod.attachConversation(ref, body.conversationId, {
            ...(typeof body.subtaskId === 'string' && body.subtaskId ? { subtaskId: body.subtaskId } : {}),
            ...(typeof body.harness === 'string' && body.harness ? { harness: body.harness } : {}),
            ...(typeof body.note === 'string' && body.note ? { note: body.note } : {}),
          })
          if (filed.ok) return json(filed)
          // `no_such_conversation` and `conversation_in_fleet` are 422 like `blocked`: the request
          // names real things and asks for something this door cannot do (there is nothing to price,
          // or there is a session to file instead — the answer carries its id). The shared target
          // refusals keep exactly the statuses `attachSession` gives them.
          return json(
            {
              ok: false, reason: filed.reason,
              ...(filed.blockedBy ? { blockedBy: filed.blockedBy } : {}),
              ...(filed.sessionId ? { sessionId: filed.sessionId } : {}),
            },
            filed.reason === 'blocked' || filed.reason === 'subtask_in_group'
              || filed.reason === 'no_such_conversation' || filed.reason === 'conversation_in_fleet'
              ? 422 : 404,
          )
        }
        // `subtaskId` files it under a SUBTASK of this delivery instead of under the delivery
        // itself — a move, never an addition. `task-attach.ts` holds the exclusivity; a subtask
        // belonging to another task is refused there, not repaired.
        const result = await mod.attachSession(ref, String(body.sessionId ?? ''),
          typeof body.subtaskId === 'string' && body.subtaskId
            ? { subtaskId: body.subtaskId }
            : {})
        if (result.ok) return json({ ok: true, ...(result.movedFrom ? { movedFrom: result.movedFrom } : {}) })
        // `blocked` and `subtask_in_group` are both 422, the same status `markTask`'s own
        // `blocked_needs_reason` answers with — each names a piece of work this request cannot do,
        // not a resource that is missing (the target subtask is a real, existing MEMBER of a group,
        // §F.1 — it is simply never allowed to hold a session). Everything else stays 404: the ref,
        // the session or the subtask named nothing.
        return json(
          { ok: false, reason: result.reason, ...(result.message ? { message: result.message } : {}), ...(result.blockedBy ? { blockedBy: result.blockedBy } : {}) },
          result.reason === 'blocked' || result.reason === 'subtask_in_group' || result.reason === 'leader_only' ? 422 : 404,
        )
      }
      if (verb === 'links') {
        if (typeof body.remove === 'string') {
          return json({ ok: await mod.removeLink(ref, body.remove) })
        }
        const ok = await mod.addLink(ref, {
          url: String(body.url ?? ''),
          ...(typeof body.label === 'string' ? { label: body.label } : {}),
          ...(typeof body.kind === 'string' ? { kind: body.kind } : {}),
        })
        return json({ ok }, ok ? 200 : 400)
      }
      if (verb === 'subtasks') {
        if (typeof body.id === 'string') {
          // r7 (re-QA r5 F4): the path's task must be the subtask's own.
          const pathCheck = await mod.subtaskPathCheck(ref, body.id)
          if (pathCheck !== 'ok') return json({ ok: false, reason: pathCheck === 'wrong_task' ? 'subtask_not_in_task' : 'no_such_task', message: pathCheck === 'wrong_task' ? `subtask ${body.id} does not belong to task ${ref}` : `task ${ref} does not exist` }, pathCheck === 'wrong_task' ? 422 : 404)
          if (body.dismissPlaceholder === true) {
            // B4/r5: the placeholder-only door (the MCP and CLI use it too). The accepted-member rule runs FIRST, in the one request door `removeSubtaskRequest`
            // (a header owner is never proof for an accepted piece); a placeholder is dismissed by its leader or the owner, never a general remove.
            const [{ removeSubtaskRequest }, { verifySessionIdentity }, { readOwnerProofMode }, { browserFactsOf }, gateMod] = await Promise.all([
              import('./delivery/web'), import('./sessions/session-identity'), import('./delivery/owner-mode'), import('./delivery/browser-facts'), import('./vault/gate'),
            ])
            const browser = browserFactsOf(req, server.requestIP(req)?.address ?? null, { host: url.host, allowlist: ALLOWED_ORIGINS, dev: !SERVE_STATIC })
            const reply = await removeSubtaskRequest(body.id, body, guardCtx, {
              remove: async (sid, ctx) => { const out = await mod.dismissPlaceholder(sid, ctx); return out.ok ? true : out },
              principalDeps: {
                verify: (id, token) => verifySessionIdentity(id, token), mode: readOwnerProofMode, browser,
                consumeGrant: (token, scope) => gateMod.consumeDeliveryGrant(token, { session: 'http:local', loopback: browser.loopbackPeer }, scope),
              },
              legacyOwnerGate: async () => { const denied = await ownerGate(body.id as string, 'subtask:dismiss'); return denied ? { status: denied.status, body: denied.body } : null },
            })
            const missing = reply.status === 422 && (reply.body as { reason?: string }).reason === 'no_such_subtask'
            return json(reply.body, missing ? 404 : reply.status)
          }
          if (body.remove === true) {
            // B4/r4: placeholder → leader or owner; an ACCEPTED member → only an owner proof that is not a browser header; one door, `removeSubtaskRequest`.
            const [{ removeSubtaskRequest }, { verifySessionIdentity }, { readOwnerProofMode }, { browserFactsOf }, gateMod] = await Promise.all([
              import('./delivery/web'), import('./sessions/session-identity'), import('./delivery/owner-mode'), import('./delivery/browser-facts'), import('./vault/gate'),
            ])
            const browser = browserFactsOf(req, server.requestIP(req)?.address ?? null, { host: url.host, allowlist: ALLOWED_ORIGINS, dev: !SERVE_STATIC })
            const reply = await removeSubtaskRequest(body.id, body, guardCtx, {
              remove: (sid, ctx) => mod.removeSubtask(sid, ctx),
              principalDeps: {
                verify: (id, token) => verifySessionIdentity(id, token), mode: readOwnerProofMode, browser,
                consumeGrant: (token, scope) => gateMod.consumeDeliveryGrant(token, { session: 'http:local', loopback: browser.loopbackPeer }, scope),
              },
              legacyOwnerGate: async () => { const denied = await ownerGate(body.id as string, 'subtask:dismiss'); return denied ? { status: denied.status, body: denied.body } : null },
            })
            return json(reply.body, reply.status)
          }
          // A bare `{id, done}` is the tick; anything else is a column edit. Both land on
          // `patchSubtask`, which derives `done` from `status` so the two cannot disagree.
          // `done_needs_session`/`invalid_group`/`subtask_has_sessions`/`group_field_conflict` are
          // 422, the same shape `sessions`'s `blocked` answers with above — each names a piece of
          // work this request cannot do, not a resource that is missing. `no_such_subtask` stays
          // 404: the id named nothing.
          if (typeof body.done === 'boolean' && Object.keys(body).filter(k => k !== 'session').length === 2) {
            const result = await mod.setSubtaskDone(body.id, body.done, guardCtx, !!sessionClaim && typeof sessionClaim === 'object' && typeof sessionClaim.id === 'string')
            return json(result, result.ok ? 200 : 'guard' in result ? result.guard.status : (result.message === 'done_needs_session' || result.message === 'criteria_open' || result.message === 'criteria_unverified' ? 422 : 404))
          }
          // A staged session draft (t-918cc82233): `null` clears, an object is validated HERE before
          // the write — a malformed one (no prompt, a relative cwd) is refused outright (400) rather
          // than silently dropped, which would look on screen like the save had succeeded.
          let stagedSessionPatch: import('./sessions/task-model').Subtask['stagedSession'] | null | undefined
          if (body.stagedSession === null) {
            stagedSessionPatch = null
          } else if (body.stagedSession !== undefined) {
            const { normalizeStagedSession } = await import('@agentistics/core')
            const normalized = normalizeStagedSession(body.stagedSession)
            if (!normalized) return json({ error: 'bad_staged_session' }, 400)
            stagedSessionPatch = normalized
          }
          const result = await mod.patchSubtask(body.id, {
            ...(typeof body.title === 'string' ? { title: body.title } : {}),
            ...(typeof body.status === 'string' ? { status: body.status as never } : {}),
            ...(typeof body.dueDate === 'string' ? { dueDate: body.dueDate } : {}),
            ...(typeof body.reason === 'string' ? { reason: body.reason } : {}),
            // CHAT.TAREFA-ALTERNAR: settling a composer request's priority. An unknown word is ignored, never coerced.
            ...(['urgent', 'high', 'medium', 'low'].includes(body.priority as string) ? { priority: body.priority as 'urgent' | 'high' | 'medium' | 'low' } : {}),
            ...(sessionClaim && typeof sessionClaim === 'object' && typeof sessionClaim.id === 'string' ? { bySession: true } : {}),
            ...(typeof body.startDate === 'string' ? { startDate: body.startDate } : {}),
            ...(typeof body.sessionId === 'string' ? { sessionId: body.sessionId } : {}),
            ...(typeof body.notes === 'string' ? { notes: body.notes } : {}),
            // A subtask blocked by ANOTHER subtask, of the same delivery — see `task-attach.ts`.
            // `patchSubtask` sanitizes it against the real sibling list; a bare array here would
            // let a caller name a subtask outside this task and have it silently do nothing later.
            ...(Array.isArray(body.blockedBy)
              ? { blockedBy: body.blockedBy.filter((x): x is string => typeof x === 'string') }
              : {}),
            // SUPERSEDED (§F) — kept only so the §B-era UI keeps working. `null` is the CLEAR and
            // is matched explicitly: an omitted `groupId` leaves the column alone, a null removes it.
            ...(typeof body.groupId === 'string'
              ? { groupId: body.groupId }
              : body.groupId === null ? { groupId: null } : {}),
            // Join/leave a group (§F.1). `patchSubtask` validates the reference server-side
            // (`invalid_group`, 422) — this is pass-through, not a second copy of that rule.
            ...(typeof body.parentGroupId === 'string'
              ? { parentGroupId: body.parentGroupId }
              : body.parentGroupId === null ? { parentGroupId: null } : {}),
            ...(stagedSessionPatch !== undefined ? { stagedSession: stagedSessionPatch } : {}),
          }, guardCtx)
          return json(
            // OVERDUE.REACAO: the refusal code travels with the sentence that says what to send.
            !result.ok && result.message === 'overdue_needs_reason' ? { ...result, code: result.message, sentence: await overdueRefusalSentence() } : result,
            result.ok
              ? 200
              // ENTREGA.GARANTIDA S2a: the store's guard refused (or could not take its locks) — its own status (422 / 409).
              : 'guard' in result ? result.guard.status
              // `unknown_status` is 400, the same class `bad_status` is at the task level above —
              // the request never named a real status. Everything else here names a piece of work
              // the request cannot do, not a resource that is missing, hence 422; `no_such_subtask`
              // alone stays 404.
              : result.message === 'unknown_status' ? 400
              : (result.message === 'done_needs_session' || result.message === 'invalid_group'
                  || result.message === 'subtask_has_sessions'
                  || result.message === 'group_field_conflict'
                  || result.message === 'subtask_in_group' || result.message === 'overdue_needs_reason'
                  || result.message === 'criteria_open' || result.message === 'criteria_unverified'
                ? 422
                : 404),
          )
        }
        // `isGroup: true` creates a GROUP (§F.1) instead of an ordinary subtask — decided only at
        // creation, `addSubtask` never offers a way to change it afterwards. The new id travels
        // back so a caller minting a group (rather than an ordinary subtask) can join members to
        // it in the same flow — a bare `{ ok }` gave the "create a group with…" gesture nothing to
        // join against.
        const made = await mod.addSubtaskDetailed(ref, String(body.title ?? ''), {
          ...(body.isGroup === true ? { isGroup: true } : {}),
          ...(typeof body.dueDate === 'string' ? { dueDate: body.dueDate } : {}),
          ...(sessionClaim && typeof sessionClaim === 'object' && typeof sessionClaim.id === 'string' ? { bySession: true } : {}),
        })
        const { estimatedDueNotice } = await import('./sessions/task-estimated-due')
        return json({ ok: made !== null, id: made?.id ?? null, ...(made?.dueEstimated && made.dueDate ? estimatedDueNotice(made.dueDate) : {}) }, made !== null ? 200 : 400)
      }
      if (verb === 'claim') {
        // `release: true` gives it back; anything else takes it. One verb, because a caller holding
        // a task reference thinks in terms of "mine / not mine", not two endpoints.
        // S0d re-QA N3: `by` may not CLAIM the owner or the engine — it is the real principal or refused.
        const who = isReservedActor(body.by) ? await requestPrincipal(body, 'claim') : { ok: true as const, principal: { kind: 'unattributed' as const } }
        if (!who.ok) return json(who.reply.body, who.reply.status)
        const holder = reservedNameAs(body.by, who.principal, 'refuse')
        if (!holder.ok) return json(holder.body, holder.status)
        if (body.release === true) {
          const out = await mod.releaseTask({
            ref, by: holder.value, ...(body.force === true ? { force: true } : {}),
          })
          return json(out, out.ok ? 200 : 409)
        }
        const out = await mod.claimTask({
          ref,
          by: holder.value,
          ...(typeof body.leaseMs === 'number' ? { leaseMs: body.leaseMs } : {}),
          ...(typeof body.sessionId === 'string' ? { sessionId: body.sessionId } : {}),
          ...(typeof body.note === 'string' ? { note: body.note } : {}),
          ...(body.takeover === true ? { takeover: true } : {}),
        })
        // 409, not 400: the request was well formed and somebody else has it — the one status a
        // caller can act on by waiting.
        return json(out, out.ok ? 200 : out.reason === 'no_such_task' ? 404 : 409)
      }
      if (verb === 'move') {
        const index = Number(body.index)
        if (!Number.isFinite(index)) return json({ error: 'bad_index' }, 400)
        const out = await mod.moveTask({
          ref, index,
          ...(typeof body.actor === 'string' ? { actor: body.actor } : {}),
        })
        return json(out, out.ok ? 200 : 404)
      }
      const FIELDS = ['title', 'detail', 'priority', 'type', 'dueDate', 'startDate', 'repo'] as const
      if (FIELDS.some(f => typeof body[f] === 'string') || Array.isArray(body.labels)) {
        // An unusable repository is refused with a sentence (422), never as the bare 404 a missing task gets.
        if (typeof body.repo === 'string') {
          const { normalizeTaskRepo } = await import('./sessions/task-repo')
          const r = normalizeTaskRepo(body.repo)
          if (!r.ok) return json({ error: 'bad_repo', message: r.reason }, 422)
          // D7: a SESSION never writes a task's repository; the person does, with the owner's single-use vault grant (loopback + Origin).
          const [{ repoEditGate }, { verifySessionIdentity }, gateMod, { vaultHttpSession, loopbackRequest }, { vaultLang }] = await Promise.all([
            import('./sessions/task-repo-gate'), import('./sessions/session-identity'), import('./vault/gate'), import('./vault/http'), import('./vault/service'),
          ])
          const loopback = loopbackRequest(req, server.requestIP(req)?.address ?? null, { requireOrigin: true })
          const refused = await repoEditGate({
            body, ref, verify: verifySessionIdentity, grant: req.headers.get('x-agentop-owner-grant'),
            consume: (token, scope) => gateMod.consumeDeliveryGrant(token, { session: vaultHttpSession('local'), loopback }, scope),
            proofAvailable: () => gateMod.ownerProofAvailable(), lang: vaultLang() === 'pt' ? 'pt' : 'en',
          })
          if (refused) return json(refused.body, refused.status)
        }
        const estimateReport: { estimatedDue?: string; refused?: 'overdue_needs_reason' } = {}
        const ok = await mod.editTask(ref, {
          ...Object.fromEntries(FIELDS.filter(f => typeof body[f] === 'string').map(f => [f, body[f] as string])),
          ...(typeof body.reason === 'string' ? { reason: body.reason } : {}),
          ...(Array.isArray(body.labels)
            ? { labels: body.labels.filter((v): v is string => typeof v === 'string') }
            : {}),
          ...(typeof body.actor === 'string' ? { actor: body.actor } : {}),
          ...(sessionClaim && typeof sessionClaim === 'object' && typeof sessionClaim.id === 'string' ? { bySession: true } : {}),
        }, estimateReport)
        const { estimatedDueNotice } = await import('./sessions/task-estimated-due')
        // OVERDUE.REACAO: an overdue task's due day moves only with a written `reason` — a sentence, 422, never the bare 404.
        if (estimateReport.refused) {
          const sentence = await overdueRefusalSentence()
          return json({ ok: false, error: estimateReport.refused, code: estimateReport.refused, sentence, message: sentence }, 422)
        }
        return json({ ok, ...(estimateReport.estimatedDue ? estimatedDueNotice(estimateReport.estimatedDue) : {}) }, ok ? 200 : 404)
      }
      // Blockers ALONE. With a `status` beside them the two belong to one move — "this is blocked,
      // and here is what by" — and answering it here would set the blockers and silently drop the
      // status, which is what happened: the task kept its old column and the caller was told ok.
      if (Array.isArray(body.blockedBy) && typeof body.status !== 'string') {
        const ok = await mod.setBlockedBy(ref, body.blockedBy.filter((v): v is string => typeof v === 'string'))
        return json({ ok }, ok ? 200 : 404)
      }
      // The status VOCABULARY is a dynamic list now (`TaskBook.statuses`), not a closed type the
      // route can check against a constant — `markTask` itself validates `to` against the board's
      // own list and answers `unknown_status` when it names nothing (see its own note).
      const to = typeof body.status === 'string' && body.status.trim() ? body.status : null
      if (!to) return json({ error: 'bad_status' }, 400)
      const out = await mod.markTask(
        ref, to,
        typeof body.actor === 'string' ? body.actor : undefined,
        {
          ...(body.allowOpenSubtasks === true ? { allowOpenSubtasks: true } : {}),
          ...(typeof body.reason === 'string' ? { reason: body.reason } : {}),
          ...(Array.isArray(body.blockedBy)
            ? { blockedBy: body.blockedBy.filter((v): v is string => typeof v === 'string') }
            : {}),
          guard: guardCtx,
          ...(sessionClaim && typeof sessionClaim === 'object' && typeof sessionClaim.id === 'string' ? { bySession: true } : {}),
        },
      )
      // 400, not 404: `unknown_status` is the same class of error `bad_status` above already is —
      // the request never named a real status, which is caught here rather than at the route only
      // because the CLI and the MCP call `markTask` directly and must be bound by it too.
      // `blocked_needs_reason`/`done_needs_session` are 422: the task exists and the move is
      // understood — it is missing the one thing that status cannot be recorded without. A 4xx a
      // caller can act on, with a code that says so.
      return json(out, out.ok ? 200
        : out.guard ? out.guard.status
        : out.message === 'unknown_status' ? 400
        : (out.message === 'blocked_needs_reason' || out.message === 'done_needs_session' || out.message === 'open_subtasks' || out.message === 'criteria_open' || out.message === 'criteria_unverified') ? 422 : 404)
    }

    /**
     * The RAW fleet snapshot, in the cockpit's own shape.
     *
     * `/api/fleet` answers the browser's `FleetRow`, which is deliberately narrower. This is for the
     * other agentop processes — the cockpit and the one-shot commands — so they can read the
     * snapshot of the poller that has MEMORY instead of building a second one that disagrees with
     * it. See `shared-snapshot.ts`. Guarded by the `/api/fleet` prefix already registered in
     * `capability-guard.ts`, like every other route here.
     */
    if (url.pathname === '/api/fleet/snapshot' && req.method === 'GET') {
      const { readRawFleetSnapshot } = await import('./cli-start')
      return new Response(JSON.stringify(await readRawFleetSnapshot()), {
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      })
    }

    if (url.pathname === '/api/fleet' && req.method === 'GET') {
      const { readFleetBody, readCompactFleet, readFleetLinks, fleetLang } = await import('./sessions/fleet-web')
      // The ARRANGEMENT is opt-in: a caller that sends `view=1` gets the fleet grouped, ordered and
      // filtered the way the cockpit would (`fleet-arrange.ts`); everyone else gets the flat list
      // they already read, and pays nothing for a grouping they do not draw. The body is the hub
      // snapshot's, built once per poll however many readers ask (PERF.SLOW, `readFleetBody`).
      const lang = fleetLang(url.searchParams.get('lang'))
      const format = url.searchParams.get('format')
      const body = format === 'compact-v1'
        ? JSON.stringify(await readCompactFleet(lang, readFleetView(url), url.searchParams.has('closed') ? (await import('./sessions/fleet-events')).readClosedLimit(url.searchParams.get('closed')) : 0))
        : format === 'links-v1' ? JSON.stringify(await readFleetLinks(lang))
        : await readFleetBody(lang, readFleetView(url))
      return new Response(body, {
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      })
    }

    const handoffPanel = url.pathname.match(/^\/api\/sessions\/([^/]+)\/handoff-panel$/)
    if (handoffPanel && req.method === 'GET') {
      const { readHandoffPanel, fleetLang } = await import('./sessions/fleet-web')
      const extra = url.searchParams.get('extraPercent')
      const out = await readHandoffPanel(fleetLang(url.searchParams.get('lang')), decodeURIComponent(handoffPanel[1]!), extra !== null && extra.trim() !== '' ? Number(extra) : undefined)
      const { handoffPanelResponse } = await import('./sessions/handoff-panel-response')
      return handoffPanelResponse(out, CORS_HEADERS)
    }

    // Explain the handoff recommendation for one leader. This is intentionally a read-only,
    // session-specific route; the eventual modal can use it without rebuilding the whole fleet.
    const handoffWhy = url.pathname.match(/^\/api\/sessions\/([^/]+)\/handoff-why$/)
    if (handoffWhy && req.method === 'GET') {
      const id = decodeURIComponent(handoffWhy[1]!)
      const { readHandoffWhy, fleetLang } = await import('./sessions/fleet-web')
      const out = await readHandoffWhy(fleetLang(url.searchParams.get('lang')), id)
      return new Response(JSON.stringify(out ?? { error: 'not_found' }), {
        status: out ? 200 : 404,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      })
    }

    // The same list PUSHED (ENGINE.MAP 09 §6): a `snapshot` of the requested view (every live row and
    // the `closed` most recent closed ones), then `delta` events — row upserts/removes and changed
    // fields — on every tick of the server's ONE poller (`session-hub.ts`). Protocol: `fleet-events.ts`.
    // 503 past the stream cap: the client keeps polling `/api/fleet`. Named localChat in the
    // capability table; external process rows are removed at the shared hub boundary.
    if (url.pathname === '/api/fleet/events' && req.method === 'GET') {
      const { openFleetEvents, fleetLang } = await import('./sessions/fleet-web')
      const { readClosedLimit } = await import('./sessions/fleet-events')
      const res = await openFleetEvents(
        fleetLang(url.searchParams.get('lang')),
        readFleetView(url),
        readClosedLimit(url.searchParams.get('closed')),
        req.signal,
      )
      if (!res) {
        return new Response(JSON.stringify({ error: 'too_many_streams' }), {
          status: 503,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      for (const [k, v] of Object.entries(CORS_HEADERS)) res.headers.set(k, v)
      return res
    }

    // What holds a session right now. The hold lives in the engine and only THIS process holds it, so a one-shot CLI
    // (`agentop session kill|retire`) and the MCP ask here. No engine, or an engine without holds, answers
    // `available: false` — nothing can hold a session there.
    if (url.pathname === '/api/fleet/holds' && req.method === 'GET') {
      const { fleetHoldsBody } = await import('./sessions/hold-state-web')
      return new Response(JSON.stringify(await fleetHoldsBody(url.searchParams.get('session'))), {
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      })
    }

    // Older CLOSED rows, paged most recent first — what the events stream does not re-send (P-13).
    if (url.pathname === '/api/fleet/closed' && req.method === 'GET') {
      const { readClosedFleet, fleetLang } = await import('./sessions/fleet-web')
      const { readClosedLimit } = await import('./sessions/fleet-events')
      const offset = Math.max(0, Math.floor(Number(url.searchParams.get('offset') ?? 0)) || 0)
      const page = await readClosedFleet(
        fleetLang(url.searchParams.get('lang')),
        offset,
        readClosedLimit(url.searchParams.get('limit')),
      )
      return new Response(JSON.stringify(page), {
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      })
    }

    if (url.pathname === '/api/fleet/act' && req.method === 'POST') {
      try {
        const { runFleetAction, fleetLang } = await import('./sessions/fleet-web')
        const body = await readJsonLimited<FleetActionRequest>(req, LIMITS.bodyBytes)
        if (!body.ok) {
          return new Response(JSON.stringify({ ok: false, message: 'bad_request' }), {
            status: 400,
            headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
          })
        }
        // The route is chat (`localChat`); the verbs that open a terminal or write the board are not.
        const actionBody = body.value as { action?: unknown; asTask?: unknown; text?: unknown } | null
        const verbNeeds = actionBody?.action === 'prompt' && actionBody.asTask !== undefined
          ? 'localShell' : fleetActNeeds(actionBody?.action)
        // The owner's chat switch (chat-gate.ts): the verbs that open, resume, fork or send are refused while it is off.
        if (fleetActNeedsChat(actionBody?.action, actionBody?.text) &&!chatAllowed(CAPS.localChat, (await readPreferences()).chatEnabled)) {
          return chatDisabledResponse(CORS_HEADERS)
        }
        const verbDenied = verbNeeds ? capabilityDenied(verbNeeds) : null
        if (verbDenied) {
          void writeAudit({ action: 'capability.denied', ip: clientIp, meta: { path: url.pathname, capability: verbNeeds } })
          return new Response(verbDenied.body, { status: verbDenied.status, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } })
        }
        // PLAN.ACCOUNTS D3: a reopen by a VERIFIED agent is held to the account rule; overwritten here.
        const { markCallerVerified } = await import('./sessions/session-roles')
        const { verifySessionIdentity } = await import('./sessions/session-identity')
        await markCallerVerified(body.value, verifySessionIdentity)
        if (!CAPS.localShell) {
          const action = body.value.action
          const ids = action === 'broadcast' ? (Array.isArray(body.value.ids) ? body.value.ids : []) : [body.value.id]
          if (!['resume', 'reopenFell', 'fork'].includes(action)) {
            const { resolveBackend } = await import('./sessions')
            const backend = await resolveBackend()
            await backend.list()
            if (ids.some(id => typeof id === 'string' && (backend.isStructured?.(id) !== true || backend.requireStructured?.(id) !== true))) {
              const denied = capabilityDenied('localShell')!
              return new Response(denied.body, { status: denied.status, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } })
            }
          }
        }
        // A `kill` that arrives here is the person's (or a leader's) own end of the session.
        const out = await runFleetAction(fleetLang(url.searchParams.get('lang')), body.value, 'final', { localShell: CAPS.localShell })
        // An account refusal (reopen, group reopen, external continuation) keeps its status.
        const { spawnAccountStatus } = await import('./sessions/spawn-account')
        return new Response(JSON.stringify(out), {
          status: out.code ? spawnAccountStatus(out.code) : 200,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        return new Response(JSON.stringify({ ok: false, ...safe.body }), {
          status: safe.status ?? 500,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    // What it takes to ATTACH to one session — the argv and the real detach key, never the act
    // itself. A client with a terminal of its own (the VS Code extension's integrated terminal, a
    // shell) runs it; the browser has the row's `attachCommand` to copy instead. `null` from the
    // host means this machine cannot attach to that row at all, which is a 404 and not an empty
    // ticket: a client handed an empty argv would open a terminal that does nothing.
    if (url.pathname === '/api/fleet/attach' && req.method === 'GET') {
      const id = url.searchParams.get('id')
      if (!id) {
        return new Response(JSON.stringify({ error: 'bad_request' }), {
          status: 400,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      const { readAttachTicket, fleetLang } = await import('./sessions/fleet-web')
      const ticket = await readAttachTicket(fleetLang(url.searchParams.get('lang')), id)
      if (!ticket) {
        return new Response(JSON.stringify({ error: 'not_found' }), {
          status: 404,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      return new Response(JSON.stringify(ticket), {
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      })
    }

    // The wizard, as data: which harnesses this machine can START, where a session could start, and
    // the tasks that already exist. A GET because it asks a question and changes nothing — the
    // project search is a `q` on it, so a client can re-ask as the user types.
    if (url.pathname === '/api/fleet/harness-models' && req.method === 'GET') {
      const { HARNESS_ORDER } = await import('@agentistics/core')
      const harness = url.searchParams.get('harness')
      const account = url.searchParams.get('account') || undefined
      if (!harness || !HARNESS_ORDER.includes(harness as typeof HARNESS_ORDER[number])) return json({ error: 'unknown_harness' }, 400)
      const { accountModelCatalog, AccountCatalogError } = await import('./model-catalog')
      try {
        const { foldAliases } = await import('@agentistics/core')
        const { chatDefaultModel } = await import('./chat-drivers')
        const catalog = await accountModelCatalog(harness as typeof HARNESS_ORDER[number], account)
        return json({ harness, ...catalog, models: foldAliases(harness, catalog.models, await chatDefaultModel(harness as typeof HARNESS_ORDER[number])) })
      } catch (error) {
        if (!(error instanceof AccountCatalogError)) throw error
        return json({ error: error.code }, error.code === 'account_signed_out' ? 409 : 400)
      }
    }
    if (url.pathname === '/api/fleet/new' && req.method === 'GET') {
      const requestedAccount = url.searchParams.get('account')
      if (requestedAccount) {
        const { HARNESS_ORDER } = await import('@agentistics/core')
        const harness = url.searchParams.get('harness')
        if (!harness || !HARNESS_ORDER.includes(harness as typeof HARNESS_ORDER[number])) return json({ error: 'unknown_harness' }, 400)
        const { checkCatalogAccount, AccountCatalogError } = await import('./model-catalog')
        try {
          await checkCatalogAccount(harness as typeof HARNESS_ORDER[number], requestedAccount)
        } catch (error) {
          if (!(error instanceof AccountCatalogError)) throw error
          return json({ error: error.code }, error.code === 'account_signed_out' ? 409 : 400)
        }
      }
      const { readNewOptions, fleetLang } = await import('./sessions/fleet-web')
      const out = await readNewOptions(
        fleetLang(url.searchParams.get('lang')),
        url.searchParams.get('q') ?? '',
        url.searchParams.get('disk') ?? undefined,
        url.searchParams.get('account') ?? undefined,
        url.searchParams.get('harness') ?? undefined,
      )
      return new Response(JSON.stringify(out), {
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      })
    }

    // The skills the assistant in this session can be asked to run. Guarded by the `/api/fleet`
    // PREFIX already registered in `capability-guard.ts` — a new fleet route is guarded by having
    // been ADDED, never by remembering a second table.
    if (url.pathname === '/api/fleet/skills' && req.method === 'GET') {
      const id = url.searchParams.get('id')
      if (!id) {
        return new Response(JSON.stringify({ error: 'bad_request' }), {
          status: 400, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      const { readFleetSkills, fleetLang } = await import('./sessions/fleet-web')
      const out = await readFleetSkills(fleetLang(url.searchParams.get('lang')), id)
      return new Response(JSON.stringify(out), {
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      })
    }

    // The repository's pull requests, read through `gh` in the SESSION's directory. A READ: no
    // route here opens, merges or comments on anything.
    // What only the conversation's own transcript can answer — today, how many times it has been
    // compacted. Guarded by the `/api/fleet` PREFIX already registered in `capability-guard.ts`.
    if (url.pathname === '/api/fleet/conversation' && req.method === 'GET') {
      const id = url.searchParams.get('id')
      if (!id) {
        return new Response(JSON.stringify({ unavailable: 'bad_request' }), {
          status: 400, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      const { readConversationFacts, fleetLang } = await import('./sessions/fleet-web')
      const out = await readConversationFacts(fleetLang(url.searchParams.get('lang')), id)
      return new Response(JSON.stringify(out), {
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      })
    }

    if (url.pathname === '/api/fleet/prs' && req.method === 'GET') {
      const id = url.searchParams.get('id')
      if (!id) {
        return new Response(JSON.stringify({ pulls: [], unavailable: 'no-repo' }), {
          status: 400, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      const { readFleetPullRequests, fleetLang } = await import('./sessions/fleet-web')
      const out = await readFleetPullRequests(fleetLang(url.searchParams.get('lang')), id)
      return new Response(JSON.stringify(out), {
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      })
    }

    // ONE skill's own text. The request names a SKILL, never a path — see `readFleetSkillBody`.
    if (url.pathname === '/api/fleet/skill' && req.method === 'GET') {
      const id = url.searchParams.get('id')
      const name = url.searchParams.get('name')
      if (!id || !name) {
        return new Response(JSON.stringify({ ok: false, message: 'bad_request' }), {
          status: 400, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      const { readFleetSkillBody, fleetLang } = await import('./sessions/fleet-web')
      const out = await readFleetSkillBody(fleetLang(url.searchParams.get('lang')), id, name)
      return new Response(JSON.stringify(out), {
        status: out.ok ? 200 : 404,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      })
    }

    // Start one. The most powerful thing on this route table: it spawns a billable coding assistant,
    // with a prompt, in a directory the request names — see the header of `runFleetSpawn` for why
    // this one call reads a directory from the body when `resume` refuses to, and `fleet-spawn.ts`
    // for every check made on it. localChat permits the request; localShell=false requires a
    // structured route all the way through start and recovery.
    // A NAY conversation: a managed `claude` session in Nay's own directory, filed under the "Nay"
    // group (`sessions/nay-web.ts`). It rides the named `localChat` guard like every chat start, and
    // it is also the chat — so the user's chat switch (`chat-gate.ts`) must be on too.
    // CONTA.TROCA — move a session to another account of its harness (`sessions/account-switch-web.ts`).
    if (url.pathname === '/api/fleet/switch-account') {
      const { handleAccountSwitchRoute } = await import('./sessions/account-switch-web')
      const res = await handleAccountSwitchRoute(req, url, CORS_HEADERS)
      if (res) return res
    }
    if (url.pathname === '/api/fleet/nay' && req.method === 'POST') {
      if (!chatAllowed(CAPS.localChat, (await readPreferences()).chatEnabled)) return chatDisabledResponse(CORS_HEADERS)
      try {
        const { fleetLang } = await import('./sessions/fleet-web')
        const { startNaySession, defaultNayDeps } = await import('./sessions/nay-web')
        const { spawnAccountStatus } = await import('./sessions/spawn-account')
        // The create picker's choice, if any. Shape-checked by `planNayLaunch`; an absent body reads as
        // "use the Settings -> Chat defaults".
        const read = await readJsonLimited<Record<string, unknown> | null>(req, 4096).catch(() => null)
        const body = read && read.ok && read.value && typeof read.value === 'object' ? read.value : null
        // PLAN.ACCOUNTS D3: a Nay conversation started by a VERIFIED agent carries that identity, so
        // it meets the same account rule as `/api/fleet/new` — never the owner's.
        const { markCallerVerified } = await import('./sessions/session-roles')
        const { verifySessionIdentity } = await import('./sessions/session-identity')
        const proof: { session?: unknown; callerVerified?: unknown } = { session: body?.session }
        const callerVerified = await markCallerVerified(proof, verifySessionIdentity)
        const out = await startNaySession(fleetLang(url.searchParams.get('lang')), defaultNayDeps(PORT), {
          harness: body?.harness, model: body?.model, effort: body?.effort,
        }, { callerVerified, localShell: CAPS.localShell })
        if (out.code === 'harness_out_of_scope') {
          const refused = harnessOutOfScope(out.harness ?? '')!
          void writeAudit({ action: 'capability.denied', ip: clientIp, meta: { path: url.pathname, kind: 'harness', harness: out.harness ?? '', reason: 'harness_out_of_scope' } })
          return new Response(refused.body, { status: refused.status, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } })
        }
        return new Response(JSON.stringify(out), {
          status: out.code === 'memory_budget' ? 409 : out.code ? spawnAccountStatus(out.code) : 200,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      } catch (err) {
        if (err instanceof Error && err.message.startsWith('chatWorkingDir must be')) {
          const { nayWorkingDirConflict } = await import('./sessions/nay-route-errors')
          return nayWorkingDirConflict(req, (await readPreferences()).chatWorkingDir, CORS_HEADERS)
        }
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        console.error(safe.logLine)
        return new Response(JSON.stringify({ ok: false, ...safe.body }), {
          status: safe.status ?? 500,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    // There is no `/api/fleet/harness-login` any more: "Entrar" opens Usage → Accounts' paste-the-code
    // dialog. A web-born session runs structured (`claude -p`), which has no interactive login and
    // ended at once with an empty screen (CONTAS.LOGIN r4).

    if (url.pathname === '/api/fleet/new' && req.method === 'POST') {
      if (!chatAllowed(CAPS.localChat, (await readPreferences()).chatEnabled)) return chatDisabledResponse(CORS_HEADERS)
      try {
        const { runFleetSpawn, fleetLang } = await import('./sessions/fleet-web')
        const { spawnAccountStatus } = await import('./sessions/spawn-account')
        const body = await readJsonLimited<FleetSpawnBody>(req, LIMITS.bodyBytes)
        if (!body.ok) {
          return new Response(JSON.stringify({ ok: false, message: 'bad_request' }), {
            status: 400,
            headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
          })
        }
        // `parentVerified` is the SERVER's statement, never the wire's: overwrite whatever arrived, then set
        // it only when the body's `session` proof is valid and names the `parent` it claims.
        const spawnBody = body.value as FleetSpawnBody & { session?: { id?: unknown; token?: unknown } }
        // E-PUB-1: the runtime's harness list, before any other work (the edge serves hermes only).
        const outOfScope = harnessOutOfScope(spawnBody.harness)
        if (outOfScope) void writeAudit({ action: 'capability.denied', ip: clientIp, meta: { path: url.pathname, kind: 'harness', harness: String(spawnBody.harness ?? ''), reason: 'harness_out_of_scope' } })
        if (outOfScope) return new Response(outOfScope.body, { status: outOfScope.status, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } })
        const { markParentVerified, markCallerVerified } = await import('./sessions/session-roles')
        const { verifySessionIdentity } = await import('./sessions/session-identity')
        delete spawnBody.bookPassage // only the book host states a passage, never the wire
        await markParentVerified(spawnBody, verifySessionIdentity)
        // PLAN.ACCOUNTS D3: an agent is asking only when the body carries a VALID session proof.
        await markCallerVerified(spawnBody, verifySessionIdentity)
        const out = await runFleetSpawn(fleetLang(url.searchParams.get('lang')), spawnBody, { localShell: CAPS.localShell })
        // A memory-budget refusal is a DISTINCT status, not the plain `ok: false` every other
        // `planFleetSpawn` refusal answers with (an unknown harness, a relative path, …) — 409
        // Conflict, because the request is well-formed and refused only by the state of the machine
        // right now, which a retry with `force: true` or fewer sessions can resolve.
        if (out.code === 'harness_out_of_scope') {
          const refused = harnessOutOfScope(out.harness ?? '')!
          void writeAudit({ action: 'capability.denied', ip: clientIp, meta: { path: url.pathname, kind: 'harness', harness: out.harness ?? '', reason: 'harness_out_of_scope' } })
          return new Response(refused.body, { status: refused.status, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } })
        }
        return new Response(JSON.stringify(out), {
          status: out.code === 'memory_budget' ? 409 : out.code ? spawnAccountStatus(out.code) : 200,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        return new Response(JSON.stringify({ ok: false, ...safe.body }), {
          status: safe.status ?? 500,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    // The live terminal channel: an SSE stream of one session's screen. Read-only (Phase 1). Already
    // gated by `localShell` (capability-guard), so this handler only has
    // to enforce SCOPE — the session must be one this machine manages — and the stream ceiling.
    // One attachment: written to agentop's own directory, its PATH returned for the message. A
    // multipart body rather than JSON, so a 20 MB file is not base64-inflated by a third on the way.
    if (url.pathname === '/api/fleet/attach' && req.method === 'POST') {
      if (!chatAllowed(CAPS.localChat, (await readPreferences()).chatEnabled)) return chatDisabledResponse(CORS_HEADERS)
      try {
        const { storeAttachment, MAX_ATTACHMENT_BYTES } = await import('./sessions/attachment-web')
        const lang = url.searchParams.get('lang') === 'pt' ? 'pt' : 'en'
        const len = Number(req.headers.get('content-length') ?? '0')
        // Refused on the DECLARED length before the body is read: buffering it first is the thing
        // the limit exists to prevent.
        if (Number.isFinite(len) && len > MAX_ATTACHMENT_BYTES * 1.1) {
          return new Response(JSON.stringify({ ok: false, message: 'too_large' }), {
            status: 413,
            headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
          })
        }
        const form = await req.formData()
        const file = form.get('file')
        if (!(file instanceof File)) {
          return new Response(JSON.stringify({ ok: false, message: 'bad_request' }), {
            status: 400,
            headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
          })
        }
        // The session this is attached to, so a `[Image #N]` marker can find the file again when the
        // harness queues the message and substitutes markers for the paths it was given. Absent is
        // fine — the attachment still works, it just cannot be drawn as a thumbnail in that case.
        const attachedTo = typeof form.get('session') === 'string' ? String(form.get('session')) : ''
        const out = await storeAttachment(lang, {
          name: file.name,
          bytes: new Uint8Array(await file.arrayBuffer()),
        }, attachedTo)
        return new Response(JSON.stringify(out), {
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        return new Response(JSON.stringify({ ok: false, ...safe.body }), {
          status: safe.status ?? 500,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    // CHAT.AUDIO-R2: transcribe a stored voice message on the SERVER, for a browser that could not
    // (iOS Safari). Local `whisper` only, bounded in input, time, memory and concurrency (see
    // voice-transcribe-web.ts); absent = `unavailable`, said in words. It has NO gate of its own: it is
    // reached only after the global CSRF/provenance check, the capability guard (`/api/fleet/transcribe`
    // is registered by name, localShell), the auth gate and the Host allowlist.
    // On top of that it takes a JSON body ONLY: a `text/plain` / form POST — the shapes a foreign page
    // can send without a CORS preflight — is refused before anything is read.
    if (url.pathname === '/api/fleet/transcribe' && req.method === 'POST') {
      try {
        const { parseTranscribeRequest, refusalSentence, BUSY_RETRY_AFTER_S } = await import('./sessions/voice-transcribe')
        const json = (body: unknown, status = 200, extra: Record<string, string> = {}) => new Response(JSON.stringify(body), {
          status,
          headers: { ...CORS_HEADERS, ...extra, 'Content-Type': 'application/json' },
        })
        const type = (req.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
        if (type !== 'application/json') {
          return json({ status: 'unavailable', reason: 'bad-request', message: 'This route takes a JSON body only.' }, 415)
        }
        const body = await readJsonLimited<unknown>(req, 8 * 1024)
        const parsed = body.ok ? parseTranscribeRequest(body.value) : null
        if (!parsed) return json({ status: 'unavailable', reason: 'bad-request' }, 400)
        const { transcribeAttachment } = await import('./sessions/voice-transcribe-web')
        const result = await transcribeAttachment(parsed)
        if (result.status !== 'unavailable') return json(result)
        const answer = { ...result, message: refusalSentence(result.reason, parsed.lang) }
        return result.reason === 'busy'
          ? json(answer, 429, { 'Retry-After': String(BUSY_RETRY_AFTER_S) })
          : json(answer)
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        return new Response(JSON.stringify({ status: 'unavailable', reason: 'failed', ...safe.body }), {
          status: safe.status ?? 500,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    // Reading an attachment BACK — the chat's inline image preview. `resolveAttachmentReadReal` is
    // the whole of the security model here: a message carries the attachment's path verbatim (see
    // attachment-web.ts's header), so this route necessarily accepts a path, and that function is
    // what stops it becoming an arbitrary local file read — including through a symlink planted
    // inside the attachments directory (its own REAL, `realpath`-resolved recheck, the same one
    // `editor-fs.ts` applies to the Studio's tree). A path outside the attachment directory, or one
    // naming nothing, gets exactly the same 404 — the difference is not this reader's to say.
    if (url.pathname === '/api/fleet/attachment' && req.method === 'GET') {
      const { resolveAttachmentReadReal } = await import('./sessions/attachment-web')
      const resolved = await resolveAttachmentReadReal(url.searchParams.get('path') ?? '')
      if (!resolved) {
        return new Response(null, { status: 404, headers: CORS_HEADERS })
      }
      const file = Bun.file(resolved)
      if (!(await file.exists())) {
        return new Response(null, { status: 404, headers: CORS_HEADERS })
      }
      return new Response(file, {
        headers: {
          ...CORS_HEADERS,
          'Content-Type': file.type || 'application/octet-stream',
          // Never cached beyond this response: the same path can be overwritten by a later
          // attachment of the same session, and a shared browser cache keyed on the URL would then
          // serve the wrong image under the right name.
          'Cache-Control': 'private, no-store',
        },
      })
    }

    // ONE stored attachment, BY NAME — the gallery's preview, and the size under it.
    //
    // Narrower than `/api/fleet/attachment` above in both directions, on purpose. It takes a NAME
    // rather than a path, so `attachmentPathByName` can refuse a traversal by construction instead
    // of resolving one; and it serves only what `attachmentMediaType`'s CLOSED TABLE names —
    // images, video and PDF — so a preview route can never become a general reader of agentop's own
    // directory. HEAD answers the SIZE without the bytes, which is what the
    // list column is for — a size fetched by downloading the file is not a size, it is a download.
    //
    // `attachmentPathByNameReal` is what actually decides what gets served — the lexical check alone
    // refuses an escape spelled in the request but says nothing about a symlink planted inside the
    // directory pointing elsewhere, the same REAL (`realpath`-resolved) recheck `/api/fleet/attachment`
    // applies above.
    //
    // Guarded by the `/api/fleet` PREFIX in `capability-guard.ts` (localShell) — it needs no new
    // entry, which is the point of the prefix.
    //
    // A refused name, a type the table does not name and a missing file all get the same bare 404. Which of the three
    // it was is not this reader's to say, and the path is never echoed back.
    if (url.pathname === '/api/fleet/attachment/by-name' && (req.method === 'GET' || req.method === 'HEAD')) {
      const { attachmentPathByNameReal, attachmentMediaType } = await import('./sessions/attachment-web')
      const name = url.searchParams.get('name') ?? ''
      const resolved = await attachmentPathByNameReal(name)
      const type = resolved === null ? null : attachmentMediaType(name)
      if (resolved === null || type === null) {
        return new Response(null, { status: 404, headers: CORS_HEADERS })
      }
      const file = Bun.file(resolved)
      if (!(await file.exists())) {
        return new Response(null, { status: 404, headers: CORS_HEADERS })
      }
      // Only what this route OWNS. `nosniff` (so the browser cannot decide a type the extension
      // did not), the CSP that keeps a directly-opened SVG's script from running, and `no-store`
      // (a name can be reused by a later upload, and a cache keyed on the URL would then serve the
      // wrong image under the right name) are all set by `handleRequest`'s own
      // `securityHeaders` wrapper for every `/api/` response, and it SETS rather than appends —
      // repeating them here would be a header that never ships, which is worse than none because
      // it reads as a guarantee.
      const headers: Record<string, string> = {
        ...CORS_HEADERS,
        'Content-Type': type.mime,
        'Content-Length': String(file.size),
        // A VIDEO NEEDS THIS, and without it the element can only play from the first byte: Safari
        // asks for a byte range before it will scrub or even start some files, and a server that
        // does not say it accepts ranges is asking the browser to buffer the whole thing first.
        // Bun's `Response(BunFile)` answers a `Range` request itself; this is the advertisement.
        'Accept-Ranges': 'bytes',
        // A PDF is a DOCUMENT, so it is named and declared inline — the browser's own viewer opens
        // it in place instead of downloading it, and the name is what the viewer and a save dialog
        // both show. Images and video need no disposition: an `<img>` and a `<video>` never offer
        // to save under a name.
        ...(type.kind === 'pdf'
          ? { 'Content-Disposition': `inline; filename="${name.replace(/[^A-Za-z0-9._-]/g, '_')}"` }
          : {}),
      }
      // HEAD is the size question. It carries the same headers and no body — the whole reason it
      // exists is that the answer must not cost the bytes.
      if (req.method === 'HEAD') return new Response(null, { headers })
      return new Response(file, { headers })
    }

    // What this machine can start, and from where. `q` searches the LOCAL project store, so the
    // picker works with the server's own data cold.
    if (url.pathname === '/api/fleet/new' && req.method === 'GET') {
      try {
        const { webHarnesses, webProjects, webTasks } = await import('./sessions/spawn-web')
        const { hostForFleet, fleetLang } = await import('./sessions/fleet-web')
        const host = await hostForFleet(fleetLang(url.searchParams.get('lang')))
        const q = url.searchParams.get('q') ?? ''
        const [harnesses, projects, tasks] = await Promise.all([
          webHarnesses(host),
          webProjects(host, q, url.searchParams.get('disk') ?? undefined),
          webTasks(host),
        ])
        return new Response(JSON.stringify({ harnesses, projects, tasks }), {
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        return new Response(JSON.stringify(safe.body), {
          status: safe.status ?? 500,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    // REOPEN everything that fell. Starting ONE session is `/api/fleet/new`, and this route no
    // longer does it: two spawn paths for one act meant the browser could reach an unvalidated
    // reading of a body that starts a real assistant, beside a validated one that refuses a
    // relative cwd, an unknown effort and a model a harness has no flag for. The route survives for
    // the reopen, which takes no body fields at all.
    if (url.pathname === '/api/fleet/spawn' && req.method === 'POST') {
      if (!chatAllowed(CAPS.localChat, (await readPreferences()).chatEnabled)) return chatDisabledResponse(CORS_HEADERS)
      try {
        const { reopenFellFromWeb } = await import('./sessions/spawn-web')
        const { hostForFleet, fleetLang } = await import('./sessions/fleet-web')
        const lang = fleetLang(url.searchParams.get('lang'))
        const host = await hostForFleet(lang)
        const body = await readJsonLimited<Record<string, unknown>>(req, LIMITS.bodyBytes)
        if (!body.ok) {
          return new Response(JSON.stringify({ ok: false, message: 'bad_request' }), {
            status: 400,
            headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
          })
        }
        const v = body.value
        // Anything but the reopen is REFUSED here rather than quietly handled, and the refusal
        // NAMES the route that does the job — a caller left with "bad request" would reasonably
        // conclude its body was wrong when the route simply is not this one any more.
        if (v['reopenFell'] !== true) {
          return new Response(JSON.stringify({
            ok: false,
            message: lang === 'pt'
              ? 'Esta rota só reabre o que caiu. Para iniciar uma sessão, use POST /api/fleet/new.'
              : 'This route only reopens what fell. To start a session, use POST /api/fleet/new.',
          }), { status: 400, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } })
        }
        const out = await reopenFellFromWeb(host, lang, { localShell: CAPS.localShell })
        return new Response(JSON.stringify(out), {
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        return new Response(JSON.stringify({ ok: false, ...safe.body }), {
          status: safe.status ?? 500,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    // The SUBAGENTS this conversation ran — the list, and one agent's own activity. Both ride the
    // `/api/fleet` prefix guard.
    //
    // `supported: false` is a real answer here: only Claude Code records subagents
    // (`HARNESS_CAPABILITIES.agents`), and answering "0 subagents" for the other five would be the
    // confident zero this area exists to prevent.
    if (url.pathname === '/api/fleet/subagents' && req.method === 'GET') {
      const id = url.searchParams.get('id')
      if (!id) {
        return new Response(JSON.stringify({ error: 'bad_request' }), {
          status: 400,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      try {
        const { readSessionSubagents, readSubagentActivity } = await import('./sessions/subagents-web')
        const { hostForFleet, fleetLang } = await import('./sessions/fleet-web')
        const lang = fleetLang(url.searchParams.get('lang'))
        const host = await hostForFleet(lang)
        const agent = url.searchParams.get('agent')
        // ONE route, two questions: without `agent` it is the list, with it the agent's activity.
        // Splitting them would be two paths resolving the same row through the same three steps.
        // Paged: choosing which agents to show costs a stat each, while summarising one costs
        // reading its transcript. See `pageOfAgents`.
        const num = (v: string | null): number | undefined => {
          const n = Number(v)
          return v !== null && Number.isFinite(n) ? n : undefined
        }
        const payload = agent
          ? await readSubagentActivity(host, lang, id, agent)
          : await readSessionSubagents(host, lang, id, {
            ...(num(url.searchParams.get('limit')) !== undefined ? { limit: num(url.searchParams.get('limit'))! } : {}),
            ...(num(url.searchParams.get('offset')) !== undefined ? { offset: num(url.searchParams.get('offset'))! } : {}),
          }, url.searchParams.get('kind') === 'fork' ? 'fork' : 'agent')
        return new Response(JSON.stringify(payload), {
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        return new Response(JSON.stringify(safe.body), {
          status: safe.status ?? 500,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    // The session's DYNAMIC WORKFLOW runs, as something happening rather than history. Same
    // `/api/fleet` prefix guard as its neighbours — a new fleet route is guarded by having been
    // ADDED, never by remembering a second table.
    if (url.pathname === '/api/fleet/workflows' && req.method === 'GET') {
      const id = url.searchParams.get('id')
      if (!id) {
        return new Response(JSON.stringify({ error: 'bad_request' }), {
          status: 400,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      try {
        const { readSessionWorkflows, readWorkflowAgent } = await import('./sessions/workflows-web')
        const { hostForFleet, fleetLang } = await import('./sessions/fleet-web')
        const lang = fleetLang(url.searchParams.get('lang'))
        const host = await hostForFleet(lang)
        // ONE route, two questions: without `run`+`agent` it is the list of runs, with them it is
        // that one agent opened up — what it was asked and every command it ran. Splitting them
        // would be two paths resolving the same row through the same three steps, and the detail
        // is a file the list deliberately does not read.
        const run = url.searchParams.get('run')
        const agent = url.searchParams.get('agent')
        const payload = run && agent
          ? await readWorkflowAgent(host, lang, id, run, agent)
          : await readSessionWorkflows(host, lang, id)
        return new Response(JSON.stringify(payload), {
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        return new Response(JSON.stringify(safe.body), {
          status: safe.status ?? 500,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    // ONE STEP of that conversation, opened up — the Live feed's rows expand into the command that
    // ran and what it printed, WHILE it runs. Guarded by the `/api/fleet` PREFIX in
    // `capability-guard.ts` (localShell): it needs no
    // new entry, which is the point of the prefix.
    if (url.pathname === '/api/fleet/step' && req.method === 'GET') {
      const id = url.searchParams.get('id')
      const ref = url.searchParams.get('ref')
      if (!id || !ref) {
        return new Response(JSON.stringify({ error: 'bad_request' }), {
          status: 400,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      try {
        const { readSessionStep } = await import('./sessions/step-web')
        const { hostForFleet, fleetLang } = await import('./sessions/fleet-web')
        const lang = fleetLang(url.searchParams.get('lang'))
        // `agent` opens a step of a SUBAGENT's own conversation — its activity feed carries refs
        // from its own transcript, which are not in the parent's.
        const agent = url.searchParams.get('agent')
        const payload = await readSessionStep(
          await hostForFleet(lang), lang, id, ref, agent ?? undefined,
        )
        return new Response(JSON.stringify(payload), {
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        return new Response(JSON.stringify(safe.body), {
          status: safe.status ?? 500,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    // One hosted session's conversation, for the workspace's chat view. Claude only in practice —
    // the module refuses in words wherever the live-session -> conversation link is not exact.
    // One hosted session's conversation, for the workspace's chat view. Which harnesses can be read
    // is `harness-transcript.ts`; the module refuses IN WORDS wherever the conversation link is not
    // exact or nothing here parses that harness's transcript format.
    // The same conversation, PUSHED (PERF.1): the payload once, then deltas as the transcript file
    // changes. 503 past the stream cap — the client then reads `/api/fleet/chat` on its interval.
    if (url.pathname === '/api/fleet/chat-stream' && req.method === 'GET') {
      const id = url.searchParams.get('id')
      if (!id) {
        return new Response(JSON.stringify({ error: 'bad_request' }), {
          status: 400,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      const { readSessionChat } = await import('./sessions/chat-web')
      const { hostForFleet, fleetLang } = await import('./sessions/fleet-web')
      const { chatStreamResponse, ROW_TTL_MS } = await import('./sessions/chat-stream')
      const lang = fleetLang(url.searchParams.get('lang'))
      const host = await hostForFleet(lang)
      // The row is reused between changes: a transcript append does not move the session in the
      // fleet, and re-walking every pane per appended line is the cost being removed.
      const memo = Object.create(host) as typeof host
      let rowAt = 0
      let rows: ReturnType<NonNullable<typeof host.sessions>> | null = null
      if (host.sessions) {
        memo.sessions = () => {
          if (!rows || Date.now() - rowAt >= ROW_TTL_MS) { rowAt = Date.now(); rows = host.sessions!.call(host); void rows.catch(() => { rows = null }) }
          return rows
        }
      }
      // ENGINE.MAP F1.2: with `adapter-chat` on and an engine whose integration serves this harness's
      // chat, the conversation comes from the engine's channel (`adapter-chat.ts`). Flag off — the
      // default — and nothing below this branch changes, byte for byte.
      if (featureOn('adapter-chat')) {
        const { openAdapterChatStream } = await import('./sessions/adapter-chat-web')
        const adapted = await openAdapterChatStream(host, lang, id, req.signal)
        if (adapted) {
          for (const [k, v] of Object.entries(CORS_HEADERS)) adapted.headers.set(k, v)
          return adapted
        }
      }
      // LIVE.2: the pushed payload carries the same surface marks as the GET (absent = legacy).
      const { liveSessionSurfaceDeps } = await import('./sessions/session-surface-deps')
      const surface = await liveSessionSurfaceDeps(process.env, () => engineStatus().present)
      const { fleetSessionHub } = await import('./sessions/fleet-web')
      const hub = await fleetSessionHub().catch(() => null)
      const res = chatStreamResponse(id, {
        read: (fresh, onPath) => { if (fresh) rows = null; return readSessionChat(memo, lang, id, undefined, onPath, surface) },
        // A path not on disk yet is retried on the ONE poller's ticks, never by fresh polls (P-03).
        ...(hub ? { onFleetTick: (cb: () => void) => hub.subscribe(() => cb()) } : {}),
      }, req.signal)
      if (!res) {
        return new Response(JSON.stringify({ error: 'too_many_streams' }), {
          status: 503,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      for (const [k, v] of Object.entries(CORS_HEADERS)) res.headers.set(k, v)
      return res
    }

    // "Buscar na conversa": ONE session's whole transcript, searched (case- and accent-blind).
    // Read only; the same readers and refusals as `/api/fleet/chat` — see `chat-search-web.ts`.
    if (url.pathname === '/api/fleet/chat-search' && req.method === 'GET') {
      const id = url.searchParams.get('id')
      if (!id) {
        return new Response(JSON.stringify({ error: 'bad_request' }), {
          status: 400,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      try {
        const { searchSessionChat } = await import('./sessions/chat-search-web')
        const { hostForFleet, fleetLang } = await import('./sessions/fleet-web')
        const lang = fleetLang(url.searchParams.get('lang'))
        const num = (k: string): number | undefined => {
          const n = Number(url.searchParams.get(k))
          return url.searchParams.has(k) && Number.isFinite(n) ? n : undefined
        }
        const offset = num('offset')
        const limit = num('limit')
        const cursor = url.searchParams.get('cursor')
        const payload = await searchSessionChat(
          await hostForFleet(lang), lang, id, url.searchParams.get('q') ?? '',
          { ...(offset !== undefined ? { offset } : {}), ...(limit !== undefined ? { limit } : {}), ...(cursor ? { cursor } : {}) },
        )
        return new Response(JSON.stringify(payload), {
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        return new Response(JSON.stringify(safe.body), {
          status: safe.status ?? 500,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    if (url.pathname === '/api/fleet/chat' && req.method === 'GET') {
      const id = url.searchParams.get('id')
      if (!id) {
        return new Response(JSON.stringify({ error: 'bad_request' }), {
          status: 400,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      try {
        const { readSessionChat } = await import('./sessions/chat-web')
        const { hostForFleet, fleetLang } = await import('./sessions/fleet-web')
        // LIVE.2: the journal's word on this conversation, only with an engine present AND the opt-in
        // `sessions` surface on; otherwise `undefined` and the payload is the legacy one, byte for byte.
        const { liveSessionSurfaceDeps } = await import('./sessions/session-surface-deps')
        if (featureOn('adapter-chat')) {
          const lang = fleetLang(url.searchParams.get('lang'))
          const { readAdapterChatPayload } = await import('./sessions/adapter-chat-web')
          const histOn = featureOn('chat-history-engine')
          const before = histOn ? url.searchParams.get('before') : null
          const snapshot = histOn ? url.searchParams.get('snapshot') : null
          const adapted = await readAdapterChatPayload(await hostForFleet(lang), lang, id, {
            ...(before ? { before } : {}), ...(snapshot ? { snapshot } : {}), signal: req.signal,
          })
          if (adapted) {
            return new Response(JSON.stringify(adapted), {
              headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
            })
          }
        }
        const surface = await liveSessionSurfaceDeps(process.env, () => engineStatus().present)
        const payload = await readSessionChat(
          await hostForFleet(fleetLang(url.searchParams.get('lang'))),
          fleetLang(url.searchParams.get('lang')),
          id,
          undefined,
          undefined,
          surface,
        )
        return new Response(JSON.stringify(payload), {
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        return new Response(JSON.stringify(safe.body), {
          status: safe.status ?? 500,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    // One file this session wrote. Guarded by the `/api/fleet` PREFIX already registered in
    // `capability-guard.ts` — a new fleet route is guarded by having been ADDED, never by remembering
    // a second table.
    // The panel's LIST — what this session wrote that is still a readable file with content. It
    // rides the same `/api/fleet` prefix, so `capability-guard.ts` guards it by having been added.
    if (url.pathname === '/api/fleet/artifacts' && req.method === 'GET') {
      const id = url.searchParams.get('id')
      if (!id) {
        return new Response(JSON.stringify({ files: [] }), {
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      try {
        const { listFleetArtifacts, fleetLang } = await import('./sessions/fleet-web')
        const out = await listFleetArtifacts(fleetLang(url.searchParams.get('lang')), id)
        return new Response(JSON.stringify(out), {
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        return new Response(JSON.stringify({ files: [], ...safe.body }), {
          status: safe.status ?? 500,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    if (url.pathname === '/api/fleet/file' && req.method === 'GET') {
      const id = url.searchParams.get('id')
      const path = url.searchParams.get('path')
      if (!id || !path) {
        return new Response(JSON.stringify({ ok: false, message: 'bad_request' }), {
          status: 400,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      try {
        const { readFleetArtifact, fleetLang } = await import('./sessions/fleet-web')
        const out = await readFleetArtifact(fleetLang(url.searchParams.get('lang')), id, path)
        return new Response(JSON.stringify(out), {
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        return new Response(JSON.stringify({ ok: false, ...safe.body }), {
          status: safe.status ?? 500,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    // THE BYTES of an image or PDF a session produced. Separate from `/api/fleet/file`, which
    // answers JSON with text and refuses binaries by design. Same allowlist, plus a closed content
    // table (`artifact-media.ts`) — and the response is locked down so a mislabelled file cannot
    // become script on this origin: `nosniff`, a `default-src 'none'` policy, and no `Vary` games.
    if (url.pathname === '/api/fleet/media' && req.method === 'GET') {
      const id = url.searchParams.get('id')
      const path = url.searchParams.get('path')
      if (!id || !path) {
        return new Response(JSON.stringify({ ok: false, message: 'bad_request' }), {
          status: 400,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      try {
        const { readFleetArtifactMedia, fleetLang } = await import('./sessions/fleet-web')
        const out = await readFleetArtifactMedia(fleetLang(url.searchParams.get('lang')), id, path)
        if (!out.ok) {
          return new Response(JSON.stringify({ ok: false, message: out.message }), {
            status: out.status,
            headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
          })
        }
        return new Response(out.bytes as unknown as BodyInit, {
          headers: {
            ...CORS_HEADERS,
            'Content-Type': out.mime,
            'Content-Disposition': `inline; filename="${out.name.replace(/[^\w.-]/g, '_')}"`,
            'X-Content-Type-Options': 'nosniff',
            // The media marker: `applyBaselineHeaders` recognises it and REPLACES it with the media
            // policy (this plus `frame-ancestors 'self'`, and `vscode-webview:` on an embedding
            // profile), instead of the dashboard baseline — which is why this panel's PDF frame no
            // longer draws the browser's "cannot display" glyph. See `response-policy.ts`.
            'Content-Security-Policy': OPAQUE_MEDIA_CSP,
            // A session rewrites the file it is working on; a cached copy would show the old one.
            'Cache-Control': 'no-store',
          },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        return new Response(JSON.stringify({ ok: false, ...safe.body }), {
          status: safe.status ?? 500,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    // THE BYTES of a file the session VIEWED or wrote, for the gallery. Admitted only by what this
    // session's own transcript named (`viewed-file.ts`), never by the query. Rides the `/api/fleet`
    // prefix in `capability-guard.ts`, so it is `localShell` and refused on a public profile.
    if (url.pathname === '/api/fleet/viewed' && req.method === 'GET') {
      const id = url.searchParams.get('id')
      const path = url.searchParams.get('path')
      if (!id || !path) {
        return new Response(JSON.stringify({ ok: false, message: 'bad_request' }), {
          status: 400,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      try {
        const { readFleetViewedMedia, fleetLang } = await import('./sessions/fleet-web')
        const out = await readFleetViewedMedia(fleetLang(url.searchParams.get('lang')), id, path)
        if (!out.ok) {
          return new Response(JSON.stringify({ ok: false, message: out.message }), {
            status: out.status,
            headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
          })
        }
        return new Response(out.bytes as unknown as BodyInit, {
          headers: {
            ...CORS_HEADERS,
            'Content-Type': out.mime,
            'Content-Disposition': `inline; filename="${out.name.replace(/[^\w.-]/g, '_')}"`,
            'X-Content-Type-Options': 'nosniff',
            // The media marker: `applyBaselineHeaders` recognises it and REPLACES it with the media
            // policy (this plus `frame-ancestors 'self'`, and `vscode-webview:` on an embedding
            // profile), instead of the dashboard baseline — which is why this panel's PDF frame no
            // longer draws the browser's "cannot display" glyph. See `response-policy.ts`.
            'Content-Security-Policy': OPAQUE_MEDIA_CSP,
            // A session rewrites the file it is working on; a cached copy would show the old one.
            'Cache-Control': 'private, no-store',
          },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        return new Response(JSON.stringify({ ok: false, ...safe.body }), {
          status: safe.status ?? 500,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    // The viewer's geometry, applied to the ASSISTANT's pane — and this is the half with a floor.
    // `PANE_COLS`/`PANE_ROWS` exist because a 24-row pane redrew the top of an `AskUserQuestion`
    // off the screen and broke `readDialog`/`approvalTail`, invisible from an attached terminal.
    // So the pane may GROW for a wide viewer and may never shrink for a narrow one: a phone must
    // not degrade approval detection in the cockpit, the VS Code panel and the web at once.
    // `pane-resize.ts` holds that rule; this route only carries the request.
    if (url.pathname === '/api/fleet/resize' && req.method === 'POST') {
      const body = await readJsonLimited<{ id?: string; cols?: number; rows?: number }>(req, LIMITS.bodyBytes)
      if (!body.ok || !body.value.id || typeof body.value.cols !== 'number' || typeof body.value.rows !== 'number') {
        return new Response(JSON.stringify({ error: 'bad_request' }), {
          status: 400, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      const { terminalSessionExists } = await import('./sessions/terminal-web')
      if (!(await terminalSessionExists(body.value.id))) {
        return new Response(JSON.stringify({ error: 'not_found' }), {
          status: 404, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      const { resizeFleetPane } = await import('./sessions/fleet-resize')
      const out = await resizeFleetPane(body.value.id, { cols: body.value.cols, rows: body.value.rows })
      return new Response(JSON.stringify(out), {
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      })
    }

    if (url.pathname === '/api/fleet/stream' && req.method === 'GET') {
      const id = url.searchParams.get('id')
      if (!id) {
        return new Response(JSON.stringify({ error: 'bad_request' }), {
          status: 400,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      const { terminalSessionExists, terminalAtCapacity, openTerminalStream } = await import('./sessions/terminal-web')
      if (!(await terminalSessionExists(id))) {
        return new Response(JSON.stringify({ error: 'not_found' }), {
          status: 404,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      if (await terminalAtCapacity()) {
        return new Response(JSON.stringify({ error: 'too_many_streams' }), {
          status: 503,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      const stream = await openTerminalStream(id, req.signal)
      return new Response(stream, {
        status: 200,
        headers: {
          ...CORS_HEADERS,
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          'Connection': 'keep-alive',
          'X-Accel-Buffering': 'no',
        },
      })
    }

    // The live terminal WRITE channel (Phase 2b): a WebSocket that types key-by-key into one session
    // — literal characters with NO implicit Enter, and named control keys (`C-c`). Ordering is
    // guaranteed by ONE connection per session (TCP order) plus a per-connection serial queue on the
    // server (sessions/input-channel.ts), and every message is confirmed by an ack. It already rides
    // `localShell` (capability-guard, refused before this block): raw terminal keystrokes require
    // host power even where structured chat prompts are available.
    // This handler adds the two checks a WS UPGRADE needs on top of those: SAME-ORIGIN (CSWSH —
    // `localShell` being on does not stop a malicious page in the user's own browser from opening a
    // socket to localhost) and SCOPE (the session must be one this machine manages), plus the ceiling.
    if (url.pathname === '/api/fleet/input') {
      if (!chatAllowed(CAPS.localChat, (await readPreferences()).chatEnabled)) return chatDisabledResponse(CORS_HEADERS)
      const id = url.searchParams.get('id')
      if (!id) {
        return new Response(JSON.stringify({ error: 'bad_request' }), {
          status: 400,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      if (!wsInputOriginOk({ origin: req.headers.get('origin'), host: url.host, allowlist: ALLOWED_ORIGINS, dev: !SERVE_STATIC })) {
        void writeAudit({ action: 'fleet.input.denied', ip: clientIp, meta: { id, reason: 'origin' } })
        return new Response(JSON.stringify({ error: 'forbidden_origin' }), {
          status: 403,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      if (!(await inputSessionExists(id))) {
        return new Response(JSON.stringify({ error: 'not_found' }), {
          status: 404,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      if (inputAtCapacity()) {
        return new Response(JSON.stringify({ error: 'too_many_streams' }), {
          status: 503,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      const upgraded = server.upgrade(req, {
        // `fleetInput` is what the shared WS handlers dispatch on. The session id is fixed HERE — a message can
        // never redirect a keystroke to another session.
        data: { fleetInput: createInputState(id) },
      })
      if (upgraded) {
        // ONE audit entry per channel opened — a keyboard was attached to a session — never one per
        // keystroke, which would drown the log (the coalesced per-keystroke record is the web unit's).
        void writeAudit({ action: 'fleet.input.open', ip: clientIp, meta: { id } })
        return // handshake handed off to the shared websocket handlers
      }
      return new Response(JSON.stringify({ error: 'upgrade_failed' }), {
        status: 500,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      })
    }

    // NAVEGADOR S1+S2 — the browser host: status, the session's verbs and the person's own browser.
    // `/api/browser` is a `localShell` prefix in capability-guard.ts (refused before auth on an exposed
    // profile); `browserAllowed` applies the person's switch HERE, before any route — a hidden button is
    // not a closed door. Who may drive which browser is `browser-gate.ts`'s `decideDriver`.
    if (url.pathname === '/api/browser' || url.pathname.startsWith('/api/browser/')) {
      const jsonOut = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
        status, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      })
      const { browserAllowed } = await import('./browser/browser-gate')
      if (!browserAllowed(CAPS.localShell, (await readPreferences()).browserEnabled)) {
        return jsonOut({ ok: false, error: 'browser_disabled', sentence: 'The built-in browser is turned off on this machine (Settings).' }, 403)
      }
      const browserOpts = { dataDir: AGENTISTICS_DATA_DIR, agentisticsPorts: [PORT, WEB_PORT] }
      // S4/F1: WHO is calling, from the SOCKET (peer → /proc/net/tcp → pid → process tree), never from the body.
      const identify = async () => {
        const [{ identifyCaller }, { processSessionHub }] = await Promise.all([import('./browser/browser-caller-proc'), import('./sessions/session-hub')])
        const sessionPids = new Set<number>()
        for (const r of processSessionHub()?.last()?.sessions ?? []) if (typeof r.pid === 'number') sessionPids.add(r.pid)
        const ip = server.requestIP(req)
        return identifyCaller({ peer: ip ? { address: ip.address, port: ip.port } : null, serverPorts: [PORT, WEB_PORT], sessionPids })
      }

      // S4 — the live screen (SSE; rides the tab's stream-mux socket). Reading never starts a browser.
      if (url.pathname === '/api/browser/stream') {
        if (req.method !== 'GET') return jsonOut({ error: 'method_not_allowed' }, 405)
        const { parseStreamOwner, parseStreamTab, parseViewerViewport, browserStreamTarget, browserStreamAtCapacity, openBrowserStream } = await import('./browser/browser-stream-web')
        const owner = parseStreamOwner(url.searchParams.get('owner'))
        const tab = parseStreamTab(url.searchParams.get('tab'))
        if (!owner || tab === false) return jsonOut({ ok: false, error: 'bad_request' }, 400)
        // S10 r3: the person's own browser is read by the person only — their owner grant (the vault proof) first,
        // the socket as an extra refusal. The mux replays the subscription with the grant its `sub` carried.
        if (owner.kind === 'personal') {
          const [{ streamDoor }, { vaultHttpSession }, { vaultLang }] = await Promise.all([import('./browser/personal-doors'), import('./vault/http'), import('./vault/service')])
          const refused = await streamDoor({ owner, req, session: vaultHttpSession('local'), caller: identify, lang: vaultLang() === 'pt' ? 'pt' : 'en' })
          if (refused) return jsonOut(refused.body, refused.status)
        }
        const key = browserStreamTarget(browserOpts, owner)
        if (!key) return jsonOut({ ok: false, error: 'no_browser', sentence: 'This browser is not open.' }, 404)
        if (browserStreamAtCapacity(browserOpts)) return jsonOut({ ok: false, error: 'too_many_streams' }, 503)
        return new Response(openBrowserStream(browserOpts, key, tab, req.signal, (await import('./browser/browser-stream-web')).streamBoundsFor((await import('./stream-mux')).muxReplayed.has(req)), parseViewerViewport(url.searchParams)), {
          headers: { ...CORS_HEADERS, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' },
        })
      }

      // S4 — the person's input (WS). Same Origin (CSWSH), NOT a session (socket-identified, fail-closed),
      // a live browser, the ceiling. The padlock itself is checked per event inside the channel.
      if (url.pathname === '/api/browser/input') {
        const mod = await import('./browser/browser-input-web')
        const { parseStreamOwner, parseStreamTab, browserStreamTarget } = await import('./browser/browser-stream-web')
        const { callerRefusal } = await import('./browser/browser-caller')
        const owner = parseStreamOwner(url.searchParams.get('owner'))
        const tab = parseStreamTab(url.searchParams.get('tab'))
        if (!owner || tab === false) return jsonOut({ ok: false, error: 'bad_request' }, 400)
        if (!wsInputOriginOk({ origin: req.headers.get('origin'), host: url.host, allowlist: ALLOWED_ORIGINS, dev: !SERVE_STATIC })) {
          return jsonOut({ ok: false, error: 'forbidden_origin' }, 403)
        }
        // A session's own browser keeps the socket check (a session may not drive the person's padlock); the person's
        // own browser is decided by their grant first and the socket only as an extra refusal (`inputDoor` below).
        const refused = owner.kind === 'personal' ? null : callerRefusal(await identify())
        if (refused) return jsonOut({ ok: false, error: refused.error, sentence: refused.sentence, ...(refused.why ? { why: refused.why } : {}) }, refused.status)
        // S10 r3: the personal owner's input socket needs the grant too — carried as a sub-protocol, never in the URL.
        let acceptProtocol = false
        if (owner.kind === 'personal') {
          const [{ inputDoor }, { vaultHttpSession }, { vaultLang }] = await Promise.all([import('./browser/personal-doors'), import('./vault/http'), import('./vault/service')])
          const denied = await inputDoor({ owner, req, session: vaultHttpSession('local'), caller: identify, lang: vaultLang() === 'pt' ? 'pt' : 'en' })
          if (denied) return jsonOut(denied.body, denied.status)
          acceptProtocol = true
        }
        if (!browserStreamTarget(browserOpts, owner)) return jsonOut({ ok: false, error: 'no_browser', sentence: 'This browser is not open.' }, 404)
        if (mod.browserInputAtCapacity()) return jsonOut({ ok: false, error: 'too_many_streams' }, 503)
        browserInputMod = mod
        const { INPUT_ACCEPT_PROTOCOL } = await import('./browser/personal-doors')
        if (server.upgrade(req, { data: { browserInput: mod.createBrowserInputState(browserOpts, owner, tab) }, ...(acceptProtocol ? { headers: { 'Sec-WebSocket-Protocol': INPUT_ACCEPT_PROTOCOL } } : {}) })) return
        return jsonOut({ ok: false, error: 'upgrade_failed' }, 500)
      }

      try {
        const [{ browserRoute, browserRouteDeps }, { verifySessionIdentity }, { processSessionHub }] = await Promise.all([
          import('./browser/browser-web'), import('./sessions/session-identity'), import('./sessions/session-hub'),
        ])
        let body: unknown = undefined
        if (req.method === 'POST') {
          const parsed = await readJsonLimited<unknown>(req, LIMITS.bodyBytes)
          if (!parsed.ok) return jsonOut({ ok: false, error: parsed.error }, parsed.error === 'too_large' ? 413 : 400)
          body = parsed.value
        }
        const sessionLive = (id: string): boolean | undefined => {
          const row = processSessionHub()?.last()?.sessions.find(r => r.id === id)
          if (!row) return undefined
          return row.status === 'running' ? true : row.status === 'exited' || row.status === 'lost' ? false : undefined
        }
        // S3: a session's call may be HELD by the padlock (up to its harness's measured tool timeout − 5 s,
        // at most 10 min) — past the server's 60 s idle timeout, which would cut it with no answer.
        if (req.method === 'POST' && url.pathname.startsWith('/api/browser/session/')) (server as { timeout?: (r: Request, s: number) => void }).timeout?.(req, 11 * 60)
        const harnessOf = (id: string) => {
          const h = processSessionHub()?.last()?.sessions.find(r => r.id === id)?.harness
          return typeof h === 'string' ? (h as import('@agentistics/core').HarnessId) : undefined
        }
        const audit = (ev: { action: 'browser.lock' | 'browser.unlock'; managedId: string }) =>
          void writeAudit({ action: ev.action, ip: clientIp, targetId: ev.managedId })
        // S12 r4: "Delete profiles" spends the owner's single-use `browser-profiles` grant (the socket is only a hint).
        const profilesProof = async () => {
          const [gate, { vaultHttpSession, loopbackRequest }, { vaultLang }, { ownerProofRefusal }] = await Promise.all([
            import('./vault/gate'), import('./vault/http'), import('./vault/service'), import('./browser/browser-lock'),
          ])
          const ctx = { session: vaultHttpSession('local'), loopback: loopbackRequest(req, server.requestIP(req)?.address ?? null, { requireOrigin: true }) }
          const used = gate.consumeBrowserProfilesGrant(req.headers.get('x-agentop-owner-grant'), ctx)
          if (used.ok) return used
          const setup = used.code === 'grant-invalid' && (await gate.ownerProofAvailable().catch(() => null)) === false
          return ownerProofRefusal(used.code, vaultLang() === 'pt' ? 'pt' : 'en', setup, 'profiles')
        }
        // F1: only the padlock route needs the caller; it is read once, before the route decides.
        // S10/F2: the personal routes read it too — the person's browser is the person's, by the socket.
        // S12: "Delete profiles" is person-only too (it removes the personal profile's cookies and logins).
        const lockCaller = (await import('./browser/personal-doors')).routeNeedsCaller(url.pathname) ? await identify() : null
        // S4b: an unlock spends the person's single-use vault grant (header, never a URL), bound to the same
        // HTTP session the vault route minted it for, on loopback only. The socket check stays as a hint.
        const ownerProof = async (managedId: string) => {
          const [gate, { vaultHttpSession, loopbackRequest }, { vaultLang }, { ownerProofRefusal }] = await Promise.all([
            import('./vault/gate'), import('./vault/http'), import('./vault/service'), import('./browser/browser-lock'),
          ])
          const ctx = { session: vaultHttpSession('local'), loopback: loopbackRequest(req, server.requestIP(req)?.address ?? null, { requireOrigin: true }) }
          const used = gate.consumeBrowserUnlockGrant(req.headers.get('x-agentop-owner-grant'), ctx, managedId)
          if (used.ok) return used
          const setup = used.code === 'grant-invalid' && (await gate.ownerProofAvailable().catch(() => null)) === false
          return ownerProofRefusal(used.code, vaultLang() === 'pt' ? 'pt' : 'en', setup)
        }
        // S10 r3: the person's own browser (verbs AND status) answers to the owner's grant; the HTTP session is the vault's.
        const [{ requestHasPersonalGrant }, { vaultHttpSession: httpSession }, { vaultLang: lang }] = await Promise.all([import('./browser/personal-doors'), import('./vault/http'), import('./vault/service')])
        const { homeUrlOf } = await import('./browser/browser-web')
        const homeUrl = homeUrlOf((await readPreferences()).browserHomeUrl)
        const deps = browserRouteDeps({ dataDir: AGENTISTICS_DATA_DIR, agentisticsPorts: [PORT, WEB_PORT], sessionLive }, verifySessionIdentity, {
          harnessOf, audit, ownerProof, profilesProof, ...(lockCaller ? { caller: () => lockCaller } : {}),
          homeUrl: () => homeUrl,
          personalGrant: () => requestHasPersonalGrant(req, httpSession('local')),
          lang: () => (lang() === 'pt' ? 'pt' : 'en'),
        })
        const answer = await browserRoute(req.method, url.pathname, body, deps)
        if (!answer) return jsonOut({ error: 'not_found' }, 404)
        return jsonOut(answer.body, answer.status)
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        console.error(safe.logLine)
        return jsonOut(safe.body, 500)
      }
    }

    // THE PER-SESSION UTILITY SHELL. Two gates and a refusal, all of them enforced HERE and not
    // only in the UI: a hidden button is not a closed door, and this endpoint is what actually
    // spawns `$SHELL` on the host.
    if (url.pathname === '/api/shell' || url.pathname.startsWith('/api/shell/')) {
      // "ENABLE NOW" — the disabled-shell empty state's temporary button. It sets the in-memory
      // override (`shell-override-store.ts`) and nothing else: never `preferences.json`, which is
      // "Enable permanently"'s own door (`PUT /api/preferences`, unchanged). Checked BEFORE the
      // `shellAllowedNow` gate below on purpose — that gate is what this very route exists to get
      // past, so gating IT with itself would refuse the one request that is supposed to work while
      // the preference is off. `CAPS.localShell` still applies first: an override can only ever
      // restore what the PREFERENCE narrowed, never what the exposure profile denied outright.
      if (url.pathname === '/api/shell/enable-now' && req.method === 'POST') {
        if (!CAPS.localShell) {
          return new Response(JSON.stringify({ error: 'shell_disabled' }), {
            status: 403,
            headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
          })
        }
        setShellOverride(true)
        void writeAudit({ action: 'shell.override.enabled', ip: clientIp })
        return new Response(JSON.stringify({ ok: true }), {
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      if (!shellAllowedNow(CAPS.localShell, (await readPreferences()).shellEnabled, getShellOverride())) {
        return new Response(JSON.stringify({ error: 'shell_disabled' }), {
          status: 403,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
      // The shell's WRITE channel, upgraded HERE because only this scope holds `server`. It rides
      // the two gates just applied plus the two a WS upgrade needs of its own: SAME-ORIGIN (CSWSH —
      // `localShell` being on does not stop a malicious page in the user's own browser opening a
      // socket to localhost) and SCOPE (the id must be an OPEN SHELL, resolved against
      // `shells.json` and never the session registry), plus the ceiling.
      if (url.pathname === '/api/shell/input') {
        const id = url.searchParams.get('id')
        if (!id) {
          return new Response(JSON.stringify({ error: 'bad_request' }), {
            status: 400, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
          })
        }
        if (!wsInputOriginOk({ origin: req.headers.get('origin'), host: url.host, allowlist: ALLOWED_ORIGINS, dev: !SERVE_STATIC })) {
          void writeAudit({ action: 'shell.input.denied', ip: clientIp, meta: { id, reason: 'origin' } })
          return new Response(JSON.stringify({ error: 'forbidden_origin' }), {
            status: 403, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
          })
        }
        if (!(await shellInputExists(id))) {
          return new Response(JSON.stringify({ error: 'not_found' }), {
            status: 404, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
          })
        }
        if (shellInputAtCapacity()) {
          return new Response(JSON.stringify({ error: 'too_many_streams' }), {
            status: 503, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
          })
        }
        const upgraded = server.upgrade(req, {
          // The shell id is fixed HERE — a message can never redirect a keystroke to another pane —
          // and `shellInput` is its own field, so this socket can never reach the fleet's handler.
          data: { shellInput: createShellInputState(id) },
        })
        if (upgraded) {
          // ONE entry per channel opened — a keyboard was attached to a shell on this host — never
          // one per keystroke, which would drown the log.
          void writeAudit({ action: 'shell.input.open', ip: clientIp, meta: { id } })
          return
        }
        return new Response(JSON.stringify({ error: 'upgrade_failed' }), {
          status: 500, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }

      // Dynamic, following the `/api/fleet` handler's own pattern: the session machinery stays out
      // of a cold start that never touches it.
      const { hostForFleet, fleetLang } = await import('./sessions/fleet-web')
      const { handleShellRoute } = await import('./sessions/shell-web')
      const shellLang = fleetLang(url.searchParams.get('lang'))
      // A NATIVE session (UI.UNIFY) is no fleet row: its directory is the one the ENGINE records,
      // read through the engine's own route — gated exactly like every other native surface.
      const nativeCwd = async (id: string): Promise<string | null> => {
        if (!/^ses_[0-9a-f]{32}$/.test(id)) return null
        const { nativeExperimentalOn } = await import('./native-gate')
        if (!nativeExperimentalOn()) return null
        await loadEngine()
        const live = engine()
        if (!live) return null
        const path = `/api/runtime/sessions/${id}`
        const inner = new URL(path, url.origin)
        for (const route of live.routes) {
          if (!path.startsWith(route.prefix + '/')) continue
          const res = await route.handle(new Request(inner, { method: 'GET' }), inner, { clientIp })
          if (!res) continue
          if (!res.ok) return null
          const b = await res.json().catch(() => null) as { session?: { cwd?: unknown } } | null
          return typeof b?.session?.cwd === 'string' && b.session.cwd !== '' ? b.session.cwd : null
        }
        return null
      }
      const res = await handleShellRoute(req, url, await hostForFleet(shellLang), shellLang, {
        nativeCwd,
        targetRows: async () => (await import('./sessions/registry')).readRegistry(),
      })
      if (res) {
        for (const [k, v] of Object.entries(CORS_HEADERS)) res.headers.set(k, v)
        return res
      }
    }

    // Chat is opt-in. `capability-guard.ts` has already refused these paths where the exposure
    // profile forbids them; this is the user's own switch on top, and it can only narrow further
    // (chat-gate.ts). Enforced HERE, not only in the UI, because a hidden button is not a closed
    // door — the endpoint is what actually spawns the CLI.
    if (url.pathname === '/api/chat-harnesses' || url.pathname === '/api/chat-tty') {
      if (!chatAllowed(CAPS.localChat, (await readPreferences()).chatEnabled)) {
        return new Response(JSON.stringify({ error: 'chat_disabled' }), {
          status: 403,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    if (url.pathname === '/api/chat-harnesses' && req.method === 'GET') {
      return new Response(JSON.stringify(await chatHarnessStatus(url.searchParams.get('all') === '1')), {
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      })
    }

    const harnessInstall = url.pathname.match(/^\/api\/harnesses\/([^/]+)\/(install|update)$/)
    if (harnessInstall && req.method === 'POST') {
      const { handleHarnessInstallRoute } = await import('./sessions/harness-install')
      return handleHarnessInstallRoute(req, decodeURIComponent(harnessInstall[1]!), harnessInstall[2] as 'install' | 'update')
    }

    const harnessUninstall = url.pathname.match(/^\/api\/harnesses\/([^/]+)\/uninstall$/)
    if (harnessUninstall && (req.method === 'GET' || req.method === 'POST')) {
      const { handleHarnessUninstallRoute } = await import('./sessions/harness-install')
      return handleHarnessUninstallRoute(req, decodeURIComponent(harnessUninstall[1]!))
    }

    if (url.pathname === '/api/chat-tty' && req.method === 'POST') {
      try {
        const body = await req.json() as { message: string; history?: ChatMessage[]; model?: string; sessionId?: string | null; thinkingBudget?: number; attachments?: ChatAttachment[]; harness?: string }
        const { message, history = [], model: requestedModel, sessionId = null, thinkingBudget, attachments, harness } = body

        // Resolve the requested driver.
        // - If harness explicitly provided but not installed → stream an error (no silent Claude fallback)
        // - If harness not provided → default to claude
        // - Installed-but-not-authed harnesses still route to their driver
        const requestedDriver = harness ? getChatDriver(harness as import('@agentistics/core').HarnessId) : undefined
        if (harness && requestedDriver && !requestedDriver.isAvailable()) {
          const label = (await import('@agentistics/core')).HARNESS_LABELS[requestedDriver.id]
          const errBody = new TextEncoder().encode(`data: ${JSON.stringify({ error: `${label} is not installed. Install it to use it as a Nay backend.` })}

`)
          return new Response(new ReadableStream({
            start(ctrl) { ctrl.enqueue(errBody); ctrl.close() },
          }), {
            status: 200,
            headers: {
              ...CORS_HEADERS,
              'Content-Type': 'text/event-stream',
              'Cache-Control': 'no-cache',
              'X-Accel-Buffering': 'no',
            },
          })
        }
        const driver = (requestedDriver?.isAvailable() ? requestedDriver : undefined) ?? getChatDriver('claude')!

        // The model MUST belong to the resolved driver — a model from another harness would be
        // rejected by that CLI. A listed id is taken as asked; an unlisted one only where the list
        // is the incomplete fallback table AND it is a safe argv value; otherwise the machine's
        // configured default, and `''` means no --model at all (the CLI's own default).
        const model = resolveChatModel(requestedModel, await modelCatalog(driver.id), await chatDefaultModel(driver.id))

        // Ensure MCP is registered for the selected driver
        await driver.ensureMcp(PORT)

        const enc = new TextEncoder()
        const stream = new ReadableStream<Uint8Array>({
          start(ctrl) {
            void driver.stream(
              message,
              history,
              model,
              {
                onChunk(text) {
                  ctrl.enqueue(enc.encode(`data: ${JSON.stringify(withoutPackText({ text }, url))}\n\n`))
                },
                onTool(tool) {
                  ctrl.enqueue(enc.encode(`data: ${JSON.stringify({ tool })}\n\n`))
                },
                onDone() {
                  ctrl.enqueue(enc.encode(`data: ${JSON.stringify({ done: true })}\n\n`))
                  ctrl.close()
                },
                onError(err) {
                  ctrl.enqueue(enc.encode(`data: ${JSON.stringify(withoutPackText({ error: err }, url))}\n\n`))
                  ctrl.close()
                },
                onSessionId(id) {
                  ctrl.enqueue(enc.encode(`data: ${JSON.stringify({ sessionId: id })}\n\n`))
                },
              },
              sessionId,
              { thinkingBudget, attachments, signal: req.signal },
            )
          },
        })
        return new Response(stream, {
          status: 200,
          headers: {
            ...CORS_HEADERS,
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            'X-Accel-Buffering': 'no',
          },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        console.error(safe.logLine)
        return new Response(JSON.stringify(safe.body), {
          status: 400,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    // POST /api/claude-chat — REMOVED. An older, Claude-only duplicate of /api/chat-tty that no
    // client called once Nay became real sessions, and it spawned `claude` on the host with no
    // capability-guard entry and no chat switch. It now falls through to the 404 like any unknown
    // path; `claude-chat-removed.test.ts` pins that.

    if (url.pathname === '/api/exec' && req.method === 'POST') {
      try {
        const body = await req.json() as { command: string }
        if (!body.command?.trim()) {
          return new Response(JSON.stringify({ error: 'command required' }), {
            status: 400, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
          })
        }
        const enc = new TextEncoder()
        const stream = new ReadableStream<Uint8Array>({
          start(ctrl) {
            execCommand(
              body.command.trim(),
              (text, isStderr) => {
                ctrl.enqueue(enc.encode(`data: ${JSON.stringify({ text, stderr: isStderr })}\n\n`))
              },
              (exitCode) => {
                ctrl.enqueue(enc.encode(`data: ${JSON.stringify({ exitCode, done: true })}\n\n`))
                ctrl.close()
              },
              (err) => {
                ctrl.enqueue(enc.encode(`data: ${JSON.stringify({ error: err })}\n\n`))
                ctrl.close()
              },
            )
          },
        })
        return new Response(stream, {
          status: 200,
          headers: {
            ...CORS_HEADERS,
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            'X-Accel-Buffering': 'no',
          },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        console.error(safe.logLine)
        return new Response(JSON.stringify(safe.body), {
          status: 400, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    if (url.pathname === '/api/config' && req.method === 'GET') {
      try {
        const config = readEnvConfig()
        const backup = readEnvConfigBackup()
        const active: Record<string, string> = {}
        for (const field of CONFIG_FIELDS) {
          active[field.key] = process.env[field.key] ?? field.default
        }
        return new Response(JSON.stringify({ config, backup, active }), {
          status: 200,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        console.error(safe.logLine)
        return new Response(JSON.stringify(safe.body), {
          status: safe.status ?? 500,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    if (url.pathname === '/api/config' && req.method === 'PUT') {
      try {
        const body = await req.json() as { values: Record<string, string> }
        const unsafe = unsafeConfigValue(body.values ?? {})
        if (unsafe) {
          return new Response(JSON.stringify({ error: 'invalid_config_value', key: unsafe.key, message: new EnvConfigValueError(unsafe.key).message }), {
            status: 400,
            headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
          })
        }
        writeEnvConfig(body.values)
        const config = readEnvConfig()
        return new Response(JSON.stringify({ ok: true, config }), {
          status: 200,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        console.error(safe.logLine)
        return new Response(JSON.stringify(safe.body), {
          status: 400,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    if (url.pathname === '/api/config/restore' && req.method === 'POST') {
      try {
        const ok = restoreEnvConfig()
        const config = readEnvConfig()
        return new Response(JSON.stringify({ ok, config }), {
          status: 200,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        console.error(safe.logLine)
        return new Response(JSON.stringify(safe.body), {
          status: safe.status ?? 500,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    // Lightweight real-time poll: just the open-session ids, computed from live `claude`
    // processes against the cached build. Cheap enough to poll every few seconds so the
    // Sessions tab reflects opening/closing a session without a full data refetch.
    if (url.pathname === '/api/live-sessions' && req.method === 'GET') {
      try {
        // A poll every few seconds: the previous build is enough to match processes against (PERF.SERVIDOR-OCIOSO).
        const data = await cachedApiResponse()
        // Reads /proc. On a profile that has revoked host power it is skipped entirely, and the
        // route still answers (with the reason).
        const snapshot = await readLocalLiveSnapshot(data.sessions)
        return new Response(JSON.stringify(snapshot), {
          status: 200,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      } catch {
        return new Response(JSON.stringify({ liveSessionIds: [], liveProcesses: [] }), {
          status: 200,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    if (url.pathname === '/api/data' && req.method === 'GET') {
      try {
        // `?partial=1` (the web app): answer within about a second, with a partial payload marked as
        // such when the first build is still running. Without it — the MCP, the VS Code extension,
        // anything older — the answer is the full build, exactly as before.
        const wantPartial = url.searchParams.get('partial') === '1'
        // `slim=1`: the first screen's payload, a fraction of the full one. Keep this independent
        // from `partial=1` so the web probe and older clients asking explicitly for slim cannot
        // accidentally receive the full 6+ MB response.
        const wantSlim = url.searchParams.get('slim') === '1'
        // The full read waits at most FULL_READ_WAIT_MS for the build that holds every change it could have seen; past
        // that it answers the previous build with `stale: true` (QA R5: an agent must not sit a minute on a slow build).
        const bounded = wantPartial ? null : await buildApiResponseWithin()
        const data = bounded ? bounded.data : await buildApiResponseForClient()
        const staleFields = bounded?.stale ? { stale: true, ...(bounded.builtAt ? { staleBuiltAt: new Date(bounded.builtAt).toISOString() } : {}) } : {}
        const unscoped = data
        // Live open-session detection — computed per request (not part of the cached build)
        // so it reflects `claude` processes in real time.
        const local = await readLocalLiveSnapshot(data.sessions)
        const { liveSessionIds, liveProcesses } = local
        const liveUnavailable = local.liveUnavailable
        // The build is serialized once (`serializedData`); only the live fields are added per request.
        const live = { liveSessionIds, liveProcesses, ...(liveUnavailable ? { liveUnavailable } : {}), ...staleFields }
        if (data.sessions) {
          // ONE encoding of this build for every client (data-response-cache.ts): a validator the
          // client can revalidate with, a 304 when its copy is current, and the same bytes otherwise.
          const liveJson = JSON.stringify(live)
          const enc = negotiateEncoding(req.headers.get('Accept-Encoding'))
          const { etag, bytes } = encodedBody(versionOf(unscoped), liveJson, enc, wantSlim, () =>
            `${(wantSlim ? slimSerialized(unscoped) : serializedData(data)).slice(0, -1)},${liveJson.slice(1)}`)
          const patchHeaders: Record<string, string> = {}
          if (!wantSlim && !data.partial && featureOn('adapter-chat')) {
            const { dataRevision, rememberDataBuild } = await import('./data-patch')
            rememberDataBuild(unscoped)
            patchHeaders['X-Agentistics-Data-Revision'] = dataRevision(unscoped)
          }
          const baseHeaders = { ...CORS_HEADERS, ...patchHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-cache', ETag: etag, Vary: [CORS_HEADERS['Vary' as keyof typeof CORS_HEADERS], 'Accept-Encoding'].filter(Boolean).join(', ') }
          if (etagMatches(req.headers.get('If-None-Match'), etag)) return new Response(null, { status: 304, headers: baseHeaders })
          const out = await bytes
          return new Response(out as BodyInit, {
            status: 200,
            headers: { ...baseHeaders, ...(enc ? { 'Content-Encoding': enc } : {}), 'Content-Length': String(out.byteLength) },
          })
        }
        const body = JSON.stringify({ ...(wantSlim && data.sessions ? slimApiResponse(data) : data), ...live })
        return new Response(body, {
          status: 200,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      } catch (err) {
        const safe = safeError(err, { verbose: PROFILE === 'local' })
        console.error('[/api/data]', safe.logLine)
        return new Response(JSON.stringify(safe.body), {
          status: safe.status ?? 500,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        })
      }
    }

    // GET /api/session — the exposure profile, its capabilities and the user's own switches.
    if (url.pathname === '/api/session' && req.method === 'GET') {
      const res = await handleSession(req)
      const headers = new Headers(res.headers)
      for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v)
      return new Response(res.body, { status: res.status, headers })
    }

    // Tags (B5) — saved groupings of repos/projects/models/harnesses, stored in ~/.agentistics/tags.json.
    // Every response is aggregate-only (never the sessions behind a tag).
    if ((url.pathname === '/api/tags' || url.pathname.startsWith('/api/tags/'))
        && ['GET', 'POST', 'PATCH', 'DELETE'].includes(req.method)) {
      const { handleTags } = await import('./tags-handlers')
      const res = await handleTags(req)
      const headers = new Headers(res.headers)
      for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v)
      return new Response(res.body, { status: res.status, headers })
    }

    // Serve embedded frontend assets (binary mode only)
    if (!url.pathname.startsWith('/api')) {
      const asset = serveStatic(url.pathname, req.headers.get('if-none-match'), req.headers.get('range'))
      if (asset) return asset
      // SPA fallback — any unknown path gets index.html
      const fallback = serveStatic('/index.html')
      if (fallback) return fallback
    }

    return new Response(JSON.stringify({ error: 'Not Found' }), {
      status: 404,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    })
}

/** A transcript viewer's payload with capability-pack text replaced (`pack-redact.ts`) before it leaves. */
const withoutPackText = <T>(v: T, url: URL): T => redactForViewer(v, engine()?.packs, url)

async function handleCompressed(req: Request, server: Server<WSData>): Promise<Response | undefined> {
  try {
    const res = await handleRequest(req, server)
    return res ? compressResponse(req, res) : res
  } catch (err) {
    const safe = safeError(err, { verbose: false })
    console.error(safe.logLine)
    const CORS_HEADERS = corsHeadersFor(req.headers.get('origin'), ALLOWED_ORIGINS, !SERVE_STATIC)
    return new Response(JSON.stringify(safe.body), { status: safe.status ?? 500, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } })
  }
}

// U8 (05-board-sync §6.2): which book is active — the machine's own, or the adopted workspace's — decided BEFORE anything reads one.
// With nothing adopted (the default: the `boardSync` flow is off) this answers the machine's own `tasks.json`, as it always did.
await import('./sessions/task-source').then(m => m.refreshActiveBook()).catch(() => {})

await bootstrapServer()

// Agentistics Cloud remote access: a no-op unless this machine is paired and the person turned it on here.
void (async () => {
  const [{ startCloudTunnel }, { readPreferences, updatePreferences }, { cloudSealedStore }] = await Promise.all([import('./cloud/tunnel/boot'), import('./preferences'), import('./vault/ops')])
  startCloudTunnel({
    port: PORT,
    store: cloudSealedStore(),
    readRemoteAccess: async () => (await readPreferences()).cloud?.remoteAccess === true,
    setRemoteAccess: async (on) => { await updatePreferences((p) => ({ cloud: { ...p.cloud, remoteAccess: on } })) },
    readRemoteSessions: async () => (await readPreferences()).cloud?.remoteSessions === true,
    // tunnel 1.2.0 `board.changed {rev}`: the board moved on the Cloud — the sync loop runs a cycle now
    readSpawnBudget: async () => (await import('./sessions/memory-probe')).readSpawnBudget(),
    onBoardChanged: () => { void import('./board-sync/host').then(m => m.boardSyncHost()?.wake(0)) },
  })
})().catch(() => {})

// The workspace board sync (05-board-sync): a no-op unless this machine is paired AND the Cloud's `boardSync` flow is on for it.
void (async () => {
  if (process.env.AGENTISTICS_BOARD_SYNC === '0') return
  const [{ BoardSyncHost, installBoardSyncHost }, { cloudSealedStore }, tasks] = await Promise.all([
    import('./board-sync/host'), import('./vault/ops'), import('./sessions/task-source'),
  ])
  const host = new BoardSyncHost({
    store: cloudSealedStore(), workspace: tasks.workspacePorts, activate: tasks.activateBoard, activeWorkspace: tasks.activeBoardWorkspace, sessions: tasks.knownSessions, engineLinked: tasks.engineLinkedIds, log: console.log,
  })
  installBoardSyncHost(host)
  tasks.onBookWrite(() => host.wake())
  host.start()
})().catch(() => {})

// SESSAO.AVISO-NA-THREAD: the "last message was only a notice" mark survives a restart. `last-message.ts` does no IO
// (the delivery guard pins every writer), so the server binds it to each session's registry row before the first
// request can note one. A message to an id with no registry row stays in memory, as it always did.
{
  const { bindLastMessagesStore } = await import('./sessions/last-message')
  const { patchSession, readRegistry } = await import('./sessions/registry')
  type Mark = { at: string; from?: string; kind?: string }
  const stored = new Map<string, Mark>()
  for (const s of await readRegistry().catch(() => [])) if (s.lastMessage) stored.set(s.id, s.lastMessage)
  bindLastMessagesStore({
    read: () => stored.entries(),
    save: async (id, m) => {
      if (m) stored.set(id, m); else stored.delete(id)
      await patchSession(id, { lastMessage: m })
    },
  })
}

try {
// Build the DNS-rebinding allowlist before the first request can arrive, and keep it fresh (an
// interface that comes up later — a VPN, a tailnet — joins within a minute). Never per request.
startHostAllowlistRefresh()
// PORT (47291) is always the api + mcp endpoint.
Bun.serve<WSData>({ hostname: '0.0.0.0', port: PORT, idleTimeout: 60, maxRequestBodySize: LIMITS.ingestBodyBytes, websocket: _wsHandlers, fetch: handleCompressed })
startCheckinTimer()
// Scheduled autonomous mode: at each window edge, tell the running sessions and refresh the browsers.
void import('./away').then(async m => m.startAwayScheduleTimer(() => {
  void import('./sse').then(sse => sse.broadcastAwayChanged()).catch(() => {})
  void import('./sessions/fleet-web').then(f => f.kickFleet()).catch(() => {})
})).catch(() => {})
// Binary mode also serves the web dashboard on WEB_PORT (47292) — that's the URL you open.
// Same handler → the SPA's same-origin `/api/*` calls resolve against 47292 and just work,
// while 47291 stays the dedicated api + mcp port.
if (SERVE_STATIC) {
  Bun.serve<WSData>({ hostname: '0.0.0.0', port: WEB_PORT, idleTimeout: 60, maxRequestBodySize: LIMITS.ingestBodyBytes, websocket: _wsHandlers, fetch: handleCompressed })
}
// F2.0b — take back the structured sessions whose child outlived the previous server (a relay held
// it). This process owns them; the fleet's first poll waits for the re-attach, so none reads `lost`.
{
  void import('./sessions/index').then(m => m.reattachStructuredSessions())
    .catch(e => console.warn(`[sessions] structured re-attach failed: ${e instanceof Error ? e.message : 'unknown'}`))
}

const _ESC = '\x1b'
const _R   = `${_ESC}[0m`
const _B   = `${_ESC}[1m`
const _D   = `${_ESC}[2m`
const _AM  = `${_ESC}[38;5;208m`
const _EM  = `${_ESC}[92m`
const _CY  = `${_ESC}[96m`
const _WH  = `${_ESC}[97m`

const _SEP = `${_D}${''.repeat(44)}${_R}`
const _DOT = `${_EM}●${_R}`
const _URL = (u: string) => `${_CY}${_B}${u}${_R}`

const _UI_PORT = process.env.VITE_PORT ?? '47292'
// Binary mode: the web dashboard has its own port (WEB_PORT, 47292). Dev: Vite's port.
const _WEB_URL = SERVE_STATIC ? `http://localhost:${WEB_PORT}` : `http://localhost:${_UI_PORT}`

process.stdout.write(
  `\n${_SEP}\n` +
  `  ${_B}${_AM}agentistics${_R}\n` +
  `${_SEP}\n` +
  `  ${_WH}web${_R}  ${_DOT}  ${_URL(_WEB_URL)}\n` +
  `  ${_WH}api${_R}  ${_DOT}  ${_URL(`http://localhost:${PORT}`)}\n` +
  `  ${_WH}mcp${_R}  ${_DOT}  ${_D}agentistics (stdio → http://localhost:${PORT})${_R}\n` +
  `${_SEP}\n\n`
)

// The journal's FIRST import (`journal/backfill.ts`): started by the server itself, but never on the
// startup path. It waits until the server has been answering for a while, runs as a low-priority
// child, and is re-checked every half hour so an import that died resumes. Unref'd timers: they
// never keep the process alive.
const scheduleBackfillCheck = (catchUp = false) => {
  void (async () => {
    const [{ JOURNAL_ENABLED, JOURNAL_PATH, JOURNAL_BACKFILL_PATH }, { maybeStartAutoBackfill }] = await Promise.all([
      import('./config'), import('./journal/backfill'),
    ])
    const adapterVersions = await (async () => {
        try {
          const { loadEngine, engineIntegrations } = await import('./engine/load')
          await loadEngine()
          return Object.fromEntries(Object.entries(engineIntegrations()).flatMap(([h, i]) => i?.version ? [[h, i.version] as const] : []))
        } catch { return undefined }
      })()
      const d = maybeStartAutoBackfill({ catchUp, journalEnabled: JOURNAL_ENABLED, journalPath: JOURNAL_PATH, progressPath: JOURNAL_BACKFILL_PATH, env: process.env, ...(adapterVersions ? { adapterVersions } : {}) })
    if (d.start) console.log('[journal] history reconciliation started in the background at low priority — `agentop journal status` shows its progress')
  })().catch(err => console.error('[journal] first import check failed:', err instanceof Error ? err.message : String(err)))
}
// One line with the boot's own clock, so a slow start can be read off the service's journal.
console.log(`[boot] +${Math.round(performance.now())} ms listening on ${PORT}${SERVE_STATIC ? ` and ${WEB_PORT}` : ''}`)
// Anonymous daily usage signal: tried at boot and every 6 h; `sendTelemetry` itself sends at most once per UTC day.
void startTelemetrySchedule({
  enabled: async () => (await readPreferences()).telemetryEnabled !== false,
  clear: () => usageTelemetry.clear(),
  ping: () => sendTelemetry({ enabled: true, loadSessions: async () => (await buildApiResponse()).sessions }),
  capture: async () => usageTelemetry.captureHarness((await buildApiResponse()).sessions),
  send: () => usageTelemetry.sendClosedDays(),
  sendToday: () => usageTelemetry.sendToday(),
  pending: () => usageTelemetry.pendingClosed(),
  log: line => console.warn(line),
})
// Which ports this data dir's server listens on, beside its lock — so a CLI bounce from this data dir
// restarts THIS server on its own ports, never whatever answers on the default one (`server-ports.ts`).
// NAVEGADOR S1: clean up browsers/profiles a previous server left behind (by saved PID, identity
// checked). Off the startup path, and a no-op where no browser ever ran.
void import('./browser/browser-web').then(m => m.scheduleBrowserSweep({ dataDir: AGENTISTICS_DATA_DIR, agentisticsPorts: [PORT, WEB_PORT] }))
  .catch(() => {})
void import('./server-ports').then(m => m.recordServerPorts(AGENTISTICS_DATA_DIR, { pid: process.pid, port: PORT, webPort: WEB_PORT }))
  .catch(err => console.error('[boot] could not record the server ports:', err instanceof Error ? err.message : String(err)))

// B4.6: the machine-local door to the engine's native runtime (`runtime-socket.ts`): `agentop code`
// on this machine drives sessions HOSTED here through it. Bound only when the engine asks for it and
// removed on exit. Never on the startup path.
{
  void (async () => {
    try {
      await loadEngine()
      const { shouldBindRuntimeSocket, startRuntimeSocket } = await import('./runtime-socket')
      const routes = () => engine()?.routes ?? null
      if (!shouldBindRuntimeSocket({ routes: routes() })) return
      const sock = startRuntimeSocket({
        dataDir: AGENTISTICS_DATA_DIR,
        routes,
        guard: pathname => {
          const off = routeServiceDenied(pathname)
          if (off) return off
          const needed = routeCapability(pathname)
          const denied = needed ? capabilityDenied(needed) : null
          return denied
        },
      })
      process.on('exit', () => sock.stop())
      process.on('SIGTERM', () => sock.stop())
      console.log(`[boot] +${Math.round(performance.now())} ms runtime socket ${sock.path}`)
    } catch (err) {
      console.warn('[runtime-socket] not bound:', err instanceof Error ? err.message : String(err))
    }
  })()
}
setTimeout(() => scheduleBackfillCheck(true), 120_000).unref()
setInterval(() => scheduleBackfillCheck(), 30 * 60_000).unref()

// Never replay approvals, attempted pane writes, or ended sessions. Re-check current chat policy every pass.
setInterval(() => {
  if (!CAPS.localChat) return
  void readPreferences().then(p => {
    if (chatAllowed(CAPS.localChat, p.chatEnabled)) return import('./sessions/fleet-web').then(m => m.drainPromptOutbox(CAPS.localShell))
  }).catch(() => {})
}, 15_000).unref()
void import('./resources/rebuild-pressure').then(m => m.startResourceDiagnostics()).catch(() => {})
// Agentask thread replies QUEUED for a session that was not running (or sat on a dialog) are typed
// in once it can take a prompt — a reopen, a dialog answered. Never where the profile denies host power. One book read per tick when nothing is queued;
// the fleet is read only when something is. See `task-threads.ts`.
if (CAPS.localShell) {
  let flushing = false
  setInterval(() => {
    if (flushing) return
    flushing = true
    void (async () => {
      const [{ flushQueuedDeliveries }, { readPreferences }] = await Promise.all([import('./sessions/task-threads'), import('./preferences')])
      const prefs = await readPreferences().catch(() => ({} as { lang?: string }))
      const n = await flushQueuedDeliveries((prefs as { lang?: string }).lang === 'pt' ? 'pt' : 'en')
      if (n > 0) console.log(`[agentask] delivered ${n} queued thread repl${n === 1 ? 'y' : 'ies'}`)
      // HANDOFF.RELAY: what the owner wrote into a leader AFTER its hand-off reaches the successor.
      const [{ flushAllHandoffRelays }, { runFleetAction }] = await Promise.all([import('./sessions/handoff-relay-io'), import('./sessions/fleet-web')])
      const lang = (prefs as { lang?: string }).lang === 'pt' ? 'pt' : 'en'
      const relayed = await flushAllHandoffRelays(async (id, text) => (await runFleetAction(lang, { action: 'prompt', id, text })).ok)
      if (relayed > 0) console.log(`[handoff] relayed ${relayed} owner message(s) to a successor`)
    })().catch(err => console.error('[agentask] queued thread replies:', err instanceof Error ? err.message : String(err)))
      .finally(() => { flushing = false })
  }, 30_000).unref()
  // FLUXO.ENTREGA-DSL — the delivery watch (CI → publicado on the release signal; blocked pieces: wake the leader every
  // 30 min, defer after 2 h, dependencies lift themselves). Runs here on every build, not only behind the experimental
  // flows flag: non-blocking is a property of the flow, so the tick cannot depend on an opt-in. The engine's own
  // `entrega-vigiar` timer calls the SAME `tick`, which is serialised in this process, so two ticks never double a wake.
  // One small file read per minute when nothing is in CI or blocked.
  setInterval(() => {
    void import('./delivery/host').then(m => { m.enableAutoReconcile(); return m.deliveryService().tick() })
      .then(r => { if (r.actions.length) console.log(`[entrega] ${r.actions.join(', ')}`) })
      .catch(err => console.error('[entrega] tick:', err instanceof Error ? err.message : String(err)))
  }, 60_000).unref()
  // CONTA.AUTO — a session stopped at its account's usage limit moves, once per limit episode, to another account of the
  // same harness that has room (`sessions/auto-switch.ts`). Off with the Settings switch or without multiple accounts;
  // a tick does nothing when no session is limit-blocked (one registry read + the tail of each live transcript).
  let autoSwitching = false
  setInterval(() => {
    if (autoSwitching) return
    autoSwitching = true
    void (async () => {
      const [{ runAutoSwitchTick, defaultAutoSwitchDeps }, { readPreferences }] = await Promise.all([import('./sessions/auto-switch-io'), import('./preferences')])
      const prefs = await readPreferences().catch(() => ({} as { lang?: string }))
      const r = await runAutoSwitchTick(await defaultAutoSwitchDeps((prefs as { lang?: string }).lang === 'pt' ? 'pt' : 'en'))
      if (r.moved.length) console.log(`[auto-switch] moved ${r.moved.length} limit-blocked session(s) to an account with room`)
    })().catch(err => console.error('[auto-switch]', err instanceof Error ? err.message : String(err)))
      .finally(() => { autoSwitching = false })
  }, 60_000).unref()
}
} catch (err: unknown) {
  const { isAddressInUse, EXIT_INSTANCE_HELD } = await import('./service-exit')
  if (isAddressInUse(err)) {
    // Another server answers on this port. The dedicated code, not 0 and not 1: a service manager
    // must neither restart this (it is not a crash — see service-exit.ts) nor record it as a clean
    // stop of a server that never ran.
    // Name the holder rather than assume it is agentop (port-holder.ts): this server already holds
    // the data-dir lock, so a second agentop server on this data dir cannot be the one.
    const { findPortHolder, portHeldSentence, portOfListenError } = await import('./port-holder')
    const detail = err instanceof Error ? err.message : String(err)
    const port = portOfListenError(detail, PORT)
    console.error(`[server] ${portHeldSentence(port, await findPortHolder(port).catch(() => undefined))} — exiting (${EXIT_INSTANCE_HELD}). (${detail})`)
    process.exit(EXIT_INSTANCE_HELD)
  }
  throw err
}
