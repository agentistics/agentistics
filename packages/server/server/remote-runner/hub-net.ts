/**
 * remote-runner/hub-net.ts — how the runner PROCESS reaches the hub (identity, heartbeat, checkpoints, the tunnel).
 *
 * The sandbox has no DNS and no way out but the outbound proxy: it is REQUIRED (there is no direct road, not even in
 * development), and every one of those calls leaves as `CONNECT <hub>:<port>` through it, authenticated by the execution's lease on THAT hop. The proxy never
 * terminates the TLS: it is this runner and the hub, end to end, client certificate included.
 *
 * One listener on 127.0.0.1, fixed to the hub's `host:port`, that only copies bytes, in two dialects:
 *   - `fetch` connects to it and speaks TLS straight away, with the hub's name as `serverName` and `Host`;
 *   - the WebSocket uses Bun's `proxy` option pointing at it (a `CONNECT`), because Bun's WebSocket ignores `serverName`.
 * Bun's own `fetch` `proxy` option is not used: a streamed upload through it dies (1.3.14). Bun also obeys `NO_PROXY` and
 * `*_PROXY` from the environment of the process even over an explicit proxy, so `inheritedProxyVars` is checked first.
 *
 * Rules, each with a test: no proxy, no start; the hub and nothing else (another URL is refused, never fetched directly); redirects are not
 * followed; the token goes on the proxy hop only, never into the environment, the arguments or a log line.
 */
import { connect as netConnect, createServer, isIP, type Socket } from 'node:net'
import { connect as tlsConnect } from 'node:tls'
import { platformConnectWith } from '../cloud/tunnel/service'
import type { Connect } from '../cloud/tunnel/client'
import type { RelayTls } from './relay'

export interface HubNetOptions {
  hubUrl: string
  /** The outbound proxy. */
  proxyUrl: string
  /** The runner CA of the PROXY. The hub is verified against the platform's roots. */
  proxyCa?: string
  /** The execution's client certificate: presented to the proxy and to the hub. */
  cert?: string
  key?: string
  leaseToken: string
  log?: (line: string) => void
}

export interface HubNet {
  fetch: typeof fetch
  connect: Connect
  /** The loopback door. */
  port: number
  stop(): void
}

/** The variables Bun would obey over an explicit proxy. The runner's way out is `AGX_PROXY_URL` and nothing else. */
export function inheritedProxyVars(env: Record<string, string | undefined>): string[] {
  return ['NO_PROXY', 'no_proxy', 'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy'].filter(k => env[k])
}

const MAX_HEAD = 8192
const unbracket = (h: string) => h.replace(/^\[|\]$/g, '')

export async function startHubNet(o: HubNetOptions): Promise<HubNet> {
  const client: Partial<RelayTls> = o.cert && o.key ? { cert: o.cert, key: o.key } : {}
  // Fail closed: without the proxy there is nothing to fall back to.
  if (!o.proxyUrl) throw new Error('missing: AGX_PROXY_URL')
  const hub = new URL(o.hubUrl)
  if (hub.protocol !== 'https:') throw new Error('the hub must be https')
  const host = unbracket(hub.hostname), port = Number(hub.port || 443)
  if (isIP(host)) throw new Error('the hub must be a name, not an address')
  if (!/^[\x21-\x7e]+$/.test(o.leaseToken)) throw new Error('the hub door needs the execution\'s lease token')
  const up = new URL(o.proxyUrl)
  const proxy = { host: unbracket(up.hostname), port: Number(up.port || (up.protocol === 'https:' ? 443 : 80)) }
  const secure = up.protocol === 'https:'
  if (secure && !client.cert) throw new Error('the proxy speaks mTLS: the execution\'s client certificate is needed')
  const log = o.log ?? (() => {})
  const open = new Set<Socket>()
  const track = (s: Socket) => { open.add(s); s.once('close', () => open.delete(s)) }

  const dialProxy = (ready: () => void): Socket => {
    if (!secure) return netConnect(proxy, ready)
    const s = tlsConnect({ ...proxy, ...client, ...(o.proxyCa ? { ca: o.proxyCa } : {}), ...(isIP(proxy.host) ? {} : { servername: proxy.host }), rejectUnauthorized: true }, () => {
      if (!s.authorized) s.destroy(Object.assign(new Error('untrusted proxy'), { code: 'UNTRUSTED' }))
      else ready()
    })
    return s
  }

  /** `CONNECT` to the hub through the proxy: the socket once it answered, with its status line and whatever came after it. */
  const tunnel = (done: (r: { status: string; socket: Socket; rest: Buffer } | null) => void): Socket => {
    let settled = false
    const settle = (r: Parameters<typeof done>[0]) => { if (!settled) { settled = true; done(r) } }
    const s = dialProxy(() => {
      s.write(`CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\nProxy-Authorization: Bearer ${o.leaseToken}\r\n\r\n`)
      let buf = Buffer.alloc(0)
      const onData = (d: Buffer) => {
        buf = Buffer.concat([buf, d])
        const end = buf.indexOf('\r\n\r\n')
        if (end < 0) { if (buf.length > MAX_HEAD) s.destroy(); return }
        s.off('data', onData)
        s.pause()
        settle({ status: buf.subarray(0, buf.indexOf('\r\n')).toString('latin1'), socket: s, rest: buf.subarray(end + 4) })
      }
      s.on('data', onData)
    })
    track(s)
    s.on('error', e => log(`[hub] the proxy is unreachable or refused the handshake: ${(e as { code?: string }).code ?? e.name}`))
    s.once('close', () => settle(null))
    return s
  }

  const server = createServer(local => {
    track(local)
    local.on('error', () => local.destroy())
    const splice = (hello: Buffer, asConnect: boolean) => {
      const s = tunnel(r => {
        if (!r) return void local.destroy()
        const code = /^HTTP\/1\.[01] (\d{3})/.exec(r.status)?.[1]
        if (code !== '200') {
          log(`[hub] the proxy refused CONNECT to the hub: ${code ?? 'bad answer'}`)
          r.socket.destroy()
          return void (asConnect ? local.end(`HTTP/1.1 ${code ?? '502'} Refused\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`) : local.destroy())
        }
        if (asConnect) local.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        if (r.rest.length) local.write(r.rest)
        if (hello.length) r.socket.write(hello)
        r.socket.pipe(local); local.pipe(r.socket)
      })
      s.once('close', () => { if (!local.writableEnded) local.end() })
      local.once('close', () => s.destroy())
    }
    let buf = Buffer.alloc(0)
    const onData = (d: Buffer) => {
      buf = Buffer.concat([buf, d])
      // A TLS record (ClientHello): spliced as it is. Anything else has to be a CONNECT naming exactly the hub.
      if (buf[0] === 0x16) { local.off('data', onData); local.pause(); return splice(buf, false) }
      const end = buf.indexOf('\r\n\r\n')
      if (end < 0) { if (buf.length > MAX_HEAD) local.destroy(); return }
      local.off('data', onData)
      local.pause()
      const line = buf.subarray(0, buf.indexOf('\r\n')).toString('latin1')
      const m = /^CONNECT ([A-Za-z0-9.-]{1,253}):(\d{1,5}) HTTP\/1\.[01]$/.exec(line)
      if (!m || m[1]!.toLowerCase() !== host || Number(m[2]) !== port) return void local.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
      splice(buf.subarray(end + 4), true)
    }
    local.on('data', onData)
  })
  await new Promise<void>((ok, no) => { server.once('error', no); server.listen(0, '127.0.0.1', () => ok()) })
  const door = (server.address() as { port: number }).port

  /** Only the hub's own origin: a URL elsewhere is an error, never a direct request. */
  const at = (url: string | URL): URL => {
    const u = new URL(url)
    if (u.host !== hub.host || u.protocol.replace(/^ws/, 'http') !== 'https:') throw new Error('not the hub: the runner reaches nothing else from here')
    return u
  }

  return {
    port: door,
    fetch: (async (url: string | URL, init?: RequestInit) => {
      const u = at(url)
      const headers = new Headers(init?.headers)
      headers.set('host', hub.host)
      return fetch(`https://127.0.0.1:${door}${u.pathname}${u.search}`, { ...init, headers, redirect: 'manual', tls: { ...client, serverName: host } } as RequestInit)
    }) as typeof fetch,
    connect: (url, headers) => {
      at(url)
      return platformConnectWith({ proxy: `http://127.0.0.1:${door}`, ...(client.cert ? { tls: client } : {}) })(url, headers)
    },
    stop: () => { server.close(); for (const s of open) s.destroy() },
  }
}
