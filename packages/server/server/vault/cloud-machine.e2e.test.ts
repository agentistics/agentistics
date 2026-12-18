/**
 * CV.6-b S10 — the cross-cutting proofs, end to end through the real pieces.
 *
 * Real: a passphrase vault, the sealed-file store, the machine keyring on disk, the migration/rotation/forget passes, the
 * Cloud ops, the grants and the HPKE delivery, the audit file. Faked: the OS keychain (a protector held in memory) and the
 * Cloud at the network edge. No real HOME, keychain or network is ever touched.
 *
 * What is proved here (spec §5, S10):
 *   1. vault locked → the names are listed and `use` of a live grant answers, while the personal half is cut;
 *   2. state D (no machine key) → `locked`, exactly as before;
 *   3. a sealed file copied to another computer (another keyring, another key) does not open;
 *   4. the migration is idempotent and audited, once;
 *   5. no value, token, path or protector stderr reaches a log, an audit line, a journal or an op response, across the verbs
 *      of the whole lifecycle (migrate, confirm, names, use, sign out, rotate, revert, forget), and the sources hold no log call.
 */
import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  hpkeSeal, initVault, passphraseProtector, vaultDeliveryAad, VAULT_USE_INFO, VaultRefusalError,
  type Protector, type RemoteVaultName, type UnwrapResult, type WrapperRecord,
} from '@agentistics/vault'
import { handleCloudOp } from '../cloud/ops'
import { loadCredential, loadOrCreateIdentity, saveCredential } from '../cloud/identity'
import { CLOUD_MACHINE_KINDS, cloudMachineSealedName, cloudSealedName } from '../data-dir'
import { __resetCloudMkAdminForTests, forgetPass, rotatePass, type AdminDeps } from './cloud-machine-admin'
import { CLOUD_MK_CODES, type CloudMachineKey } from './cloud-machine-key'
import { __cloudMkNewProcessForTests, __resetCloudMkForTests, confirmPass, migratePass, revertPass, MIGRATE_JOURNAL } from './cloud-machine-migrate'
import {
  __resetGrantsForTests, __setConfirmEachUseForTests, __setGrantMarkerDirForTests, __setSessionLiveForTests, __setVaultCloudForTests,
  authorizeUse, grantOf, grantSession, machineVaultCloud, vaultCloud,
} from './grants'
import { realProtectorIo } from './io'
import { defaultMigrateDeps } from './machine-secrets-host'
import { createCloudMachineKeyOnDisk, removeEmptyDir } from './machine-secrets'
import { cloudSealedStore } from './ops'
import { __resetPersonalForTests, createItem } from './personal'
import { __resetVaultForTests, __vaultSettledForTests, lockVault, sealToFile, unlockVault } from './service'

const FAST = { N: 2 ** 10, r: 8, p: 1 }
const PASS = 'a long test passphrase'
const CLOUD = 'https://cloud.example.test'
const MIN = 60_000
const KINDS = CLOUD_MACHINE_KINDS
const enc = (s: string) => new TextEncoder().encode(s)
const ORG: RemoteVaultName = { id: 'vk_example_org', place: 'org', name: 'Stripe Prod', ref: 'vault://org.stripe-prod', kind: 'api-key' }
const ORG_VALUE = 'sk-ORG-MARKER-e2e-9b41'
const PERSONAL_VALUE = 'sk-PERSONAL-MARKER-e2e-5d02'
const REFRESH = 'rt-TEST-NOT-A-SECRET-e2e'
const NOISE = '/home/alice/.config/keyring sk-live-TESTNOTASECRET-e2e'
const GID = `vgr_${'e'.repeat(32)}`
const ctx = { command: 'echo', harness: 'test', sink: 'process' as const }

/** A keychain-shaped protector held in memory. `probe: false` is a computer with no keychain; `fail` is a later refusal. */
function keychain(o: { probe?: boolean } = {}) {
  const held = new Map<string, Uint8Array>()
  const b: { fail: 'unavailable' | 'denied' | null } = { fail: null }
  const p = {
    id: 'libsecret', held, b,
    label: () => 'fake libsecret',
    probe: async () => (o.probe === false ? { ok: false, reason: NOISE } : { ok: true }),
    wrap: async (dek: Uint8Array, kid: string) => { held.set(kid, new Uint8Array(dek)); return { ok: true, record: { type: 'libsecret', createdAt: 'now', params: {} } as WrapperRecord } },
    unwrap: async (_r: WrapperRecord, kid: string): Promise<UnwrapResult> => {
      if (b.fail) return { ok: false, kind: b.fail, reason: NOISE }
      const v = held.get(kid)
      return v ? { ok: true, dek: new Uint8Array(v) } : { ok: false, kind: 'missing', reason: NOISE }
    },
    remove: async (_r: WrapperRecord, kid: string) => { held.delete(kid) },
  }
  return p as unknown as Protector & { held: Map<string, Uint8Array>; b: typeof b }
}

/** The Cloud, at the network edge: a token endpoint, the names, and a real HPKE delivery on `use`. */
class FakeCloud {
  now = Date.parse('2026-12-17T12:00:00Z')
  readonly machineId = crypto.randomUUID()
  readonly workspaceId = crypto.randomUUID()
  envelopeSpki = ''
  tokens = 0
  uses = 0
  /** Runs while the Cloud is being asked for the names: where a second request can land in the middle of a first. */
  onNames: (() => Promise<void>) | undefined
  readonly fetch = async (req: Request): Promise<Response> => {
    const url = new URL(req.url)
    const body = req.method === 'GET' ? '' : await req.text()
    const json = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } })
    if (url.pathname === '/oauth/token') {
      this.tokens++
      return json(200, { access_token: `at_${this.tokens}`, token_type: 'DPoP', expires_in: 900, machine_id: this.machineId, workspace_id: this.workspaceId, flows: { metrics: false, sessionTitles: false, sessionSync: false } })
    }
    if (url.pathname === '/v1/vault/names') await this.onNames?.()
    if (url.pathname === '/v1/vault/names') return json(200, { keys: [{ ...ORG, envKey: 'VAULT_ORG__STRIPE_PROD' }] })
    if (url.pathname === '/v1/vault/use') {
      this.uses++
      const b = JSON.parse(body) as { grantId: string; keyId: string }
      const expiresAt = new Date(this.now + 2 * 60 * MIN).toISOString()
      const aad = vaultDeliveryAad({ workspaceId: this.workspaceId, machineId: this.machineId, sessionId: 's1', grantId: b.grantId, keyId: b.keyId, version: 1, expiresAt })
      return json(200, { grantId: b.grantId, keyId: b.keyId, version: 1, expiresAt, sealed: hpkeSeal(this.envelopeSpki, enc(VAULT_USE_INFO), aad, enc(ORG_VALUE)) })
    }
    return json(404, { error: 'not_found' })
  }
}

interface World {
  root: string; vault: string; data: string; mkDir: string; p: ReturnType<typeof keychain>; cloud: FakeCloud
  cur: { mk: CloudMachineKey }; store: ReturnType<typeof cloudSealedStore>; d: AdminDeps; restart(): CloudMachineKey
}
const worlds: World[] = []

/**
 * A computer: an open passphrase vault, a data dir, a keychain. Everything of the Cloud connection is written BEFORE the
 * machine key exists (the vault's format, the way a pre-S1 install left it), so the migration has something to move.
 */
async function world(o: { keychain?: boolean; paired?: boolean } = {}): Promise<World> {
  const root = await mkdtemp(join(tmpdir(), 'cloud-e2e-'))
  const vault = join(root, 'vault'), data = join(root, 'data'), mkDir = join(vault, 'cloud-machine')
  await mkdir(data, { recursive: true })
  await __vaultSettledForTests() // nothing airborne from the previous file/world may land in THIS vault dir
  __resetCloudMkForTests(); __resetCloudMkAdminForTests(); __resetPersonalForTests(); __resetGrantsForTests()
  __resetVaultForTests({ dir: vault, scrypt: FAST, lang: 'en' })
  const init = await initVault(realProtectorIo(), vault, passphraseProtector({ io: realProtectorIo(), vaultDir: vault, passphrase: PASS, params: FAST }))
  expect(init.ok).toBe(true)
  __resetVaultForTests({ dir: vault, scrypt: FAST, lang: 'en' })
  expect((await unlockVault(PASS)).ok).toBe(true)
  const p = keychain({ probe: o.keychain })
  const cur = { mk: createCloudMachineKeyOnDisk({ dir: mkDir, protectors: () => [p] }) }
  const cloud = new FakeCloud()
  const store = cloudSealedStore(data, () => cur.mk, mkDir)
  if (o.paired !== false) {
    cloud.envelopeSpki = (await loadOrCreateIdentity(store)).envelope.publicKey
    await saveCredential(store, { cloudUrl: CLOUD, machineId: cloud.machineId, workspaceId: cloud.workspaceId, refreshToken: REFRESH })
    await sealToFile(join(data, cloudSealedName('audit')), 'cloud-audit', 'cloud-audit', enc('{"events":[]}'))
  }
  const d: AdminDeps = {
    ...defaultMigrateDeps(), dataDir: data, mkDir,
    get mk() { return cur.mk },
    protectors: () => [p], protectorsAt: () => [p],
    newKey: dir => createCloudMachineKeyOnDisk({ dir, protectors: () => [p] }),
    removeDir: removeEmptyDir,
    now: () => '2026-12-17T00:00:00.000Z',
  }
  const w: World = {
    root, vault, data, mkDir, p, cloud, cur, store, d,
    restart() { cur.mk.dispose(); cur.mk = createCloudMachineKeyOnDisk({ dir: mkDir, protectors: () => [p] }); return cur.mk },
  }
  worlds.push(w)
  __resetGrantsForTests(() => cloud.now) // the grants read the fake Cloud's clock, so a lease is judged by the time it was issued in
  __setGrantMarkerDirForTests(join(root, 'run'))
  __setConfirmEachUseForTests(false)
  __setSessionLiveForTests(() => true)
  __setVaultCloudForTests(machineVaultCloud({ fetch: cloud.fetch, now: () => cloud.now, store }))
  return w
}

/** The key settled by the pairing gesture, the migration run and confirmed: the steady state of a paired computer. */
async function settled(w: World): Promise<void> {
  expect((await w.cur.mk.ready()).state).toBe('os')
  await migratePass(w.d)
  __cloudMkNewProcessForTests() // the confirmation runs in a process other than the one that staged
  expect((await confirmPass(w.d)).confirmed).toBe(true)
}

const audit = (w: World): Record<string, unknown>[] => (existsSync(join(w.vault, 'audit.jsonl')) ? readFileSync(join(w.vault, 'audit.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>) : [])
const mkAudit = (w: World) => audit(w).filter(l => String(l.type).startsWith('cloud.mk-'))
const files = (dir: string) => (existsSync(dir) ? readdirSync(dir).sort() : [])
/** Every byte of every file under `dir`, as one string (latin1 keeps the bytes). */
function everything(dir: string): string {
  if (!existsSync(dir)) return ''
  return readdirSync(dir).map(n => { const p = join(dir, n); return statSync(p).isDirectory() ? everything(p) : readFileSync(p).toString('latin1') }).join('\n')
}

afterEach(() => { __resetGrantsForTests(); __setVaultCloudForTests(null); for (const w of worlds) w.cur.mk.dispose() })
afterAll(async () => {
  await __vaultSettledForTests()
  __resetCloudMkForTests(); __resetCloudMkAdminForTests(); __resetPersonalForTests(); __resetGrantsForTests()
  for (const w of worlds) await rm(w.root, { recursive: true, force: true })
  // the service is process-global and CI runs every file in one process: never leave it on this file's locked vault
  __resetVaultForTests({ dir: join(await mkdtemp(join(tmpdir(), 'cloud-e2e-done-')), 'vault') })
})

describe('1 · machine key `os`, vault LOCKED: the organization half keeps working', () => {
  test('names are listed and `use` of a live grant answers, while the personal half is cut', async () => {
    const w = await world()
    await settled(w)
    const mine = (await createItem({ kind: 'api-key', name: 'Mine', fields: { value: PERSONAL_VALUE } })).meta
    expect((await grantSession('s1', [mine.id], [], [ORG.id], GID)).ok).toBe(true)
    lockVault('user')
    expect(await vaultCloud().names()).toMatchObject({ ok: true, state: 'cloud', keys: [{ id: ORG.id, ref: ORG.ref }], cloudUrl: CLOUD })
    expect(grantOf('s1')?.refs ?? []).toEqual([]) // the personal refs went with the lock
    expect(await authorizeUse('s1', 'vault://mine', ctx)).toEqual({ ok: false, code: 'not-granted' })
    expect(await authorizeUse('s1', ORG.ref, ctx)).toEqual({ ok: true, value: ORG_VALUE })
    w.cloud.now += 121 * MIN // the lease is over: a fresh delivery needs the credential, opened by the machine key alone
    expect(await authorizeUse('s1', ORG.ref, ctx)).toEqual({ ok: true, value: ORG_VALUE })
    expect(w.cloud.uses).toBe(2)
    // and a grant can still be filed for the organization key while locked
    expect((await grantSession('s2', [], [], [ORG.id], GID)).ok).toBe(true)
  })

  test('a personal request REFUSED by the lock never supersedes the good organization grant in flight for the same session', async () => {
    const w = await world()
    await settled(w)
    const mine = (await createItem({ kind: 'api-key', name: 'Mine', fields: { value: PERSONAL_VALUE } })).meta
    lockVault('user')
    let refused: unknown = null
    w.cloud.onNames = async () => { w.cloud.onNames = undefined; refused = await grantSession('s1', [mine.id], []) }
    expect((await grantSession('s1', [], [], [ORG.id], GID)).ok).toBe(true)
    expect(refused).toEqual({ ok: false, code: 'grant-interrupted' })
    expect(grantOf('s1')?.remote.map(x => x.ref)).toEqual([ORG.ref])
  })
})

describe('2 · state D (no machine key): the lock cuts, exactly as before', () => {
  test('names say `locked`, a use is unavailable, the Cloud is asked nothing, unlocking brings it back', async () => {
    const w = await world({ keychain: false })
    expect((await w.cur.mk.ready()).state).toBe('none')
    expect((await grantSession('s1', [], [], [ORG.id], GID)).ok).toBe(true)
    expect(await authorizeUse('s1', ORG.ref, ctx)).toEqual({ ok: true, value: ORG_VALUE })
    expect(files(w.data).some(n => n.endsWith('.machine.sealed'))).toBe(false)
    lockVault('user')
    const before = w.cloud.uses + w.cloud.tokens
    expect(await vaultCloud().names()).toEqual({ ok: true, state: 'locked', keys: [] })
    w.cloud.now += 121 * MIN
    expect(await authorizeUse('s1', ORG.ref, ctx)).toEqual({ ok: false, code: 'remote-unavailable' })
    expect(w.cloud.uses + w.cloud.tokens).toBe(before)
    expect((await unlockVault(PASS)).ok).toBe(true)
    expect(await vaultCloud().names()).toMatchObject({ ok: true, state: 'cloud' })
  })
})

describe('3 · a sealed file copied to another computer does not open', () => {
  test('the machine files and the key directory of one HOME, dropped into another, answer a refusal and no value', async () => {
    const a = await world()
    await settled(a)
    const b = await world({ paired: false }) // a second computer: its own vault, keychain and machine key
    expect((await b.cur.mk.ready()).state).toBe('os')
    for (const k of KINDS) await cp(join(a.data, cloudMachineSealedName(k)), join(b.data, cloudMachineSealedName(k)))
    for (const k of KINDS) {
      const e = await b.store.read(cloudSealedName(k), `cloud-${k}`).then(() => null, (x: unknown) => x)
      expect(e, k).toBeInstanceOf(VaultRefusalError)
      expect((e as VaultRefusalError).code, k).toBe('wrong-machine')
      expect((e as Error).message).not.toContain(b.data)
      expect((e as Error).message).not.toContain(a.data)
    }
    // the whole key directory too (its metadata names a key the other keychain never held): nothing opens, nothing is invented
    await rm(b.mkDir, { recursive: true, force: true })
    await cp(a.mkDir, b.mkDir, { recursive: true })
    const copied = b.restart()
    expect((await copied.look()).state).toBe('lost')
    for (const k of KINDS) expect(await b.store.read(cloudSealedName(k), `cloud-${k}`).then(() => 'opened', () => 'refused'), k).toBe('refused')
    expect(await loadCredential(b.store).then(() => 'opened', () => 'refused')).toBe('refused')
  })
})

describe('3b · only a LOST key tells the person to connect again', () => {
  const RECONNECT = 'Connect this computer to the Cloud again'
  const refusal = async (w: World) => (await w.store.read(cloudSealedName('credential'), 'cloud-credential').then(() => null, (x: unknown) => x)) as VaultRefusalError | null

  test('a tampered machine file refuses in its own words; a lost key says to connect again', async () => {
    const w = await world()
    await settled(w)
    const file = join(w.data, cloudMachineSealedName('credential'))
    const bytes = readFileSync(file)
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 0xff
    await writeFile(file, bytes) // an existing file keeps its 0600
    const tampered = await refusal(w)
    expect(tampered).toBeInstanceOf(VaultRefusalError)
    expect(tampered!.message).not.toContain(RECONNECT)
    await writeFile(file, readFileSync(file).map((b, i, a) => (i === a.length - 1 ? b ^ 0xff : b))) // the original bytes back
    w.p.held.clear() // the keychain lost its entry
    w.restart()
    const lost = await refusal(w)
    expect(lost).toBeInstanceOf(VaultRefusalError)
    expect(lost!.message).toContain(RECONNECT)
  })
})

describe('4 · the migration is idempotent and audited', () => {
  test('a second and a third pass write nothing; one `migrated` and one `confirmed` line, closed vocabulary', async () => {
    const w = await world()
    expect((await w.cur.mk.ready()).state).toBe('os')
    expect((await migratePass(w.d)).wrote).toBe(true)
    const staged = files(w.data)
    for (let i = 0; i < 2; i++) { expect((await migratePass(w.d)).wrote).toBe(false); expect(files(w.data)).toEqual(staged) }
    // `skipped` lines are left out of the counts: in the one-process CI run a migration scheduled by an earlier file can land
    // a stray `skipped` line in this vault's audit (already so before S10); `migrated` and `confirmed` must each be ONE
    const kinds = () => mkAudit(w).map(l => l.type).filter(t => t !== 'cloud.mk-skipped')
    expect(kinds()).toEqual(['cloud.mk-migrated'])
    __cloudMkNewProcessForTests()
    expect((await confirmPass(w.d)).confirmed).toBe(true)
    const confirmed = files(w.data)
    expect(confirmed.filter(n => n.startsWith('cloud-') && !n.includes('.machine.'))).toEqual([]) // the legacy copies are gone
    expect((await migratePass(w.d)).wrote).toBe(false)
    expect((await confirmPass(w.d)).confirmed).toBe(false)
    expect(files(w.data)).toEqual(confirmed)
    expect(kinds()).toEqual(['cloud.mk-migrated', 'cloud.mk-confirmed'])
    expect(files(w.mkDir)).toContain(MIGRATE_JOURNAL)
    expect(await loadCredential(w.store)).toMatchObject({ cloudUrl: CLOUD, refreshToken: REFRESH })
  })

  test('a keychain that refuses is skipped and audited ONCE by code, with nothing of its stderr', async () => {
    const w = await world()
    expect((await w.cur.mk.ready()).state).toBe('os')
    w.p.b.fail = 'denied'
    w.restart()
    for (let i = 0; i < 3; i++) await migratePass(w.d)
    const lines = mkAudit(w)
    // exactly ONE `key-denied` however many passes ran (other `skipped` codes from a stray earlier migration are not this one)
    expect(lines.filter(l => l.type === 'cloud.mk-skipped' && l.code === 'key-denied').length).toBe(1)
    expect(lines.some(l => l.type === 'cloud.mk-migrated')).toBe(false)
    for (const l of lines) expect(JSON.stringify(l)).not.toContain('alice')
  })
})

describe('5 · redaction: no value, token, path or stderr leaves through a log, an audit line, a journal or a reply', () => {
  const FORBIDDEN = (w: World) => [ORG_VALUE, PERSONAL_VALUE, REFRESH, NOISE, 'alice', 'TESTNOTASECRET', w.root, w.data, w.vault, tmpdir()]

  test('the whole lifecycle, with a noisy keychain and a dropped network', async () => {
    const w = await world()
    const out: string[] = []
    const real = { log: console.log, error: console.error, warn: console.warn, info: console.info, write: process.stdout.write, ewrite: process.stderr.write }
    const sink = (...a: unknown[]) => { out.push(a.map(String).join(' ')); return true }
    console.log = console.error = console.warn = console.info = sink as typeof console.log
    process.stdout.write = sink as typeof process.stdout.write; process.stderr.write = sink as typeof process.stderr.write
    const replies: unknown[] = []
    const dropped = async () => { throw new TypeError(`network down ${NOISE} ${w.data}`) }
    try {
      const mine = (await createItem({ kind: 'api-key', name: 'Mine', fields: { value: PERSONAL_VALUE } })).meta
      expect((await w.cur.mk.ready()).state).toBe('os')
      replies.push(await migratePass(w.d))
      __cloudMkNewProcessForTests()
      replies.push(await confirmPass(w.d))
      expect((await grantSession('s1', [mine.id], [], [ORG.id], GID)).ok).toBe(true)
      lockVault('user')
      // the one place a value is meant to leave is `authorizeUse` answering the granted session itself: only its verdict is a reply here
      const used = await authorizeUse('s1', ORG.ref, ctx)
      expect(used).toEqual({ ok: true, value: ORG_VALUE })
      replies.push(await vaultCloud().names(), used.ok)
      expect((await unlockVault(PASS)).ok).toBe(true)
      const machine = { forget: () => forgetPass(w.d), rotate: () => rotatePass(w.d), revert: () => revertPass(w.d) }
      replies.push(await handleCloudOp('cloud-mk-rotate', {}, { store: w.store, fetch: dropped, machine }))
      replies.push(await handleCloudOp('cloud-mk-revert', {}, { store: w.store, fetch: dropped, machine }))
      replies.push(await handleCloudOp('cloud-logout', { local: false }, { store: w.store, fetch: dropped }))
      // a keychain that refuses after the fact: every verb answers by code
      w.p.b.fail = 'denied'
      w.restart()
      replies.push(await handleCloudOp('cloud-status', {}, { store: w.store, fetch: dropped }).catch(e => String(e)))
      replies.push(await migratePass(w.d), await rotatePass(w.d))
      w.p.b.fail = null
      w.restart()
      replies.push(await handleCloudOp('cloud-logout', { local: true }, { store: w.store, fetch: dropped }))
      replies.push(await handleCloudOp('cloud-forget', {}, { store: w.store, fetch: dropped, machine }))
      replies.push(await handleCloudOp('cloud-forget', {}, { store: w.store, fetch: dropped, machine }))
    } finally {
      console.log = real.log; console.error = real.error; console.warn = real.warn; console.info = real.info
      process.stdout.write = real.write; process.stderr.write = real.ewrite
    }
    const surfaces: Record<string, string> = {
      replies: JSON.stringify(replies), logs: out.join('\n'),
      audit: existsSync(join(w.vault, 'audit.jsonl')) ? readFileSync(join(w.vault, 'audit.jsonl'), 'utf8') : '',
    }
    expect(mkAudit(w).length).toBeGreaterThan(0)
    for (const [name, text] of Object.entries(surfaces)) for (const bad of FORBIDDEN(w)) expect(text.includes(bad), `${name} leaks ${bad.slice(0, 12)}`).toBe(false)
    // the audit is a closed vocabulary: a type, an enum code, a time — and the cloud.mk-* lines carry nothing else
    for (const l of mkAudit(w)) {
      expect(Object.keys(l).every(k => ['at', 'type', 'code'].includes(k)), JSON.stringify(l)).toBe(true)
      if (l.code !== undefined) expect((CLOUD_MK_CODES as readonly string[]).includes(String(l.code)), String(l.code)).toBe(true)
    }
    // the journals and what the key left on disk: hashes and names, never a value (the files of this world's data dir are sealed)
    const disk = everything(w.mkDir)
    for (const bad of [ORG_VALUE, PERSONAL_VALUE, REFRESH, NOISE, 'alice']) expect(disk.includes(bad), `journal leaks ${bad.slice(0, 12)}`).toBe(false)
    const sealed = everything(w.data)
    for (const bad of [ORG_VALUE, REFRESH]) expect(sealed.includes(bad), `a data file holds ${bad.slice(0, 12)} in clear`).toBe(false)
  })

  test('source: the machine key, its keyring, the passes and the Cloud ops hold no log call and no raw stderr in a reply', () => {
    const SERVER = join(import.meta.dir, '..')
    const sources = ['vault/cloud-machine-key.ts', 'vault/cloud-machine-migrate.ts', 'vault/cloud-machine-admin.ts', 'vault/machine-keyring.ts', 'vault/machine-secrets.ts', 'vault/machine-secrets-host.ts', 'cloud/ops.ts']
    for (const f of sources) {
      const code = readFileSync(join(SERVER, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
      expect(/\bconsole\s*\.\s*(log|error|warn|info|debug)\b/.test(code), `${f} logs`).toBe(false)
      expect(/process\s*\.\s*std(out|err)\s*\.\s*write/.test(code), `${f} writes to a stream`).toBe(false)
    }
  })
})
