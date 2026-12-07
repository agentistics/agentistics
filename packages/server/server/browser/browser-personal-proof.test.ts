/**
 * The real personal access mint and HTTP endpoint, checked by the real browser route over a fake host.
 * An identified person (local, tailnet socket or `tailscale serve`) gets a grant with no Vault at all; the Vault
 * proof survives only where the socket cannot name the caller (no /proc). No grant means no access, and a known
 * session is refused even with a grant.
 */
import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Protector, ProtectorId, UnwrapResult } from '@agentistics/vault'
import { __resetVaultForTests, __setVaultClockForTests, ensureVaultOpen } from '../vault/service'
import {
  __resetGateForTests, acceptSetupCode, beginRecoveryKey, confirmRecoveryKey, enrolPresence, mintPersonalBrowserGrant, mintSetupCode,
} from '../vault/gate'
import { currentVaultPassword, withVaultPassword } from '../vault/password-context'
import { handleVaultHttp } from '../vault/http'
import { __resetOwnerModeForTests } from '../delivery/owner-mode'
import { browserRoute, type RouteDeps, type RouteHost } from './browser-web'
import type { ActionHost } from './browser-actions'
import { browserUnlockEarlyRefusal, callerNeedsVaultFallback, callerVerifiedPerson, classifyCaller, type CallerVerdict } from './browser-caller'
import { __resetPersonalGrantsForTests, personalGrants } from './personal-grant'

const STORE = new Map<string, Uint8Array>()
const PW = 'Zq-r8!kLm2Pw'
function fake(id: ProtectorId): Protector {
  return {
    id, label: () => id,
    async probe() { return { ok: true as const } },
    async wrap(dek: Uint8Array, kid: string) { STORE.set(`${id}:${kid}`, new Uint8Array(dek)); return { ok: true as const, record: { type: id, createdAt: 'x' } } },
    async unwrap(_r: unknown, kid: string): Promise<UnwrapResult> {
      if (id === 'password') {
        const typed = currentVaultPassword()
        if (typed === undefined) return { ok: false, kind: 'denied', reason: 'password-required' }
        if (typed !== PW) return { ok: false, kind: 'denied', reason: 'password-wrong' }
      }
      const d = STORE.get(`${id}:${kid}`)
      return d ? { ok: true, dek: new Uint8Array(d) } : { ok: false, kind: 'missing', reason: 'gone' }
    },
    async remove(_r: unknown, kid: string) { STORE.delete(`${id}:${kid}`) },
  } as Protector
}
const T = 1_800_000_000_000
const S = { session: 'http:local', loopback: true }

async function vault(kind: 'password' | 'silent' | 'none'): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'agentistics-pbp-'))
  STORE.clear()
  __resetPersonalGrantsForTests()
  __resetOwnerModeForTests()
  __resetVaultForTests({ dir: join(dir, 'vault'), lang: 'en', protectors: [fake('dpapi'), fake('password')], autoInit: { candidates: [fake('dpapi')] } })
  __setVaultClockForTests(() => T)
  __resetGateForTests(() => T)
  if (kind === 'none') return
  expect(await ensureVaultOpen({ create: true, migrate: false })).not.toBeNull()
  if (kind === 'silent') return
  expect((await acceptSetupCode({ ...S, setupCode: mintSetupCode().code })).ok).toBe(true)
  expect(await withVaultPassword(PW, () => enrolPresence('password', { ...S }))).toMatchObject({ ok: true })
  const r = await beginRecoveryKey(S)
  if (!r.ok) throw new Error(r.sentence)
  expect((await confirmRecoveryKey(r.positions.map(p => r.words[p - 1]!), S)).ok).toBe(true)
}

/** The personal routes wired the way index.ts wires them: the header's grant checked against the real store. */
function door(caller: CallerVerdict) {
  const host: RouteHost = {
    start: async () => ({ ok: true, key: 'personal', pid: 1, reused: false }),
    stop: async () => {},
    actionHost: (k) => (k === 'personal' ? ({ key: k, tabs: () => [] } as unknown as ActionHost) : null),
    status: async () => ({ live: [{ key: 'personal', owner: { kind: 'personal' }, tabs: [{ url: 'https://bank.example/a', title: 'x' }] }] }),
  }
  let header: string | null = null
  const deps: RouteDeps = {
    host, verify: async () => null, run: async () => ({ ok: true }),
    caller: () => caller,
    personalGrant: () => personalGrants().check(header, S.session),
  }
  const call = (action: string, grant: string | null) => { header = grant; return browserRoute('POST', `/api/browser/personal/${action}`, { url: 'http://a/' }, deps) }
  const status = (grant: string | null) => { header = grant; return browserRoute('GET', '/api/browser/status', undefined, deps) }
  return { call, status }
}
const PERSON: CallerVerdict = { kind: 'person', via: 'process', pid: 9 }
const ESCAPES: Array<[string, CallerVerdict]> = [
  ['detached child, clean environment (env -u … setsid)', { kind: 'person', via: 'process', pid: 9 }],
  ['docker --network host (uid 0 = the Windows relay)', { kind: 'person', via: 'wsl-relay' }],
  ['systemd-run --user', { kind: 'person', via: 'process', pid: 77 }],
  ['no /proc to ask', { kind: 'unknown', reason: 'no-proc' }],
]
afterAll(async () => { __resetVaultForTests({ dir: join(await mkdtemp(join(tmpdir(), 'agentistics-pbp-done-')), 'vault') }) })

describe('the personal browser requires an access grant on every door', () => {
  test('every QA escape (no grant) is refused on every verb and on the status', async () => {
    await vault('password')
    for (const [name, caller] of ESCAPES) {
      const d = door(caller)
      for (const a of ['navigate', 'snapshot', 'screenshot', 'tabs', 'tab_new']) {
        expect(await d.call(a, null), `${name} ${a}`).toMatchObject({ status: 403, body: { error: 'personal_proof_required' } })
      }
      const st = (await d.status(null))!.body as { live: unknown[] }
      expect(JSON.stringify(st), name).not.toContain('bank.example')
    }
  })
  test('a forged or guessed grant is refused', async () => {
    await vault('password')
    const d = door(PERSON)
    for (const g of ['x'.repeat(43), 'AAAA', '', 'null']) expect(await d.call('navigate', g)).toMatchObject({ status: 403 })
  })
  test('an unidentified caller cannot substitute a Vault password for app access', async () => {
    await vault('password')
    expect(await mintPersonalBrowserGrant(S)).toMatchObject({ ok: false, code: 'personal-proof-required' })
    expect(await withVaultPassword('guess-guess-1A!', () => mintPersonalBrowserGrant(S))).toMatchObject({ ok: false })
    expect(await withVaultPassword(PW, () => mintPersonalBrowserGrant(S))).toMatchObject({ ok: false, code: 'personal-proof-required' })
    expect(personalGrants().size()).toBe(0)
  })
  test('the identified person gets a grant that works repeatedly and the status shows the browser', async () => {
    await vault('password')
    const g = await mintPersonalBrowserGrant(S, { verifiedPerson: true })
    if (!g.ok) throw new Error(JSON.stringify(g))
    expect(g.expiresAt - Date.now()).toBeLessThanOrEqual(12 * 3_600_000)
    const d = door(PERSON)
    for (let i = 0; i < 3; i++) expect(await d.call('navigate', g.grant)).toMatchObject({ status: 200 })
    expect(JSON.stringify((await d.status(g.grant))!.body)).toContain('bank.example')
  })
  test('a known SESSION holding a valid grant is still refused (the socket adds a no, never a yes)', async () => {
    await vault('password')
    const g = await mintPersonalBrowserGrant(S, { verifiedPerson: true })
    if (!g.ok) throw new Error(JSON.stringify(g))
    expect(await door({ kind: 'session', pid: 4, managedId: 'aaa' }).call('navigate', g.grant)).toMatchObject({ status: 403, body: { error: 'session_cannot_drive_personal' } })
  })
  test('a revoked grant stops working at once', async () => {
    await vault('password')
    const g = await mintPersonalBrowserGrant(S, { verifiedPerson: true })
    if (!g.ok) throw new Error(JSON.stringify(g))
    const d = door(PERSON)
    expect(await d.call('navigate', g.grant)).toMatchObject({ status: 200 })
    personalGrants().revoke(g.grant)
    expect(await d.call('navigate', g.grant)).toMatchObject({ status: 403, body: { error: 'personal_proof_required' } })
  })
  test('off this computer the Vault password proves nothing, even with the fallback flag', async () => {
    await vault('password')
    const r = await withVaultPassword(PW, () => mintPersonalBrowserGrant({ session: 'http:local', loopback: false }, { vaultFallback: true }))
    expect(r).toMatchObject({ ok: false, code: 'personal-proof-required' })
    expect(personalGrants().size()).toBe(0)
  })
  test('a silent ask (the panel opening by itself) never reaches the vault: refused in words, no grant', async () => {
    await vault('password')
    const r = await withVaultPassword(PW, () => mintPersonalBrowserGrant(S, { silent: true }))
    expect(r).toMatchObject({ ok: false, code: 'personal-proof-required' })
    expect(personalGrants().size()).toBe(0)
  })
  test('an unidentified caller gets no grant and no Vault instruction, whether configured or absent', async () => {
    for (const k of ['silent', 'none'] as const) {
      await vault(k)
      const r = await mintPersonalBrowserGrant(S)
      expect(r).toMatchObject({ ok: false, code: 'personal-proof-required' })
      expect((r as { sentence: string }).sentence).not.toMatch(/Vault/)
      expect(personalGrants().size()).toBe(0)
    }
  })
})

describe('BARRA-SEM-SENHA (owner 01/12) — the person the socket VERIFIES opens their browser with no password', () => {
  test('the real HTTP endpoint grants a locally identified person without any Vault setup', async () => {
    await vault('none')
    const req = new Request('http://localhost:48101/api/vault/personal-browser', {
      method: 'POST', headers: { host: 'localhost:48101', origin: 'http://localhost:48101', 'content-type': 'application/json' },
      body: JSON.stringify({ silent: true }),
    })
    const res = await handleVaultHttp(req, new URL(req.url), { cors: {}, session: 'local', peer: '127.0.0.1', verifiedPerson: callerVerifiedPerson(PERSON) })
    expect(res?.status).toBe(200)
    const body = await res!.json() as { personalGrant: string }
    expect(await door(PERSON).call('navigate', body.personalGrant)).toMatchObject({ status: 200 })
  })
  test('the real HTTP endpoint refuses an unauthenticated remote IP, even with same-origin headers and a claimed person body', async () => {
    await vault('none')
    const remote: CallerVerdict = { kind: 'person', via: 'remote' }
    const req = new Request('http://machine:48101/api/vault/personal-browser', {
      method: 'POST', headers: { host: 'machine:48101', origin: 'http://machine:48101', 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
      body: JSON.stringify({ silent: true, verifiedPerson: true }),
    })
    const res = await handleVaultHttp(req, new URL(req.url), { cors: {}, session: 'local', peer: '192.0.2.9', verifiedPerson: callerVerifiedPerson(remote) })
    expect(res?.status).toBe(403)
    const body = await res!.json() as { ok: boolean; personalGrant?: string; sentence: string }
    expect(body.ok).toBe(false)
    expect(body.personalGrant).toBeUndefined()
    expect(body.sentence).not.toMatch(/Vault|Cofre/)
    expect(personalGrants().size()).toBe(0)
  })
  for (const k of ['password', 'silent', 'none'] as const) {
    test(`vault ${k === 'password' ? 'configured, password never typed' : k === 'silent' ? 'with no person proof' : 'absent'}: a verified person gets a working grant, silently`, async () => {
      await vault(k)
      for (const silent of [true, false]) {
        const g = await mintPersonalBrowserGrant(S, { verifiedPerson: true, silent })
        if (!g.ok) throw new Error(JSON.stringify(g))
        expect(await door(PERSON).call('navigate', g.grant)).toMatchObject({ status: 200 })
      }
    })
  }
  test('a known session holding such a grant is still refused at the door', async () => {
    await vault('none')
    const g = await mintPersonalBrowserGrant(S, { verifiedPerson: true })
    if (!g.ok) throw new Error(JSON.stringify(g))
    expect(await door({ kind: 'session', pid: 4, managedId: 'aaa' }).call('navigate', g.grant)).toMatchObject({ status: 403, body: { error: 'session_cannot_drive_personal' } })
  })
  test('callerVerifiedPerson: a local or tailnet person — never a session, another remote peer or an unknown caller', () => {
    expect(callerVerifiedPerson({ kind: 'person', via: 'process', pid: 9 })).toBe(true)
    expect(callerVerifiedPerson({ kind: 'person', via: 'wsl-relay' })).toBe(true)
    expect(callerVerifiedPerson({ kind: 'person', via: 'remote' })).toBe(false)
    expect(callerVerifiedPerson({ kind: 'person', via: 'remote', tailnet: true })).toBe(true)
    expect(callerVerifiedPerson({ kind: 'session', pid: 4, managedId: 'a' })).toBe(false)
    expect(callerVerifiedPerson({ kind: 'unknown', reason: 'no-proc' })).toBe(false)
    expect(callerVerifiedPerson(undefined)).toBe(false)
  })
})

/** The endpoint wired as `index.ts` wires it: the verdict of the SOCKET decides both flags, the request is what arrived. */
async function ask(i: { peer: string; host: string; who: CallerVerdict; headers?: Record<string, string>; silent?: boolean; proto?: 'http' | 'https' }) {
  const origin = `${i.proto ?? 'http'}://${i.host}`
  const req = new Request(`http://${i.host}/api/vault/personal-browser`, {
    method: 'POST', headers: { host: i.host, origin, 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', ...i.headers },
    body: JSON.stringify(i.silent === false ? {} : { silent: true }),
  })
  const res = await handleVaultHttp(req, new URL(req.url), {
    cors: {}, session: 'local', peer: i.peer, verifiedPerson: callerVerifiedPerson(i.who), vaultFallback: callerNeedsVaultFallback(i.who),
  })
  return { status: res!.status, body: await res!.json() as { ok: boolean; code?: string; personalGrant?: string; sentence?: string } }
}
const RELAY: CallerVerdict = { kind: 'person', via: 'wsl-relay' } // root-owned loopback socket: how tailscaled arrives
const TAILNET: CallerVerdict = { kind: 'person', via: 'remote', tailnet: true }
const TS_HOST = 'box.tail-name.ts.net:8443'
const SERVE = { 'tailscale-user-login': 'owner@example.com', 'x-forwarded-for': '100.64.0.7', 'x-forwarded-host': TS_HOST, 'x-forwarded-proto': 'https' }

async function granted(r: Awaited<ReturnType<typeof ask>>): Promise<void> {
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  expect(await door(RELAY).call('navigate', r.body.personalGrant!)).toMatchObject({ status: 200 })
}
function refusedNoVault(r: Awaited<ReturnType<typeof ask>>, label: string): void {
  expect(r.status, label).toBe(403)
  expect(r.body.personalGrant, label).toBeUndefined()
  expect(r.body.code, label).toBe('personal-proof-required')
  expect(r.body.sentence ?? '', label).not.toMatch(/Vault|Cofre/)
  expect(personalGrants().size(), label).toBe(0)
}

describe('the owner\'s phone — over the tailnet, with no Vault at all', () => {
  test('a direct tailnet socket gets the grant', async () => {
    for (const peer of ['100.64.0.1', '100.127.255.254', '::ffff:100.64.0.5', 'fd7a:115c:a1e0::1']) {
      await vault('none')
      await granted(await ask({ peer, host: '100.109.247.39:47292', who: TAILNET }))
    }
  })
  test('`tailscale serve` (loopback socket, ts.net host, tailscaled\'s user header) gets the grant', async () => {
    await vault('none')
    await granted(await ask({ peer: '127.0.0.1', host: TS_HOST, who: RELAY, headers: SERVE, proto: 'https' }))
  })
  test('every serve condition is required: host, user header, no funnel', async () => {
    const { 'tailscale-user-login': _login, ...noLogin } = SERVE
    const cases: Array<[string, { host: string; headers: Record<string, string> }]> = [
      ['no Tailscale-User-Login', { host: TS_HOST, headers: noLogin }],
      ['empty Tailscale-User-Login', { host: TS_HOST, headers: { ...SERVE, 'tailscale-user-login': '' } }],
      ['funnel', { host: TS_HOST, headers: { ...SERVE, 'tailscale-funnel-request': '?1' } }],
      ['another tunnel\'s host', { host: 'x.trycloudflare.com', headers: SERVE }],
      ['a look-alike host', { host: 'box.ts.net.evil.example', headers: SERVE }],
      ['a proxy on the localhost name', { host: 'localhost:47292', headers: { 'x-forwarded-for': '100.64.0.1' } }],
      ['funnel on the localhost name', { host: 'localhost:47292', headers: { 'tailscale-funnel-request': '?1' } }],
    ]
    for (const [label, c] of cases) {
      await vault('none')
      refusedNoVault(await ask({ peer: '127.0.0.1', who: RELAY, ...c }), label)
    }
  })
  test('headers never grant: a LAN or public socket forging every Tailscale header is refused', async () => {
    for (const peer of ['192.168.1.5', '10.0.0.7', '203.0.113.9', '100.63.255.255', '100.128.0.0']) {
      await vault('none')
      refusedNoVault(await ask({ peer, host: TS_HOST, who: { kind: 'person', via: 'remote' }, headers: SERVE }), peer)
    }
    await vault('none')
    refusedNoVault(await ask({ peer: '192.168.1.5', host: '192.168.1.2:47292', who: { kind: 'person', via: 'remote' }, headers: { 'x-forwarded-for': '100.64.0.1' } }), 'forged XFF from the LAN')
  })
  test('a SESSION socket with forged Tailscale headers is refused, at the early door and at the mint', async () => {
    await vault('none')
    const session: CallerVerdict = { kind: 'session', pid: 4, managedId: 'aaa' }
    expect((await browserUnlockEarlyRefusal({}, session, {}))?.status).toBe(403)
    refusedNoVault(await ask({ peer: '127.0.0.1', host: TS_HOST, who: session, headers: SERVE }), 'session via serve headers')
    refusedNoVault(await ask({ peer: '100.64.0.1', host: TS_HOST, who: session, headers: SERVE }), 'session on a tailnet address')
  })
  test('a session on this machine\'s own tailnet address is classified a session, not a tailnet person', () => {
    const who = classifyCaller({
      peer: { address: '100.109.247.39', port: 41000 }, serverPorts: [47292], localAddresses: ['100.109.247.39'],
      sockets: () => [{ localAddr: '100.109.247.39', localPort: 41000, remAddr: '100.109.247.39', remPort: 47292, uid: 1000, inode: 1 }],
      ourUid: 1000, pidOfInode: () => 42, ancestry: () => [{ pid: 42, managedId: 'aaa', interop: false }], serverPid: 7, sessionPids: new Set(), wsl: true, sessionInterop: () => false,
    })
    expect(who.kind).toBe('session')
    expect(callerVerifiedPerson(who)).toBe(false)
  })
})

describe('no /proc (macOS, native Windows): the Vault stays as the fallback, only there', () => {
  const NO_PROC: CallerVerdict = { kind: 'unknown', reason: 'no-proc' }
  const local = { peer: '127.0.0.1', host: 'localhost:47292', who: NO_PROC }
  test('the silent ask names the fallback and raises nothing', async () => {
    await vault('password')
    const r = await ask(local)
    expect(r).toMatchObject({ status: 403, body: { ok: false, code: 'vault-proof-fallback' } })
    expect(personalGrants().size()).toBe(0)
  })
  test('the button\'s ask with the Vault password mints a working grant', async () => {
    await vault('password')
    await granted(await ask({ ...local, silent: false, headers: { 'x-vault-password': PW } }))
  })
  test('a vault that cannot ask a person answers with the open-the-Vault code', async () => {
    await vault('none')
    expect((await ask({ ...local, silent: false })).body.code).toBe('owner-proof-unavailable')
  })
  test('not from another page than this computer\'s own, and never for an unknown caller that has /proc', async () => {
    await vault('password')
    refusedNoVault(await ask({ ...local, host: TS_HOST, headers: { ...SERVE, 'x-vault-password': PW }, silent: false }), 'no-proc through a proxy')
    for (const reason of ['foreign-uid', 'wsl-relay-ambiguous', 'socket-not-found'] as const) {
      refusedNoVault(await ask({ ...local, who: { kind: 'unknown', reason }, headers: { 'x-vault-password': PW }, silent: false }), reason)
    }
  })
  test('an identified person never reaches the Vault: no password asked, silent or not', async () => {
    for (const silent of [true, false]) {
      await vault('password')
      await granted(await ask({ peer: '127.0.0.1', host: 'localhost:47292', who: PERSON, silent }))
    }
  })
})
