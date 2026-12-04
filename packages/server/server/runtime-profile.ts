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
