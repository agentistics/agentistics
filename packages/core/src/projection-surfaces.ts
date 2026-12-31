/**
 * Which surfaces read the PROJECTED answer (`GET /api/runtime/metrics`) instead of the legacy
 * `/api/data` arithmetic — the per-surface rollout of P3 (cutover order MCP → VS Code → TUI → web).
 *
 * **The projections are the DEFAULT on every surface** (the journal-backfill item): absent or blank
 * means all four; a list names exactly the surfaces that read the projections. The old `legacy` /
 * `none` fallback flag is GONE: it is ignored (the server logs one line saying so).
 *
 * This is the surface's side, nothing more. Whether projections EXIST is the server's
 * `AGENTISTICS_PROJECTIONS` gate: with it off the route answers 404 `projections_disabled`, and a
 * surface that opted in falls back to its legacy path. The two variables are separate because the
 * surfaces run in other processes (the MCP server, the TUI's CLI) whose environment is not the server's.
 *
 * A server without projections refuses (404), and every surface then reads `/api/data` by itself, so
 * the default costs nothing where the projections are off.
 */

export const PROJECTION_SURFACES_ENV = 'AGENTISTICS_PROJECTIONS_SURFACES'

export const PROJECTION_SURFACE_IDS = ['mcp', 'vscode', 'tui', 'web'] as const
export type ProjectionSurface = (typeof PROJECTION_SURFACE_IDS)[number]

type Env = Record<string, string | undefined>

/** The retired fallback flag's spellings. They no longer do anything; only the warning names them. */
const RETIRED_SURFACE_VALUES: readonly string[] = ['legacy', 'none']

const surfaceNames = (env: Env): string[] =>
  (env[PROJECTION_SURFACES_ENV] ?? '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean)

export function projectionSurfaces(env: Env = process.env): ProjectionSurface[] {
  const names = surfaceNames(env).filter(n => !RETIRED_SURFACE_VALUES.includes(n))
  if (names.length === 0 || names.includes('all')) return [...PROJECTION_SURFACE_IDS]
  return PROJECTION_SURFACE_IDS.filter(id => names.includes(id))
}

/** One plain line for the server log when the retired `legacy`/`none` flag is still set; `null` otherwise. */
export function retiredSurfacesFlagWarning(env: Env = process.env): string | null {
  const found = surfaceNames(env).filter(n => RETIRED_SURFACE_VALUES.includes(n))
  if (found.length === 0) return null
  return `[startup] ${PROJECTION_SURFACES_ENV}=${found[0]} no longer does anything: the projections are the only path. Remove the setting.`
}

export function projectionSurfaceOn(surface: ProjectionSurface, env: Env = process.env): boolean {
  return projectionSurfaces(env).includes(surface)
}

/**
 * LIVE.2's `sessions` surface (the chat, the tail and the reopen list read the journal's SESSION_SURFACE
 * projection). It is NOT one of the four metric surfaces and is NOT in the default set: it is on only
 * when `sessions` is NAMED, because its default-on is the owner's call after the 24 h memory
 * measurement (LIVE.4, spec `2026-10-02-live-sessions-from-journal` §6 C5). It moves no metric surface (C1),
 * and `projectionSurfaces()` ignores the token. Inert without an engine (C2) — the caller checks that.
 */
export const SESSIONS_SURFACE_TOKEN = 'sessions'

export function sessionsSurfaceOn(env: Env = process.env): boolean {
  return (env[PROJECTION_SURFACES_ENV] ?? '').split(',').some(s => s.trim().toLowerCase() === SESSIONS_SURFACE_TOKEN)
}
