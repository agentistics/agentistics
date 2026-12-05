/**
 * cors.ts — explicit origin allowlist.
 *
 * The dashboard is same-origin (the SPA is served by this very process), so in production NO
 * cross-origin browser access is needed at all: the correct answer for an unknown origin is to
 * emit no Access-Control-Allow-Origin header. Non-browser clients (agentop member push,
 * ci-push, the MCP server) never send an Origin and are unaffected by CORS.
 *
 * Configure extra origins with AGENTISTICS_ALLOWED_ORIGINS (comma-separated, scheme+host+port).
 * Matching is exact — never a suffix test, which is how `evil-metrics.example.com` sneaks in.
 *
 * Dev mode adds NOTHING here: the dev UI reaches the API through its own proxy, which makes every
 * dashboard request same-origin, so the rule is identical in dev and in a built binary. `dev` stays
 * in the signature only because the engine reuse surface (engine-api `ReuseSurface`) names it.
 */

export function originAllowed(origin: string | null, allowlist: string[], _dev: boolean): boolean {
  if (!origin || origin === 'null') return false
  return allowlist.includes(origin)
}

export function corsHeadersFor(
  origin: string | null,
  allowlist: string[],
  dev: boolean,
): Record<string, string> {
  const base: Record<string, string> = {
    'Access-Control-Allow-Methods': 'GET, PUT, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Agentistics-Request',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  }
  if (!originAllowed(origin, allowlist, dev)) return base
  return { ...base, 'Access-Control-Allow-Origin': origin!, 'Access-Control-Allow-Credentials': 'true' }
}
