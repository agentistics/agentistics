/**
 * The scenario of hub-net.test.ts, in its own process (`NODE_EXTRA_CA_CERTS` is read at startup). The hub is called
 * `hub.test`, a name that does NOT resolve: only the proxy can reach it, so anything that went direct fails.
 * With `AGX_RUNNER_PROXY_DIR` (the outbound proxy's source directory) the proxy is the real one; otherwise a minimal one.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { connect as netConnect } from 'node:net'
import { join } from 'node:path'
import { createServer as tlsServer } from 'node:tls'
import { cloudTransport, heartbeat } from './cloud-http'
import { startConnectRelay } from './connect-relay'
import { startHubNet } from './hub-net'
import { exchangeLease, generateRunnerKeys } from './lease'
import { runCloudRunner } from './main'

const dir = process.argv[2]!
const pem = (f: string) => readFileSync(join(dir, f), 'utf8')
const TOKEN = 'agxl_hubnet_test_lease_token'
const out: Record<string, unknown> = {}
const logs: string[] = []
const seen: { method: string; path: string; authorization: string | null; proxyAuth: string | null; host: string | null; bytes?: number; hello?: string }[] = []

const hubServer = Bun.serve({
  port: 0, hostname: '127.0.0.1',
  tls: { key: pem('hub.key'), cert: pem('hub.pem'), ca: pem('ca.pem'), requestCert: true, rejectUnauthorized: true },
  async fetch(req, server) {
    const u = new URL(req.url)
    const row = { method: req.method, path: u.pathname, authorization: req.headers.get('authorization'), proxyAuth: req.headers.get('proxy-authorization'), host: req.headers.get('host'), bytes: 0 }
    seen.push(row)
    if (u.pathname === '/v1/machine/tunnel' && server.upgrade(req, { data: row } as never)) return
    row.bytes = (await req.arrayBuffer()).byteLength
    if (u.pathname.endsWith('/identity')) return new Response('', { status: 410 })
    if (u.pathname.endsWith('/heartbeat')) return Response.json({ state: 'suspending' })
    if (u.pathname.endsWith('/redirect')) return new Response('', { status: 302, headers: { location: 'https://elsewhere.test/' } })
    if (u.pathname.endsWith('/checkpoints/latest')) return new Response('sealed-bytes', { headers: { 'x-checkpoint-seq': '3' } })
    return new Response('', { status: 204 })
  },
  websocket: {
    message(ws, m) { (ws.data as unknown as { hello?: string }).hello = String(m); ws.send(`echo:${String(m)}`) },
  },
})
const HUB = `https://hub.test:${hubServer.port}`

// ── the proxy ────────────────────────────────────────────────────────────────────────────────────
const connects: string[] = []
let proxyPort = 0
let stopProxy = async () => {}
const realDir = process.env.AGX_RUNNER_PROXY_DIR
if (realDir) {
  const load = (f: string) => import(join(realDir, 'src', f))
  const [{ startProxy }, { FakeBroker }, { FakeDekProvider, MemoryInflightStore }, { FakeLeaseVerifier }, { MemoryCostSink }, { DEFAULT_LIMITS }, { DEFAULT_UPSTREAMS }] =
    await Promise.all(['proxy.ts', 'broker.ts', 'inflight.ts', 'lease.ts', 'usage.ts', 'ratelimit.ts', 'config.ts'].map(load))
  const leases = new FakeLeaseVerifier()
  leases.add(TOKEN, { leaseId: 'l1', executionId: 'exec-1', runnerSessionId: 'rs', workspaceId: 'ws', personId: 'p', notAfter: Date.now() + 3_600_000, models: {}, refPrefixes: [] })
  const proxy = await startProxy({
    config: {
      backend: 'local', transport: { kind: 'mtls', ca: pem('ca.pem'), cert: pem('proxy.pem'), key: pem('proxy.key') }, host: '127.0.0.1', port: 0,
      upstreams: DEFAULT_UPSTREAMS, connectHosts: ['registry.npmjs.org'], connectPorts: [443], hub: { host: 'hub.test', port: hubServer.port, allowInternal: true },
      prices: {}, limits: DEFAULT_LIMITS, maxRequestBytes: 1 << 20, maxPushBytes: 1 << 20, maxInflightBytes: 1 << 20,
    },
    leases, broker: new FakeBroker(), costs: new MemoryCostSink(), inflight: new MemoryInflightStore(), dek: new FakeDekProvider(),
    resolver: { resolve: async () => ['127.0.0.1'] },
    // The real proxy logs a tunnel when it CLOSES.
    logWrite: (l: string) => { logs.push(l); if (/"connect"/.test(l)) connects.push(l) },
  })
  proxyPort = proxy.port
  stopProxy = () => proxy.close()
} else {
  const srv = tlsServer({ key: pem('proxy.key'), cert: pem('proxy.pem'), ca: pem('ca.pem'), requestCert: true, rejectUnauthorized: true }, c => {
    c.on('error', () => c.destroy())
    c.once('data', d => {
      const head = d.toString()
      const target = /^CONNECT (\S+) /.exec(head)?.[1]
      const refuse = (s: string) => c.end(`HTTP/1.1 ${s}\r\nContent-Length: 0\r\n\r\n`)
      if (!head.includes(`\r\nProxy-Authorization: Bearer ${TOKEN}\r\n`)) return void refuse('407 Proxy Authentication Required')
      if (target?.toLowerCase() !== `hub.test:${hubServer.port}`) return void refuse('403 Forbidden')
      connects.push(target)
      const u = netConnect(hubServer.port!, '127.0.0.1', () => { c.write('HTTP/1.1 200 Connection Established\r\n\r\n'); c.pipe(u); u.pipe(c) })
      u.on('error', () => c.destroy())
      c.once('close', () => u.destroy())
    })
  })
  await new Promise<void>(ok => srv.listen(0, '127.0.0.1', () => ok()))
  proxyPort = (srv.address() as { port: number }).port
  stopProxy = async () => { srv.close() }
}
const PROXY = `https://127.0.0.1:${proxyPort}`

// ── the runner's calls ───────────────────────────────────────────────────────────────────────────
const tlsOpts = { cert: pem('client.pem'), key: pem('client.key') }
const net = await startHubNet({ hubUrl: HUB, proxyUrl: PROXY, proxyCa: pem('ca.pem'), ...tlsOpts, leaseToken: TOKEN, log: l => logs.push(l) })
const tried = async (name: string, f: () => Promise<unknown>) => { try { out[name] = await f() } catch (e) { out[name] = `error: ${(e as { code?: string }).code ?? (e as Error).message}` } }
const where = { hubUrl: HUB, workspaceId: 'ws', executionId: 'exec-1', fetch: net.fetch }

await tried('identity', async () => (await exchangeLease({ ...where, leaseToken: TOKEN, keys: generateRunnerKeys() })))
await tried('heartbeat', () => heartbeat({ ...where, leaseToken: TOKEN }))
const transport = cloudTransport({ ...where, session: { signedHeaders: async () => ({ authorization: 'DPoP t' }) } as never })
await tried('upload', async () => { await transport.put(1, (async function* () { for (let i = 0; i < 40; i++) yield new Uint8Array(64 * 1024) })()); return seen.at(-1)!.bytes })
await tried('download', async () => { const l = (await transport.latest())!; let s = ''; for await (const c of l.stream) s += Buffer.from(c).toString(); return `${l.seq}:${s}` })
await tried('redirect', async () => (await net.fetch(`${HUB}/redirect`)).status)
await tried('elsewhere', async () => (await net.fetch('https://elsewhere.test/x')).status)
await tried('plainHttp', async () => (await net.fetch(`http://hub.test:${hubServer.port}/x`)).status)
await tried('tunnel', () => new Promise((ok, no) => {
  const ws = net.connect(`${HUB.replace('https', 'wss')}/v1/machine/tunnel`, { 'x-agx-test': '1' })
  ws.onopen = () => ws.send('hello')
  ws.onmessage = d => { ok(d); ws.close() }
  ws.onclose = c => no(new Error(`closed ${c}`))
}))
await tried('direct', async () => (await fetch(`${HUB}/direct`, { tls: tlsOpts } as RequestInit)).status)

// The raw door takes a CONNECT for the hub only.
const rawDoor = (port: number, target: string) => new Promise<string>(ok => {
  const s = netConnect(port, '127.0.0.1', () => s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`))
  s.once('data', d => { ok(d.toString().split('\r\n')[0]!); s.destroy() })
  s.once('close', () => ok('closed'))
})
await tried('doorOther', () => rawDoor(net.port!, 'registry.npmjs.org:443'))
await tried('doorOtherPort', () => rawDoor(net.port!, 'hub.test:1'))
// The children's door (registries) never opens the hub.
const children = await startConnectRelay({ upstream: PROXY, tls: { ...tlsOpts, ca: pem('ca.pem') }, leaseToken: TOKEN, relayPort: 1, deny: `hub.test:${hubServer.port}` })
await tried('childToHub', () => rawDoor(children.port, `HUB.test:${hubServer.port}`))
children.stop()

// A wrong lease on the proxy hop: nothing reaches the hub.
const before = seen.length
const bad = await startHubNet({ hubUrl: HUB, proxyUrl: PROXY, proxyCa: pem('ca.pem'), ...tlsOpts, leaseToken: 'agxl_wrong_token', log: l => logs.push(l) })
await tried('wrongLease', async () => (await bad.fetch(`${HUB}/x`)).status)
out.wrongLeaseReached = seen.length - before
bad.stop()
net.stop()

// ── the runner itself: its identity call goes the same way, and a proxy variable in its environment stops it ───────────
const leaseFile = join(dir, 'lease.json')
const lease = () => writeFileSync(leaseFile, JSON.stringify({ leaseToken: TOKEN, workspaceId: 'ws', executionId: 'exec-1', hubUrl: HUB, tlsCert: tlsOpts.cert, tlsKey: tlsOpts.key }), { mode: 0o600 })
const env = { AGX_LEASE_FILE: leaseFile, AGX_SESSION_ID: 'rs', AGX_PROXY_URL: PROXY, AGX_PROXY_CA: join(dir, 'ca.pem'), AGX_REPO: 'acme/app' }
const errors: string[] = []
console.error = (...a: unknown[]) => { errors.push(a.join(' ')); logs.push(a.join(' ')) }
lease()
const n = seen.length
out.runnerExit = await runCloudRunner([], env)
out.runnerSaw = seen.slice(n).map(r => `${r.method} ${r.path} ${r.authorization}`)
lease()
out.noProxyExit = await runCloudRunner([], { ...env, NO_PROXY: 'localhost' })
out.noProxyLeaseKept = existsSync(leaseFile)
lease()
const m = seen.length
const { AGX_PROXY_URL: _, ...without } = env
out.noUrlExit = await runCloudRunner([], without)
out.noUrlLeaseKept = existsSync(leaseFile)
out.noUrlReached = seen.length - m

await Bun.sleep(100)
hubServer.stop(true)
await stopProxy()
process.stdout.write(`\nRESULT ${JSON.stringify({ out, seen, connects: connects.length, logs, errors, real: !!realDir })}\n`)
process.exit(0)
