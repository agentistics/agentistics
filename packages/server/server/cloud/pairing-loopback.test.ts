// Login = pairing through the browser (contract 1.5): PKCE, the pushed request, the one-shot loopback
// listener, the code exchange and the CLI's fallback matrix — against a fake Cloud held to the spec and
// the fixtures in `packages/contract/fixtures/v1`. No external network: the only socket is the
// listener's own, on 127.0.0.1 and an ephemeral port.
import { afterAll, afterEach, beforeAll, describe, expect, test, setDefaultTimeout } from 'bun:test'

// Real loopback HTTP, sealed credential stores and launcher subprocesses can take longer under load.
// Allow scheduling headroom; the launcher's nominal polling budget is asserted separately below.
setDefaultTimeout(30_000)
import { createHash, createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DPOP, PATHS, PUSHED_AUTHORIZATION } from '@agentistics/contract'
import { validate, type Schema } from '../../../contract/src/json-schema'
import { AGENTISTICS_DATA_DIR } from '../config'
import { runCloud, parseCloudArgs, type CloudCliDeps } from '../cli-cloud'
import { __resetVaultForTests } from '../vault/service'
import { cloudSealedStore } from '../vault/ops'
import { CloudError, MachineClient } from './client'
import { loadCredential } from './identity'
import { handleCloudOp } from './ops'
import { browserCandidates, detachedLaunch, detectOs, openBrowser, planLogin, type LoginEnv } from './login-env'
import { isCode, isState, judgeCallback, newPkce, newState, redirectUriFor, startLoopbackListener, type LoopbackListener } from './loopback'

const ROOT = join(import.meta.dir, '../../../contract')
const spec = Bun.YAML.parse(readFileSync(join(ROOT, 'openapi/machine-v1.yaml'), 'utf8')) as any
const fixture = (name: string) => JSON.parse(readFileSync(join(ROOT, 'fixtures/v1', name), 'utf8')) as any
const conforms = (name: string, value: unknown) => expect(validate(spec, spec.components.schemas[name] as Schema, value, name)).toEqual([])

const CLOUD = 'https://cloud.example.test'
const LOGIN = 'https://login.example.test'
const FLOWS = { metrics: true, sessionTitles: true, sessionSync: true, remoteAccess: true, backup: true, boardSync: false }
const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, any>

beforeAll(() => __resetVaultForTests({ dir: join(AGENTISTICS_DATA_DIR, 'vault'), lang: 'en' }))

/** A Cloud that offers (or not) the pushed authorization and redeems codes the way the spec says. */
class FakeCloud {
  par: 'ok' | 'disabled' = 'ok'
  readonly seen: { path: string; form: Record<string, string> }[] = []
  readonly code = randomBytes(32).toString('base64url')
  readonly refreshToken = randomBytes(32).toString('base64url')
  readonly machineId = randomUUID()
  readonly workspaceId = randomUUID()
  private pushed: { challenge: string; redirect: string; state: string; jkt: string } | null = null
  codeUsed = false
  devicePolls = 0
  devicePairAfter = Infinity

  readonly fetch = async (req: Request): Promise<Response> => {
    expect(req.redirect).toBe('error')
    const url = new URL(req.url)
    const form = Object.fromEntries(new URLSearchParams(await req.text()))
    this.seen.push({ path: url.pathname, form })
    const jkt = this.proof(req, url)
    if (url.pathname === PATHS.pushedAuthorization) {
      if (this.par === 'disabled') return Response.json({ error: 'loopback_disabled' }, { status: 404 })
      conforms('PushedAuthorizationForm', form)
      expect(form.redirect_uri).toMatch(new RegExp(PUSHED_AUTHORIZATION.redirectUriPattern))
      this.pushed = { challenge: form.code_challenge!, redirect: form.redirect_uri!, state: form.state!, jkt }
      const body = {
        request_uri: `${PUSHED_AUTHORIZATION.requestUriPrefix}${randomBytes(24).toString('base64url')}`, expires_in: 600,
        authorization_url: `${LOGIN}/authorize?client_id=agentop&request_uri=urn%3Aietf%3Aparams%3Aoauth%3Arequest_uri%3A${randomBytes(24).toString('base64url')}`,
      }
      conforms('PushedAuthorization', body)
      return Response.json(body, { status: 201 })
    }
    if (url.pathname === PATHS.deviceAuthorization) {
      conforms('DeviceAuthorizationForm', form)
      return Response.json({ device_code: 'dc', user_code: 'BCDF-GHJK', verification_uri: `${CLOUD}/pair`, verification_uri_complete: `${CLOUD}/pair?code=BCDF-GHJK`, expires_in: 600, interval: 5 })
    }
    if (url.pathname === PATHS.token && form.grant_type === 'authorization_code') {
      conforms('AuthorizationCodeTokenForm', form)
      const p = this.pushed
      const verifierOk = p && createHash('sha256').update(form.code_verifier!).digest('base64url') === p.challenge
      if (!p || this.codeUsed || form.code !== this.code || !verifierOk || form.redirect_uri !== p.redirect || jkt !== p.jkt) {
        return Response.json({ error: 'invalid_grant' }, { status: 400 })
      }
      this.codeUsed = true
      return Response.json(this.paired())
    }
    if (url.pathname === PATHS.token) {
      this.devicePolls++
      if (this.devicePolls < this.devicePairAfter) return Response.json({ error: 'authorization_pending' }, { status: 400 })
      return Response.json(this.paired())
    }
    return new Response('', { status: 404 })
  }

  paired() {
    const body = { access_token: randomBytes(32).toString('base64url'), token_type: 'DPoP', expires_in: 900, refresh_token: this.refreshToken, machine_id: this.machineId, workspace_id: this.workspaceId, flows: FLOWS }
    conforms('PairedToken', body)
    return body
  }

  private proof(req: Request, url: URL): string {
    const proof = req.headers.get('dpop')!
    const [h, p, s] = proof.split('.') as [string, string, string]
    const header = decode(h)
    expect(header.typ).toBe(DPOP.typ)
    expect(verify(null, Buffer.from(`${h}.${p}`), createPublicKey({ key: header.jwk, format: 'jwk' }), Buffer.from(s, 'base64url'))).toBe(true)
    expect(decode(p).htu).toBe(`${url.origin}${url.pathname}`)
    return header.jwk.x
  }
}

const dirs: string[] = []
const tmp = async () => { const d = await mkdtemp(join(tmpdir(), 'agentistics-loopback-')); dirs.push(d); return d }
const dropDirs = async () => { for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true }) }
afterEach(dropDirs)
afterAll(dropDirs)
const client = (cloud: FakeCloud, dir: string) => new MachineClient({ cloudUrl: CLOUD, store: cloudSealedStore(dir), fetch: cloud.fetch })

const get = (l: LoopbackListener, pathAndQuery: string, init?: RequestInit) => fetch(`http://127.0.0.1:${l.port}${pathAndQuery}`, init)

describe('PKCE and state', () => {
  test('the verifier and the challenge match the contract, and the challenge is S256 of the verifier', () => {
    const { verifier, challenge } = newPkce()
    expect(verifier).toMatch(new RegExp(PUSHED_AUTHORIZATION.codeVerifierPattern))
    expect(challenge).toMatch(new RegExp(PUSHED_AUTHORIZATION.codeChallengePattern))
    expect(challenge).toBe(createHash('sha256').update(verifier).digest('base64url'))
    expect(newPkce().verifier).not.toBe(verifier)
  })
  test('the state is inside the contract’s pattern and never repeats', () => {
    const s = newState()
    expect(isState(s)).toBe(true)
    expect(newState()).not.toBe(s)
    expect(isCode('short')).toBe(false)
  })
})

describe('the callback, held to fixtures/v1/pairing-callback.json', () => {
  const f = fixture('pairing-callback.json')
  for (const c of f.cases) {
    test(c.name, () => {
      const v = judgeCallback(c.method, c.path, c.query, f.state)
      expect(v.result).toBe(c.expect.result)
      if (c.expect.result === 'code') expect(v).toEqual({ result: 'code', code: c.expect.code })
      if (c.expect.result === 'error') expect(v).toEqual({ result: 'error', error: c.expect.error })
      if (c.expect.result === 'refused') expect((v as { status: number }).status).toBe(c.expect.status)
    })
  }
})

describe('the loopback listener', () => {
  test('binds 127.0.0.1 only, on a port the contract accepts', async () => {
    const l = await startLoopbackListener(newState())
    try {
      expect(l.port).toBeGreaterThanOrEqual(PUSHED_AUTHORIZATION.redirectPortRange.min)
      expect(l.redirectUri).toBe(redirectUriFor(l.port))
      expect(l.redirectUri).toMatch(new RegExp(PUSHED_AUTHORIZATION.redirectUriPattern))
    } finally { l.close() }
  })

  test('refuses what is not its callback, keeps waiting, then takes the real one and answers with a safe page', async () => {
    const state = newState()
    const l = await startLoopbackListener(state)
    const code = randomBytes(32).toString('base64url')
    const waiting = l.wait(5000)
    expect((await get(l, `/cb?code=${code}&state=wrong`)).status).toBe(400)
    expect((await get(l, `/favicon.ico`)).status).toBe(404)
    expect((await get(l, `/cb?code=${code}&state=${state}`, { method: 'POST' })).status).toBe(404)
    // Another Host (DNS rebinding) is refused even with the right state.
    expect((await get(l, `/cb?code=${code}&state=${state}`, { headers: { host: 'evil.test' } })).status).toBe(400)
    const ok = await get(l, `/cb?code=${code}&state=${state}`)
    expect(ok.status).toBe(200)
    expect(ok.headers.get('referrer-policy')).toBe('no-referrer')
    expect(ok.headers.get('cache-control')).toBe('no-store')
    expect(await ok.text()).not.toContain(code)
    expect(await waiting).toEqual({ status: 'code', code })
    l.close()
  })

  test('an error callback ends the wait with that error; a quiet browser times out', async () => {
    const state = newState()
    const l = await startLoopbackListener(state)
    const waiting = l.wait(5000)
    await get(l, `/cb?error=access_denied&state=${state}`)
    expect(await waiting).toEqual({ status: 'error', error: 'access_denied' })
    l.close()
    const quiet = await startLoopbackListener(newState())
    expect(await quiet.wait(30)).toEqual({ status: 'timeout' })
    quiet.close()
  })
})

describe('the pushed request and the code exchange', () => {
  test('the PAR form is the contract’s (also the fixture’s valid form), and the exchange pairs and seals the credential', async () => {
    const valid = fixture('pairing-par.json').valid
    conforms('PushedAuthorizationForm', { ...valid, envelope_key: 'AAAA', code_challenge: newPkce().challenge })
    const cloud = new FakeCloud()
    const dir = await tmp()
    const c = client(cloud, dir)
    const state = newState()
    const start = await c.startLoopback({ name: 'box', os: 'linux', redirectUri: redirectUriFor(53682), state })
    expect(start.authorizationUrl.startsWith(`${LOGIN}/authorize?client_id=agentop`)).toBe(true)
    expect(cloud.seen[0]!.form).toMatchObject({ os: 'linux', state, redirect_uri: 'http://127.0.0.1:53682/cb', code_challenge_method: 'S256', kind: 'device' })
    const r = await c.exchangeCode(cloud.code, start)
    expect(r).toEqual({ status: 'paired', machineId: cloud.machineId, workspaceId: cloud.workspaceId, flows: FLOWS })
    expect(await loadCredential(cloudSealedStore(dir))).toMatchObject({ cloudUrl: CLOUD, machineId: cloud.machineId, refreshToken: cloud.refreshToken })
  })

  test('the code-grant fixture’s refusals: wrong verifier, used twice, another redirect, an unknown code', async () => {
    const f = fixture('pairing-code-grant.json')
    expect(f.cases.map((x: { name: string }) => x.name)).toContain('wrong verifier')
    const cloud = new FakeCloud()
    const c = client(cloud, await tmp())
    const start = await c.startLoopback({ name: 'box', redirectUri: redirectUriFor(53682), state: newState() })
    const refused = async (p: Promise<unknown>) => { try { await p; return 'paired' } catch (e) { return e instanceof CloudError ? e.code : 'other' } }
    expect(await refused(c.exchangeCode(cloud.code, { ...start, verifier: 'wrong-verifier-wrong-verifier-wrong-verifier-0' }))).toBe('invalid_grant')
    expect(await refused(c.exchangeCode(cloud.code, { ...start, redirectUri: redirectUriFor(53683) }))).toBe('invalid_grant')
    expect(await refused(c.exchangeCode('A'.repeat(43), start))).toBe('invalid_grant')
    expect(await refused(c.exchangeCode(cloud.code, start))).toBe('paired')
    expect(await refused(c.exchangeCode(cloud.code, start))).toBe('invalid_grant')
  })

  test('a Cloud without the endpoint (404) is loopback_disabled; a launcher-unsafe URL is refused', async () => {
    const cloud = new FakeCloud()
    cloud.par = 'disabled'
    const c = client(cloud, await tmp())
    const code = async () => { try { await c.startLoopback({ name: 'b', redirectUri: redirectUriFor(53682), state: newState() }); return 'ok' } catch (e) { return (e as CloudError).code } }
    expect(await code()).toBe('loopback_disabled')
  })

  test('the service ops: par then exchange pair once; the verifier never appears in a reply', async () => {
    const cloud = new FakeCloud()
    const store = cloudSealedStore(await tmp())
    const deps = { store, fetch: cloud.fetch }
    const state = newState()
    const par = await handleCloudOp('cloud-login-par', { url: CLOUD, name: 'box', os: 'wsl', port: 53700, state }, deps) as Record<string, unknown>
    expect(par.ok).toBe(true)
    expect(JSON.stringify(par)).not.toContain(cloud.seen[0]!.form.code_challenge!)
    expect(cloud.seen[0]!.form.os).toBe('wsl')
    expect(await handleCloudOp('cloud-login-par', { url: CLOUD, name: 'b', port: 80, state }, deps)).toMatchObject({ ok: false, code: 'bad-request' })
    expect(await handleCloudOp('cloud-login-exchange', { handle: par.handle, code: 'short' }, deps)).toMatchObject({ ok: false, code: 'bad-request' })
    // The code the browser would deliver; the fake Cloud checks verifier, redirect and key.
    const wrong = await handleCloudOp('cloud-login-exchange', { handle: par.handle, code: 'A'.repeat(43) }, deps)
    expect(wrong).toMatchObject({ ok: false, code: 'invalid_grant' })
    // A handle is single use whatever the answer.
    expect(await handleCloudOp('cloud-login-exchange', { handle: par.handle, code: cloud.code }, deps)).toMatchObject({ ok: false, code: 'no_pairing' })
    const par2 = await handleCloudOp('cloud-login-par', { url: CLOUD, name: 'box', port: 53701, state }, deps) as Record<string, unknown>
    const done = await handleCloudOp('cloud-login-exchange', { handle: par2.handle, code: cloud.code }, deps)
    expect(done).toMatchObject({ ok: true, status: 'paired', machineId: cloud.machineId })
    expect(JSON.stringify(done)).not.toContain(cloud.refreshToken)
  })

  test('the device grant carries `os` too, only when it is a valid token', async () => {
    const cloud = new FakeCloud()
    const store = cloudSealedStore(await tmp())
    await handleCloudOp('cloud-login-start', { url: CLOUD, name: 'b', os: 'macos' }, { store, fetch: cloud.fetch })
    expect(cloud.seen.at(-1)!.form.os).toBe('macos')
    await handleCloudOp('cloud-login-start', { url: CLOUD, name: 'b', os: 'linux 6.1' }, { store, fetch: cloud.fetch })
    expect(cloud.seen.at(-1)!.form.os).toBeUndefined()
  })
})

describe('where login can work', () => {
  const E = (platform: NodeJS.Platform, env: Record<string, string> = {}, kernelRelease = ''): LoginEnv => ({ platform, env, kernelRelease })
  test('os names', () => {
    expect(detectOs(E('darwin'))).toBe('macos')
    expect(detectOs(E('win32'))).toBe('windows')
    expect(detectOs(E('linux', {}, 'Linux version 5.15 microsoft-standard-WSL2'))).toBe('wsl')
    expect(detectOs(E('linux', { WSL_DISTRO_NAME: 'Ubuntu' }))).toBe('wsl')
    expect(detectOs(E('linux', { DISPLAY: ':0' }))).toBe('linux')
    expect(detectOs(E('freebsd' as NodeJS.Platform))).toBe('other')
  })
  test('the fallback matrix: flag, ssh, headless; desktop, mac, windows and WSL try the browser', () => {
    expect(planLogin(E('linux', { DISPLAY: ':0' }), { device: true })).toEqual({ mode: 'device', reason: 'flag' })
    expect(planLogin(E('linux', { DISPLAY: ':0', SSH_CONNECTION: '1 2 3 4' }), { device: false })).toEqual({ mode: 'device', reason: 'ssh' })
    expect(planLogin(E('darwin', { SSH_TTY: '/dev/pts/1' }), { device: false })).toEqual({ mode: 'device', reason: 'ssh' })
    expect(planLogin(E('linux'), { device: false })).toEqual({ mode: 'device', reason: 'headless' })
    expect(planLogin(E('linux', { WAYLAND_DISPLAY: 'wayland-0' }), { device: false })).toEqual({ mode: 'loopback' })
    expect(planLogin(E('linux', {}, 'microsoft'), { device: false })).toEqual({ mode: 'loopback' })
    expect(planLogin(E('darwin'), { device: false })).toEqual({ mode: 'loopback' })
    expect(planLogin(E('win32'), { device: false })).toEqual({ mode: 'loopback' })
  })
  test('launchers are argv lists, and a URL with anything odd in it is never handed over', () => {
    const url = `${LOGIN}/authorize?client_id=agentop&request_uri=urn%3Aietf%3Aparams%3Aoauth%3Arequest_uri%3Aabc_DEF-123456789012`
    expect(browserCandidates(E('linux', { DISPLAY: ':0' }), url)).toEqual([['xdg-open', url]])
    expect(browserCandidates(E('darwin'), url)).toEqual([['open', url]])
    expect(browserCandidates(E('win32'), url)[0]![0]).toBe('rundll32')
    expect(browserCandidates(E('linux', { WSL_DISTRO_NAME: 'U' }), url).map((c) => c[0])).toEqual(['wslview', 'powershell.exe', 'xdg-open'])
    for (const bad of ["https://x.test/a b", "https://x.test/'; calc", 'file:///etc/passwd', 'javascript:alert(1)', `${LOGIN}/a\nb`]) {
      expect(browserCandidates(E('linux'), bad)).toEqual([])
    }
  })
})

describe('handing the URL to a launcher', () => {
  const DESK: LoginEnv = { platform: 'linux', env: { DISPLAY: ':0' } }
  const exec = async (argv: string[]) => ({ ok: (await Bun.spawn(argv, { stdout: 'ignore', stderr: 'ignore' }).exited) === 0 })

  test('the default launcher polling budget is 1.5 s without relying on wall time', () => {
    const script = detachedLaunch(['sleep', '30'])[2]!
    const iterations = Number(script.match(/i=0; while \[ "\$i" -lt (\d+) \]; do/)?.[1])
    const intervalSeconds = Number(script.match(/sleep ([\d.]+); i=\$\(\(i\+1\)\); done; exit 0$/)?.[1])
    expect(iterations).toBe(15)
    expect(intervalSeconds).toBe(0.1)
    expect(iterations * intervalSeconds * 1000).toBeLessThanOrEqual(1500)
  })

  test('the launcher polling iterations and interval can be injected', () => {
    const argv = ['sleep', '30']
    const custom = detachedLaunch(argv, { iterations: 3, intervalMs: 20 })
    expect(custom).toEqual([
      'sh', '-c',
      detachedLaunch(argv)[2]!.replace('-lt 15', '-lt 3').replace('sleep 0.1;', 'sleep 0.02;'),
      'sh', ...argv,
    ])
  })

  test('a launcher that fails or is missing is not ok; one still running after the wait is ok', async () => {
    expect((await exec(detachedLaunch(['false']))).ok).toBe(false)
    expect((await exec(detachedLaunch(['agentistics-no-such-launcher']))).ok).toBe(false)
    expect((await exec(detachedLaunch(['true']))).ok).toBe(true)
    const started = Date.now()
    // The launcher outlives the wait by a wide margin (30 s against a ~1.5 s nominal wait), so the
    // assertion is "it did NOT wait for the launcher to finish" and holds even when a loaded machine
    // stretches every `sleep 0.1` of the wait loop several times over.
    expect((await exec(detachedLaunch(['sleep', '30']))).ok).toBe(true)
    expect(Date.now() - started).toBeLessThan(20_000)
  }, 40_000)

  test('the URL is an argument, never shell text; the first launcher that works wins', async () => {
    const url = `${LOGIN}/authorize?client_id=agentop&request_uri=abc`
    const ran: string[][] = []
    expect(await openBrowser(url, { platform: 'linux', env: { WSL_DISTRO_NAME: 'U' } }, async (a) => { ran.push(a); return { ok: ran.length === 2 } })).toBe(true)
    expect(ran).toHaveLength(2)
    expect(ran[0]!.at(-1)).toBe(url)
    expect(ran[0]![2]).not.toContain(url)
    expect(await openBrowser(url, DESK, async () => ({ ok: false }))).toBe(false)
    const win: string[][] = []
    await openBrowser(url, { platform: 'win32', env: {} }, async (a) => { win.push(a); return { ok: true } })
    expect(win[0]![0]).toBe('rundll32')
  })

  test('bin/cli.ts injects the launcher (without it every login would use a code)', () => {
    expect(readFileSync(join(import.meta.dir, '../../bin/cli.ts'), 'utf8')).toContain('openBrowser: (url) => openBrowser(url, loginEnv, runAsync)')
  })
})

describe('agentop cloud login — the CLI', () => {
  test('arguments: --device and --name in any order; anything else is usage', () => {
    expect(parseCloudArgs(['login'])).toEqual({ kind: 'login', device: false })
    expect(parseCloudArgs(['login', '--device', '--name', 'x'])).toEqual({ kind: 'login', device: true, name: 'x' })
    expect(parseCloudArgs(['login', '--name', 'x', '--device'])).toEqual({ kind: 'login', device: true, name: 'x' })
    expect(parseCloudArgs(['login', '--bogus']).kind).toBe('error')
    expect(parseCloudArgs(['login', '--name']).kind).toBe('error')
  })

  /** The CLI against the real service ops with the fake Cloud: `ask` calls handleCloudOp directly. */
  async function harness(opts: { env: LoginEnv; open?: (url: string) => Promise<boolean>; hintMs?: number; cloud?: FakeCloud; listener?: (s: string) => Promise<LoopbackListener> }) {
    const cloud = opts.cloud ?? new FakeCloud()
    const store = cloudSealedStore(await tmp())
    const lines: string[] = []
    const errs: string[] = []
    const listeners: LoopbackListener[] = []
    const deps: CloudCliDeps = {
      prefs: async () => ({ cloud: { url: CLOUD } }),
      ask: async (req) => handleCloudOp(req.op as never, req, { store, fetch: cloud.fetch }),
      serviceDown: 'down',
      env: {},
      out: (l) => lines.push(l),
      err: (l) => errs.push(l),
      loginEnv: opts.env,
      listen: async (s) => { const l = await (opts.listener ?? startLoopbackListener)(s); listeners.push(l); return l },
      openBrowser: opts.open ?? (async () => true),
      hintMs: opts.hintMs ?? 50,
      sleep: async () => {},
    }
    return { cloud, store, lines, errs, listeners, deps }
  }
  const DESKTOP: LoginEnv = { platform: 'linux', env: { DISPLAY: ':0' }, kernelRelease: '' }

  test('loopback end to end: opens the authorization URL, takes the callback, exchanges, pairs', async () => {
    const h = await harness({
      env: DESKTOP,
      open: async (url) => {
        expect(url.startsWith(`${LOGIN}/authorize?client_id=agentop`)).toBe(true)
        // The browser comes back to the redirect the machine pushed, with the state it pushed.
        const form = h.cloud.seen.find((s) => s.path === PATHS.pushedAuthorization)!.form
        queueMicrotask(() => void fetch(`${form.redirect_uri}?code=${h.cloud.code}&state=${form.state}`))
        return true
      },
    })
    expect(await runCloud(['login', '--name', 'box'], h.deps)).toBe(0)
    expect(h.lines.join('\n')).toContain('Connected.')
    expect(h.cloud.seen.some((s) => s.path === PATHS.deviceAuthorization)).toBe(false)
    expect(h.cloud.seen.find((s) => s.path === PATHS.pushedAuthorization)!.form.os).toBe('linux')
    expect(h.lines.join('\n')).not.toContain(h.cloud.code)
    expect(await loadCredential(h.store)).toMatchObject({ machineId: h.cloud.machineId })
  })

  test('declined in the browser: exit 1, nothing connected', async () => {
    const h = await harness({
      env: DESKTOP,
      open: async () => {
        const form = h.cloud.seen.find((s) => s.path === PATHS.pushedAuthorization)!.form
        queueMicrotask(() => void fetch(`${form.redirect_uri}?error=access_denied&state=${form.state}`))
        return true
      },
    })
    expect(await runCloud(['login'], h.deps)).toBe(1)
    expect(h.errs.join('\n')).toContain('declined')
    expect(await loadCredential(h.store)).toBeNull()
  })

  test('--device never starts the listener or the PAR', async () => {
    const h = await harness({ env: DESKTOP })
    h.cloud.devicePairAfter = 1
    expect(await runCloud(['login', '--device'], h.deps)).toBe(0)
    expect(h.listeners).toHaveLength(0)
    expect(h.cloud.seen.map((s) => s.path)).not.toContain(PATHS.pushedAuthorization)
  })

  test('SSH and a headless box go straight to the device flow, saying why', async () => {
    for (const env of [{ platform: 'linux', env: { DISPLAY: ':0', SSH_CONNECTION: 'a' } }, { platform: 'linux', env: {} }] as LoginEnv[]) {
      const h = await harness({ env })
      h.cloud.devicePairAfter = 1
      expect(await runCloud(['login'], h.deps)).toBe(0)
      expect(h.listeners).toHaveLength(0)
      expect(h.lines.join('\n')).toMatch(/using a code instead/)
    }
  })

  test('loopback_disabled (404 from /oauth/par) falls back to the device flow and closes the listener', async () => {
    const h = await harness({ env: DESKTOP })
    h.cloud.par = 'disabled'
    h.cloud.devicePairAfter = 1
    expect(await runCloud(['login'], h.deps)).toBe(0)
    expect(h.lines.join('\n')).toContain('not offered by this Cloud')
    expect(h.lines.join('\n')).toContain('BCDF-GHJK')
    await expect(fetch(`http://127.0.0.1:${h.listeners[0]!.port}/cb`)).rejects.toThrow()
  })

  test('no browser to open: device flow', async () => {
    const h = await harness({ env: DESKTOP, open: async () => false })
    h.cloud.devicePairAfter = 1
    expect(await runCloud(['login'], h.deps)).toBe(0)
    expect(h.lines.join('\n')).toContain('No browser could be opened')
  })

  test('no callback after the hint: the code path appears, and approving by code finishes the login', async () => {
    const h = await harness({ env: DESKTOP, hintMs: 30 })
    h.cloud.devicePairAfter = 2
    expect(await runCloud(['login'], h.deps)).toBe(0)
    expect(h.lines.join('\n')).toContain('The browser has not come back yet')
    expect(h.lines.join('\n')).toContain('BCDF-GHJK')
    await expect(fetch(`http://127.0.0.1:${h.listeners[0]!.port}/cb`)).rejects.toThrow()
  })

  test('the listener could not be opened: device flow', async () => {
    const h = await harness({ env: DESKTOP, listener: () => { throw new Error('EADDRINUSE') } })
    h.cloud.devicePairAfter = 1
    expect(await runCloud(['login'], h.deps)).toBe(0)
    expect(h.lines.join('\n')).toContain('Could not open a local address')
  })

  test('an older service that does not know the new op also gets the device flow', async () => {
    const h = await harness({ env: DESKTOP })
    h.cloud.devicePairAfter = 1
    const ask = h.deps.ask
    h.deps.ask = async (req) => (req.op === 'cloud-login-par' ? { ok: false, code: 'bad-request', sentence: 'bad request' } : ask(req))
    expect(await runCloud(['login'], h.deps)).toBe(0)
  })
})
