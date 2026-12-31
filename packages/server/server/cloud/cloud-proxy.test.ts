// `/api/cloud/proxy/v1/*`: the route's checks in order, and the service forwarding to a fake Cloud that
// verifies every DPoP proof the way the contract states it (07-person-token.md). No network.
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { createPublicKey, randomBytes, verify } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PATHS } from '@agentistics/contract'
import { AGENTISTICS_DATA_DIR } from '../config'
import { __resetVaultForTests } from '../vault/service'
import { vaultRequestAllowed } from '../vault/http'
import { cloudSealedStore } from '../vault/ops'
import { routeCapability } from '../capability-guard'
import { handleCloudRoute, type CloudRoutesDeps } from '../cloud-routes'
import { accessTokenHash } from './dpop'
import { loadOrCreateIdentity, removeCredential, saveCredential, type SealedStore } from './identity'
import { createRateLimit, proxyCallerRefusal, socketCaller, MAX_DOWNLOAD_BYTES, MAX_RESPONSE_BYTES } from './proxy'
import { classifyCaller, type CallerVerdict, type ProcLink } from '../browser/browser-caller'
import { identifyCaller } from '../browser/browser-caller-proc'
import { createProxyForwarder, type ProxyForwarder } from './proxy-forward'

const CLOUD = 'https://cloud.example.test'
const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, any>

interface Upstream { status?: number; body?: string | Uint8Array; headers?: Record<string, string> }

class FakeCloud {
  now = Date.parse('2026-12-10T12:00:00Z')
  readonly refreshToken = randomBytes(32).toString('base64url')
  readonly machineTokens: string[] = []
  readonly personTokens: string[] = []
  /** Every request to a proxied route, as the Cloud received it. */
  readonly proxied: { method: string; url: URL; headers: Headers; body: string }[] = []
  /** The person-token endpoint refuses the machine. */
  revoked = false
  /** The refresh grant refuses the machine. */
  refreshRefused = false
  rateLimited = false
  noPersonRoute = false
  down = false
  /** Person tokens the Cloud no longer takes on use. */
  readonly dead = new Set<string>()
  /** Next answers of proxied routes, one per call. */
  readonly next: Upstream[] = []
  private readonly jtis = new Set<string>()
  private jkt: string | null = null

  readonly clock = () => this.now

  readonly fetch = async (req: Request): Promise<Response> => {
    if (this.down) throw new TypeError(`connect failed: ${req.headers.get('authorization') ?? ''}`)
    expect(req.redirect).toBe('error')
    const url = new URL(req.url)
    expect(url.origin).toBe(CLOUD)
    const authorization = req.headers.get('authorization')
    const token = authorization?.startsWith('DPoP ') ? authorization.slice(5) : undefined
    this.checkProof(req, url, token)
    if (url.pathname === PATHS.token) {
      if (this.refreshRefused) return Response.json({ error: 'invalid_grant' }, { status: 400 })
      this.machineTokens.push(randomBytes(32).toString('base64url'))
      return Response.json({ access_token: this.machineTokens.at(-1), token_type: 'DPoP', expires_in: 900 })
    }
    if (url.pathname === PATHS.personToken) {
      expect(req.method).toBe('POST')
      if (this.noPersonRoute) return new Response('', { status: 404 })
      if (this.revoked || token !== this.machineTokens.at(-1)) return Response.json({ error: 'invalid_token' }, { status: 401 })
      if (this.rateLimited) return Response.json({ error: 'rate_limited' }, { status: 429, headers: { 'retry-after': '42' } })
      this.personTokens.push(randomBytes(32).toString('base64url'))
      return Response.json({ access_token: this.personTokens.at(-1), token_type: 'DPoP', expires_in: 300, scope: 'person:owner' })
    }
    this.proxied.push({ method: req.method, url, headers: new Headers(req.headers), body: await req.text() })
    if (!token || !this.personTokens.includes(token) || this.dead.has(token)) return Response.json({ error: 'invalid_token' }, { status: 401 })
    const a = this.next.shift() ?? {}
    return new Response((a.body ?? '{"ok":1}') as BodyInit, {
      status: a.status ?? 200,
      headers: { 'content-type': 'application/json', ...a.headers },
    })
  }

  private checkProof(req: Request, url: URL, token: string | undefined): void {
    const [h, p, s] = req.headers.get('dpop')!.split('.') as [string, string, string]
    const header = decode(h)
    const payload = decode(p)
    const key = createPublicKey({ key: header.jwk, format: 'jwk' })
    expect(verify(null, Buffer.from(`${h}.${p}`), key, Buffer.from(s, 'base64url'))).toBe(true)
    expect(payload.htm).toBe(req.method)
    expect(payload.htu).toBe(`${url.origin}${url.pathname}`)
    expect(payload.ath).toBe(token === undefined ? undefined : accessTokenHash(token))
    expect(this.jtis.has(payload.jti)).toBe(false)
    this.jtis.add(payload.jti)
    this.jkt ??= header.jwk.x
    expect(header.jwk.x).toBe(this.jkt)
  }
}

const dirs: string[] = []
const tmp = async () => { const d = await mkdtemp(join(tmpdir(), 'agentistics-proxy-')); dirs.push(d); return d }
const dropDirs = async () => { for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true }) }
afterEach(dropDirs)
afterAll(dropDirs)

/** `forEach`: this project's lib config types `Headers` without iteration. */
function headerPairs(headers: Headers): [string, string][] {
  const pairs: [string, string][] = []
  headers.forEach((value, name) => pairs.push([name, value]))
  return pairs
}

async function pairedStore(): Promise<SealedStore> {
  const store = cloudSealedStore(await tmp())
  await loadOrCreateIdentity(store)
  return store
}

beforeAll(() => __resetVaultForTests({ dir: join(AGENTISTICS_DATA_DIR, 'vault'), lang: 'en' }))

interface Rig {
  cloud: FakeCloud
  store: SealedStore
  forwarder: ProxyForwarder
  deps: CloudRoutesDeps
  /** What the engine was asked. */
  asked: { method: string; path: string }[]
}

async function rig(opts: {
  allows?: (method: string, path: string) => boolean | 'download'
  paired?: boolean
  noEngine?: boolean
  burst?: number
  /** The service's list, when a test must tell the two layers apart. Default: `allows`. */
  serviceAllows?: (method: string, path: string) => boolean | 'download'
} = {}): Promise<Rig> {
  const cloud = new FakeCloud()
  const store = await pairedStore()
  if (opts.paired !== false) {
    await saveCredential(store, { cloudUrl: CLOUD, machineId: 'm1', workspaceId: 'w1', refreshToken: cloud.refreshToken })
  }
  const asked: { method: string; path: string }[] = []
  const allows = opts.allows ?? (() => true)
  const forwarder = createProxyForwarder({
    store, fetch: cloud.fetch, now: cloud.clock,
    allows: async (m, p) => (opts.serviceAllows ?? allows)(m, p),
  })
  const limit = createRateLimit({ perSecond: 30, burst: opts.burst ?? 1000, now: cloud.clock })
  const deps = {
    lang: () => 'en',
    allowed: (req: Request, host: string, origins: { allowlist: string[]; dev: boolean }) => vaultRequestAllowed(req, host, origins),
    loopback: () => true,
    ...(opts.noEngine ? {} : {
      proxy: {
        allows: async (method: string, path: string) => { asked.push({ method, path }); return allows(method, path) },
        forward: forwarder.forward,
        take: limit,
      },
    }),
  } as unknown as CloudRoutesDeps
  return { cloud, store, forwarder, deps, asked }
}

const HOST = '127.0.0.1:48001'
interface Call { method?: string; body?: string; headers?: Record<string, string>; origin?: boolean; caller?: () => CallerVerdict | Promise<CallerVerdict> }

const PERSON: CallerVerdict = { kind: 'person', via: 'process', pid: 500 }

/** `classifyCaller` over a fake /proc: a local process (chain nearest first) holding the other end of the socket. */
function verdictOf(chain: ProcLink[]): CallerVerdict {
  return classifyCaller({
    peer: { address: '127.0.0.1', port: 51000 }, serverPorts: [48001], localAddresses: [], ourUid: 1000, serverPid: 1,
    sockets: () => [{ localAddr: '127.0.0.1', localPort: 51000, remAddr: '127.0.0.1', remPort: 48001, uid: 1000, inode: 7 }],
    pidOfInode: () => chain[0]!.pid, ancestry: () => chain, sessionPids: new Set(), wsl: false, sessionInterop: () => false,
  })
}

async function call(r: Rig, path: string, c: Call = {}): Promise<{ status: number; headers: Headers; bytes: Uint8Array; json: any }> {
  const method = c.method ?? 'GET'
  const write = method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS'
  const req = new Request(`http://${HOST}${path}`, {
    method,
    headers: {
      host: HOST,
      ...(write ? { 'content-type': 'application/json', origin: `http://${HOST}`, 'sec-fetch-site': 'same-origin' } : {}),
      ...c.headers,
    },
    ...(c.body !== undefined ? { body: c.body } : {}),
  })
  const res = await handleCloudRoute(req, new URL(req.url), { cors: {}, peer: '127.0.0.1', origins: { allowlist: [], dev: false }, caller: c.caller ?? (() => PERSON) }, r.deps)
  const bytes = new Uint8Array(await res!.arrayBuffer())
  let json: any = null
  try { json = JSON.parse(new TextDecoder().decode(bytes)) } catch { /* not JSON */ }
  return { status: res!.status, headers: res!.headers, bytes, json }
}

const P = '/api/cloud/proxy'

describe('who may write (A-1)', () => {
  // A forged `Origin` passes the CSRF rules (that is the finding): only the socket tells a session apart.
  const forged = { origin: `http://${HOST}`, 'sec-fetch-site': 'same-origin' }
  const session = () => verdictOf([{ pid: 900, managedId: null, interop: false }, { pid: 800, managedId: 'abc123', interop: false }])
  const writes: [string, string][] = [
    ['POST', '/v1/runner/sessions'], ['DELETE', '/v1/runner/sessions/s1'], ['POST', '/v1/runner/sessions/s1/resume'],
    ['PUT', '/v1/me/prefs'], ['PATCH', '/v1/org/settings'],
  ]

  test('a process of a session is refused on every write, and nothing reaches the Cloud', async () => {
    const r = await rig()
    for (const [method, path] of writes) {
      const res = await call(r, `${P}${path}`, { method, headers: forged, caller: session, ...(method === 'DELETE' ? {} : { body: '{}' }) })
      expect([method, path, res.status, res.json.code, res.json.error]).toEqual([method, path, 403, 'session_cannot_write', 'session_cannot_write'])
      expect(res.json.sentence).toContain('session')
    }
    expect(r.cloud.proxied).toEqual([])
    expect(r.cloud.personTokens).toEqual([])
  })

  test("the person's request passes", async () => {
    const r = await rig()
    const caller = () => verdictOf([{ pid: 700, managedId: null, interop: false }, { pid: 600, managedId: null, interop: false }])
    expect(caller().kind).toBe('person')
    const res = await call(r, `${P}/v1/runner/sessions`, { method: 'POST', body: '{}', caller })
    expect(res.status).toBe(200)
    expect(r.cloud.proxied).toHaveLength(1)
  })

  test('a session still reads, and a read never asks who is calling', async () => {
    const r = await rig()
    let asked = 0
    const res = await call(r, `${P}/v1/runner/sessions`, { caller: () => { asked++; return session() } })
    expect(res.status).toBe(200)
    expect(asked).toBe(0)
  })

  test('a failed identification refuses the write', async () => {
    const r = await rig()
    const failing: (() => CallerVerdict | Promise<CallerVerdict>)[] = [
      () => { throw new Error('proc gone') },
      async () => { throw new Error('proc gone') },
      () => ({ kind: 'unknown', reason: 'socket-not-found' }),
      () => ({ kind: 'unknown', reason: 'wsl-relay-ambiguous' }),
    ]
    for (const caller of failing) {
      const res = await call(r, `${P}/v1/runner/sessions`, { method: 'POST', body: '{}', caller })
      expect([res.status, res.json.code]).toEqual([403, 'caller_unidentified'])
    }
    expect(r.cloud.proxied).toEqual([])
  })

  test('where there is no /proc the person keeps writing; on Linux an unreadable one refuses', () => {
    const none: CallerVerdict = { kind: 'unknown', reason: 'no-proc' }
    expect(proxyCallerRefusal(none, 'en', 'darwin')).toBeNull()
    expect(proxyCallerRefusal(none, 'en', 'win32')).toBeNull()
    expect(proxyCallerRefusal(none, 'en', 'linux')?.code).toBe('caller_unidentified')
    expect(proxyCallerRefusal({ kind: 'session', pid: 1, managedId: 'x' }, 'pt', 'darwin')?.sentence).toStartWith('Uma sessão')
    // Only `no-proc` passes: every other doubt refuses on every platform.
    for (const reason of ['no-peer', 'socket-not-found', 'ambiguous-socket', 'pid-not-found', 'tree-unreadable', 'foreign-uid', 'wsl-relay-ambiguous'] as const) {
      for (const platform of ['linux', 'darwin', 'win32'] as const) {
        expect([reason, platform, proxyCallerRefusal({ kind: 'unknown', reason }, 'en', platform)?.code]).toEqual([reason, platform, 'caller_unidentified'])
      }
    }
  })

  test('a Windows program in a session: the sentence says what is in the way and what to do', () => {
    const v: CallerVerdict = { kind: 'unknown', reason: 'wsl-relay-ambiguous' }
    expect(proxyCallerRefusal(v, 'en', 'linux')?.sentence).toContain('Wait for the program to finish')
    expect(proxyCallerRefusal(v, 'pt', 'linux')?.sentence).toContain('Espere o programa terminar')
  })

  test.skipIf(process.platform !== 'linux')('live: a child process carrying a session id, forging Origin, is refused', async () => {
    const r = await rig()
    let verdict: CallerVerdict | undefined
    const server = Bun.serve({
      hostname: '127.0.0.1', port: 0,
      async fetch(req, srv) {
        const ip = srv.requestIP(req)!
        const res = await handleCloudRoute(req, new URL(req.url), {
          cors: {}, peer: ip.address, origins: { allowlist: [], dev: false },
          caller: () => (verdict = socketCaller(ip, [srv.port!], () => [], identifyCaller)()),
        }, r.deps)
        return res!
      },
    })
    try {
      const script = `const r = await fetch('http://127.0.0.1:${server.port}${P}/v1/runner/sessions', { method: 'POST', headers: { origin: 'http://127.0.0.1:${server.port}', 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' }, body: '{}' }); console.log(r.status, (await r.json()).code)`
      const child = Bun.spawn([process.execPath, '-e', script], { env: { ...process.env, AGENTOP_MANAGED_ID: 'qa-live' }, stdout: 'pipe' })
      expect((await new Response(child.stdout).text()).trim()).toBe('403 session_cannot_write')
      expect(verdict).toMatchObject({ kind: 'session', managedId: 'qa-live' })
      expect(r.cloud.proxied).toEqual([])
    } finally { server.stop(true) }
  })

  test('the reader is handed the socket, both server ports and the pids of the known sessions', async () => {
    const seen: unknown[] = []
    const caller = socketCaller(
      { address: '127.0.0.1', port: 51000 }, [47291, 47292],
      () => [{ pid: 11 }, {}, { pid: '12' }, { pid: 13 }],
      (input) => { seen.push(input); return PERSON },
    )
    expect(await caller()).toEqual(PERSON)
    expect(seen).toEqual([{ peer: { address: '127.0.0.1', port: 51000 }, serverPorts: [47291, 47292], sessionPids: new Set([11, 13]) }])
  })

  // The server cannot be booted with a proxy here (no engine → 404 before the caller is read): its two lines are read.
  test('the server hands the route that reader, on both ports, with the hub sessions', async () => {
    const source = await Bun.file(join(import.meta.dir, '../index.ts')).text()
    const block = source.slice(source.indexOf("startsWith('/api/cloud/')"), source.indexOf('await cloudRouteDeps()'))
    expect(block).toContain('const caller = socketCaller(ip, [PORT, WEB_PORT], () => processSessionHub()?.last()?.sessions ?? [], identifyCaller)\n')
    expect(block).toContain('dev: !SERVE_STATIC }, caller }, ')
  })
})

describe('the route', () => {
  test('is host power in the capability table', () => {
    expect(routeCapability(`${P}/v1/me`)).toBe('localShell')
  })

  test('a build with no engine answers 404 on every call', async () => {
    const r = await rig({ noEngine: true })
    for (const method of ['GET', 'POST', 'DELETE']) {
      const res = await call(r, `${P}/v1/me`, { method })
      expect(res.status).toBe(404)
      expect(res.json.code).toBe('not_proxied')
    }
    expect(r.cloud.proxied).toEqual([])
    expect(r.cloud.personTokens).toEqual([])
  })

  test('a call the engine does not list is 404 and reaches nobody', async () => {
    const r = await rig({ allows: (m) => m === 'GET', serviceAllows: () => true })
    const res = await call(r, `${P}/v1/things`, { method: 'POST', body: '{}' })
    expect(res.status).toBe(404)
    expect(res.json.code).toBe('not_proxied')
    expect(r.asked).toEqual([{ method: 'POST', path: '/v1/things' }])
    expect(r.cloud.personTokens).toEqual([])
  })

  test('refuses encoded, doubled and foreign paths before asking anybody', async () => {
    const r = await rig()
    for (const path of [`${P}/v1/a%2fb`, `${P}/v1/a%2Fb`, `${P}/v1/a%20b`, `${P}/v1//a`, `${P}/v2/a`, `${P}/v1/`, `${P}/v1`, `${P}/v1/${'x'.repeat(201)}`, `${P}/v1/a;b`]) {
      const res = await call(r, path)
      expect([path, res.status]).toEqual([path, 404])
    }
    const long = await call(r, `${P}/v1/me?q=${'x'.repeat(2100)}`)
    expect(long.status).toBe(414)
    expect(r.asked).toEqual([])
    expect(r.cloud.proxied).toEqual([])
  })

  test('only GET, POST, PUT, PATCH and DELETE', async () => {
    const r = await rig()
    for (const method of ['HEAD', 'OPTIONS']) {
      const res = await call(r, `${P}/v1/me`, { method })
      expect([method, res.status]).toEqual([method, 405])
    }
    expect(r.asked).toEqual([])
  })

  test('every write needs a JSON content type and a same-origin page', async () => {
    const r = await rig()
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const text = await call(r, `${P}/v1/things`, { method, headers: { 'content-type': 'text/plain' } })
      expect([method, text.status, text.json.code]).toEqual([method, 403, 'not-json'])
      const foreign = await call(r, `${P}/v1/things`, { method, headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' } })
      expect([method, foreign.status, foreign.json.code]).toEqual([method, 403, 'not-same-origin'])
    }
    expect(r.cloud.proxied).toEqual([])
  })

  test('the body is at most 64 KB of JSON, and a DELETE has none', async () => {
    const r = await rig()
    const big = await call(r, `${P}/v1/things`, { method: 'POST', body: JSON.stringify({ x: 'y'.repeat(70_000) }) })
    expect(big.status).toBe(413)
    const broken = await call(r, `${P}/v1/things`, { method: 'POST', body: '{nope' })
    expect(broken.status).toBe(400)
    const del = await call(r, `${P}/v1/things`, { method: 'DELETE', body: '{"a":1}' })
    expect(del.status).toBe(400)
    expect(r.cloud.proxied).toEqual([])
  })

  test('limits the rate per process', async () => {
    const r = await rig({ burst: 2 })
    expect((await call(r, `${P}/v1/me`)).status).toBe(200)
    expect((await call(r, `${P}/v1/me`)).status).toBe(200)
    const res = await call(r, `${P}/v1/me`)
    expect(res.status).toBe(429)
    expect(res.headers.get('retry-after')).toBe('1')
    r.cloud.now += 1000
    expect((await call(r, `${P}/v1/me`)).status).toBe(200)
  })

  test('not signed in is 409 not_connected', async () => {
    const r = await rig({ paired: false })
    const res = await call(r, `${P}/v1/me`)
    expect([res.status, res.json.code]).toEqual([409, 'not_connected'])
    expect(r.cloud.machineTokens).toEqual([])
  })

  test('a machine the Cloud refuses is 409 pair_again', async () => {
    for (const how of ['revoked', 'refreshRefused'] as const) {
      const r = await rig()
      r.cloud[how] = true
      const res = await call(r, `${P}/v1/me`)
      expect([how, res.status, res.json.code]).toEqual([how, 409, 'pair_again'])
      expect(r.cloud.proxied).toEqual([])
    }
  })
})

describe('what goes to the Cloud and what comes back', () => {
  test('builds the request from scratch, with a person token bound to this machine', async () => {
    const r = await rig()
    const res = await call(r, `${P}/v1/things?limit=2&q=a%20b`, {
      headers: {
        cookie: 'agentistics-session=secret', authorization: 'Bearer browser', origin: `http://${HOST}`,
        'x-forwarded-for': '10.0.0.1', 'x-vault-password': 'hunter2',
        accept: 'application/json', 'accept-language': 'pt-BR', 'if-none-match': '"v1"',
      },
    })
    expect(res.status).toBe(200)
    const sent = r.cloud.proxied[0]!
    expect(sent.url.pathname).toBe('/v1/things')
    expect(sent.url.search).toBe('?limit=2&q=a%20b')
    expect(sent.headers.get('authorization')).toBe(`DPoP ${r.cloud.personTokens[0]}`)
    expect(headerPairs(sent.headers).map(([name]) => name).sort()).toEqual(['accept', 'accept-language', 'authorization', 'dpop', 'if-none-match'])
    expect(sent.headers.get('accept-language')).toBe('pt-BR')
    expect(sent.headers.get('if-none-match')).toBe('"v1"')
  })

  test('forwards the JSON body of a write', async () => {
    const r = await rig()
    await call(r, `${P}/v1/things`, { method: 'PATCH', body: '{"name":"x"}', headers: { cookie: 'a=b' } })
    const sent = r.cloud.proxied[0]!
    expect(sent.method).toBe('PATCH')
    expect(sent.body).toBe('{"name":"x"}')
    expect(sent.headers.get('content-type')).toBe('application/json')
    expect(sent.headers.get('cookie')).toBeNull()
  })

  test('returns only the four headers, never a cookie or a challenge, and no token', async () => {
    const r = await rig()
    r.cloud.next.push({
      headers: {
        'set-cookie': 'cloud=secret', 'www-authenticate': 'DPoP', 'dpop-nonce': 'n', etag: '"abc"',
        'x-internal': 'y', 'access-control-allow-origin': '*', 'content-disposition': 'attachment; filename="a.csv"',
      },
    })
    const res = await call(r, `${P}/v1/things`)
    expect(res.headers.get('etag')).toBe('"abc"')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    for (const name of ['set-cookie', 'www-authenticate', 'dpop-nonce', 'x-internal', 'access-control-allow-origin', 'content-disposition']) {
      expect([name, res.headers.get(name)]).toEqual([name, null])
    }
    const all = JSON.stringify(headerPairs(res.headers)) + new TextDecoder().decode(res.bytes)
    for (const token of [...r.cloud.personTokens, ...r.cloud.machineTokens, r.cloud.refreshToken]) expect(all).not.toContain(token)
  })

  test('never serves a page under this origin', async () => {
    const r = await rig()
    r.cloud.next.push({ body: '<script>x()</script>', headers: { 'content-type': 'text/html' } })
    const res = await call(r, `${P}/v1/things`)
    expect(res.headers.get('content-type')).toBe('application/octet-stream')
  })

  test('passes the Cloud status through, a step-up refusal and a 304 included', async () => {
    const r = await rig()
    r.cloud.next.push({ status: 401, body: '{"error":"stepup_required"}' }, { status: 401, body: '{"error":"unauthenticated"}' }, { status: 304, body: '' })
    const stepup = await call(r, `${P}/v1/things`)
    expect([stepup.status, stepup.json.error]).toEqual([401, 'stepup_required'])
    const unauth = await call(r, `${P}/v1/things`)
    expect([unauth.status, unauth.json.error]).toEqual([401, 'unauthenticated'])
    expect((await call(r, `${P}/v1/things`)).status).toBe(304)
    expect(r.cloud.personTokens.length).toBe(1)
  })

  test('a redirect or an unreachable Cloud is 502, with no transport text', async () => {
    const r = await rig()
    r.cloud.next.push({ status: 302, body: '', headers: { location: 'https://evil.example' } })
    const redirect = await call(r, `${P}/v1/things`)
    expect([redirect.status, redirect.json.code]).toEqual([502, 'cloud_unreachable'])
    expect(redirect.headers.get('location')).toBeNull()
    r.cloud.down = true
    const down = await call(r, `${P}/v1/things`)
    expect([down.status, down.json.code]).toEqual([502, 'cloud_unreachable'])
    expect(new TextDecoder().decode(down.bytes)).not.toContain('DPoP')
  })

  test('caps the response: 2 MB, and 10 MB as an attachment for a download', async () => {
    const r = await rig({ allows: (_m, p) => (p === '/v1/export' ? 'download' : true) })
    r.cloud.next.push({ body: new Uint8Array(MAX_RESPONSE_BYTES + 1) })
    const big = await call(r, `${P}/v1/things`)
    expect([big.status, big.json.code]).toEqual([502, 'too_large'])
    r.cloud.next.push({ body: new Uint8Array(MAX_RESPONSE_BYTES + 1), headers: { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="a.csv"' } })
    const ok = await call(r, `${P}/v1/export`)
    expect([ok.status, ok.bytes.length]).toEqual([200, MAX_RESPONSE_BYTES + 1])
    expect(ok.headers.get('content-disposition')).toBe('attachment; filename="a.csv"')
    r.cloud.next.push({ body: 'x', headers: { 'content-disposition': 'inline' } })
    expect((await call(r, `${P}/v1/export`)).headers.get('content-disposition')).toBe('attachment')
    r.cloud.next.push({ body: new Uint8Array(MAX_DOWNLOAD_BYTES + 1) })
    expect((await call(r, `${P}/v1/export`)).status).toBe(502)
  })
})

describe('the person token', () => {
  test('is asked for once and reused, and asked again near its expiry', async () => {
    const r = await rig()
    await call(r, `${P}/v1/me`)
    await Promise.all([call(r, `${P}/v1/me`), call(r, `${P}/v1/me`)])
    expect(r.cloud.personTokens.length).toBe(1)
    expect(r.cloud.machineTokens.length).toBe(1)
    r.cloud.now += 280_000
    await call(r, `${P}/v1/me`)
    expect(r.cloud.personTokens.length).toBe(2)
  })

  test('concurrent first calls ask once (the Cloud allows 5 a minute)', async () => {
    const r = await rig()
    await Promise.all([1, 2, 3, 4, 5, 6].map(() => call(r, `${P}/v1/me`)))
    expect(r.cloud.personTokens.length).toBe(1)
  })

  test('a token the Cloud stops taking is replaced once', async () => {
    const r = await rig()
    await call(r, `${P}/v1/me`)
    r.cloud.dead.add(r.cloud.personTokens[0]!)
    const res = await call(r, `${P}/v1/me`)
    expect(res.status).toBe(200)
    expect(r.cloud.personTokens.length).toBe(2)
  })

  test('past the Cloud limit it is 429 with the Cloud Retry-After, and it does not hammer', async () => {
    const r = await rig()
    r.cloud.rateLimited = true
    for (let i = 0; i < 3; i++) {
      const res = await call(r, `${P}/v1/me`)
      expect([res.status, res.json.code, res.headers.get('retry-after')]).toEqual([429, 'rate_limited', '42'])
    }
    r.cloud.rateLimited = false
    expect((await call(r, `${P}/v1/me`)).status).toBe(429)
    r.cloud.now += 43_000
    expect((await call(r, `${P}/v1/me`)).status).toBe(200)
  })

  test('a Cloud without the route is 409 not_ready', async () => {
    const r = await rig()
    r.cloud.noPersonRoute = true
    const res = await call(r, `${P}/v1/me`)
    expect([res.status, res.json.code]).toEqual([409, 'not_ready'])
  })

  test('signing out drops it', async () => {
    const r = await rig()
    await call(r, `${P}/v1/me`)
    await removeCredential(r.store)
    const res = await call(r, `${P}/v1/me`)
    expect([res.status, res.json.code]).toEqual([409, 'not_connected'])
    await saveCredential(r.store, { cloudUrl: CLOUD, machineId: 'm1', workspaceId: 'w1', refreshToken: r.cloud.refreshToken })
    await call(r, `${P}/v1/me`)
    expect(r.cloud.personTokens.length).toBe(2)
  })

  test('the service holds the same list: a call it does not allow never leaves', async () => {
    const r = await rig({ allows: () => false })
    const out = await r.forwarder.forward({ method: 'GET', path: '/v1/me', search: '', download: false })
    expect(out).toMatchObject({ ok: false, code: 'not_proxied', status: 404 })
    const bad = await r.forwarder.forward({ method: 'GET', path: '/v1/a%2fb', search: '', download: false })
    expect(bad).toMatchObject({ ok: false, code: 'not_proxied' })
    expect(r.cloud.personTokens).toEqual([])
  })
})
