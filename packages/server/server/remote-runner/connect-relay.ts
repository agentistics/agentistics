/**
 * remote-runner/connect-relay.ts — the local CONNECT door of a remote execution.
 *
 * Package managers (npm, pip, cargo, …) reach their registries with `CONNECT` through `HTTPS_PROXY`. The Cloud's proxy wants the
 * execution's client certificate AND its lease token on that too, and no child can present either. So this second listener on
 * 127.0.0.1 takes the CONNECT and opens the same one to the proxy over mTLS with `Proxy-Authorization`. WHICH hosts are reachable
 * is the proxy's decision, not this file's: its refusal (403, 407, 429) is handed back as it came.
 *
 * Rules, each with a test:
 *   - it listens on 127.0.0.1 only and speaks CONNECT only (anything else is 405 and closed: a page's POST reaches nothing);
 *   - the request sent upstream is built here: nothing the child wrote travels but the `host:port`;
 *   - the certificate and the token stay in this object's memory; a failed or untrusted handshake is 502, never a retry without it;
 *   - the hub is refused here (403): a child has no business on the runner's own road to it (hub-net.ts);
 *   - a CONNECT to the relay's OWN address is joined to the relay locally: a client that tunnels without honouring `NO_PROXY`
 *     must still reach its model, and it gains nothing it did not have by connecting to that port itself.
 */
import { connect as netConnect, createServer, isIP, type Socket } from 'node:net'
import { connect as tlsConnect } from 'node:tls'
import type { RelayTls } from './relay'

export interface ConnectRelayOptions {
  /** The outbound proxy, `https://…`. */
  upstream: string
  tls: RelayTls
  leaseToken: string
  /** The relay's HTTP port (relay.ts). */
  relayPort: number
  /** Opens the mTLS socket to the proxy and calls `onReady` once it is trusted; injected for the tests. */
  dial?: (to: { host: string; port: number } & RelayTls, onReady: () => void) => Socket
  /** `host:port` this door never opens: the hub, which only the runner itself reaches (hub-net.ts). */
  deny?: string
  log?: (line: string) => void
}

export interface ConnectRelay { url: string; port: number; hostname: string; stop(): void }

const MAX_HEAD = 8192
/** A host name or IPv4 and a port: no space, no control byte, nothing that could start another header. */
const CONNECT_LINE = /^CONNECT ([A-Za-z0-9.-]{1,253}):(\d{1,5}) HTTP\/1\.[01]$/

const dialTls: NonNullable<ConnectRelayOptions['dial']> = ({ host, port, cert, key, ca }, onReady) => {
  const s = tlsConnect({ host, port, cert, key, ...(ca ? { ca } : {}), ...(isIP(host) ? {} : { servername: host }), rejectUnauthorized: true }, () => {
    if (!s.authorized) s.destroy(Object.assign(new Error('untrusted proxy'), { code: 'UNTRUSTED' }))
    else onReady()
  })
  return s
}

const refuse = (s: Socket, status: string) => { s.end(`HTTP/1.1 ${status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`) }

export async function startConnectRelay(o: ConnectRelayOptions): Promise<ConnectRelay> {
  if (!/^https:\/\//.test(o.upstream)) throw new Error('the relay talks mTLS: its upstream must be https')
  if (!o.tls.cert || !o.tls.key) throw new Error('the relay needs the execution\'s client certificate and key')
  if (!/^[\x21-\x7e]+$/.test(o.leaseToken)) throw new Error('the relay needs the execution\'s lease token')
  const up = new URL(o.upstream)
  const target = { host: up.hostname.replace(/^\[|\]$/g, ''), port: Number(up.port || 443) }
  const dial = o.dial ?? dialTls
  const log = o.log ?? (() => {})
  const open = new Set<Socket>()
  const track = (s: Socket) => { open.add(s); s.once('close', () => open.delete(s)) }

  /** Joins both ends; either one failing or closing takes the other with it. */
  const join = (a: Socket, b: Socket) => {
    a.pipe(b); b.pipe(a)
    a.once('close', () => b.destroy()); b.once('close', () => a.destroy())
  }

  const onHead = (client: Socket, head: string, rest: Buffer) => {
    const m = CONNECT_LINE.exec(head.split('\r\n', 1)[0]!)
    if (!m) return refuse(client, '405 Method Not Allowed')
    const host = m[1]!, port = Number(m[2])
    if (o.deny && `${host.toLowerCase().replace(/\.$/, '')}:${port}` === o.deny) return refuse(client, '403 Forbidden')
    if (port === o.relayPort && (host === '127.0.0.1' || host === 'localhost')) {
      const local = netConnect({ host: '127.0.0.1', port }, () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        if (rest.length) local.write(rest)
        join(client, local)
      })
      track(local)
      local.on('error', () => client.destroy())
      return
    }
    let answered = false
    const proxy = dial({ ...target, ...o.tls }, () => {
      proxy.write(`CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\nProxy-Authorization: Bearer ${o.leaseToken}\r\n\r\n`)
      if (rest.length) proxy.write(rest)
      // The proxy's own status line (200, or its refusal) is what the child reads.
      join(client, proxy)
    })
    track(proxy)
    proxy.once('data', () => { answered = true })
    proxy.on('error', e => {
      log(`[relay] CONNECT: upstream refused or unreachable: ${(e as { code?: string }).code ?? e.name}`)
      if (!answered && !client.destroyed) refuse(client, '502 Bad Gateway')
      else client.destroy()
    })
    proxy.once('close', () => { if (!client.writableEnded) client.end() })
    client.once('close', () => proxy.destroy())
  }

  const server = createServer(client => {
    track(client)
    client.on('error', () => client.destroy())
    let buf = Buffer.alloc(0)
    const onData = (d: Buffer) => {
      buf = Buffer.concat([buf, d])
      const end = buf.indexOf('\r\n\r\n')
      if (end < 0) { if (buf.length > MAX_HEAD) { client.off('data', onData); refuse(client, '431 Request Header Fields Too Large') } return }
      client.off('data', onData)
      client.pause()
      if (end > MAX_HEAD) return refuse(client, '431 Request Header Fields Too Large')
      onHead(client, buf.subarray(0, end).toString('latin1'), buf.subarray(end + 4))
    }
    client.on('data', onData)
  })
  await new Promise<void>((ok, no) => { server.once('error', no); server.listen(0, '127.0.0.1', () => ok()) })
  const at = server.address() as { address: string; port: number }
  return { url: `http://127.0.0.1:${at.port}`, port: at.port, hostname: at.address, stop: () => { server.close(); for (const s of open) s.destroy() } }
}
