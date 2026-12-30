import { afterAll, describe, expect, test } from 'bun:test'
import { createConnection } from 'node:net'
import { networkInterfaces } from 'node:os'
import { childEnv, DUMMY_KEY, gitProxyArgs, suspicious } from './env'
import { bunExec, text } from './exec'
import { isModelCall, startRelay, type Relay } from './relay'

const CERT = '-----BEGIN CERTIFICATE-----\nMIIBclientcertSECRET\n-----END CERTIFICATE-----'
const KEY = '-----BEGIN PRIVATE KEY-----\nMIIBclientkeySECRET\n-----END PRIVATE KEY-----'
const CA = '-----BEGIN CERTIFICATE-----\nMIIBca\n-----END CERTIFICATE-----'
const UP = 'https://proxy.runner-system.svc'
const LEASE = 'agxl_relay_test_lease_token'

const relays: Relay[] = []
afterAll(() => { for (const r of relays) r.stop() })
type Seen = { url: string; method: string; headers: Record<string, string>; tls: unknown; body: string }
function make(handler: (s: Seen) => Response | Promise<Response> = () => new Response('ok', { status: 200, headers: { 'x-up': '1' } }), onModelCall?: () => void) {
  const seen: Seen[] = []
  const relay = startRelay({
    upstream: `${UP}/`, tls: { cert: CERT, key: KEY, ca: CA }, leaseToken: LEASE, log: () => {}, ...(onModelCall ? { onModelCall } : {}),
    fetch: async (url, init) => {
      const s: Seen = { url, method: init.method ?? 'GET', headers: (() => { const o: Record<string, string> = {}; new Headers(init.headers as HeadersInit).forEach((v, k) => { o[k] = v }); return o })(), tls: init.tls, body: init.body ? await new Response(init.body as BodyInit).text() : '' }
      seen.push(s); return handler(s)
    },
  })
  relays.push(relay)
  return { relay, seen }
}

describe('local mTLS relay', () => {
  test('listens on 127.0.0.1 only: the socket is on loopback and a non-loopback address of this machine is refused', async () => {
    const { relay } = make()
    expect(relay.hostname).toBe('127.0.0.1')
    expect(relay.url).toBe(`http://127.0.0.1:${relay.port}`)
    const ok = await new Promise<boolean>(r => { const c = createConnection({ host: '127.0.0.1', port: relay.port }, () => { c.destroy(); r(true) }); c.on('error', () => r(false)) })
    expect(ok).toBe(true)
    const external = Object.values(networkInterfaces()).flat().find(i => i && i.family === 'IPv4' && !i.internal)
    if (external) {
      const reached = await new Promise<boolean>(r => { const c = createConnection({ host: external.address, port: relay.port, timeout: 1500 }, () => { c.destroy(); r(true) }); c.on('error', () => r(false)); c.on('timeout', () => { c.destroy(); r(false) }) })
      expect(reached).toBe(false)
    }
  })

  test('forwards /p/anthropic, /p/gemini and /git/ to the https upstream WITH the client certificate, the CA and nothing else added', async () => {
    const { relay, seen } = make()
    const r = await fetch(`${relay.url}/p/anthropic/v1/messages?x=1`, { method: 'POST', headers: { 'x-api-key': DUMMY_KEY, 'content-type': 'application/json' }, body: '{"a":1}' })
    expect(r.status).toBe(200); expect(r.headers.get('x-up')).toBe('1'); expect(await r.text()).toBe('ok')
    await fetch(`${relay.url}/p/gemini/v1beta/models`); await fetch(`${relay.url}/git/github.com/acme/app.git/info/refs`)
    expect(seen.map(s => s.url)).toEqual([`${UP}/p/anthropic/v1/messages?x=1`, `${UP}/p/gemini/v1beta/models`, `${UP}/git/github.com/acme/app.git/info/refs`])
    expect(seen[0]!.tls).toEqual({ cert: CERT, key: KEY, ca: CA })
    expect(seen[0]!.body).toBe('{"a":1}'); expect(seen[0]!.headers['x-api-key']).toBe(DUMMY_KEY)
  })

  test('every relayed request (model, git, any method) carries the lease as x-agx-lease', async () => {
    const { relay, seen } = make()
    await (await fetch(`${relay.url}/p/anthropic/v1/messages`, { method: 'POST', body: '{}' })).text()
    await (await fetch(`${relay.url}/p/gemini/v1beta/models`)).text()
    await (await fetch(`${relay.url}/git/github.com/acme/app.git/info/refs?service=git-upload-pack`)).text()
    await (await fetch(`${relay.url}/git/github.com/acme/app.git/git-receive-pack`, { method: 'POST', body: 'x', headers: { 'content-type': 'application/x-git-receive-pack-request' } })).text()
    expect(seen.map(s => s.headers['x-agx-lease'])).toEqual([LEASE, LEASE, LEASE, LEASE])
  })

  test('a child can neither inject nor swap the token: its x-agx-lease and Proxy-Authorization are dropped, whatever the case', async () => {
    const { relay, seen } = make()
    await rawHttp(relay.port, `GET /p/anthropic/v1/models HTTP/1.1\r\nHost: 127.0.0.1:${relay.port}\r\nX-AGX-Lease: evil\r\nProxy-Authorization: Bearer evil\r\nx-agx-invocation-id: inv-1\r\nConnection: close\r\n\r\n`)
    expect(seen).toHaveLength(1)
    expect(seen[0]!.headers['x-agx-lease']).toBe(LEASE)
    expect(seen[0]!.headers['proxy-authorization']).toBeUndefined()
    expect(JSON.stringify(seen[0]!.headers)).not.toContain('evil')
    // Only those two are the relay's: the rest of the harness's own headers still travel.
    expect(seen[0]!.headers['x-agx-invocation-id']).toBe('inv-1')
  })

  test('the token stays in the relay: not in a real child\'s /proc environ or arguments, not in the relay object, not handed back', async () => {
    const { relay } = make()
    const env = childEnv(process.env, { proxyUrl: relay.url, home: '/home/runner' })
    const child = await bunExec(['sh', '-c', 'cat /proc/$$/environ /proc/$$/cmdline /proc/self/environ'], { env })
    expect(child.code).toBe(0)
    expect(text(child.stdout)).toContain('ANTHROPIC_BASE_URL=')
    expect(text(child.stdout)).not.toContain(LEASE)
    expect(JSON.stringify([relay, process.env, env, gitProxyArgs(relay.url)])).not.toContain(LEASE)
    const r = await fetch(`${relay.url}/p/anthropic/v1/models`)
    const answered: string[] = []
    r.headers.forEach((v, k) => answered.push(`${k}: ${v}`))
    expect(answered.join('\n') + await r.text()).not.toContain(LEASE)
  })

  test('refuses when the mTLS fails (502 mtls_failed), once: no second attempt without the certificate', async () => {
    const { relay, seen } = make(() => { throw Object.assign(new Error('handshake'), { code: 'ERR_SSL_TLSV13_ALERT_CERTIFICATE_REQUIRED' }) })
    const r = await fetch(`${relay.url}/p/anthropic/v1/messages`, { method: 'POST', body: 'x' })
    expect(r.status).toBe(502); expect(await r.json()).toEqual({ error: 'mtls_failed' })
    expect(seen).toHaveLength(1); expect(seen.every(s => !!(s.tls as { cert?: string }).cert)).toBe(true)
  })

  test('only /p/ and /git/ are relayed, and a Host that is not this address is refused', async () => {
    const { relay, seen } = make()
    expect((await fetch(`${relay.url}/v1/runner/ws/identity`)).status).toBe(404)
    expect((await fetch(`${relay.url}/p/../etc`)).status).toBeLessThan(500)
    const bad = await fetch(`${relay.url}/p/anthropic/x`, { headers: { host: 'evil.example' } })
    expect(bad.status).toBe(421)
    expect(seen.every(s => !s.url.includes('/etc') && !s.url.includes('runner'))).toBe(true)
    expect(seen.map(s => s.url)).not.toContain(`${UP}/p/anthropic/x`)
  })

  test('refuses to start without https upstream, certificate or key', () => {
    expect(() => startRelay({ upstream: 'http://proxy', tls: { cert: CERT, key: KEY }, leaseToken: LEASE })).toThrow('https')
    expect(() => startRelay({ upstream: UP, tls: { cert: '', key: KEY }, leaseToken: LEASE })).toThrow('certificate')
    expect(() => startRelay({ upstream: UP, tls: { cert: CERT, key: '' }, leaseToken: LEASE })).toThrow('certificate')
    // No token, or one a header cannot carry: refused, and the message never repeats the value.
    for (const leaseToken of ['', 'agxl_bad\r\nx-injected: 1', 'agxl two words']) {
      let message = ''
      try { relays.push(startRelay({ upstream: UP, tls: { cert: CERT, key: KEY }, leaseToken })) } catch (e) { message = (e as Error).message }
      expect(message).toContain('lease token')
      expect(message).not.toContain('agxl')
    }
  })

  test('the certificate does not leak: not in the process environment, not in the children env, not in the relay object', () => {
    const before = JSON.stringify(process.env)
    const { relay } = make()
    expect(JSON.stringify(process.env)).toBe(before)
    for (const secret of ['clientcertSECRET', 'clientkeySECRET', 'BEGIN']) {
      expect(JSON.stringify(process.env)).not.toContain(secret)
      expect(JSON.stringify(relay)).not.toContain(secret)
    }
    const env = childEnv({ PATH: '/bin' }, { proxyUrl: relay.url, home: '/home/runner', caFile: '/etc/ca.pem' })
    for (const v of Object.values(env)) { expect(v).not.toContain('SECRET'); expect(v).not.toContain('BEGIN') }
    expect(Object.keys(env).some(k => /CERT|KEY_FILE|TLS|PFX/i.test(k) && !/NODE_EXTRA_CA_CERTS|API_KEY/.test(k))).toBe(false)
  })
})

describe('the children point at the relay', () => {
  const RELAY = 'http://127.0.0.1:41999'
  const env = childEnv({ PATH: '/bin', HTTPS_PROXY: 'http://leak' }, { proxyUrl: RELAY, home: '/home/runner', caFile: '/etc/ca.pem' })
  test('Claude and Gemini reach it with the dummy key; without a CONNECT door there is no outbound proxy variable, and no CA ever', () => {
    expect(env.ANTHROPIC_BASE_URL).toBe(`${RELAY}/p/anthropic`); expect(env.ANTHROPIC_API_KEY).toBe('agx-dummy')
    expect(env.GOOGLE_GEMINI_BASE_URL).toBe(`${RELAY}/p/gemini`); expect(env.GEMINI_API_KEY).toBe('agx-dummy')
    for (const k of ['HTTPS_PROXY', 'HTTP_PROXY', 'https_proxy', 'http_proxy', 'NODE_EXTRA_CA_CERTS', 'GIT_SSL_CAINFO']) expect(env[k]).toBeUndefined()
    expect(suspicious(env, { proxyUrl: RELAY })).toEqual([])
  })
  test('git goes through it too (insteadOf)', () => {
    expect(gitProxyArgs(RELAY)).toEqual(['-c', `url.${RELAY}/git/github.com/.insteadOf=https://github.com/`])
  })
})

function rawHttp(port: number, payload: string): Promise<string> {
  return new Promise((res, rej) => {
    const s = createConnection({ port, host: '127.0.0.1' }, () => s.write(payload))
    let buf = ''
    s.on('data', d => { buf += d.toString() }); s.on('end', () => res(buf)); s.on('error', rej)
    setTimeout(() => { s.destroy(); res(buf) }, 2000)
  })
}
const statusOf = (r: string) => Number(/^HTTP\/1\.[01] (\d{3})/.exec(r)?.[1] ?? 0)

describe('the relay refuses what a browser sends (CSRF) and what it cannot parse', () => {
  const post = (relay: Relay, headers: Record<string, string>, path = '/p/anthropic/v1/messages') => fetch(`${relay.url}${path}`, { method: 'POST', headers, body: '{}' })
  test('Origin, or any Sec-Fetch-*, is 403 and the upstream is never touched', async () => {
    const { relay, seen } = make()
    expect((await post(relay, { origin: 'https://evil.example' })).status).toBe(403)
    expect((await post(relay, { 'sec-fetch-site': 'cross-site' }, '/git/github.com/a/b.git/git-receive-pack')).status).toBe(403)
    for (const h of ['sec-fetch-dest', 'sec-fetch-user', 'SEC-FETCH-SITE', 'Sec-Fetch-Dest']) expect((await post(relay, { [h]: 'x' })).status).toBe(403)
    // what a browser's no-cors / sendBeacon / WebSocket request carries together
    expect((await post(relay, { 'sec-fetch-mode': 'no-cors', 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'empty', 'content-type': 'text/plain' })).status).toBe(403)
    expect((await post(relay, { origin: 'null', 'content-type': 'text/plain;charset=UTF-8' })).status).toBe(403)
    expect((await post(relay, { upgrade: 'websocket', connection: 'Upgrade', origin: 'https://evil.example' })).status).toBe(403)
    expect((await fetch(`${relay.url}/p/anthropic/v1/models`, { headers: { origin: 'https://evil.example' } })).status).toBe(403)
    expect(seen).toHaveLength(0)
    expect((await post(relay, { 'content-type': 'application/json' })).status).toBe(200)
    expect(seen).toHaveLength(1)
  })
  test('Sec-Fetch-Mode ALONE is tolerated: Node\'s fetch (undici) sends it on every request, and the Gemini SDK runs on it (H-1)', async () => {
    const { relay, seen } = make()
    expect((await post(relay, { 'sec-fetch-mode': 'cors', 'content-type': 'application/json' })).status).toBe(200)
    expect((await post(relay, { 'Sec-Fetch-Mode': 'no-cors', 'content-type': 'application/json' })).status).toBe(200)
    expect(seen).toHaveLength(2)
  })
  test('a REAL node process, spawned asynchronously, fetches /p/gemini through the relay and is forwarded (H-1)', async () => {
    const { relay, seen } = make()
    // The relay lives in THIS process: a synchronous spawn would freeze the loop that has to answer the child.
    const proc = Bun.spawn(['node', '-e', `fetch(process.argv[1] + '/p/gemini/v1beta/models/x:generateContent', { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': 'agx-dummy' }, body: '{}' }).then(async r => { console.log(r.status + ' ' + (await r.text())); process.exit(0) }, e => { console.log('ERR ' + e); process.exit(1) })`, relay.url], { stdout: 'pipe', stderr: 'pipe' })
    const out = await new Response(proc.stdout).text()
    expect(await proc.exited).toBe(0)
    expect(out.trim()).toBe('200 ok')
    expect(seen).toHaveLength(1)
    expect(seen[0]!.url).toBe(`${UP}/p/gemini/v1beta/models/x:generateContent`)
  }, 20_000)
  test('the bodies a cross-site form can send are refused (415); the harnesses\' and git\'s are not', async () => {
    const { relay, seen } = make()
    for (const ct of ['application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'text/plain;charset=UTF-8', 'Text/Plain; charset=utf-8', 'APPLICATION/X-WWW-FORM-URLENCODED', '  Multipart/Form-Data; boundary=x']) expect((await post(relay, { 'content-type': ct })).status).toBe(415)
    expect(seen).toHaveLength(0)
    expect((await post(relay, { 'content-type': 'application/x-git-upload-pack-request' }, '/git/github.com/a/b.git/git-upload-pack')).status).toBe(200)
  })
  test('no Host, or CONNECT, is a handled 400/405 — never a 500 — and nothing is forwarded', async () => {
    const { relay, seen } = make()
    const noHost = statusOf(await rawHttp(relay.port, 'GET /p/x HTTP/1.0\r\n\r\n'))
    const connect = statusOf(await rawHttp(relay.port, `CONNECT example.com:443 HTTP/1.1\r\nHost: 127.0.0.1:${relay.port}\r\n\r\n`))
    const connect2 = statusOf(await rawHttp(relay.port, 'CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n'))
    expect([400, 421]).toContain(noHost); expect([400, 405]).toContain(connect); expect([400, 405]).toContain(connect2)
    expect(seen).toHaveLength(0)
  })
  test('a Host that is not this relay\'s own address is 421 and nothing is forwarded (DNS rebinding)', async () => {
    const { relay, seen } = make()
    expect(statusOf(await rawHttp(relay.port, 'GET /p/anthropic/v1/models HTTP/1.1\r\nHost: rebind.evil.example\r\nConnection: close\r\n\r\n'))).toBe(421)
    expect(statusOf(await rawHttp(relay.port, `GET /p/anthropic/v1/models HTTP/1.1\r\nHost: 127.0.0.1:${relay.port + 1}\r\nConnection: close\r\n\r\n`))).toBe(421)
    expect(seen).toHaveLength(0)
  })
  test('an encoded slash is NOT decoded on the way to the upstream (it matches no route the proxy could have normalised)', async () => {
    const { relay, seen } = make()
    await rawHttp(relay.port, `GET /git/github.com/a/b.git/..%2f..%2fadmin HTTP/1.1\r\nHost: 127.0.0.1:${relay.port}\r\nConnection: close\r\n\r\n`)
    await rawHttp(relay.port, `GET /p/anthropic/%252f%2Fx HTTP/1.1\r\nHost: 127.0.0.1:${relay.port}\r\nConnection: close\r\n\r\n`)
    expect(seen.map(s => s.url)).toEqual([`${UP}/git/github.com/a/b.git/..%2f..%2fadmin`, `${UP}/p/anthropic/%252f%2Fx`])
  })
  test('a redirect is passed back and never followed: the upstream fetch is made with redirect "manual"', async () => {
    let redirectMode: unknown
    const relay = startRelay({
      upstream: UP, tls: { cert: CERT, key: KEY }, leaseToken: LEASE, log: () => {},
      fetch: async (_u, init) => { redirectMode = init.redirect; return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data' } }) },
    })
    relays.push(relay)
    const r = await fetch(`${relay.url}/p/anthropic/redirect`, { redirect: 'manual' })
    expect(redirectMode).toBe('manual'); expect(r.status).toBe(302); expect(r.headers.get('location')).toBe('http://169.254.169.254/latest/meta-data')
  })
})

describe('r6 · the relay reports token-spending model calls (the idle rule\'s outside signal)', () => {
  test('isModelCall: Anthropic messages and Gemini generate only, POST only; free and listing routes never', () => {
    expect(isModelCall('POST', '/p/anthropic/v1/messages')).toBe(true)
    expect(isModelCall('POST', '/p/gemini/v1beta/models/gemini-3.5-flash:generateContent')).toBe(true)
    expect(isModelCall('POST', '/p/gemini/v1beta/models/gemini-3.5-flash:streamGenerateContent')).toBe(true)
    for (const [m, p] of [['GET', '/p/anthropic/v1/messages'], ['POST', '/p/anthropic/v1/messages/count_tokens'], ['POST', '/p/anthropic/v1/messages/batches'], ['GET', '/p/anthropic/v1/models'],
      ['POST', '/p/gemini/v1beta/models/gemini-3.5-flash:countTokens'], ['GET', '/p/gemini/v1beta/models'], ['POST', '/git/github.com/o/r.git/git-upload-pack'], ['POST', '/p/anthropic/v1/messagesx']] as const) {
      expect([m, p, isModelCall(m, p)]).toEqual([m, p, false])
    }
  })
  const post = (r: Relay, path: string, method = 'POST') => fetch(`${r.url}${path}${path.includes('anthropic/v1/messages') && method === 'POST' ? '?beta=true' : ''}`, { method, ...(method === 'POST' ? { body: '{}', headers: { 'content-type': 'application/json' } } : {}) })
  test('a 2xx model call is reported at its answer and again when its (streamed) body has been read through', async () => {
    let n = 0
    const { relay } = make(() => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('event: a\n\n')); setTimeout(() => { c.enqueue(new TextEncoder().encode('event: b\n\n')); c.close() }, 50) } }), { status: 200 }), () => { n++ })
    const r = await post(relay, '/p/anthropic/v1/messages')
    expect(n).toBe(1)
    expect(await r.text()).toBe('event: a\n\nevent: b\n\n')
    await Bun.sleep(5)
    expect(n).toBe(2)
  })
  test('a refused model call (4xx/5xx), a free route and git are never reported', async () => {
    let n = 0
    for (const status of [400, 401, 429, 500, 529]) {
      const { relay } = make(() => new Response('no', { status }), () => { n++ })
      await (await post(relay, '/p/anthropic/v1/messages')).text()
    }
    const { relay } = make(undefined, () => { n++ })
    for (const p of ['/p/anthropic/v1/messages/count_tokens', '/p/gemini/v1beta/models/x:countTokens', '/git/github.com/o/r.git/info/refs']) await (await post(relay, p)).text()
    await (await post(relay, '/p/anthropic/v1/models', 'GET')).text()
    expect(n).toBe(0)
    await (await post(relay, '/p/gemini/v1beta/models/x:generateContent')).text()
    await Bun.sleep(5)
    expect(n).toBe(2)
  })
  test('a callback that throws never breaks the relayed answer', async () => {
    const { relay } = make(undefined, () => { throw new Error('boom') })
    const r = await post(relay, '/p/anthropic/v1/messages')
    expect(r.status).toBe(200); expect(await r.text()).toBe('ok')
  })
})
