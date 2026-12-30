import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inheritedProxyVars, startHubNet } from './hub-net'

const dir = mkdtempSync(join(tmpdir(), 'hub-net-'))
const sh = (args: string[]) => {
  const r = Bun.spawnSync(['openssl', ...args], { cwd: dir, stdout: 'ignore', stderr: 'pipe' })
  if (r.exitCode !== 0) throw new Error(r.stderr.toString())
}
const ec = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes']
const issue = (name: string, cn: string, san?: string) => {
  writeFileSync(join(dir, `${name}.ext`), san ? `subjectAltName=${san}\n` : 'basicConstraints=CA:FALSE\n')
  sh(['req', ...ec, '-keyout', `${name}.key`, '-out', `${name}.csr`, '-subj', `/CN=${cn}`])
  sh(['x509', '-req', '-in', `${name}.csr`, '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-out', `${name}.pem`, '-days', '1', '-extfile', `${name}.ext`])
}

interface Seen { method: string; path: string; authorization: string | null; proxyAuth: string | null; host: string | null }
let r: { out: Record<string, any>; seen: Seen[]; connects: number; logs: string[]; errors: string[]; real: boolean }
const TOKEN = 'agxl_hubnet_test_lease_token'

beforeAll(async () => {
  sh(['req', '-x509', ...ec, '-keyout', 'ca.key', '-out', 'ca.pem', '-days', '1', '-subj', '/CN=test-ca'])
  issue('hub', 'hub', 'DNS:hub.test')
  issue('proxy', 'proxy', 'IP:127.0.0.1')
  issue('client', 'exec-1')
  const env: Record<string, string> = { PATH: process.env.PATH!, HOME: dir, NODE_EXTRA_CA_CERTS: join(dir, 'ca.pem') }
  if (process.env.AGX_RUNNER_PROXY_DIR) env.AGX_RUNNER_PROXY_DIR = process.env.AGX_RUNNER_PROXY_DIR
  const child = Bun.spawn([process.execPath, join(import.meta.dir, 'hub-net.fixture.ts'), dir], { env, stdout: 'pipe', stderr: 'pipe' })
  const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  const line = stdout.split('\n').find(l => l.startsWith('RESULT '))
  if (!line) throw new Error(`no result: ${stdout.slice(-2000)} ${stderr.slice(-2000)}`)
  r = JSON.parse(line.slice(7))
}, 60_000)
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const hit = (suffix: string) => r.seen.find(s => s.path.endsWith(suffix))

describe('the runner reaches the hub through the proxy, mTLS end to end', () => {
  test('identity, heartbeat, checkpoints and the tunnel all arrive', () => {
    expect(r.out.identity).toEqual({ ok: false, kind: 'lease_over' })
    expect(r.out.heartbeat).toBe('suspending')
    expect(r.out.upload).toBe(40 * 64 * 1024)
    expect(r.out.download).toBe('3:sealed-bytes')
    expect(r.out.tunnel).toBe('echo:hello')
    expect(hit('/identity')).toMatchObject({ authorization: `Bearer ${TOKEN}` })
    expect(hit('/tunnel')?.host).toStartWith('hub.test:')
    expect(r.connects).toBeGreaterThan(0)
  })

  test('the hub never sees the proxy hop, and no log carries the token', () => {
    expect(r.seen.filter(s => s.proxyAuth !== null)).toEqual([])
    expect(r.logs.join('\n')).not.toContain(TOKEN)
  })

  test('nothing goes direct or elsewhere', () => {
    expect(r.out.direct).toStartWith('error:') // the name does not resolve here: only the proxy knows it
    expect(r.out.elsewhere).toBe('error: not the hub: the runner reaches nothing else from here')
    expect(r.out.plainHttp).toBe('error: not the hub: the runner reaches nothing else from here')
    expect(r.out.redirect).toBe(302)
    expect(r.out.doorOther).toBe('HTTP/1.1 403 Forbidden')
    expect(r.out.doorOtherPort).toBe('HTTP/1.1 403 Forbidden')
    expect(r.out.childToHub).toBe('HTTP/1.1 403 Forbidden')
  })

  test('without the right lease on the proxy hop the hub is not reached', () => {
    expect(r.out.wrongLease).toStartWith('error:')
    expect(r.out.wrongLeaseReached).toBe(0)
  })

  test('cloud-runner itself asks for its identity through the proxy', () => {
    expect(r.out.runnerExit).toBe(0)
    expect(r.out.runnerSaw).toEqual([`POST /v1/runner/ws/executions/exec-1/identity Bearer ${TOKEN}`])
  })

  test('without AGX_PROXY_URL it stops before the lease is taken, and nothing reaches the hub', () => {
    expect(r.out.noUrlExit).toBe(2)
    expect(r.errors).toContain('cloud-runner: missing: AGX_PROXY_URL')
    expect(r.out.noUrlLeaseKept).toBe(true)
    expect(r.out.noUrlReached).toBe(0)
  })

  test('a proxy variable in its environment stops it before the lease is taken', () => {
    expect(r.out.noProxyExit).toBe(2)
    expect(r.out.noProxyLeaseKept).toBe(true)
  })
})

describe('startHubNet', () => {
  const base = { hubUrl: 'https://hub.test', proxyUrl: 'https://proxy.test', cert: 'c', key: 'k', leaseToken: 'agxl_x' }

  test('an https hub by name, a certificate and a token, or it does not start', async () => {
    for (const bad of [{ hubUrl: 'http://hub.test' }, { hubUrl: 'https://10.0.0.1' }, { hubUrl: 'https://[::1]' }, { cert: '' }, { leaseToken: 'a\r\nb' }])
      await expect(startHubNet({ ...base, ...bad })).rejects.toThrow()
  })

  test('without a proxy it does not start: there is no direct road', async () => {
    for (const proxyUrl of ['', undefined as never])
      await expect(startHubNet({ ...base, proxyUrl })).rejects.toThrow('missing: AGX_PROXY_URL')
  })

  test('the variables Bun obeys over an explicit proxy are named', () => {
    expect(inheritedProxyVars({ NO_PROXY: 'a', https_proxy: 'b', PATH: '/bin', HTTP_PROXY: '' })).toEqual(['NO_PROXY', 'https_proxy'])
  })

  test('no call to the hub in main.ts goes around the door', () => {
    const src = readFileSync(join(import.meta.dir, 'main.ts'), 'utf8')
    expect(src.match(/(?<![.\w])fetch\(`\$\{env\.hubUrl\}/g)).toBeNull()
    expect(src).not.toContain('platformConnect')
    for (const call of ['exchangeLease({', 'cloudKms({', 'cloudTransport({', 'heartbeat({']) {
      const at = src.indexOf(call)
      expect(at).toBeGreaterThan(-1)
      expect(src.slice(at, at + 60)).toContain('fetch: hub.fetch')
    }
    expect(src).toContain('connect: hub.connect')
    expect(src).toContain('await hub.fetch(`${env.hubUrl}${PATHS.tunnel}`')
  })
})
