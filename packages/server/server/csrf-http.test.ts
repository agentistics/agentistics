/**
 * csrf-http.test.ts — the provenance gate through the REAL request pipeline. Two servers are booted
 * in child processes, each with its own HOME and data dir on a random port, local profile (no
 * login): a built-binary one (`SERVE_STATIC=1`) and a dev one (`SERVE_STATIC=0`). The rule must be
 * identical in both.
 *
 * Shapes a foreign page can produce WITHOUT a cookie: `mode: 'no-cors'` + a text/plain or Blob
 * body (no preflight), from another local port (same-site), from a sandboxed frame
 * (`Origin: null`), cross-site; plus a WebSocket handshake from another origin. All must be
 * refused before any route runs. Non-browser clients (CLI, MCP, VS Code extension host) send no
 * browser headers and a JSON body, and must pass, as must this server's own pages.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Subprocess } from 'bun'

const SERVER_INDEX = join(import.meta.dir, 'index.ts')
const EX_TEMPFAIL = 75 // index.ts exits with this when its port is already in use

interface Booted { base: string; port: number; proc: Subprocess; root: string }

async function boot(serveStatic: '1' | '0'): Promise<Booted> {
  const root = mkdtempSync(join(tmpdir(), 'csrf-http-'))
  const home = join(root, 'home')
  const dir = join(home, '.agentistics')
  mkdirSync(dir, { recursive: true })
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(dir, 'preferences.json'), JSON.stringify({ archiveMode: 'off' }))
  for (let attempt = 0; attempt < 3; attempt++) {
    const port = 20000 + Math.floor(Math.random() * 20000)
    const env: Record<string, string | undefined> = {
      ...process.env, HOME: home, AGENTISTICS_DIR: dir, AGENTISTICS_ENGINE: '0', AGENTISTICS_EXPOSURE: 'local',
      AGENTISTICS_ALLOWED_ORIGINS: '', AGENTISTICS_TLS: '', AGENTISTICS_TRUST_PROXY: '',
      SERVE_STATIC: serveStatic, PORT: String(port),
    }
    // A built binary also binds WEB_PORT (default PORT+1); dev binds PORT alone.
    if (serveStatic === '0') env.WEB_PORT = String(port)
    else delete env.WEB_PORT
    delete env.AGENTISTICS_FLOWS
    const proc = Bun.spawn([process.execPath, SERVER_INDEX], { env, cwd: root, stdout: 'ignore', stderr: 'ignore' })
    const base = `http://127.0.0.1:${port}`
    const deadline = Date.now() + 40_000
    while (Date.now() < deadline && proc.exitCode === null) {
      try { if ((await fetch(`${base}/api/health`)).ok) return { base, port, proc, root } } catch { /* not up yet */ }
      await Bun.sleep(200)
    }
    proc.kill()
    await proc.exited
    if (proc.exitCode !== EX_TEMPFAIL) break
  }
  rmSync(root, { recursive: true, force: true })
  throw new Error('the server did not come up')
}

async function stop(b: Booted | undefined) {
  if (!b) return
  b.proc.kill()
  await b.proc.exited
  rmSync(b.root, { recursive: true, force: true })
}

let prod: Booted | undefined
let dev: Booted | undefined

beforeAll(async () => {
  ;[prod, dev] = await Promise.all([boot('1'), boot('0')])
}, 90_000)

afterAll(async () => { await Promise.all([stop(prod), stop(dev)]) })

const sendTo = (b: Booted | undefined, path: string, headers: Record<string, string>, body: BodyInit | null = JSON.stringify({ title: 'csrf-probe' }), method = 'POST') =>
  fetch(b!.base + path, { method, headers, body })
const send = (path: string, headers: Record<string, string>, body?: BodyInit | null, method?: string) => sendTo(prod, path, headers, body, method)

/** The status line of a raw WebSocket handshake (raw, so a 101 does not leave a client socket open). */
function wsHandshake(b: Booted, path: string, origin: string | null): Promise<string> {
  return new Promise((resolve, reject) => {
    let out = ''
    const socket = connect(b.port, '127.0.0.1', () => socket.write([
      `GET ${path} HTTP/1.1`, `Host: 127.0.0.1:${b.port}`, ...(origin ? [`Origin: ${origin}`] : []),
      'Upgrade: websocket', 'Connection: Upgrade', 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version: 13', '', '',
    ].join('\r\n')))
    socket.setTimeout(5000, () => { socket.destroy(); reject(new Error('handshake timeout')) })
    socket.on('data', d => { out += d; if (out.includes('\r\n')) { socket.destroy(); resolve(out.split('\r\n')[0]!) } })
    socket.on('error', reject)
  })
}

const gateError = async (res: Response) => {
  const body = await res.json().catch(() => ({})) as { error?: unknown }
  return body.error === 'csrf_blocked' || body.error === 'unsupported_media_type'
}

describe('refused before any route runs (no cookie involved)', () => {
  test('no-cors text/plain from another port of the same host (same-site)', async () => {
    const res = await send('/api/exec', { 'content-type': 'text/plain;charset=UTF-8', origin: `http://127.0.0.1:${prod!.port + 7}`, 'sec-fetch-site': 'same-site' }, JSON.stringify({ command: 'true' }))
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'csrf_blocked' })
  })

  test('same-site with no Origin', async () => {
    expect((await send('/api/tasks', { 'content-type': 'application/json', 'sec-fetch-site': 'same-site' })).status).toBe(403)
  })

  test('cross-site, any content type', async () => {
    expect((await send('/api/tasks', { 'content-type': 'text/plain', origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' })).status).toBe(403)
    expect((await send('/api/tasks', { 'content-type': 'application/json', origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' })).status).toBe(403)
  })

  test('Origin: null (sandboxed frame, data: URL)', async () => {
    expect((await send('/api/tasks', { 'content-type': 'text/plain', origin: 'null', 'sec-fetch-site': 'cross-site' })).status).toBe(403)
    expect((await send('/api/tasks', { 'content-type': 'text/plain', origin: 'null' })).status).toBe(403)
  })

  test('an Origin on another port when Sec-Fetch-Site is absent (older browser)', async () => {
    expect((await send('/api/tasks', { 'content-type': 'text/plain', origin: `http://127.0.0.1:${prod!.port + 7}` })).status).toBe(403)
    expect((await send('/api/tasks', { 'content-type': 'application/json', origin: `http://localhost:${prod!.port}` })).status).toBe(403)
  })

  test('a *.localhost page', async () => {
    expect((await send('/api/tasks', { 'content-type': 'text/plain', origin: `http://evil.localhost:${prod!.port}`, 'sec-fetch-site': 'same-site' })).status).toBe(403)
  })

  test('Sec-Fetch-Site: none does not outweigh a foreign or null Origin', async () => {
    for (const origin of [`http://127.0.0.1:${prod!.port + 1}`, 'null']) {
      for (const cookie of [false, true]) {
        const res = await send('/api/exec', { origin, 'sec-fetch-site': 'none', 'content-type': 'text/plain', ...(cookie ? { cookie: 'agentistics_session=fake' } : {}) }, JSON.stringify({ command: 'true' }))
        expect(res.status).toBe(403)
      }
    }
  })

  test('the other scheme on this host and port is not this server', async () => {
    const res = await send('/api/exec', { origin: prod!.base.replace('http:', 'https:'), 'sec-fetch-site': 'same-site', 'content-type': 'application/json' }, JSON.stringify({ command: 'true' }))
    expect(res.status).toBe(403)
  })

  test('a body that is not JSON is refused from this server\'s own pages too', async () => {
    const res = await send('/api/exec', { origin: prod!.base, 'sec-fetch-site': 'same-origin', 'content-type': 'text/plain' }, JSON.stringify({ command: 'true' }))
    expect(res.status).toBe(415)
    expect(await res.json()).toMatchObject({ error: 'unsupported_media_type', reason: 'content_type' })
    expect((await send('/api/tasks', { 'sec-fetch-site': 'none', 'content-type': 'text/plain' })).status).toBe(415)
    expect((await send('/api/tasks', { origin: prod!.base, 'sec-fetch-site': 'same-origin' }, new Blob(['{}']))).status).toBe(415)
  })

  test('multipart is accepted only on the upload routes', async () => {
    const form = new FormData()
    form.set('file', new File(['x'], 'x.txt', { type: 'text/plain' }))
    expect((await send('/api/tasks', { origin: prod!.base, 'sec-fetch-site': 'same-origin' }, form)).status).toBe(415)
    expect((await send('/api/exec', { origin: prod!.base, 'sec-fetch-site': 'same-origin' }, form)).status).toBe(415)
  })

  test('no browser headers at all, but a body a page could send without a preflight', async () => {
    for (const type of ['text/plain;charset=UTF-8', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x']) {
      const res = await send('/api/tasks', { 'content-type': type })
      expect(res.status).toBe(415)
      expect(await res.json()).toMatchObject({ error: 'unsupported_media_type', reason: 'content_type' })
    }
    expect((await send('/api/tasks', {}, new Blob([JSON.stringify({ title: 'x' })]))).status).toBe(415)
  })

  test('S8: a cookie-less no-cors POST to /api/exec is refused, from another site and from a *.localhost page', async () => {
    // What `fetch(…/api/exec, {method:'POST', mode:'no-cors', credentials:'omit'})` puts on the wire.
    for (const origin of ['https://evil.example', `http://evil.localhost:${prod!.port}`]) {
      const res = await send('/api/exec', { origin, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors', 'content-type': 'text/plain;charset=UTF-8' }, JSON.stringify({ command: 'true' }))
      expect(res.status).toBe(403)
      expect(await res.json()).toEqual({ error: 'csrf_blocked' })
    }
  })

  test('S8: a bodiless write without proof is 415, with the sentence in both languages', async () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const res = await send('/api/tasks/nope', {}, null, method)
      expect(res.status).toBe(415)
      const body = await res.json() as { error: string; reason: string; sentence: string; sentencePt: string }
      expect(body.error).toBe('unsupported_media_type')
      expect(body.reason).toBe('bodyless_unproven')
      expect(body.sentence).toContain('X-Agentistics-Request: 1')
      expect(body.sentencePt).toContain('X-Agentistics-Request: 1')
    }
  })

  test('S8: a multipart upload from a non-browser client without the header is 415', async () => {
    const form = new FormData()
    form.set('file', new File(['x'], 'x.txt', { type: 'text/plain' }))
    const res = await send('/api/fleet/attach', {}, form)
    expect(res.status).toBe(415)
    expect(await res.json()).toMatchObject({ reason: 'multipart_unproven' })
  })

  test('S8: the header does not open the door to a body that is not JSON', async () => {
    const res = await send('/api/exec', { 'x-agentistics-request': '1', 'content-type': 'text/plain' }, JSON.stringify({ command: 'true' }))
    expect(res.status).toBe(415)
  })

  test('PUT and DELETE are held to the same rules', async () => {
    expect((await send('/api/preferences', { 'content-type': 'text/plain', origin: `http://127.0.0.1:${prod!.port + 7}`, 'sec-fetch-site': 'same-site' }, '{}', 'PUT')).status).toBe(403)
    expect((await send('/api/tasks/nope', { origin: `http://127.0.0.1:${prod!.port + 7}`, 'sec-fetch-site': 'same-site' }, null, 'DELETE')).status).toBe(403)
  })

  test('a WebSocket handshake from another origin', async () => {
    for (const path of ['/api/stream-mux', '/api/fleet/input?id=x', '/api/shell/input?id=x']) {
      expect(await wsHandshake(prod!, path, `http://localhost:${prod!.port + 1}`)).toContain(' 403')
    }
  })
})

describe('dev mode applies the same rule', () => {
  const other = () => `http://localhost:${dev!.port + 1}`

  test('another local origin cannot write, with or without Sec-Fetch-Site', async () => {
    for (const site of ['cross-site', 'same-site', null]) {
      const res = await sendTo(dev, '/api/exec', { origin: other(), ...(site ? { 'sec-fetch-site': site } : {}), 'content-type': 'text/plain' }, JSON.stringify({ command: 'true' }))
      expect(res.status).toBe(403)
      expect(res.headers.get('access-control-allow-origin')).toBeNull()
    }
    const asJson = await sendTo(dev, '/api/tasks', { origin: `http://127.0.0.1:${dev!.port + 1}`, 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' })
    expect(asJson.status).toBe(403)
  })

  test('a preflight from another local origin gets no Allow-Origin', async () => {
    const res = await fetch(dev!.base + '/api/tasks', { method: 'OPTIONS', headers: { origin: other(), 'access-control-request-method': 'POST' } })
    expect(res.headers.get('access-control-allow-origin')).toBeNull()
    expect(res.headers.get('access-control-allow-credentials')).toBeNull()
  })

  test('a WebSocket handshake from another local origin is refused', async () => {
    expect(await wsHandshake(dev!, '/api/stream-mux', other())).toContain(' 403')
    expect(await wsHandshake(dev!, '/api/stream-mux', `http://127.0.0.1:${dev!.port + 1}`)).toContain(' 403')
  })

  test('this server\'s own pages still work in dev', async () => {
    expect((await sendTo(dev, '/api/tasks', { 'content-type': 'application/json', origin: dev!.base, 'sec-fetch-site': 'same-origin' })).status).toBe(200)
    expect(await wsHandshake(dev!, '/api/stream-mux', dev!.base)).toContain(' 101')
  })
})

describe('legitimate callers still pass', () => {
  test('this server\'s own pages (same-origin)', async () => {
    const res = await send('/api/tasks', { 'content-type': 'application/json', origin: prod!.base, 'sec-fetch-site': 'same-origin' })
    expect(res.status).toBe(200)
  })

  test('same-site carrying exactly this server\'s Origin', async () => {
    const res = await send('/api/tasks', { 'content-type': 'application/json', origin: prod!.base, 'sec-fetch-site': 'same-site' })
    expect(res.status).toBe(200)
  })

  test('a file picked in this server\'s own page (multipart upload)', async () => {
    const form = new FormData()
    form.set('file', new File(['csrf upload'], 'probe.txt', { type: 'text/plain' }))
    const res = await send('/api/fleet/attach', { origin: prod!.base, 'sec-fetch-site': 'same-origin' }, form)
    expect(res.status).toBe(200)
  })

  test('a WebSocket from this server\'s own page, and from a client with no Origin', async () => {
    expect(await wsHandshake(prod!, '/api/stream-mux', prod!.base)).toContain(' 101')
    expect(await wsHandshake(prod!, '/api/stream-mux', null)).toContain(' 101')
  })

  test('the CLI / MCP / VS Code extension host: no browser headers, a JSON body', async () => {
    expect((await send('/api/tasks', { 'content-type': 'application/json' })).status).toBe(200)
  })

  test('a bodiless POST / DELETE from a non-browser client carrying X-Agentistics-Request reaches the route', async () => {
    for (const method of ['POST', 'DELETE']) {
      const res = await send('/api/tasks/nope/claim', { 'x-agentistics-request': '1' }, null, method)
      expect(res.status).not.toBe(415)
      expect(await gateError(res)).toBe(false)
    }
  })

  test('a bodiless write from this server\'s own page (same-origin, or only its Origin) reaches the route', async () => {
    for (const headers of <Record<string, string>[]>[{ origin: prod!.base, 'sec-fetch-site': 'same-origin' }, { origin: prod!.base }]) {
      const res = await send('/api/tasks/nope', headers, null, 'DELETE')
      expect(await gateError(res)).toBe(false)
    }
  })

  test('a multipart upload from a non-browser client carrying X-Agentistics-Request', async () => {
    const form = new FormData()
    form.set('file', new File(['csrf upload'], 'probe.txt', { type: 'text/plain' }))
    const res = await send('/api/fleet/attach', { 'x-agentistics-request': '1' }, form)
    expect(res.status).toBe(200)
  })

  test('the preflight names X-Agentistics-Request among the allowed headers', async () => {
    const res = await fetch(prod!.base + '/api/tasks', { method: 'OPTIONS', headers: { 'access-control-request-method': 'DELETE' } })
    expect(res.headers.get('access-control-allow-headers') ?? '').toContain('X-Agentistics-Request')
  })

  test('a Bearer client is not held to the body rule', async () => {
    const res = await send('/api/tasks', { authorization: 'Bearer not-a-real-token', 'content-type': 'text/plain' })
    expect(res.status).not.toBe(415)
    expect(await gateError(res)).toBe(false)
  })
})
