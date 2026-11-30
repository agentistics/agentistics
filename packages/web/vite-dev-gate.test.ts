/**
 * The REAL dev setup — this package's `vite.config.ts` in front of the real server — answers like a
 * build: a Host this machine does not answer to is refused before anything is proxied, the dev
 * server adds no CORS headers of its own, and the dashboard's own pages keep working.
 *
 * Both processes run with a throwaway HOME on ephemeral ports, the engine off.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'

const repo = join(import.meta.dir, '..', '..')
const reserve = (): number => { const s = Bun.serve({ port: 0, fetch: () => new Response('') }); const p = s.port!; s.stop(true); return p }

async function ready(url: string, p: Bun.Subprocess): Promise<void> {
  for (let n = 0; n < 600; n++) {
    try { if ((await fetch(url)).ok) return } catch { /* not yet */ }
    if (p.exitCode !== null) throw new Error(`child exited ${p.exitCode}`)
    await Bun.sleep(100)
  }
  throw new Error(`not ready: ${url}`)
}

/** One raw HTTP/1.1 exchange, so Host and Origin are exactly what the test says. */
function raw(port: number, lines: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    let out = ''
    const s = connect(port, '127.0.0.1', () => s.write(lines.join('\r\n')))
    s.setTimeout(8000, () => { s.destroy(); resolve(out) })
    s.on('data', d => {
      out += d
      // An accepted handshake keeps the socket open: its headers are the whole answer.
      if (out.startsWith('HTTP/1.1 101') && out.includes('\r\n\r\n')) { s.destroy(); resolve(out) }
    })
    s.on('end', () => resolve(out))
    s.on('close', () => resolve(out))
    s.on('error', reject)
  })
}

const jsonPost = (port: number, path: string, host: string, extra: string[], body: string): Promise<string> =>
  raw(port, [`POST ${path} HTTP/1.1`, `Host: ${host}`, ...extra, 'Content-Type: application/json', `Content-Length: ${Buffer.byteLength(body)}`, 'Connection: close', '', body])

const wsHandshake = (port: number, path: string, host: string, origin: string): Promise<string> =>
  raw(port, [`GET ${path} HTTP/1.1`, `Host: ${host}`, `Origin: ${origin}`, 'Upgrade: websocket', 'Connection: Upgrade', 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version: 13', '', ''])

const status = (response: string): number => Number(/^HTTP\/1\.1 (\d{3})/.exec(response)?.[1] ?? 0)

const lanAddress = (): string | null => {
  for (const list of Object.values(networkInterfaces())) for (const i of list ?? []) if (i.family === 'IPv4' && !i.internal) return i.address
  return null
}

let root = ''
let apiPort = 0
let vitePort = 0
let api: Bun.Subprocess | undefined
let vite: Bun.Subprocess | undefined
const MARK = 'DEV_GATE_MARK'
const LAN_NAME = 'dev-lan.example'

beforeAll(async () => {
  root = mkdtempSync('/tmp/vite-dev-gate-')
  apiPort = reserve()
  vitePort = reserve()
  const env: Record<string, string | undefined> = {
    ...process.env,
    HOME: root,
    AGENTISTICS_DIR: join(root, '.agentistics'),
    AGENTISTICS_ENGINE: '0',
    AGENTISTICS_EXPOSURE: 'local',
    AGENTISTICS_ALLOWED_ORIGINS: `http://${LAN_NAME}:${vitePort}`,
    AGENTISTICS_TLS: '',
    AGENTISTICS_TRUST_PROXY: '',
    SERVE_STATIC: '0',
    PORT: String(apiPort),
    WEB_PORT: String(vitePort),
  }
  delete env.AGENTISTICS_FLOWS
  mkdirSync(env.AGENTISTICS_DIR!, { recursive: true })
  writeFileSync(join(env.AGENTISTICS_DIR!, 'preferences.json'), JSON.stringify({ archiveMode: 'off' }))
  api = Bun.spawn([process.execPath, join(repo, 'packages/server/server/index.ts')], { env, cwd: root, stdout: 'ignore', stderr: 'ignore' })
  await ready(`http://127.0.0.1:${apiPort}/api/health`, api)
  const code = `const {createServer}=await import(${JSON.stringify(join(repo, 'packages/web/node_modules/vite/dist/node/index.js'))});` +
    `const s=await createServer({configFile:${JSON.stringify(join(repo, 'packages/web/vite.config.ts'))},configLoader:'runner',` +
    `cacheDir:${JSON.stringify(join(root, 'vite-cache'))},logLevel:'silent',server:{host:'127.0.0.1',port:${vitePort},strictPort:true}});await s.listen()`
  vite = Bun.spawn(['node', '--input-type=module', '-e', code], { env, cwd: join(repo, 'packages/web'), stdout: 'ignore', stderr: 'ignore' })
  await ready(`http://127.0.0.1:${vitePort}/api/health`, vite)
  for (const p of [api, vite]) expect(readFileSync(`/proc/${p.pid}/environ`, 'utf8')).not.toContain('AGENTISTICS_FLOWS=')
}, 90_000)

afterAll(async () => {
  for (const p of [vite, api]) if (p) { p.kill(); await p.exited }
  if (root) rmSync(root, { recursive: true, force: true })
})

describe('the dev server refuses a Host this machine does not answer to', () => {
  const rebind = (): string => `qa-rebind.example:${vitePort}`

  test('a write whose Host and Origin agree on a foreign name is refused, and nothing runs', async () => {
    for (const site of ['same-origin', null]) {
      const res = await jsonPost(vitePort, '/api/exec', rebind(), [`Origin: http://${rebind()}`, ...(site ? [`Sec-Fetch-Site: ${site}`] : [])], JSON.stringify({ command: `printf ${MARK}` }))
      expect(status(res)).toBe(421)
      expect(res).not.toContain(MARK)
      expect(res.toLowerCase()).not.toContain('access-control-allow-origin')
    }
  })

  test('a read and the app shell under a foreign name are refused too', async () => {
    for (const path of ['/api/tasks', '/', '/src/main.tsx']) {
      const res = await raw(vitePort, [`GET ${path} HTTP/1.1`, `Host: ${rebind()}`, 'Connection: close', '', ''])
      expect(status(res)).toBe(421)
    }
  })

  test('a WebSocket handshake under a foreign name is refused before the proxy', async () => {
    const res = await wsHandshake(vitePort, '/api/stream-mux', rebind(), `http://${rebind()}`)
    expect(status(res)).toBe(421)
  })

  test('the server, reached directly, refuses the same shape', async () => {
    const host = `qa-rebind.example:${apiPort}`
    const res = await jsonPost(apiPort, '/api/exec', host, [`Origin: http://${host}`, 'Sec-Fetch-Site: same-origin'], JSON.stringify({ command: `printf ${MARK}` }))
    expect(status(res)).toBe(421)
    expect(res).not.toContain(MARK)
  })
})

describe('the dev server adds no CORS headers of its own', () => {
  const foreign = (): string => `http://localhost:${vitePort + 3}`

  test('a refused write from another local origin carries no Allow-Origin', async () => {
    for (const site of ['cross-site', 'same-site', null]) {
      const r = await fetch(`http://127.0.0.1:${vitePort}/api/exec`, { method: 'POST', headers: { origin: foreign(), ...(site ? { 'sec-fetch-site': site } : {}), 'content-type': 'application/json' }, body: '{}' })
      expect(r.status).toBe(403)
      expect(r.headers.get('access-control-allow-origin')).toBeNull()
      expect(r.headers.get('access-control-allow-credentials')).toBeNull()
    }
  })

  test('a read requested by another local origin carries no Allow-Origin', async () => {
    const r = await fetch(`http://127.0.0.1:${vitePort}/api/tasks`, { headers: { origin: foreign(), 'sec-fetch-site': 'cross-site' } })
    await r.arrayBuffer()
    expect(r.headers.get('access-control-allow-origin')).toBeNull()
  })

  test('a preflight from another local origin is not granted', async () => {
    const r = await fetch(`http://127.0.0.1:${vitePort}/api/exec`, { method: 'OPTIONS', headers: { origin: foreign(), 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' } })
    await r.arrayBuffer()
    expect(r.headers.get('access-control-allow-origin')).toBeNull()
  })
})

describe('the dashboard’s own pages keep working through the dev server', () => {
  const own = (): string => `http://127.0.0.1:${vitePort}`

  test('JSON from its own page, with and without Sec-Fetch-Site', async () => {
    for (const site of ['same-origin', null]) {
      const r = await fetch(`${own()}/api/tasks`, { method: 'POST', headers: { origin: own(), ...(site ? { 'sec-fetch-site': site } : {}), 'content-type': 'application/json' }, body: JSON.stringify({ title: `dev gate ${site ?? 'none'}` }) })
      expect(r.status).toBe(200)
    }
  })

  test('an upload from its own page', async () => {
    const form = new FormData()
    form.set('file', new File(['dev gate'], 'note.txt'))
    const r = await fetch(`${own()}/api/fleet/attach`, { method: 'POST', headers: { origin: own(), 'sec-fetch-site': 'same-origin' }, body: form })
    expect(r.status).toBe(200)
  })

  test('the WebSocket of its own page opens', async () => {
    const res = await wsHandshake(vitePort, '/api/stream-mux', `127.0.0.1:${vitePort}`, own())
    expect(status(res)).toBe(101)
  })

  test('a configured name (LAN / tailnet origin) works for the page, its writes and its socket', async () => {
    const host = `${LAN_NAME}:${vitePort}`
    const page = await raw(vitePort, ['GET / HTTP/1.1', `Host: ${host}`, 'Connection: close', '', ''])
    expect(status(page)).toBe(200)
    const write = await jsonPost(vitePort, '/api/tasks', host, [`Origin: http://${host}`, 'Sec-Fetch-Site: same-origin'], JSON.stringify({ title: 'dev gate lan' }))
    expect(status(write)).toBe(200)
    expect(status(await wsHandshake(vitePort, '/api/stream-mux', host, `http://${host}`))).toBe(101)
  })

  test('this machine’s own LAN address works', async () => {
    const ip = lanAddress()
    if (!ip) return
    const host = `${ip}:${vitePort}`
    const write = await jsonPost(vitePort, '/api/tasks', host, [`Origin: http://${host}`], JSON.stringify({ title: 'dev gate ip' }))
    expect(status(write)).toBe(200)
  })
})
