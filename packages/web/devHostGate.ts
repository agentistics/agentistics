/**
 * devHostGate.ts — the dev server answers only to the names this machine answers to.
 *
 * Under `bun run dev` the browser talks to Vite, not to the server, so the Host the server checks
 * (`host-allow.ts`) is first seen HERE. Vite's own host check is off (`allowedHosts: true`) because
 * it cannot know the names the server accepts (a configured origin's, for one). This plugin applies
 * the server's own rule instead — `host-allow-rules.ts`, the same pure functions — fed by the facts
 * this process can read without running anything: the hostname, every interface address (the LAN
 * IP, the tailnet 100.x address) and `AGENTISTICS_ALLOWED_ORIGINS`, with this dev server's port as
 * the one port it owns. A request whose Host fails is answered 421 and is neither proxied nor
 * served; a WebSocket handshake likewise.
 *
 * The tailnet's own NAMES (MagicDNS, `tailscale serve`) are not discovered here — that needs the
 * tailscale command, which the built server runs and this dev process does not. To open the dev
 * server by such a name, list its origin in `AGENTISTICS_ALLOWED_ORIGINS`; its address works as is.
 *
 * The proxy then forwards the Host and Origin unchanged (`changeOrigin: false`), so the server
 * judges the same request a built binary would receive on its web port.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { hostname as osHostname, networkInterfaces } from 'node:os'
import type { Duplex } from 'node:stream'
import type { Plugin, ViteDevServer } from 'vite'
import {
  buildHostAllowlist, hostAllowed, parseAllowedOrigins,
  type HostAllowlist, type HostVerdict,
} from '../server/server/host-allow-rules'

/** What the allowlist is built from. Everything but the port; the port is the dev server's own. */
export interface DevHostFacts {
  hostname: string | null
  interfaceAddresses: readonly string[]
  allowedOrigins: readonly string[]
  /** An https origin known to proxy to this dev server. The plugin itself never discovers one. */
  secureOrigin: string | null
  /** The tailnet's names for this node. The plugin itself never discovers them. */
  magicDnsNames: readonly string[]
}

/** PURE: the verdict for one Host against these facts, owning exactly `port`. */
export function devHostVerdict(hostHeader: string | null, facts: DevHostFacts, port: number): HostVerdict {
  return hostAllowed(hostHeader, devAllowlist(facts, port))
}

export function devAllowlist(facts: DevHostFacts, port: number): HostAllowlist {
  return buildHostAllowlist({
    hostname: facts.hostname,
    interfaceAddresses: facts.interfaceAddresses,
    ports: [port],
    allowedOrigins: facts.allowedOrigins,
    secureOrigin: facts.secureOrigin,
    magicDnsNames: facts.magicDnsNames,
  })
}

const REFUSAL = JSON.stringify({
  error: 'misdirected_host',
  message: 'This dev server does not answer to that host name. To reach it by that name on purpose, add its origin to AGENTISTICS_ALLOWED_ORIGINS.',
})
/** Where a refused handshake's URL is pointed, so no later upgrade listener (proxy, HMR) takes it. */
const REFUSED_PATH = '/__agentistics_misdirected_host'

const REFRESH_MS = 60_000

function localFacts(previous: readonly string[]): DevHostFacts {
  let host: string | null = null
  try { host = osHostname() } catch { /* none */ }
  let addrs: string[] | null = null
  try {
    addrs = []
    for (const list of Object.values(networkInterfaces())) for (const info of list ?? []) addrs.push(info.address)
  } catch { addrs = null }
  return {
    hostname: host,
    // A failed read keeps the previous list, as the server does: a transient error must not
    // narrow the allowlist and lock out the address a phone is open on.
    interfaceAddresses: addrs ?? previous,
    allowedOrigins: parseAllowedOrigins(process.env.AGENTISTICS_ALLOWED_ORIGINS),
    secureOrigin: null,
    magicDnsNames: [],
  }
}

function portOf(server: ViteDevServer): number | null {
  const addr = server.httpServer?.address()
  if (addr && typeof addr === 'object') return addr.port
  const configured = server.config.server.port
  return typeof configured === 'number' ? configured : null
}

export function devHostGate(): Plugin {
  return {
    name: 'agentistics:dev-host-gate',
    apply: 'serve',
    configureServer(server) {
      let facts = localFacts([])
      let cached: { port: number; list: HostAllowlist } | null = null
      const listFor = (port: number): HostAllowlist => {
        if (!cached || cached.port !== port) cached = { port, list: devAllowlist(facts, port) }
        return cached.list
      }
      // Interfaces come and go (a VPN, a new Wi-Fi), so the list is rebuilt on a timer, never per request.
      const timer = setInterval(() => { facts = localFacts(facts.interfaceAddresses); cached = null }, REFRESH_MS)
      timer.unref?.()
      server.httpServer?.on('close', () => clearInterval(timer))

      const allowed = (req: IncomingMessage): boolean => {
        const port = portOf(server)
        const host = typeof req.headers.host === 'string' ? req.headers.host : null
        return port !== null && hostAllowed(host, listFor(port)).ok
      }

      // Before every other listener, so neither the proxy nor HMR ever sees a refused handshake.
      server.httpServer?.prependListener('upgrade', (req: IncomingMessage, socket: Duplex) => {
        if (allowed(req)) return
        req.url = REFUSED_PATH
        socket.end(
          `HTTP/1.1 421 Misdirected Request\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(REFUSAL)}\r\nConnection: close\r\n\r\n${REFUSAL}`,
        )
      })

      // Installed here, before Vite's own middlewares (the proxy among them).
      server.middlewares.use((req: IncomingMessage, res: ServerResponse, next: () => void) => {
        if (allowed(req)) return next()
        res.statusCode = 421
        res.setHeader('Content-Type', 'application/json')
        res.setHeader('Connection', 'close')
        res.end(REFUSAL)
      })
    },
  }
}
