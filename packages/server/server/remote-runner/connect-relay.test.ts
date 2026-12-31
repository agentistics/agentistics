import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { connect as netConnect, createServer, type Server, type Socket } from 'node:net'
import { startConnectRelay, type ConnectRelay, type ConnectRelayOptions } from './connect-relay'
import { childEnv, suspicious } from './env'
import { bunExec, text } from './exec'
import { startRelay, type Relay } from './relay'

const TLS = { cert: 'CLIENT-CERT-SECRET', key: 'CLIENT-KEY-SECRET', ca: 'RUNNER-CA' }
const LEASE = 'agxl_connect_test_lease_token'
const UP = 'https://proxy.runner-system.svc:8443'
const ALLOWED = new Set(['registry.npmjs.org:443', 'pypi.org:443'])

/** The Cloud runner-proxy's rule, copied: `leaseTokenFrom` (lease.ts) first, then the CONNECT allowlist. It echoes what it tunnels. */
function leaseTokenFrom(headers: Record<string, string>): string {
  const direct = headers['x-agx-lease']
  if (direct?.trim()) return direct.trim()
  const [scheme = '', value = ''] = (headers['proxy-authorization'] ?? '').trim().split(/\s+/, 2)
  if (scheme.toLowerCase() === 'bearer') return value
  if (scheme.toLowerCase() === 'basic') { const d = Buffer.from(value, 'base64').toString(); const i = d.indexOf(':'); return i >= 0 ? d.slice(i + 1) : '' }
  return ''
}

const heads: string[] = []
const dials: Parameters<NonNullable<ConnectRelayOptions['dial']>>[0][] = []
let proxy: Server
let proxyPort = 0
let relay: Relay
let door: ConnectRelay
const sockets: Socket[] = []
const doors: ConnectRelay[] = []

const dial: NonNullable<ConnectRelayOptions['dial']> = (to, onReady) => { dials.push(to); return netConnect({ host: '127.0.0.1', port: proxyPort }, onReady) }

beforeAll(async () => {
  proxy = createServer(s => {
    sockets.push(s); s.on('error', () => s.destroy())
    let buf = ''
    const onData = (d: Buffer) => {
      buf += d.toString('latin1')
      const end = buf.indexOf('\r\n\r\n')
      if (end < 0) return
      s.off('data', onData)
      const [line = '', ...rest] = buf.slice(0, end).split('\r\n')
      heads.push(buf.slice(0, end))
      const headers = Object.fromEntries(rest.map(l => [l.slice(0, l.indexOf(':')).toLowerCase(), l.slice(l.indexOf(':') + 1).trim()]))
      const status = leaseTokenFrom(headers) !== LEASE ? '407 Proxy Authentication Required' : ALLOWED.has(line.split(' ')[1]!) ? null : '403 Forbidden'
      if (status) return void s.end(`HTTP/1.1 ${status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`)
      s.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      const early = buf.slice(end + 4)
      if (early) s.write(early, 'latin1')
      s.pipe(s)
    }
    s.on('data', onData)
  })
  await new Promise<void>(r => proxy.listen(0, '127.0.0.1', () => r()))
  proxyPort = (proxy.address() as { port: number }).port
  relay = startRelay({ upstream: UP, tls: TLS, leaseToken: LEASE, log: () => {}, fetch: async () => new Response('from the model proxy') })
  door = await startConnectRelay({ upstream: UP, tls: TLS, leaseToken: LEASE, relayPort: relay.port, dial })
})
afterAll(() => { door.stop(); relay.stop(); for (const d of doors) d.stop(); for (const s of sockets) s.destroy(); proxy.close() })

/** Sends `payload`, then (after the answer's head) `after`; resolves with everything received once `until` shows up or the peer closes. */
function talk(port: number, payload: string, after = '', until = ''): Promise<string> {
  return new Promise((resolve, reject) => {
    const s = netConnect({ host: '127.0.0.1', port }, () => s.write(payload))
    let got = '', sent = false
    s.on('data', d => {
      got += d.toString('latin1')
      if (after && !sent && got.includes('\r\n\r\n')) { sent = true; s.write(after) }
      if (until && got.includes(until)) { s.destroy(); resolve(got) }
    })
    s.on('close', () => resolve(got))
    s.on('error', reject)
  })
}
const CONNECT = (authority: string, headers = '') => `CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n${headers}\r\n`

describe('the local CONNECT door', () => {
  test('listens on 127.0.0.1 only', () => {
    expect(door.hostname).toBe('127.0.0.1')
    expect(door.url).toBe(`http://127.0.0.1:${door.port}`)
  })

  test('an allowed registry is tunnelled through the proxy, over mTLS, with the lease; bytes go both ways', async () => {
    heads.length = 0; dials.length = 0
    const got = await talk(door.port, CONNECT('registry.npmjs.org:443'), 'PING-THROUGH', 'PING-THROUGH')
    expect(got.startsWith('HTTP/1.1 200 ')).toBe(true)
    expect(got).toContain('PING-THROUGH')
    expect(dials).toEqual([{ host: 'proxy.runner-system.svc', port: 8443, ...TLS }])
    expect(heads).toEqual([`CONNECT registry.npmjs.org:443 HTTP/1.1\r\nHost: registry.npmjs.org:443\r\nProxy-Authorization: Bearer ${LEASE}`])
    expect(got).not.toContain(LEASE)
  })

  test('bytes a client sends together with the request are not lost', async () => {
    const got = await talk(door.port, `${CONNECT('pypi.org:443')}EARLY-BYTES`, '', 'EARLY-BYTES')
    expect(got).toContain('EARLY-BYTES')
  })

  test('a host outside the list is refused by the PROXY and the refusal reaches the child; nothing is tunnelled', async () => {
    const got = await talk(door.port, CONNECT('evil.example:443'), 'SHOULD-NOT-PASS')
    expect(got.startsWith('HTTP/1.1 403 ')).toBe(true)
    expect(got).not.toContain('SHOULD-NOT-PASS')
  })

  test('the child\'s own headers never travel: it cannot swap the token nor add one', async () => {
    heads.length = 0
    const got = await talk(door.port, CONNECT('pypi.org:443', 'x-agx-lease: evil\r\nProxy-Authorization: Bearer evil\r\n'), 'x', 'x')
    expect(got.startsWith('HTTP/1.1 200 ')).toBe(true)
    expect(heads[0]).not.toContain('evil')
    expect(heads[0]!.match(/proxy-authorization|x-agx-lease/gi)).toHaveLength(1)
  })

  test('only CONNECT with a plain host:port: anything else is 405 and the proxy is never dialled', async () => {
    dials.length = 0
    for (const payload of [
      'POST /p/anthropic/v1/messages HTTP/1.1\r\nHost: x\r\nContent-Length: 0\r\n\r\n',
      'GET http://registry.npmjs.org/ HTTP/1.1\r\nHost: registry.npmjs.org\r\n\r\n',
      CONNECT('registry.npmjs.org'),
      CONNECT('user@registry.npmjs.org:443'),
      'CONNECT registry.npmjs.org:443\nx-agx-lease:evil HTTP/1.1\r\n\r\n',
    ]) expect((await talk(door.port, payload)).startsWith('HTTP/1.1 405 ')).toBe(true)
    expect((await talk(door.port, `CONNECT a:1 HTTP/1.1\r\nx: ${'y'.repeat(9000)}`)).startsWith('HTTP/1.1 431 ')).toBe(true)
    expect(dials).toEqual([])
  })

  test('a proxy that cannot be trusted or reached is 502, once, with no second attempt', async () => {
    let n = 0
    const broken = await startConnectRelay({ upstream: UP, tls: TLS, leaseToken: LEASE, relayPort: relay.port, dial: () => { n++; return netConnect({ host: '127.0.0.1', port: 1 }) } })
    doors.push(broken)
    expect((await talk(broken.port, CONNECT('pypi.org:443'))).startsWith('HTTP/1.1 502 ')).toBe(true)
    expect(n).toBe(1)
  })

  test('a CONNECT to the relay\'s own address (a client that ignores NO_PROXY) reaches the relay, not the proxy', async () => {
    dials.length = 0
    const got = await talk(door.port, CONNECT(`127.0.0.1:${relay.port}`), `GET /p/anthropic/v1/models HTTP/1.1\r\nHost: 127.0.0.1:${relay.port}\r\n\r\n`, 'from the model proxy')
    expect(got).toContain('from the model proxy')
    expect(dials).toEqual([])
    // Another loopback port is not the relay's: it is the proxy's to refuse.
    expect((await talk(door.port, CONNECT('127.0.0.1:47291'))).startsWith('HTTP/1.1 403 ')).toBe(true)
  })

  test('refuses to start without https upstream, certificate, key or a token', async () => {
    const base = { upstream: UP, tls: TLS, leaseToken: LEASE, relayPort: relay.port }
    for (const bad of [{ upstream: 'http://proxy' }, { tls: { cert: '', key: 'k' } }, { tls: { cert: 'c', key: '' } }, { leaseToken: '' }, { leaseToken: 'a\r\nb' }]) {
      await expect(startConnectRelay({ ...base, ...bad }).then(d => { doors.push(d) })).rejects.toThrow()
    }
  })

  test('children get the door as their proxy, loopback bypasses it, and neither token nor certificate is in their /proc environ', async () => {
    const env = childEnv({ PATH: process.env.PATH, HTTPS_PROXY: 'http://leak' }, { proxyUrl: relay.url, connectUrl: door.url, home: '/home/runner', caFile: '/etc/ca.pem' })
    for (const k of ['HTTPS_PROXY', 'HTTP_PROXY', 'https_proxy', 'http_proxy']) expect(env[k]).toBe(door.url)
    expect([env.NO_PROXY, env.no_proxy]).toEqual(['127.0.0.1,localhost', '127.0.0.1,localhost'])
    expect(env.NODE_EXTRA_CA_CERTS).toBeUndefined()
    expect(suspicious(env, { proxyUrl: relay.url, connectUrl: door.url })).toEqual([])
    const child = await bunExec(['sh', '-c', 'cat /proc/$$/environ /proc/$$/cmdline /proc/self/environ'], { env })
    expect(child.code).toBe(0)
    expect(text(child.stdout)).toContain(`HTTPS_PROXY=${door.url}`)
    for (const secret of [LEASE, 'SECRET']) expect(text(child.stdout)).not.toContain(secret)
    expect(JSON.stringify(door)).not.toContain(LEASE)
  })
})
