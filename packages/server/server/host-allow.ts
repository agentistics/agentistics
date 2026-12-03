/**
 * host-allow.ts — refuse a `localShell` or `localChat` request whose Host header does not name this
 * machine (while this machine's own, unauthenticated profile is in force).
 *
 * ## The attack this closes: DNS rebinding
 *
 * `agentop server` answers on 0.0.0.0 with no authentication on the `local` profile, and the
 * `localShell` routes (`/api/exec`, `/api/fleet/*`, `/api/shell/*`, …) are shell access under
 * other names. The browser's same-origin policy is what normally keeps a random web page away
 * from them — and DNS rebinding defeats exactly that: `evil.example` is served once from the
 * attacker's host, then its DNS record is flipped to 127.0.0.1, and the page's own same-origin
 * `fetch('/api/exec')` now lands HERE. To the browser nothing crossed an origin, so neither CORS
 * nor the CSRF check (which trusts `Sec-Fetch-Site: same-origin`) objects. The ONE thing the
 * attacker cannot change is the name the browser was pointed at, which it sends as `Host:
 * evil.example:47291`. So the check is on the Host: a name this machine does not answer to is
 * refused before any route runs.
 *
 * ## What this does NOT change
 *
 * Who can reach the machine. The bind stays 0.0.0.0 and a LAN peer addressing the machine by its
 * own IP still gets through — that is a separate decision about the bind, not this one. This closes
 * the path where a web page borrows the person's own browser to reach the machine by a name that is
 * not the machine's.
 *
 * ## The allowlist, and why each entry is on it
 *
 * - Loopback: `localhost`, all of 127.0.0.0/8 (the whole block routes to lo, not only .1), `::1`,
 *   and the IPv4-mapped `::ffff:127.x.x.x` in both spellings.
 * - The machine's own hostname and `<hostname>.local` (mDNS), as a person types them.
 * - Every address `os.networkInterfaces()` reports — the LAN IP someone opens from a phone, the
 *   tailnet 100.x, Docker bridges, IPv6 with the zone id stripped. A rebinding page cannot make the
 *   browser send one of THESE as its Host; the attacker's name is always its own.
 * - The origins in AGENTISTICS_ALLOWED_ORIGINS, EXACTLY (host + port, default port by scheme) — the
 *   escape hatch for a name this module cannot discover (a reverse proxy, a split deployment).
 * - The https origin `tailscale serve` proxies to our web port (`secure-origin.ts`). Its name is
 *   also accepted on our own ports, since it provably resolves to this machine on the tailnet.
 * - The machine's MagicDNS name, full (`alien-wsl.seahorse-cobia.ts.net`) and short (`alien-wsl`),
 *   read from `tailscale status --json` → `Self.DNSName`. It is NOT os.hostname(): under WSL the
 *   kernel's hostname is the Windows machine's (`BRAIAODE2`) while the tailnet knows the node by
 *   the name it was registered under, and that is the name a phone on the tailnet types. Like the
 *   hostname, it counts only on our own ports. A rebinding page cannot borrow it: the attacker's
 *   page is served under the attacker's name, and MagicDNS answers these names only inside the
 *   tailnet, to this node.
 *
 * A local NAME must also carry one of the server's OWN ports. A Host with no port means 80/443,
 * which this server never listens on directly — only a proxy in front of it does, and that proxy's
 * origin is what AGENTISTICS_ALLOWED_ORIGINS is for.
 *
 * ## Cost
 *
 * The allowlist is built at startup and refreshed on a timer, NEVER per request: `hostAllowed` is a
 * parse plus a few Set lookups. `os.networkInterfaces()`, `tailscale serve status` and `tailscale
 * status` belong to the refresh, where a failure keeps the previous answer instead of reaching the
 * request path.
 *
 * ## A request with no Host at all
 *
 * Is not this gate's to judge, and never reaches it: `badRequestTarget` answers it 400 on EVERY
 * route, before anything parses the request's URL. Bun builds `req.url` out of the Host, so without
 * one it is a bare path that `new URL()` throws on — which used to surface as a 500 from wherever
 * the first parse happened to be.
 */
import { hostname as osHostname, networkInterfaces } from 'node:os'
import { routeCapability } from './capability-guard'
import type { Capabilities } from './exposure'
import { PORT, WEB_PORT, ALLOWED_ORIGINS } from './config'
import { readSecureOrigin } from './secure-origin'
import {
  buildHostAllowlist, hostAllowed, magicDnsNames, ownPorts, parseHostHeader,
  type HostAllowlist, type HostVerdict,
} from './host-allow-rules'

// The rule itself (parsing, the allowlist, the verdict) is pure and lives in host-allow-rules.ts,
// so the web dev server applies the very same one. Re-exported: callers keep importing it here.
export {
  buildHostAllowlist, canonicalIpv6, hostAllowed, magicDnsNames, ownPorts, parseHostHeader,
  type HostAllowlist, type HostAllowlistInput, type HostVerdict, type ParsedHost,
} from './host-allow-rules'

// ---------------------------------------------------------------------------------------------
// A request with no usable Host
// ---------------------------------------------------------------------------------------------

/**
 * A ready 400 when the request's URL cannot be built — no Host, an empty one, or one that makes
 * the URL unparseable — or null when `new URL(rawUrl)` is safe to call.
 *
 * `rawUrl` is `req.url` as Bun hands it over: `http://<Host><path>` normally, but the BARE PATH
 * (`/api/fleet`) when the Host is absent or empty (measured, both HTTP/1.0 and HTTP/1.1). Every
 * browser and every HTTP/1.1 client sends a Host, so this is a hand-written request, and it gets a
 * sentence rather than the 500 a throwing parse used to produce. Applies to every route: without a
 * URL there is no route to decide by. Nothing from the request is echoed back.
 */
export function badRequestTarget(rawUrl: string, hostHeader: string | null): Response | null {
  const respond = (error: string, message: string): Response =>
    new Response(JSON.stringify({ error, message }), { status: 400, headers: { 'Content-Type': 'application/json' } })
  if (!hostHeader || !hostHeader.trim()) {
    return respond(
      'missing_host',
      'This request carried no Host header, so the server cannot tell which site it was meant for. ' +
        'Every browser and HTTP/1.1 client sends one; send it.',
    )
  }
  try {
    const parsed = new URL(rawUrl)
    // A malformed %-escape on an /api path makes every route's `decodeURIComponent` throw (a 500).
    // Answered here, once, for every route: the address is the caller's mistake, not a server fault.
    if (parsed.pathname.startsWith('/api/')) {
      try { decodeURIComponent(parsed.pathname) } catch {
        return respond('bad_path', 'The address contains an invalid %-escape; send the id URL-encoded.')
      }
    }
    return null
  } catch {
    return respond(
      'bad_request_target',
      "This request's Host header and path do not form a URL the server can read, so it cannot be routed. " +
        'Send a plain host name (and port) in the Host header.',
    )
  }
}

// ---------------------------------------------------------------------------------------------
// The gate
// ---------------------------------------------------------------------------------------------

function refusalMessage(verdict: Exclude<HostVerdict, { ok: true }>, raw: string | null): string {
  if (verdict.reason === 'missing') {
    return 'The request carried no Host header, so this machine cannot tell which name it was reached by and refuses this route.'
  }
  if (verdict.reason === 'malformed') {
    return `The request's Host header "${verdict.host}" could not be read as a host name, so this machine refuses this route.`
  }
  const parsed = parseHostHeader(raw)
  const authority = parsed
    ? `${parsed.host.includes(':') ? `[${parsed.host}]` : parsed.host}${parsed.port === null ? '' : `:${parsed.port}`}`
    : verdict.host
  return (
    `This machine does not answer to the host "${verdict.host}" for this route. ` +
    `If you reach it by that name on purpose, add its origin to AGENTISTICS_ALLOWED_ORIGINS ` +
    `(for example http://${authority}) and restart agentop server.`
  )
}

/**
 * A ready 421 when a `localShell` or `localChat` route was reached by a name that is not this
 * machine's, or null when the request may proceed.
 *
 * Applies ONLY while `localShell` is ON. When it is off, the profile is an exposed one: the host
 * routes have already answered 403 (the capability guard runs first), and the chat routes are
 * reached by whatever public name the publisher gave the instance, behind their own sign-in. This
 * gate exists for the profile where nothing else asks who is calling.
 *
 * 421 Misdirected Request is the status for "this server is not authoritative for the name you
 * asked for", which is precisely the situation. The caller spreads CORS_HEADERS over it.
 */
export function hostGate(
  pathname: string,
  hostHeader: string | null,
  allowlist: HostAllowlist,
  caps: Capabilities,
): Response | null {
  const cap = routeCapability(pathname)
  if (cap !== 'localShell' && cap !== 'localChat') return null
  if (!caps.localShell) return null
  const verdict = hostAllowed(hostHeader, allowlist)
  if (verdict.ok) return null
  return new Response(
    JSON.stringify({ error: 'misdirected_host', host: verdict.host, message: refusalMessage(verdict, hostHeader) }),
    { status: 421, headers: { 'Content-Type': 'application/json' } },
  )
}

// ---------------------------------------------------------------------------------------------
// The runtime holder — impure. Built at startup and on a timer, never per request.
// ---------------------------------------------------------------------------------------------

const REFRESH_MS = 60_000

let current: HostAllowlist | null = null
let lastSecureOrigin: string | null = null
let lastMagicDns: string[] = []
/** Set once the "MagicDNS names are not allowlisted" line has been logged; re-armed by a success. */
let magicDnsWarned = false
let refreshTimer: ReturnType<typeof setInterval> | null = null

/** Every address the OS reports, or null when the read itself failed. */
function interfaceAddresses(): string[] | null {
  try {
    const out: string[] = []
    for (const list of Object.values(networkInterfaces())) {
      for (const info of list ?? []) out.push(info.address)
    }
    return out
  } catch {
    return null
  }
}

function safeHostname(): string | null {
  try { return osHostname() } catch { return null }
}

/**
 * Rebuild from the machine as it is now. A read that FAILS keeps the previous interface list: a
 * transient error must not narrow the allowlist to loopback and lock the person out of the LAN
 * address their phone is open on.
 */
function rebuildSync(): HostAllowlist {
  const addrs = interfaceAddresses() ?? lastInterfaces
  lastInterfaces = addrs
  current = buildHostAllowlist({
    hostname: safeHostname(),
    interfaceAddresses: addrs,
    ports: ownPorts({
      port: PORT,
      webPort: WEB_PORT,
      serveStatic: process.env.SERVE_STATIC === '1',
      vitePort: process.env.VITE_PORT,
    }),
    allowedOrigins: ALLOWED_ORIGINS,
    secureOrigin: lastSecureOrigin,
    magicDnsNames: lastMagicDns,
  })
  return current
}
let lastInterfaces: string[] = []

const TAILSCALE_TIMEOUT_MS = 2_000

/**
 * `tailscale status --json` → the MagicDNS names, or the reason there are none. Spawned the way
 * `readSecureOrigin` spawns `tailscale serve status` (same binary, same 2 s bound), and killed when
 * the bound is hit so a wedged daemon does not leave a process per minute behind.
 */
async function readMagicDns(): Promise<{ names: string[] } | { why: string }> {
  let proc: ReturnType<typeof Bun.spawn>
  try {
    proc = Bun.spawn(['tailscale', 'status', '--json'], { stdout: 'pipe', stderr: 'ignore' })
  } catch {
    return { why: 'the tailscale command is not installed' }
  }
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; try { proc.kill() } catch { /* already gone */ } }, TAILSCALE_TIMEOUT_MS)
  try {
    const out = await new Response(proc.stdout as ReadableStream).text()
    const code = await proc.exited
    if (timedOut) return { why: `tailscale status did not answer within ${TAILSCALE_TIMEOUT_MS / 1000} s` }
    if (code !== 0) return { why: `tailscale status exited with code ${code} (is tailscaled running and logged in?)` }
    let parsed: unknown
    try { parsed = JSON.parse(out) } catch { return { why: 'tailscale status --json printed something that is not JSON' } }
    const names = magicDnsNames(parsed)
    return names.length > 0 ? { names } : { why: 'tailscale status reports no MagicDNS name for this node (Self.DNSName)' }
  } catch {
    return { why: 'tailscale status could not be read' }
  } finally {
    clearTimeout(timer)
  }
}

async function refresh(): Promise<void> {
  rebuildSync()
  try {
    // A failure keeps the previous names, for the same reason a failed interface read does, and
    // says so ONCE per outage rather than on every tick of the timer.
    const dns = await readMagicDns()
    if ('names' in dns) {
      magicDnsWarned = false
      if (dns.names.join(' ') !== lastMagicDns.join(' ')) {
        lastMagicDns = dns.names
        rebuildSync()
      }
    } else if (!magicDnsWarned) {
      magicDnsWarned = true
      const kept = lastMagicDns.length > 0 ? ` Keeping the last known names (${lastMagicDns.join(', ')}).` : ''
      console.warn(`[host-allow] MagicDNS names are not allowlisted: ${dns.why}. Reach this machine by its IP or hostname, or add the origin to AGENTISTICS_ALLOWED_ORIGINS.${kept}`)
    }
  } catch { /* keep the previous value */ }
  try {
    // readSecureOrigin spawns `tailscale serve status --json` (memoized for a minute, bounded to
    // 2 s) and answers null for every failure. Only a REAL answer replaces the last one, so a
    // tailscale hiccup does not lock out the https origin somebody is using right now.
    const origin = await readSecureOrigin(WEB_PORT)
    if (origin !== null && origin !== lastSecureOrigin) {
      lastSecureOrigin = origin
      rebuildSync()
    }
  } catch { /* keep the previous value */ }
}

/**
 * The allowlist in force. Before the first refresh it is built synchronously from loopback +
 * hostname + interfaces + ALLOWED_ORIGINS (no secure origin yet), so the very first request is
 * never judged against an empty list — nor waved through by a missing one.
 */
export function currentHostAllowlist(): HostAllowlist {
  return current ?? rebuildSync()
}

/** Build now and every minute after. Idempotent; the timer never holds the process open. */
export function startHostAllowlistRefresh(): void {
  if (refreshTimer) return
  rebuildSync()
  const tick = () => { refresh().catch(err => console.error('[host-allow] refresh failed:', err)) }
  tick()
  refreshTimer = setInterval(tick, REFRESH_MS)
  refreshTimer.unref?.()
}
