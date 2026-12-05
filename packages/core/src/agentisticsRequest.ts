/**
 * The header every client of the agentistics API sends on a state-changing call (spec 2026-11-30
 * §6.1, slice S8). The server's body rule refuses a multipart upload or a bodiless write (POST,
 * PUT, PATCH, DELETE) with 415 unless the request is same-origin, carries its own Origin, or
 * carries this header. A browser cannot add it to a cross-origin request without a CORS preflight,
 * which the server grants only to the explicit allowlist — so it is a proof of "not a forged simple
 * request", never a secret.
 *
 * PURE, dependency-free: the CLI, the MCP bridge, the VS Code extension and the web read it.
 */
export const AGENTISTICS_REQUEST_HEADER = 'X-Agentistics-Request'
export const AGENTISTICS_REQUEST_VALUE = '1'

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS'])

/**
 * `init` with the header added when the method changes state. A GET is returned untouched (its
 * headers object is not even copied), so wrapping every call of a client costs nothing on reads.
 * Existing headers are kept, in whatever form they were given.
 */
export function withAgentisticsRequest<T extends { method?: string; headers?: unknown }>(
  init?: T,
): Omit<T, 'headers'> & { headers?: T['headers'] | Record<string, string> } {
  const base = (init ?? {}) as T
  const method = (base.method ?? 'GET').toUpperCase()
  if (SAFE.has(method)) return base
  const merged: Record<string, string> = {}
  const h = base.headers
  if (h && typeof (h as { forEach?: unknown }).forEach === 'function' && !Array.isArray(h)) {
    ;(h as { forEach: (cb: (v: string, k: string) => void) => void }).forEach((v, k) => { merged[k] = v })
  } else if (Array.isArray(h)) {
    for (const [k, v] of h as [string, string][]) merged[k] = v
  } else if (h && typeof h === 'object') {
    Object.assign(merged, h as Record<string, string>)
  }
  merged[AGENTISTICS_REQUEST_HEADER] = AGENTISTICS_REQUEST_VALUE
  return { ...base, headers: merged }
}
