/**
 * host-allow-rules.ts — PURE: which Host names this machine answers to, and the verdict for one.
 *
 * The rule behind `host-allow.ts`'s gate (see that file for why it exists and what each allowlist
 * entry is for). It lives here, with NO imports, so every process that answers a browser on this
 * machine can apply the very same rule: the server itself, and the web dev server
 * (`packages/web/devHostGate.ts`), which reads this file without pulling the server's config in.
 * One rule, one place: a second copy would be a second answer.
 */

// ---------------------------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------------------------

export interface ParsedHost {
  /** Lowercased, trailing dot stripped; an IPv6 address canonical and WITHOUT brackets or zone. */
  host: string
  port: number | null
}

/** A registered name or IPv4 literal: letters, digits, dot, hyphen, underscore. Nothing else. */
const NAME_RE = /^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/
const PORT_RE = /^\d{1,5}$/
/** What may sit between the brackets before canonicalisation: hex, colons, a dotted IPv4 tail. */
const IPV6_RE = /^[0-9a-f:.]+$/

function parsePort(raw: string): number | null | undefined {
  if (!PORT_RE.test(raw)) return undefined
  const n = Number(raw)
  return n >= 1 && n <= 65535 ? n : undefined
}

/**
 * The canonical text of an IPv6 literal — the form a browser writes into a URL and hence into a
 * Host header — or null when it is not one. The zone id (`%eth0`, or `%25eth0` as RFC 6874 spells
 * it inside a URL) is dropped: it names an interface on the SENDER, not a different address.
 */
export function canonicalIpv6(raw: string): string | null {
  const bare = raw.toLowerCase().split('%')[0]!
  if (!bare.includes(':') || !IPV6_RE.test(bare)) return null
  try {
    const h = new URL(`http://[${bare}]/`).hostname
    return h.slice(1, -1)
  } catch {
    return null
  }
}

/**
 * `{ host, port }` from a raw Host header, or null for anything that is not a plain authority.
 * Userinfo, paths, queries, whitespace, an unbracketed IPv6 and an out-of-range port are all junk:
 * a browser never sends them, so a request carrying one is not one this gate needs to understand.
 */
export function parseHostHeader(raw: string | null): ParsedHost | null {
  if (!raw) return null
  const s = raw.toLowerCase()
  if (s.length > 1024) return null

  if (s.startsWith('[')) {
    const close = s.indexOf(']')
    if (close < 0) return null
    const inner = s.slice(1, close)
    const zoneless = inner.split('%')[0]!
    if (inner.includes('%') && !/^%(25)?[a-z0-9._~-]+$/.test(inner.slice(zoneless.length))) return null
    const host = canonicalIpv6(zoneless)
    if (!host) return null
    const rest = s.slice(close + 1)
    if (rest === '') return { host, port: null }
    if (!rest.startsWith(':')) return null
    const port = parsePort(rest.slice(1))
    return port === undefined ? null : { host, port }
  }

  const colon = s.indexOf(':')
  if (colon !== s.lastIndexOf(':')) return null // an IPv6 literal must be bracketed
  let name = colon < 0 ? s : s.slice(0, colon)
  let port: number | null = null
  if (colon >= 0) {
    const p = parsePort(s.slice(colon + 1))
    if (p === undefined) return null
    port = p
  }
  if (name.endsWith('.')) name = name.slice(0, -1)
  if (!name || !NAME_RE.test(name)) return null
  return { host: name, port }
}

// ---------------------------------------------------------------------------------------------
// The allowlist
// ---------------------------------------------------------------------------------------------

export interface HostAllowlist {
  /** Local names and addresses (normalised as `parseHostHeader` returns them). Need an own port. */
  readonly names: ReadonlySet<string>
  /** The ports this server itself listens on. */
  readonly ports: ReadonlySet<number>
  /** Exact `host port` pairs from configured/discovered origins. Pass whatever the port. */
  readonly origins: ReadonlySet<string>
}

export interface HostAllowlistInput {
  hostname: string | null
  interfaceAddresses: readonly string[]
  ports: readonly number[]
  allowedOrigins: readonly string[]
  secureOrigin: string | null
  /** From `magicDnsNames` — the tailnet's names for this node. Absent/empty when tailscale is not. */
  magicDnsNames?: readonly string[]
}

const originKey = (host: string, port: number): string => `${host} ${port}`

/** An origin as a `{host, port}` with the scheme's default port filled in, or null if unusable. */
function parseOrigin(origin: string): ParsedHost & { port: number } | null {
  let url: URL
  try { url = new URL(origin) } catch { return null }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  const parsed = parseHostHeader(url.host)
  if (!parsed) return null
  return { host: parsed.host, port: parsed.port ?? (url.protocol === 'https:' ? 443 : 80) }
}

/** Normalise one name/address the way `parseHostHeader` would present it, or null. */
function normaliseLocal(raw: string): string | null {
  const v6 = canonicalIpv6(raw)
  if (v6) return v6
  const parsed = parseHostHeader(raw)
  return parsed && parsed.port === null ? parsed.host : null
}

export function buildHostAllowlist(input: HostAllowlistInput): HostAllowlist {
  const names = new Set<string>(['localhost', '::1'])
  if (input.hostname) {
    const h = normaliseLocal(input.hostname)
    if (h) {
      names.add(h)
      if (!h.endsWith('.local')) names.add(`${h}.local`)
    }
  }
  for (const addr of input.interfaceAddresses) {
    const a = normaliseLocal(addr)
    if (a) names.add(a)
  }
  for (const n of input.magicDnsNames ?? []) {
    const m = normaliseLocal(n)
    if (m) names.add(m)
  }

  const origins = new Set<string>()
  for (const o of input.allowedOrigins) {
    const p = parseOrigin(o)
    if (p) origins.add(originKey(p.host, p.port))
  }
  if (input.secureOrigin) {
    const p = parseOrigin(input.secureOrigin)
    if (p) {
      origins.add(originKey(p.host, p.port))
      // The tailnet name resolves to this machine, so reaching it directly on our own ports
      // (http://<name>.ts.net:47292) is the same machine by the same name.
      names.add(p.host)
    }
  }

  return { names, ports: new Set(input.ports), origins }
}

/**
 * The ports that are this server's own. In dev (`!serveStatic`) the page is served by Vite, on
 * VITE_PORT or 47292 — a browser on the Vite page sends that port in its Host.
 */
export function ownPorts(input: { port: number; webPort: number; serveStatic: boolean; vitePort: string | undefined }): number[] {
  const ports = new Set<number>([input.port, input.webPort])
  if (!input.serveStatic) {
    const v = parsePort(input.vitePort ?? '47292')
    if (v !== undefined && v !== null) ports.add(v)
  }
  return [...ports]
}

/**
 * The names the tailnet resolves to this node, from the output of `tailscale status --json`:
 * `Self.DNSName` as-is (trailing dot stripped, lowercased) and its first label, which MagicDNS also
 * answers inside the tailnet. `[]` for anything else — no Self, no DNSName, a value that is not a
 * plain host name. Someone else's format, so every step is checked.
 */
export function magicDnsNames(status: unknown): string[] {
  if (!status || typeof status !== 'object') return []
  const self = (status as { Self?: unknown }).Self
  if (!self || typeof self !== 'object') return []
  const raw = (self as { DNSName?: unknown }).DNSName
  if (typeof raw !== 'string') return []
  const full = parseHostHeader(raw)
  if (!full || full.port !== null || full.host.includes(':')) return []
  const short = full.host.split('.')[0]!
  return short === full.host ? [full.host] : [full.host, short]
}

/** `AGENTISTICS_ALLOWED_ORIGINS` as a list, parsed the one way every reader of it parses it. */
export function parseAllowedOrigins(raw: string | undefined): string[] {
  return (raw ?? '').split(',').map(s => s.trim()).filter(Boolean)
}

// ---------------------------------------------------------------------------------------------
// The verdict
// ---------------------------------------------------------------------------------------------

export type HostVerdict =
  | { ok: true }
  | { ok: false; reason: 'missing' | 'malformed' | 'foreign-host' | 'foreign-port'; host: string | null }

/** How much of a hostile header is echoed back. */
const ECHO_MAX = 256
const echo = (raw: string): string => (raw.length > ECHO_MAX ? raw.slice(0, ECHO_MAX) : raw)

const LOOPBACK_V4 = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/
/** `::ffff:7f00:1` — the canonical spelling of `::ffff:127.0.0.1`. The high byte 0x7f is 127. */
const MAPPED_V4_HEX = /^::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}$/

function isLoopback(host: string): boolean {
  if (host === 'localhost' || host === '::1') return true
  const m = LOOPBACK_V4.exec(host)
  if (m) return m.slice(1).every(o => Number(o) <= 255)
  if (MAPPED_V4_HEX.test(host)) return true
  if (host.startsWith('::ffff:')) return isLoopback(host.slice(7))
  return false
}

export function hostAllowed(hostHeader: string | null, allowlist: HostAllowlist): HostVerdict {
  if (!hostHeader) return { ok: false, reason: 'missing', host: null }
  const parsed = parseHostHeader(hostHeader)
  if (!parsed) return { ok: false, reason: 'malformed', host: echo(hostHeader) }
  const { host, port } = parsed

  // An exact origin somebody allowed (or tailscale serve proves) passes whatever the port.
  if (port === null) {
    if (allowlist.origins.has(originKey(host, 80)) || allowlist.origins.has(originKey(host, 443))) return { ok: true }
  } else if (allowlist.origins.has(originKey(host, port))) {
    return { ok: true }
  }

  if (!isLoopback(host) && !allowlist.names.has(host)) {
    return { ok: false, reason: 'foreign-host', host: echo(hostHeader) }
  }
  if (port === null || !allowlist.ports.has(port)) {
    return { ok: false, reason: 'foreign-port', host: echo(hostHeader) }
  }
  return { ok: true }
}
