/**
 * runtime-profile.ts — "what may this process start?", the sibling of `exposure.ts` ("what may a
 * client ask for?"). The two axes are independent; a feature has to pass both.
 *
 * `full` is every service on, exactly as without this module. `edge` is for a small shared machine
 * that serves chat and orchestration: no browser, no terminal multiplexer, no reading of other
 * assistants' history, no desktop integration.
 *
 * The choice is `AGENTISTICS_RUNTIME`, read from the process environment at boot only. Whoever
 * installs the service unit sets it; no route, preference or MCP tool changes it.
 *
 * Fail-closed: an unrecognised value resolves to `edge`.
 *
 * Pure (no filesystem, no `config.ts`), so `experimental-boot.ts` may import it before anything
 * else loads. The only runtime reads are the singletons at the bottom.
 */
import {
  AUTONOMOUS_FLOWS_PRIOR_ENV,
  EXPERIMENTAL_APPLIED_ENV,
  EXPERIMENTAL_APPLIED_OFF_ENV,
  HARNESS_ORDER,
  type HarnessId,
} from '@agentistics/core'

export type RuntimeProfile = 'full' | 'edge'

type Env = Record<string, string | undefined>

export interface Services {
  browser: boolean
  terminals: boolean
  foreignHarnesses: boolean
  desktopIntegration: boolean
  stt: boolean
  backgroundBackfill: boolean
  housekeeping: boolean
  updateCheck: boolean
  telemetry: boolean
  /** The harnesses the server reads, watches, registers with and starts. */
  harnessScope: readonly HarnessId[]
}

export interface RuntimeResolution {
  profile: RuntimeProfile
  /** Why this configuration must not boot, or `null`. */
  conflict: string | null
}

/** The exit code of a boot refused for a conflicting configuration (`EX_CONFIG` in sysexits.h). */
export const EXIT_RUNTIME_CONFLICT = 78

const EDGE_HARNESS_SCOPE: readonly HarnessId[] = ['hermes']

function profileOf(raw: string | undefined): RuntimeProfile {
  if (raw === undefined || raw === '' || raw === 'full') return 'full'
  return 'edge' // `edge`, and any unknown value → most restrictive
}

export function resolveRuntime(env: Env): RuntimeResolution {
  const raw = env.AGENTISTICS_RUNTIME
  const profile = profileOf(raw)
  if (profile === 'full') return { profile, conflict: null }

  const clashes: string[] = []
  const exposure = env.AGENTISTICS_EXPOSURE
  if (exposure === 'local' || exposure === 'lan') clashes.push(`AGENTISTICS_EXPOSURE=${exposure}`)
  if (env.AGENTISTICS_ALLOW_LOCAL_SHELL === '1') clashes.push('AGENTISTICS_ALLOW_LOCAL_SHELL=1')
  if (clashes.length === 0) return { profile, conflict: null }

  const chosen = raw === 'edge'
    ? 'AGENTISTICS_RUNTIME=edge'
    : `AGENTISTICS_RUNTIME=${JSON.stringify(raw)} (unrecognised, treated as edge)`
  return {
    profile,
    conflict: `${chosen} cannot be combined with ${clashes.join(' and ')}: the edge runtime is always public, with no local shell. ` +
      'Unset the conflicting variables, or unset AGENTISTICS_RUNTIME.',
  }
}

export function servicesFor(profile: RuntimeProfile, env: Env = {}): Services {
  const full = profile === 'full'
  return {
    browser: full,
    terminals: full,
    foreignHarnesses: full,
    desktopIntegration: full,
    // Speech-to-text costs gigabytes per call: on edge only the admin's own opt-in brings it back.
    stt: full || env.AGENTISTICS_EDGE_STT === '1',
    backgroundBackfill: full,
    housekeeping: full,
    updateCheck: full,
    telemetry: full,
    harnessScope: full ? HARNESS_ORDER : EDGE_HARNESS_SCOPE,
  }
}

// ---------------------------------------------------------------------------------------------
// The route table: which SERVICE a path starts. Same shape as `capability-guard.ts` (an EXACT map,
// a PREFIXES list, and a read-only walk of both for the tests), and consulted at the same place,
// BEFORE the capability check, so an edge refusal says which service is off.
//
// `edge ⇒ public`, so the capability guard already closes most of these on the edge; this table is
// the second, independent axis (CAPS: what a client may ask for; SERVICES: what this process may
// start). A route that only the chat needs (`/api/fleet`, `/api/fleet/new`, chat, events, tasks)
// is deliberately NOT here.
// ---------------------------------------------------------------------------------------------

export type ServiceName = Exclude<keyof Services, 'harnessScope'>

export interface ServiceRoute {
  readonly path: string
  readonly match: 'exact' | 'prefix'
  readonly service: ServiceName
  /** Set when the path answers for ONE method only (the other method is not a service route). */
  readonly method?: string
}

const SERVICE_EXACT: ReadonlyMap<string, ServiceName> = new Map<string, ServiceName>([
  ['/api/exec', 'terminals'],
  ['/api/fleet/stream', 'terminals'],
  ['/api/fleet/input', 'terminals'],
  ['/api/fleet/resize', 'terminals'],
  ['/api/chat-tty', 'foreignHarnesses'],
  ['/api/chat-harnesses', 'foreignHarnesses'],
  ['/api/projects-list', 'foreignHarnesses'],
  ['/api/billing/detect', 'foreignHarnesses'],
  ['/api/plan-limits', 'foreignHarnesses'],
  ['/api/journal/import', 'foreignHarnesses'],
  ['/api/fleet/transcribe', 'stt'],
  ['/api/upgrade', 'updateCheck'],
])

/**
 * One path, two jobs, told apart by METHOD: `GET /api/fleet/attach` hands out the command that ENTERS
 * a live terminal, `POST` uploads a chat attachment. A caller that states no method gets the
 * stricter answer (the terminal one), as in `capability-guard.ts`.
 */
const SERVICE_BY_METHOD: ReadonlyMap<string, { readonly method: string; readonly service: ServiceName }> = new Map([
  ['/api/fleet/attach', { method: 'GET', service: 'terminals' }],
])

/** Prefix (no trailing slash) → service. Matches `<prefix>` and `<prefix>/…` only. */
const SERVICE_PREFIXES: ReadonlyArray<readonly [string, ServiceName]> = [
  ['/api/browser', 'browser'],
  ['/api/shell', 'terminals'],
  ['/api/claude-sessions', 'foreignHarnesses'],
  ['/api/codex-sessions', 'foreignHarnesses'],
  ['/api/gemini-sessions', 'foreignHarnesses'],
  ['/api/copilot-sessions', 'foreignHarnesses'],
  ['/api/nay-sessions', 'foreignHarnesses'],
  ['/api/clean', 'housekeeping'],
]

/** Every registration, read-only, so a test can WALK the table instead of restating it. */
export function registeredServiceRoutes(): readonly ServiceRoute[] {
  const out: ServiceRoute[] = []
  for (const [path, service] of SERVICE_EXACT) out.push(Object.freeze({ path, match: 'exact' as const, service }))
  for (const [path, { method, service }] of SERVICE_BY_METHOD) out.push(Object.freeze({ path, match: 'exact' as const, service, method }))
  for (const [path, service] of SERVICE_PREFIXES) out.push(Object.freeze({ path, match: 'prefix' as const, service }))
  return Object.freeze(out)
}

/** The service a request starts, or `null` when the route needs none. */
export function serviceForRoute(pathname: string, method?: string): ServiceName | null {
  const byMethod = SERVICE_BY_METHOD.get(pathname)
  if (byMethod && (method === undefined || method === byMethod.method)) return byMethod.service
  const exact = SERVICE_EXACT.get(pathname)
  if (exact) return exact
  for (const [prefix, service] of SERVICE_PREFIXES) {
    if (pathname === prefix || pathname.startsWith(prefix + '/')) return service
  }
  return null
}

const refuse = (body: Record<string, string>): Response =>
  new Response(JSON.stringify(body), { status: 403, headers: { 'Content-Type': 'application/json' } })

/**
 * A ready 403 when the service is off in this runtime, or `null` when the call may proceed.
 * The caller spreads CORS_HEADERS over the response (as for `capabilityDenied`).
 */
export function serviceDenied(
  service: ServiceName,
  services: Services = SERVICES,
  profile: RuntimeProfile = RUNTIME,
): Response | null {
  if (services[service]) return null
  return refuse({ error: 'service_disabled', service, profile })
}

/** `serviceDenied` for a request: the table lookup and the answer in one call. */
export function routeServiceDenied(
  pathname: string,
  method?: string,
  services: Services = SERVICES,
  profile: RuntimeProfile = RUNTIME,
): Response | null {
  const service = serviceForRoute(pathname, method)
  return service ? serviceDenied(service, services, profile) : null
}

/**
 * A ready 403 when a start asks for a harness this runtime does not serve. `full` serves them all
 * and answers `null` for ANY value (what is not a harness is refused downstream, as ever); on the
 * edge anything that is not a string in `harnessScope` is out of scope.
 */
export function harnessOutOfScope(
  harness: unknown,
  services: Services = SERVICES,
  profile: RuntimeProfile = RUNTIME,
): Response | null {
  if (harnessInScope(harness, services, profile)) return null
  return refuse({ error: 'harness_out_of_scope', harness: typeof harness === 'string' ? harness : '', profile })
}

/** Whether this runtime serves `harness`. `full` serves every value (what is not a harness is refused downstream). */
export function harnessInScope(
  harness: unknown,
  services: Services = SERVICES,
  profile: RuntimeProfile = RUNTIME,
): boolean {
  if (profile === 'full') return true
  return typeof harness === 'string' && (services.harnessScope as readonly string[]).includes(harness)
}

/**
 * The sentence for a start, reopen, resume or fork of a harness this runtime does not serve, or
 * `null`. For the layers BELOW the HTTP routes (the host's `spawnManaged` and every verb above it),
 * which answer in words rather than with a Response.
 */
export function harnessScopeMessage(
  harness: unknown,
  services: Services = SERVICES,
  profile: RuntimeProfile = RUNTIME,
): string | null {
  if (harnessInScope(harness, services, profile)) return null
  const asked = typeof harness === 'string' ? harness : ''
  return `This server does not start the "${asked}" assistant: only the ones its runtime profile serves.`
}

/** The experimental rows the edge runtime decides itself, whatever the preference or variable said. */
const FORCED_FEATURES: readonly { id: string; env: string; value: '0' | '1' }[] = [
  // Without the engine's chat channel there is no structured chat.
  { id: 'adapter-chat', env: 'AGENTISTICS_ADAPTER_CHAT', value: '1' },
  { id: 'flows', env: 'AGENTISTICS_FLOWS', value: '0' },
]

const OFF_VARIABLES: readonly string[] = [
  'AGENTISTICS_JOURNAL_BACKFILL',
  'AGENTISTICS_CLAUDE_USAGE',
  'AGENTISTICS_ANTIGRAVITY_USAGE',
  'AGENTISTICS_OPENCODE_USAGE',
]

/**
 * Write the edge runtime's forced flags into `env`; on `full` it touches nothing. Unlike the
 * experimental preference, these override an explicit variable.
 *
 * The forced rows are also removed from the "written by the experimental rule" bookkeeping, so a
 * later toggle on a running server sees them as explicit and leaves them alone. The autonomous-mode
 * marker is dropped for the same reason: switching that mode off must not unset the forced value.
 */
export function applyRuntimeFlags(profile: RuntimeProfile, env: Env): void {
  if (profile === 'full') return

  for (const f of FORCED_FEATURES) env[f.env] = f.value
  const forced = new Set(FORCED_FEATURES.map(f => f.id))
  for (const key of [EXPERIMENTAL_APPLIED_ENV, EXPERIMENTAL_APPLIED_OFF_ENV]) {
    const ids = (env[key] ?? '').split(',').filter(id => id !== '' && !forced.has(id))
    if (ids.length > 0) env[key] = ids.join(',')
    else delete env[key]
  }
  delete env[AUTONOMOUS_FLOWS_PRIOR_ENV]

  for (const name of OFF_VARIABLES) env[name] = '0'
  const scope = servicesFor(profile).harnessScope
  for (const id of HARNESS_ORDER) {
    if (!scope.includes(id)) env[`AGENTISTICS_HARNESS_${id.toUpperCase()}`] = '0'
  }
}

// ---------------------------------------------------------------------------
// Runtime singletons, read once from process.env (as `PROFILE` / `CAPS` in exposure.ts).
// ---------------------------------------------------------------------------

export const RUNTIME: RuntimeProfile = resolveRuntime(process.env).profile
export const SERVICES: Services = servicesFor(RUNTIME, process.env)
