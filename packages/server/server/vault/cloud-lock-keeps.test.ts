/**
 * CV.6-b S5 — locking the personal vault no longer cuts the Cloud connection.
 *
 * With the Cloud machine key settled `os`, the pairing credential lives in `cloud-credential.machine.sealed` (sealed by
 * the computer's own keychain, not by the vault's data key), so a lock — user, auto-lock, sleep — leaves the organization
 * and workspace half working: `names` answers, `use` of a live grant answers, and the in-memory client (its access token)
 * is kept. With NO machine key (state `none`, the fallback D) nothing is different from before: the credential is sealed
 * by the vault, a lock makes `names` say `locked` and a `use` unavailable. The PERSONAL half is cut by a lock in both.
 *
 * Real pieces: the vault (memory protector), `cloudSealedStore` over a REAL keyring on a fake OS protector, the real
 * `machineVaultCloud` client, real HPKE deliveries. Faked: the Cloud at the network edge, and the OS keychain.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hpkeSeal, initVault, passphraseProtector, vaultDeliveryAad, VAULT_USE_INFO, type Protector, type UnwrapResult, type WrapperRecord, type RemoteVaultName } from '@agentistics/vault'
import { loadOrCreateIdentity, saveCredential, type SealedStore } from '../cloud/identity'
import { createCloudMachineKeyOnDisk } from './machine-secrets'
import type { CloudMachineKey } from './cloud-machine-key'
import { realProtectorIo } from './io'
import { __resetVaultForTests, lockVault, unlockVault } from './service'
import { __resetPersonalForTests, createItem } from './personal'
import {
  __resetGrantsForTests, __setConfirmEachUseForTests, __setGrantMarkerDirForTests, __setSessionLiveForTests, __setVaultCloudForTests,
  authorizeUse, decideUse, grantOf, grantSession, machineVaultCloud, pendingUseRequests, scrubSync, vaultCloud,
} from './grants'
import { readdirSync, readFileSync } from 'node:fs'
import { cloudSealedStore } from './ops'

const CLOUD = 'https://cloud.example.test'
const ORG: RemoteVaultName = { id: 'vk_example_org', place: 'org', name: 'Stripe Prod', ref: 'vault://org.stripe-prod', kind: 'api-key' }
const ORG_VALUE = 'sk-ORG-MARKER-lock-7f3a'
const PERSONAL_VALUE = 'sk-PERSONAL-MARKER-lock-2c1d'
const GID = `vgr_${'b'.repeat(32)}`
const MIN = 60_000
const ctx = { command: 'echo', harness: 'test', sink: 'process' as const }
const FAST = { N: 2 ** 10, r: 8, p: 1 }
const PASS = 'a long test passphrase'
const enc = (s: string) => new TextEncoder().encode(s)

/** A keychain that answers (`probe` true) or does not exist on this computer (`probe` false). */
function fakeKeychain(probe: boolean): Protector {
  const held = new Map<string, Uint8Array>()
  return {
    id: 'libsecret',
    label: () => 'fake libsecret',
    probe: async () => (probe ? { ok: true } : { ok: false, reason: 'no keychain' }),
    wrap: async (dek: Uint8Array, kid: string) => { held.set(kid, new Uint8Array(dek)); return { ok: true, record: { type: 'libsecret', createdAt: 'now', params: {} } as WrapperRecord } },
    unwrap: async (_r: WrapperRecord, kid: string): Promise<UnwrapResult> => {
      const v = held.get(kid)
      return v ? { ok: true, dek: new Uint8Array(v) } : { ok: false, kind: 'missing', reason: 'gone' }
    },
    remove: async () => {},
  } as unknown as Protector
}

/** The Cloud, at the network edge: a token endpoint, the names, and a real HPKE delivery on use. */
class FakeCloud {
  now = Date.parse('2026-12-17T12:00:00Z')
  readonly machineId = crypto.randomUUID()
  readonly workspaceId = crypto.randomUUID()
  readonly refreshToken = 'rt-TEST-NOT-A-SECRET-lock'
  envelopeSpki = ''
  tokens = 0
  readonly seen: string[] = []
  calls = (p: string) => this.seen.filter(s => s === p).length
  readonly fetch = async (req: Request): Promise<Response> => {
    const url = new URL(req.url)
    const body = req.method === 'GET' ? '' : await req.text()
    this.seen.push(`${req.method} ${url.pathname}`)
    const json = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } })
    if (url.pathname === '/oauth/token') {
      this.tokens++
      return json(200, { access_token: `at_${this.tokens}`, token_type: 'DPoP', expires_in: 900, machine_id: this.machineId, workspace_id: this.workspaceId, flows: { metrics: false, sessionTitles: false, sessionSync: false } })
    }
    if (url.pathname === '/v1/vault/names') return json(200, { keys: [{ ...ORG, envKey: 'VAULT_ORG__STRIPE_PROD' }] })
    if (url.pathname === '/v1/vault/use') {
      const b = JSON.parse(body) as { grantId: string; keyId: string }
      const expiresAt = new Date(this.now + 2 * 60 * MIN).toISOString()
      const aad = vaultDeliveryAad({ workspaceId: this.workspaceId, machineId: this.machineId, sessionId: 's1', grantId: b.grantId, keyId: b.keyId, version: 1, expiresAt })
      return json(200, { grantId: b.grantId, keyId: b.keyId, version: 1, expiresAt, sealed: hpkeSeal(this.envelopeSpki, enc(VAULT_USE_INFO), aad, enc(ORG_VALUE)) })
    }
    return json(404, { error: 'not_found' })
  }
}

let root: string, data: string
let cloud: FakeCloud
let mk: CloudMachineKey
let removals: string[]

/** Counts every removal through the store, and keeps nothing else apart from it. */
function counting(inner: SealedStore): SealedStore {
  return { dir: inner.dir, read: (f, p) => inner.read(f, p), write: (f, p, b) => inner.write(f, p, b), remove: async f => { removals.push(f); await inner.remove(f) } }
}

/** Open a vault, settle the machine key (`os` with a keychain, `none` without), pair, and wire the real client over the real store. */
async function setup(keychain: boolean) {
  removals = []
  // A REAL passphrase vault: a lock is a lock (a silent protector would reopen itself on the next read).
  // In the hook's one big process a vault file was seen in a brand-new directory (`exists`, reproduced once, cause
  // not found: something from an earlier file lands late). It is not OURS to open, so take a fresh directory; the
  // whole result is asserted so a real refusal still names its reason.
  let vault = ''
  let init: Awaited<ReturnType<typeof initVault>> = { ok: false, reason: 'exists' }
  for (let attempt = 0; attempt < 5 && !init.ok && init.reason === 'exists'; attempt++) {
    root = await mkdtemp(join(tmpdir(), 'agentistics-cloud-lock-'))
    data = join(root, 'data'); await mkdir(data, { recursive: true })
    vault = join(root, 'vault')
    __resetVaultForTests({ dir: vault, scrypt: FAST, lang: 'en' })
    init = await initVault(realProtectorIo(), vault, passphraseProtector({ io: realProtectorIo(), vaultDir: vault, passphrase: PASS, params: FAST }))
  }
  expect(init).toMatchObject({ ok: true })
  __resetVaultForTests({ dir: vault, scrypt: FAST, lang: 'en' })
  __resetPersonalForTests()
  expect((await unlockVault(PASS)).ok).toBe(true)
  mk = createCloudMachineKeyOnDisk({ dir: join(root, 'cloud-machine'), protectors: () => [fakeKeychain(keychain)] })
  await mk.ready() // the pairing gesture: a person is present
  expect(mk.status().state).toBe(keychain ? 'os' : 'none')
  const store = counting(cloudSealedStore(data, () => mk))
  cloud = new FakeCloud()
  cloud.envelopeSpki = (await loadOrCreateIdentity(store)).envelope.publicKey
  await saveCredential(store, { cloudUrl: CLOUD, machineId: cloud.machineId, workspaceId: cloud.workspaceId, refreshToken: cloud.refreshToken })
  removals.length = 0
  __resetGrantsForTests(() => cloud.now)
  __setGrantMarkerDirForTests(join(root, 'run'))
  __setConfirmEachUseForTests(false)
  __setSessionLiveForTests(() => true)
  __setVaultCloudForTests(machineVaultCloud({ fetch: cloud.fetch, now: () => cloud.now, store }))
  return store
}

beforeEach(() => { removals = [] })
afterEach(() => { __resetGrantsForTests(); __setVaultCloudForTests(null); mk?.dispose() })
// The service is process-global and CI runs every file in one process: leave it on a fresh, empty vault directory, never on
// this file's LOCKED passphrase vault — the next file's `ensureVaultOpen()` would read `locked` and refuse to seal.
afterAll(async () => { __resetVaultForTests({ dir: join(await mkdtemp(join(tmpdir(), 'agentistics-cloud-lock-done-')), 'vault') }) })

describe('machine key `os`: a lock does not cut the Cloud', () => {
  test('after a user lock, `names` and `use` of a live grant still answer, over the SAME client (no new token)', async () => {
    await setup(true)
    expect((await grantSession('s1', [], [], [ORG.id], GID)).ok).toBe(true)
    expect(await authorizeUse('s1', ORG.ref, ctx)).toEqual({ ok: true, value: ORG_VALUE })
    expect(await vaultCloud().names()).toMatchObject({ ok: true, state: 'cloud', keys: [{ id: ORG.id }] })
    expect(cloud.tokens).toBe(1)
    lockVault('user')
    expect(grantOf('s1')?.remote.map(x => x.ref)).toEqual([ORG.ref])
    // names with the vault locked: the credential opens through the machine key
    expect(await vaultCloud().names()).toMatchObject({ ok: true, state: 'cloud', keys: [{ id: ORG.id }], cloudUrl: CLOUD })
    // the lease outlives the lock too: answered with no Cloud call
    expect(await authorizeUse('s1', ORG.ref, ctx)).toEqual({ ok: true, value: ORG_VALUE })
    expect(cloud.calls('POST /v1/vault/use')).toBe(1)
    // use after the lease ended (a fresh delivery needs the Cloud, hence the credential and the client)
    cloud.now += 61 * MIN
    expect(await authorizeUse('s1', ORG.ref, ctx)).toEqual({ ok: true, value: ORG_VALUE })
    expect(cloud.calls('POST /v1/vault/use')).toBe(2)
    // the in-memory client survived the lock: its access token was reused, never re-minted
    expect(cloud.tokens).toBe(1)
    // and nothing removed the pairing
    expect(removals).toEqual([])
    expect((await readdir(data)).filter(n => n.endsWith('.machine.sealed')).sort()).toContain('cloud-credential.machine.sealed')
  })

  test('auto-lock, presence loss and a lock BEFORE the first call of the process behave the same', async () => {
    await setup(true)
    expect((await grantSession('s1', [], [], [ORG.id], GID)).ok).toBe(true)
    for (const why of ['auto-lock', 'presence-lost'] as const) {
      lockVault(why)
      expect(await vaultCloud().names()).toMatchObject({ ok: true, state: 'cloud' })
    }
    // locked from the start of the process: no client has been built yet, the credential alone is enough
    lockVault('user')
    cloud.now += 1
    expect(await authorizeUse('s1', ORG.ref, ctx)).toEqual({ ok: true, value: ORG_VALUE })
    expect(removals).toEqual([])
  })

  test('a lock cuts the PERSONAL half of the same session and leaves its remote half alone', async () => {
    await setup(true)
    const p = (await createItem({ kind: 'api-key', name: 'Mine', fields: { value: PERSONAL_VALUE } })).meta
    expect((await grantSession('s1', [p.id], [], [ORG.id], GID)).ok).toBe(true)
    expect(await authorizeUse('s1', 'vault://mine', ctx)).toEqual({ ok: true, value: PERSONAL_VALUE })
    lockVault('user')
    const g = grantOf('s1')
    expect(g?.refs ?? []).toEqual([]) // the personal refs are gone
    expect(g?.remote.map(x => x.ref)).toEqual([ORG.ref]) // the remote one is not
    expect(await authorizeUse('s1', 'vault://mine', ctx)).toEqual({ ok: false, code: 'not-granted' })
    expect(await authorizeUse('s1', ORG.ref, ctx)).toEqual({ ok: true, value: ORG_VALUE })
  })

  test('after a lock the remote value delivered to a session is still masked in its output', async () => {
    await setup(true)
    expect((await grantSession('s1', [], [], [ORG.id], GID)).ok).toBe(true)
    expect(await authorizeUse('s1', ORG.ref, ctx)).toEqual({ ok: true, value: ORG_VALUE })
    lockVault('auto-lock')
    expect(scrubSync('s1', `out ${ORG_VALUE} end`)).not.toContain(ORG_VALUE)
  })

  test('a personal-only grant is cut by a lock (nothing remote involved)', async () => {
    await setup(true)
    const p = (await createItem({ kind: 'api-key', name: 'Mine', fields: { value: PERSONAL_VALUE } })).meta
    expect((await grantSession('s2', [p.id], [])).ok).toBe(true)
    lockVault('auto-lock')
    expect(grantOf('s2')).toBeNull()
    expect(await authorizeUse('s2', 'vault://mine', ctx)).toEqual({ ok: false, code: 'not-granted' })
  })

  // CV.6-b S9 follow-up: "confirm each use" and a lock. The question is the person's, and it does not depend on the vault being open.
  test('confirm-each-use with the vault LOCKED: the use waits for the person; approve delivers, deny refuses', async () => {
    await setup(true)
    expect((await grantSession('s1', [], [], [ORG.id], GID)).ok).toBe(true)
    __setConfirmEachUseForTests(true)
    lockVault('user')
    const pendingId = async () => {
      for (let i = 0; i < 100; i++) { const p = pendingUseRequests()[0]; if (p) return p.id; await new Promise(r => setTimeout(r, 5)) }
      throw new Error('no request was raised')
    }
    const first = authorizeUse('s1', ORG.ref, ctx)
    expect(decideUse(await pendingId(), true, 0)).toEqual({ ok: true })
    expect(await first).toEqual({ ok: true, value: ORG_VALUE })
    // a refusal reaches the caller as a refusal, still without the vault
    cloud.now += 61 * MIN
    const second = authorizeUse('s1', ORG.ref, ctx)
    expect(decideUse(await pendingId(), false)).toEqual({ ok: true })
    const out = await second
    expect(out.ok).toBe(false)
    expect(removals).toEqual([])
  })
})

describe('no machine key (fallback D): exactly as before — the lock cuts', () => {
  test('after a lock, `names` says `locked`, a `use` is unavailable, and the Cloud is asked nothing', async () => {
    await setup(false)
    expect((await grantSession('s1', [], [], [ORG.id], GID)).ok).toBe(true)
    expect(await vaultCloud().names()).toMatchObject({ ok: true, state: 'cloud' })
    lockVault('user')
    const before = cloud.seen.length
    expect(await vaultCloud().names()).toEqual({ ok: true, state: 'locked', keys: [] })
    cloud.now += 61 * MIN // the lease is over: a new delivery would need the credential
    expect(await authorizeUse('s1', ORG.ref, ctx)).toEqual({ ok: false, code: 'remote-unavailable' })
    expect(cloud.seen.length).toBe(before)
    // the pairing itself is intact: unlocking brings it back
    expect((await unlockVault(PASS)).ok).toBe(true)
    expect(await vaultCloud().names()).toMatchObject({ ok: true, state: 'cloud' })
    expect(removals).toEqual([])
  })

  test('the personal half is cut by a lock here too', async () => {
    await setup(false)
    const p = (await createItem({ kind: 'api-key', name: 'Mine', fields: { value: PERSONAL_VALUE } })).meta
    expect((await grantSession('s2', [p.id], [])).ok).toBe(true)
    lockVault('user')
    expect(grantOf('s2')).toBeNull()
  })
})

/**
 * The tests above watch the INJECTED store; a lock hook that removed the Cloud files from the DEFAULT store
 * (`cloudSealedStore()` with no argument), or cut the remote half by hand, would not reach them. So every
 * `onVaultLock(...)` callback in the server is read from source and must not touch the Cloud pairing.
 */
describe('source: no lock hook touches the Cloud pairing', () => {
  const SERVER = join(import.meta.dir, '..')
  const FORBIDDEN = [/\bremoveCredential\s*\(/, /\bcloudSealedStore\b/, /\.remove\s*\(/, /\bcutAllRemote\b/, /\b_remote\b/, /\b_leases\b/, /\b_masks\b/, /\bdropMasks\b/, /import\(\s*['"][^'"]*cloud/]
  function sources(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap(e => {
      const p = join(dir, e.name)
      if (e.isDirectory()) return e.name === 'node_modules' ? [] : sources(p)
      return e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') ? [p] : []
    })
  }
  /** The argument of each `onVaultLock(` call, by balanced parentheses (comments stripped first). */
  function hooks(src: string): string[] {
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
    const out: string[] = []
    for (let i = code.indexOf('onVaultLock('); i >= 0; i = code.indexOf('onVaultLock(', i + 1)) {
      if (/function\s+$/.test(code.slice(Math.max(0, i - 20), i))) continue // the definition
      let depth = 0, j = i + 'onVaultLock'.length
      for (; j < code.length; j++) { if (code[j] === '(') depth++; else if (code[j] === ')' && --depth === 0) break }
      out.push(code.slice(i, j + 1))
    }
    return out
  }
  test('every lock hook leaves the credential, the identity and the remote half alone', () => {
    const found = sources(SERVER).flatMap(f => hooks(readFileSync(f, 'utf8')).map(h => ({ f, h })))
    expect(found.length).toBeGreaterThanOrEqual(2) // grants.ts and gate.ts today
    for (const { f, h } of found) for (const re of FORBIDDEN) expect({ f, bad: re.test(h) ? re.source : null }).toEqual({ f, bad: null })
  })
})
