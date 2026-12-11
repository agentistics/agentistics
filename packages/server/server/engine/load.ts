/**
 * engine/load.ts — the host's ONE door to an engine.
 *
 * `engine-slot.generated.ts` says WHICH engine this build carries (or `null`: the community build);
 * this module creates it once, judges it against the contract, and hands the rest of the host three
 * answers: `engine()`, `engineIntegrations()` and `engineStatus()`. Nothing else in the host names
 * the slot, the in-tree engine or an engine package.
 *
 * Rules it exists to hold:
 * - **A failed or mismatched engine never takes the product down.** Creating it throws → logged
 *   with a `safeError` ref, `load-failed`. A contract version this host cannot serve →
 *   `api-mismatch`. A route or command the host refuses → `load-failed`, with every refusal logged.
 *   In all three the host runs as a community build.
 * - **An engine route may not weaken the guard on its own door.** `checkEngine` is given the
 *   capability guard's own table, so a route declaring any other capability than the one this
 *   repository holds for its prefix is refused.
 * - **`AGENTISTICS_ENGINE=0` switches a present engine off** (`disabled`) — the free path on an
 *   official binary, for a person who wants it.
 * - **Loading is lazy and happens once.** A process that never asks never loads one, and `bin/cli.ts`
 *   imports the slot for every command — so every heavy import sits behind a call.
 */
import { closeAllEngineSockets, installSocketSessions } from './engine-sockets'
import {
  ENGINE_API_VERSION,
  checkEngine,
  protectedGlobs,
  type CreateEngine,
  type Engine,
  type EngineHostServices,
  type EngineRefusal,
  type EngineSpawnBudget,
  type EngineStatus,
  type IntegrationRegistry,
} from '@agentistics/engine-api'
import type { AgentisticsEvent } from '@agentistics/core'
import type { SpawnBudget } from '../sessions/spawn-admission'
import { CPU_REFUSE_PER_CORE } from '../sessions/spawn-admission'
import { createEngine as slotEngine } from '../engine-slot.generated'
import { engineSecrets, routeEngineVaultAudit } from '../vault/engine-secrets'
import { engineMachineSecrets } from '../vault/machine-secrets-host'
import { hostEngineBoard } from './engine-board'
import { hostDelegateMembers } from './engine-delegate'
import { hostBookPort } from './engine-book-host'
import { nativeVaultRefs } from '../vault/grants'
import { flowHostOps } from '../flows/host-ops'
import { createStructuredSessions } from './structured-handle'

export type HostEngine = Engine<AgentisticsEvent>
export type HostIntegrations = IntegrationRegistry<AgentisticsEvent>

interface Loaded {
  status: EngineStatus
  engine: HostEngine | null
}

let loaded: Loaded | null = null
let loading: Promise<Loaded> | null = null

export interface LoadEngineOptions {
  /** Default: the slot. `null` = the community build. */
  create?: CreateEngine<AgentisticsEvent> | null
  /** Default: the real host services (`hostServices()`). */
  host?: () => Promise<EngineHostServices<AgentisticsEvent>> | EngineHostServices<AgentisticsEvent>
  /** Default `process.env`. */
  env?: Record<string, string | undefined>
  /** Default `console.error`. */
  log?: (line: string) => void
}

/** PURE. The sentence a refusal is logged with. */
export function refusalLine(r: EngineRefusal): string {
  switch (r.kind) {
    case 'api-mismatch': return `the engine was built against contract ${r.engine}; this host serves ${r.host}`
    case 'route-not-reserved': return `the engine offered a route under ${r.prefix}, which is not a reserved prefix`
    case 'route-capability': return `the engine declared ${r.declared} for ${r.prefix}; the host's guard holds ${r.expected ?? 'nothing'} there`
    case 'duplicate-command': return `the engine offered the verb ${r.verb} twice`
    case 'surface': return `the engine announced a surface (${r.id || 'no id'}) the host cannot place: ${r.reason}`
    case 'surface-no-route': return `the engine announced surfaces but serves no route under /api/engine/x`
    case 'mcp-tool': return `the engine declared an MCP tool (${r.name || 'no name'}) the host cannot expose: ${r.reason}`
    case 'mcp-tool-no-route': return `the engine declared MCP tools but serves no route under /api/engine/x`
    case 'host-slot': return `the engine named a host-slot module the host will not load (${r.module || 'no module'})`
    case 'host-slot-no-route': return `the engine offers a host slot but serves no route under /api/engine/x`
  }
}

/** PURE. `AGENTISTICS_ENGINE=0` (or `false`/`off`/`no`) switches a present engine off. */
export function engineDisabled(env: Record<string, string | undefined>): boolean {
  const v = env.AGENTISTICS_ENGINE?.trim().toLowerCase()
  return v === '0' || v === 'false' || v === 'off' || v === 'no'
}

/**
 * Creates and judges the engine. Never throws. The first call's options win: this is a process-wide
 * decision, and a second caller asking with different options is asking a question that was already
 * answered (tests reset with `resetEngineForTests`).
 */
export function loadEngine(opts: LoadEngineOptions = {}): Promise<EngineStatus> {
  if (loaded) return Promise.resolve(loaded.status)
  loading ??= doLoad(opts).then(l => { loaded = l; return l })
  return loading.then(l => l.status)
}

async function doLoad(opts: LoadEngineOptions): Promise<Loaded> {
  const create = opts.create === undefined ? slotEngine : opts.create
  const env = opts.env ?? process.env
  const log = opts.log ?? ((l: string) => console.error(l))
  if (create === null) return { status: { present: false, reason: 'community-build' }, engine: null }
  if (engineDisabled(env)) return { status: { present: false, reason: 'disabled' }, engine: null }

  let engine: HostEngine
  try {
    const host = await (opts.host ?? hostServices)()
    engine = await create(host)
  } catch (err) {
    const { safeError } = await import('../errors')
    const safe = safeError(err, { verbose: false })
    log(`[engine] the engine failed to load (ref ${safe.body.ref}) — running as a community build`)
    log(safe.logLine)
    return { status: { present: false, reason: 'load-failed' }, engine: null }
  }

  const { routeCapability } = await import('../capability-guard')
  const refusals = checkEngine(engine, ENGINE_API_VERSION, routeCapability)
  if (refusals.length > 0) {
    for (const r of refusals) log(`[engine] refused: ${refusalLine(r)}`)
    try { await engine.dispose() } catch { /* a dispose that throws changes nothing here */ }
    const mismatch = refusals.some(r => r.kind === 'api-mismatch')
    log(`[engine] the engine was not loaded — running as a community build`)
    return { status: { present: false, reason: mismatch ? 'api-mismatch' : 'load-failed' }, engine: null }
  }

  // Frozen: what was judged is what runs. A route list mutated after the check would be a route the
  // guard never saw.
  Object.freeze(engine.routes)
  Object.freeze(engine.commands)
  // J.7 0.2 §C: the fleet row's Agentiskills badge reads the engine's in-memory `activeAll` (`pack-badge.ts`).
  const packs = engine.packs
  if (packs) {
    const { setPackActiveReader } = await import('../sessions/pack-badge')
    setPackActiveReader(() => packs.activeAll() as unknown as Record<string, unknown[]>)
  }
  return { status: { present: true, manifest: engine.manifest }, engine }
}

/** The loaded engine, or `null` (not loaded yet, community build, disabled, refused). */
export function engine(): HostEngine | null {
  return loaded?.engine ?? null
}

/**
 * Ask the engine one of its own routes IN-PROCESS — what a host surface (the data build, the fleet, the
 * CLI) does when it needs the engine's answer without going back out through its own HTTP door. The same
 * route list the HTTP door walks, so a path is reachable here exactly when it is reachable there. `null`:
 * no engine (a community build, switched off, refused), or no route of its owns that path. The CALLER
 * decides whether the native gate (`native-gate.ts`) allows asking; the engine's own `flag-off`
 * refusal still applies.
 */
export async function engineFetch(path: string, init?: RequestInit): Promise<Response | null> {
  await loadEngine()
  const live = engine()
  if (!live) return null
  const url = new URL(path, 'http://127.0.0.1')
  for (const route of live.routes) {
    if (url.pathname !== route.prefix && !url.pathname.startsWith(route.prefix + '/')) continue
    const res = await route.handle(new Request(url, init), url, { clientIp: '127.0.0.1' })
    if (res !== null) return res
  }
  return null
}

/** The engine's integrations, or `{}`. What the journal is fed from — `{}` feeds it nothing. */
export function engineIntegrations(): HostIntegrations {
  return loaded?.engine?.integrations ?? {}
}

/**
 * What this process knows NOW. Before a load has finished, a build with no engine in its slot is
 * already known to be a community build; one with an engine is answered once `loadEngine` resolves
 * — callers that report it (`/api/engine`, `--version`) await the load first.
 */
export function engineStatus(): EngineStatus {
  if (loaded) return loaded.status
  return { present: false, reason: slotEngine === null ? 'community-build' : 'load-failed' }
}

/** Whether this BUILD carries an engine at all, answered without loading it. */
export function buildHasEngine(): boolean {
  return slotEngine !== null
}

/**
 * What a request under a RESERVED prefix gets when no engine route answers it. With no engine (a
 * community build, or one switched off or refused at load) it is `404 engine-absent`, never the
 * SPA's index.html; with an engine that has no matching route it is a plain `404 not_found`.
 * PURE, so the community-build answer is testable without booting a server.
 */
export function reservedPrefixMiss(live: boolean, status: EngineStatus): { status: 404; body: Record<string, unknown> } {
  return live ? { status: 404, body: { error: 'not_found' } } : { status: 404, body: { error: 'engine-absent', engine: status } }
}

export async function disposeEngine(): Promise<void> {
  // The sockets the host opened for the engine go first (close 1001), engine or not.
  try { closeAllEngineSockets('engine disposed') } catch { /* never on the way out */ }
  const e = loaded?.engine
  if (!e) return
  try { await e.dispose() } catch { /* never on the way out */ }
}

/** Tests only. */
export function resetEngineForTests(): void {
  loaded = null
  loading = null
}

/**
 * PURE. The policy floor handed to an engine, from the backup plan's `secret` rows.
 *
 * `globs` is the floor (1.3) — `protectedGlobs()` from the contract, so the host and every engine
 * derive it ONE way. `paths` is the 1.2 member, kept for an engine built against 1.2: the old
 * `$HOME`-joined rows (so nothing it used to receive is withdrawn) plus the absolute form of every
 * glob, which is how a `contains` row such as `.key` reaches an engine that only reads paths.
 */
export function hostFloor(
  secrets: readonly { pattern: string; match: 'prefix' | 'contains' }[],
  home: string,
): { globs: readonly string[]; paths: readonly string[] } {
  const globs = protectedGlobs(secrets)
  const root = home.replace(/\/+$/, '')
  const paths = new Set<string>(secrets.map(r => `${root}/${r.pattern}`))
  for (const g of globs) paths.add(g.startsWith('~/') ? `${root}/${g.slice(2)}` : g)
  return { globs: Object.freeze(globs), paths: Object.freeze([...paths].sort()) }
}

/**
 * PURE. The admission measurement as an engine reads it — from the SAME `readSpawnBudget()` result
 * `admitSpawn` decides from. `null` (no `/proc/meminfo`) is `unmeasured: true` with a zero budget
 * that carries no meaning; a measured budget carries its swap alarm, which refuses first.
 */
export function engineSpawnBudget(read: SpawnBudget | null): EngineSpawnBudget {
  if (!read) return { budget: { max: 0, used: 0, left: 0, percent: 0 }, unmeasured: true }
  const b = read.budget
  // RES.1 — the HOST's rule, expressed through the fields the engine API already has, so an engine
  // built against it decides exactly as `admitSpawn` does without an API change: `left` already holds
  // back the heavy-job reserve, a saturated CPU makes it 0, and the swap alarm is no longer passed —
  // the host stopped refusing on swap %, and an engine that kept refusing on it would be a second
  // rule for one question.
  const saturated = read.load !== undefined && read.load.cores > 0
    && read.load.load1 / read.load.cores >= CPU_REFUSE_PER_CORE
  const left = saturated ? 0 : b.left
  const alarm = b.alarm === 'sessions' || saturated ? 'sessions' as const : undefined
  return {
    budget: { max: b.max, used: b.used, left, percent: b.percent, ...(alarm ? { alarm } : {}) },
    unmeasured: false,
  }
}

/** The wiring of `host.cloud`: heavy modules load only when the engine asks. */
async function hostCloudPort() {
  const [{ createHostCloud }, { onCredentialChange }, { forgetCloudStatus, readCloudStatus }, { version }] = await Promise.all([
    import('./host-cloud'),
    import('../cloud/identity'),
    import('../cloud-routes'),
    import('../../../../package.json'),
  ])
  return createHostCloud({
    readStatus: async () => {
      const { cloudRouteDeps } = await import('../backup-routes')
      return readCloudStatus(await cloudRouteDeps(), false)
    },
    version,
    forget: forgetCloudStatus,
    subscribe: (cb) => onCredentialChange(() => cb()),
  })
}

/** The engine's `cloudProxyAllows` (1.34); no engine, or one that fails, allows nothing. */
export async function engineProxyAllows(method: string, path: string): Promise<boolean | 'download'> {
  try {
    await loadEngine()
    const answer = engine()?.cloudProxyAllows?.(method, path)
    return answer === 'download' ? 'download' : answer === true
  } catch {
    return false
  }
}

/**
 * The real host services. Everything machine-specific an engine may use arrives here; each member
 * reads the host's own module rather than re-deriving it, and the heavy ones are imported lazily.
 */
export async function hostServices(): Promise<EngineHostServices<AgentisticsEvent>> {
  const [config, { CAPS }, { readJsonLimited }, { safeError }, { omittedSecrets }] = await Promise.all([
    import('../config'),
    import('../exposure'),
    import('../limits'),
    import('../errors'),
    import('../backup/backup-plan'),
  ])
  const floor = hostFloor(omittedSecrets(), config.HOME_DIR)

  let lang: 'en' | 'pt' = 'en'
  try {
    const { readPreferences } = await import('../preferences')
    lang = (await readPreferences()).lang === 'pt' ? 'pt' : 'en'
  } catch { /* an unreadable preferences file leaves the default */ }

  const { buildReuseSurface } = await import('./reuse-surface')
  const readers = await buildReuseSurface()
  const { fleetHub } = await import('./fleet-hub')

  const structuredSessionsHost = createStructuredSessions({
    backend: async () => (await import('../sessions')).resolveBackend(),
    alive: async id => (await import('../sessions/input-web')).inputSessionLive(id),
  })
  installSocketSessions(structuredSessionsHost)

  let journal: import('../journal/types').Journal | null = null
  return {
    paths: {
      dataDir: config.AGENTISTICS_DATA_DIR,
      defaultDataDir: config.DEFAULT_AGENTISTICS_DATA_DIR,
      contentDir: config.CONTENT_DIR,
      home: config.HOME_DIR,
      harnessRoots: {
        claude: config.CLAUDE_DIR,
        codex: config.CODEX_DIR,
        gemini: config.GEMINI_DIR,
        copilot: config.COPILOT_DIR,
        antigravity: config.ANTIGRAVITY_DIR,
        kimi: config.KIMI_DIR,
        opencode: config.OPENCODE_DIR,
        hermes: config.HERMES_DIR,
      },
      opencodeDbPath: config.OPENCODE_DB_PATH,
    },
    journal: {
      async sink() {
        if (!config.JOURNAL_ENABLED) return null
        if (!journal) {
          const { openJournal } = await import('../journal/journal')
          journal = await openJournal()
        }
        const j = journal
        return j.status().state === 'open' ? { append: events => j.append([...events]) } : null
      },
      // ART.2: rare events (the artifact store's metadata), paged through the side table.
      async readRare(types, opts) {
        if (!config.JOURNAL_ENABLED) return []
        if (!journal) {
          const { openJournal } = await import('../journal/journal')
          journal = await openJournal()
        }
        const j = journal
        if (!j.readTypes || j.status().state !== 'open') return []
        const out: AgentisticsEvent[] = []
        let cursor = 0
        for (let page = 0; page < 1000; page++) {
          const r = await j.readTypes(types, cursor, 1000)
          for (const e of r.events) if (!opts?.sessionId || e.sessionId === opts.sessionId) out.push(e)
          if (r.events.length === 0 || r.cursor === cursor) break
          cursor = r.cursor
        }
        return out
      },
      status() {
        if (!journal) return config.JOURNAL_ENABLED ? { state: 'closed' } : { state: 'disabled', reason: 'flag-off' }
        const s = journal.status()
        return s.reason === undefined ? { state: s.state } : { state: s.state, reason: s.reason }
      },
    },
    // The policy floor is DERIVED from the backup plan's `secret` rows — the one table that already
    // names every credential path on this machine — never restated.
    protectedGlobs: floor.globs,
    protectedPaths: floor.paths,
    caps: CAPS,
    // Retained for the engine's pinned contract (it still reads it); there is no central any more.
    isCentral: () => false,
    flag: name => (
      name === 'provider' ? config.providerFlagOn()
        : name === 'live' ? config.JOURNAL_LIVE_ENABLED
          : name === 'flows' ? process.env.AGENTISTICS_FLOWS === '1'
          : process.env.AGENTISTICS_INGEST === '1'
    ),
    flows: { ops: flowHostOps() },
    // 1.17: the engine's own sessions here; a surface reaches ITS session through its socket (structured-handle.ts).
    structuredSessions: structuredSessionsHost.engine,
    audit: e => {
      // 1.5: `vault.*` events go to the machine's own vault/audit.jsonl, never to Mongo.
      if (routeEngineVaultAudit(e)) return
      void import('../audit').then(m => m.writeAudit(e)).catch(() => {})
    },
    readJsonLimited,
    safeError,
    spawnBudget: async () => {
      const { readSpawnBudget } = await import('../sessions/memory-probe')
      return engineSpawnBudget(await readSpawnBudget())
    },
    notify: n => {
      void import('../sse').then(m => m.broadcastNotification(n)).catch(() => {})
    },
    // B8.8: the variables a person's MCP declaration names (`{env:VAR}`) — read only when named.
    environment: { get: name => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? process.env[name] : undefined) },
    // B6.4: the origins this server answers on — the browser runtime never drives them.
    serverOrigins: [`http://127.0.0.1:${config.PORT}`, `http://localhost:${config.PORT}`, `http://[::1]:${config.PORT}`],
    // B6.6: memory, folded from the same journal the engine writes its `memory.noted` events to.
    memory: (() => {
      let svc: import('../memory-service').MemoryService | null = null
      const get = async () => {
        if (svc) return svc
        const { createMemoryService } = await import('../memory-service')
        svc = createMemoryService({
          journal: async () => {
            if (!config.JOURNAL_ENABLED) return null
            if (!journal) {
              const { openJournal } = await import('../journal/journal')
              journal = await openJournal()
            }
            return journal.status().state === 'open' ? journal : null
          },
          contentDir: config.CONTENT_DIR,
          adapterVersion: `agentistics-server@${(await import('../version')).CURRENT_VERSION}`,
        })
        return svc
      }
      return {
        recall: async q => (await get()).recall(q),
        list: async () => (await get()).list(),
        forget: async chainId => (await get()).forget(chainId),
      }
    })(),
    // H17: a native session's own state change, into the `agentop events` channel and its desktop
    // delivery — the same inbox and notifier the fleet's poll uses. Fire-and-forget, never throws.
    events: {
      nativeSession: e => {
        void import('../events/native')
          .then(async m => m.recordNativeEvent(e, await m.liveNativeEventDeps()))
          .catch(() => {})
      },
    },
    lang: () => lang,
    // Filing a native session on the board: the ONE write into a public store an engine makes
    // (engine-interface spec §4.6), judged by the board exactly like a fleet session's filing.
    tasks: {
      fileNative: async link => {
        const { fileNativeSession } = await import('../sessions/task-web')
        const out = await fileNativeSession(link)
        return out.ok ? { ok: true, id: out.id } : { ok: false, reason: out.reason }
      },
      unfileNative: async sessionId => {
        const { loadTaskWorld } = await import('../sessions/task-source')
        await (await loadTaskWorld()).store.unfileNative(sessionId)
      },
      reportNativeUsage: async (sessionId, usage) => {
        const { reportNativeSessionUsage } = await import('../sessions/task-web')
        await reportNativeSessionUsage(sessionId, usage)
      },
      // 1.7 (B6.5): the board's own operations in process for a native session's board tools.
      board: hostEngineBoard(() => lang),
    },
    readers,
    // `SERVE_STATIC` is `sse.ts`'s own reading of the same variable; importing `sse` here would load
    // the embedded dashboard for every engine load.
    originPolicy: () => ({ allowedOrigins: [...config.ALLOWED_ORIGINS], dev: process.env.SERVE_STATIC !== '1' }),
    // 1.34 — signed in to the Cloud or not (engine/host-cloud.ts). No token or key crosses.
    cloud: await hostCloudPort(),
    // 1.5 — the vault, restricted to `engine/…` purposes (vault/engine-secrets.ts).
    secrets: engineSecrets(),
    // 1.23 — secrets sealed to this machine, usable with the vault locked (vault/machine-secrets.ts).
    machineSecrets: engineMachineSecrets(),
    now: () => new Date(),
    // 1.4: which contract this host speaks, and the fleet's confirmed transitions. The hub is fed by
    // this process's own fleet polls (`readRawFleetSnapshot`) and plans nothing while nobody listens.
    apiVersion: ENGINE_API_VERSION,
    // 1.7 (B6.2): delegation to another harness — consent (default deny), admission and filing are the host's.
    fleet: { subscribe: cb => fleetHub.subscribe(cb), ...hostDelegateMembers(() => lang, id => structuredSessionsHost.owner(id)) },
    // 1.26 (LIVRO.SEAMS slice 2): a book takeover's spawn / stop / retire / proof check, through the fleet's own doors.
    book: hostBookPort(() => lang),
    // 1.32 (J.5 D1b): the engine refuses a pack suggestion unless the session is interactive — the host says which it is.
    sessionMode: async id => {
      try {
        const row = (await (await import('../sessions/registry')).readRegistry()).find(s => s.id === id)
        if (!row) return null
        if (row.mode === 'no-questions') return 'no-questions'
        const { resolveContextAway } = await import('../sessions/spawn-context')
        const { awayActive } = await import('@agentistics/core')
        if (awayActive((await resolveContextAway(row.away)).away, Date.now())) return 'away'
        return row.parentSessionId ? 'worker-brief' : 'interactive'
      } catch { return null }
    },
    // 1.7 (A5.2): the API port, for an engine to write into a harness's OTel exporter config.
    serverPort: () => config.PORT,
    // 1.8 — VAULT.PERSONAL §8.3: a native session's granted secrets, as an env overlay per tool call and
    // a scrubber for its outputs. Grants of native sessions are keyed `native:<runtime session id>`, so a
    // managed (CLI) session's grant can never be read by a native session that happens to share an id.
    vaultRefs: nativeVaultRefs,
  }
}
