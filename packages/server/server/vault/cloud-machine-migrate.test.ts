/**
 * CV.6-b S4 — the move of the Cloud connection (identity, credential, audit) from the vault's data key to the Cloud machine
 * key: idempotent, safe at every crash point, confirmed after a restart, reversible, audited with enums only.
 *
 * The vault is a REAL passphrase vault, the machine key a REAL keyring on a fake OS protector (no keychain is ever probed).
 */
import { afterAll, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { initVault, passphraseProtector, type Protector, type UnwrapResult, type WrapperRecord } from '@agentistics/vault'
import { CLOUD_MACHINE_KINDS, cloudMachineSealedName, cloudSealedName } from '../data-dir'
import { CLOUD_MK_CODES, type CloudMachineKey } from './cloud-machine-key'
import {
  __cloudMkCrashAt, __cloudMkNewProcessForTests, __cloudMkPoints, __resetCloudMkForTests, cloudMkOptedOut,
  confirmPass, journalAfterMachineWrite, journalAllowsLegacy, legacyNotOlder, migratePass, parseJournal, readMigrateJournal, REVERT_SENTENCES, revertPass, type MigrateDeps,
} from './cloud-machine-migrate'
import { confirmCloudMachineMigration, defaultMigrateDeps, revertCloudMachineKey, runCloudMkMigration } from './machine-secrets-host'
import { createCloudMachineKeyOnDisk } from './machine-secrets'
import { realProtectorIo } from './io'
import { cloudSealedStore } from './ops'
import { __resetVaultForTests, __vaultSettledForTests, lockVault, openBytes, sealToFile, unlockVault, withMigrationLock } from './service'

const FAST = { N: 2 ** 10, r: 8, p: 1 }
const PASS = 'a long test passphrase'
const enc = (s: string) => new TextEncoder().encode(s)
const dec = (b: Uint8Array | null) => (b ? new TextDecoder().decode(b) : null)
const SECRET = (k: string) => `TEST-NOT-A-SECRET-${k}`
const KINDS = CLOUD_MACHINE_KINDS

type Unwrap = 'ok' | 'missing' | 'unavailable' | 'denied'
function fake(b: { probe?: boolean; unwrap?: Unwrap } = {}) {
  const store = new Map<string, Uint8Array>()
  const removed: string[] = []
  const p = {
    id: 'libsecret', store, b, removed,
    label: () => 'fake libsecret',
    probe: async () => (b.probe === false ? { ok: false, reason: 'nope' } : { ok: true }),
    wrap: async (dek: Uint8Array, kid: string) => { store.set(kid, new Uint8Array(dek)); return { ok: true, record: { type: 'libsecret', createdAt: 'now', params: {} } as WrapperRecord } },
    unwrap: async (_r: WrapperRecord, kid: string): Promise<UnwrapResult> => {
      if (b.unwrap && b.unwrap !== 'ok') return { ok: false, kind: b.unwrap, reason: 'x' }
      const v = store.get(kid)
      return v ? { ok: true, dek: new Uint8Array(v) } : { ok: false, kind: 'missing', reason: 'gone' }
    },
    remove: async (_r: WrapperRecord, kid: string) => { removed.push(kid); store.delete(kid) },
  }
  return p as unknown as Protector & { store: Map<string, Uint8Array>; b: { probe?: boolean; unwrap?: Unwrap }; removed: string[] }
}

interface Rig { root: string; vault: string; data: string; mkDir: string; p: ReturnType<typeof fake>; mk: CloudMachineKey; d: MigrateDeps; store: ReturnType<typeof cloudSealedStore>; newMk(): CloudMachineKey }

/**
 * An open passphrase vault, a data dir, and a protector. `legacy` files (sealed by the vault) are placed for every kind.
 * `keyReady` (default true) is the person's gesture that creates the machine key (`ready()`): the pass itself never does.
 */
async function rig(o: { legacy?: boolean; probe?: boolean; keyReady?: boolean } = {}): Promise<Rig> {
  const root = await mkdtemp(join(tmpdir(), 'cloud-mk-migrate-'))
  const vault = join(root, 'vault'), data = join(root, 'data'), mkDir = join(vault, 'cloud-machine')
  await mkdir(data, { recursive: true })
  __resetCloudMkForTests()
  __resetVaultForTests({ dir: vault, scrypt: FAST, lang: 'en' })
  expect((await initVault(realProtectorIo(), vault, passphraseProtector({ io: realProtectorIo(), vaultDir: vault, passphrase: PASS, params: FAST }))).ok).toBe(true)
  __resetVaultForTests({ dir: vault, scrypt: FAST, lang: 'en' })
  expect((await unlockVault(PASS)).ok).toBe(true)
  const p = fake({ probe: o.probe })
  let mk = createCloudMachineKeyOnDisk({ dir: mkDir, protectors: () => [p] })
  const cur = { mk }
  const d: MigrateDeps = {
    ...defaultMigrateDeps(), // the real disk, the real vault, the real audit
    dataDir: data, mkDir,
    get mk() { return cur.mk },
    protectors: () => [p],
    now: () => '2026-12-17T00:00:00.000Z',
  }
  const r: Rig = {
    root, vault, data, mkDir, p, mk, d,
    store: cloudSealedStore(data, () => cur.mk, mkDir),
    // a "restart": a fresh keyring over the same directory and protector
    newMk() { cur.mk.dispose(); cur.mk = createCloudMachineKeyOnDisk({ dir: mkDir, protectors: () => [p] }); r.mk = cur.mk; return cur.mk },
  }
  if (o.legacy !== false) for (const k of KINDS) await sealToFile(join(data, cloudSealedName(k)), `cloud-${k}`, `cloud-${k}`, enc(SECRET(k)))
  if (o.keyReady !== false) await mk.ready()
  return r
}

const listing = (dir: string) => readdirSync(dir).sort()
const snapshot = (...dirs: string[]) => dirs.map(d => listing(d).map(n => { try { return [n, readFileSync(join(d, n)).toString('base64')] } catch { return [n, 'dir'] } }))
const auditLines = (r: Rig) => (existsSync(join(r.vault, 'audit.jsonl')) ? readFileSync(join(r.vault, 'audit.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>) : []).filter(l => String(l.type).startsWith('cloud.mk-'))
const readAll = async (r: Rig) => Promise.all(KINDS.map(async k => dec(await r.store.read(cloudSealedName(k), `cloud-${k}`))))
const SETTLED = ['cloud-identity.machine.sealed', 'cloud-credential.machine.sealed', 'cloud-audit.machine.sealed']

// Process-global state, one CI process for every file: leave a fresh, empty vault directory (never this file's locked
// passphrase vault, which makes the next file's `ensureVaultOpen()` read `locked`) and no armed crash point.
afterAll(async () => {
  await __vaultSettledForTests() // an open or migration this file left airborne ends HERE, not inside the next file's vault dir
  __resetCloudMkForTests()
  __resetVaultForTests({ dir: join(await mkdtemp(join(tmpdir(), 'cloud-mk-migrate-done-')), 'vault') })
})

describe('the pass', () => {
  test('stages every kind under the machine key, keeps the legacy copy, journals and audits once', async () => {
    const r = await rig()
    const rep = await migratePass(r.d)
    expect(rep.staged.sort()).toEqual([...KINDS].sort())
    expect(listing(r.data)).toEqual([...KINDS.map(k => cloudSealedName(k)), ...SETTLED].sort())
    const j = await readMigrateJournal(r.d)
    expect(j?.phase).toBe('staged')
    expect(Object.keys(j!.files).sort()).toEqual([...KINDS].sort())
    for (const k of KINDS) expect(Buffer.from(await readFile(join(r.data, cloudMachineSealedName(k)))).includes(Buffer.from(SECRET(k)))).toBe(false)
    expect(await readAll(r)).toEqual(KINDS.map(SECRET))
    expect(auditLines(r).map(l => l.type)).toEqual(['cloud.mk-migrated'])
  })

  test('a second pass writes nothing: no file, no byte, no audit line', async () => {
    const r = await rig()
    await migratePass(r.d)
    const before = snapshot(r.data, r.mkDir); const audits = auditLines(r)
    const again = await migratePass(r.d)
    expect(again.wrote).toBe(false)
    expect(snapshot(r.data, r.mkDir)).toEqual(before)
    expect(auditLines(r)).toEqual(audits)
  })

  test('no legacy file: nothing is written and the machine key is not even created', async () => {
    const r = await rig({ legacy: false, keyReady: false })
    const rep = await migratePass(r.d)
    expect(rep.wrote).toBe(false)
    expect(existsSync(r.mkDir)).toBe(false)
    expect(r.mk.status().state).toBe('unsettled')
  })

  test('only one kind has a legacy file: that one is staged, the phase closes, the others are never invented', async () => {
    const r = await rig({ legacy: false })
    await sealToFile(join(r.data, cloudSealedName('credential')), 'cloud-credential', 'cloud-credential', enc(SECRET('credential')))
    await migratePass(r.d)
    expect(listing(r.data)).toEqual(['cloud-credential.machine.sealed', 'cloud-credential.sealed'])
    expect((await readMigrateJournal(r.d))?.phase).toBe('staged')
  })

  test('no OS protector (D): nothing is touched, ONE audit line says why, a repeat says nothing', async () => {
    const r = await rig({ probe: false })
    const before = snapshot(r.data)
    const a = await migratePass(r.d)
    expect(a.skipped).toEqual([{ kind: 'all', code: 'key-none' }])
    expect(snapshot(r.data)).toEqual(before)
    const lines = auditLines(r)
    expect(lines.map(l => [l.type, l.code])).toEqual([['cloud.mk-skipped', 'key-none']])
    const b = await migratePass(r.d)
    expect(b.wrote).toBe(false)
    expect(auditLines(r)).toEqual(lines)
    expect(existsSync(join(r.mkDir, 'machine.json'))).toBe(false)
  })

  test('the key unavailable after it was created: nothing touched, code key-unavailable', async () => {
    const r = await rig()
    await r.mk.ready()
    r.p.b.unwrap = 'unavailable'; r.newMk()
    const before = snapshot(r.data)
    const a = await migratePass(r.d)
    expect(a.skipped[0]?.code).toBe('key-unavailable')
    expect(snapshot(r.data)).toEqual(before)
  })

  test('an unreadable legacy file is skipped by itself; the others migrate', async () => {
    const r = await rig()
    await writeFile(join(r.data, cloudSealedName('identity')), enc('not a sealed file'), { mode: 0o600 })
    const a = await migratePass(r.d)
    expect(a.skipped).toEqual([{ kind: 'identity', code: 'legacy-unreadable' }])
    expect(a.staged.sort()).toEqual(['audit', 'credential'])
    expect(existsSync(join(r.data, cloudMachineSealedName('identity')))).toBe(false)
    expect((await readMigrateJournal(r.d))?.phase).toBe('staging') // not all staged: no "migrated" claim
    expect(auditLines(r).map(l => l.type)).not.toContain('cloud.mk-migrated')
  })

  test('a machine file with no journal entry (the crash fell between the rename and the journal) is adopted when its content matches the legacy', async () => {
    const r = await rig()
    __cloudMkCrashAt('stage:written:identity')
    await expect(migratePass(r.d)).rejects.toThrow('injected crash')
    expect(await readMigrateJournal(r.d)).toBeNull()
    const again = await migratePass(r.d)
    expect(again.skipped).toEqual([])
    expect((await readMigrateJournal(r.d))?.phase).toBe('staged')
  })

  test('a machine file that opens and DIFFERS from the legacy (no journal) is a conflict: neither is touched', async () => {
    const r = await rig()
    await r.mk.ready()
    const s = await r.mk.seal('cloud-identity', 'cloud-identity', enc('something newer'))
    if (!s.ok) throw new Error('seal')
    await writeFile(join(r.data, cloudMachineSealedName('identity')), s.sealed, { mode: 0o600 })
    const pick = () => listing(r.data).filter(n => n.startsWith('cloud-identity')).map(n => [n, readFileSync(join(r.data, n)).toString('base64')])
    const before = pick()
    const a = await migratePass(r.d)
    expect(a.skipped).toContainEqual({ kind: 'identity', code: 'conflict' })
    expect(pick()).toEqual(before)
    // A7: the conflict is audited — once, as an enum code — and a repeat pass adds no line
    expect(auditLines(r).filter(l => l.type === 'cloud.mk-skipped').map(l => l.code)).toEqual(['conflict'])
    await migratePass(r.d)
    expect(auditLines(r).filter(l => l.type === 'cloud.mk-skipped').map(l => l.code)).toEqual(['conflict'])
    expect((await readMigrateJournal(r.d))?.skips).toEqual({ identity: 'conflict' })
  })

  test('a machine file the key cannot open, with no journal proof it is ours, is never overwritten (conflict)', async () => {
    const r = await rig()
    await r.mk.ready()
    const mine = join(r.data, cloudMachineSealedName('credential'))
    await writeFile(mine, enc('not sealed by this key'), { mode: 0o600 })
    const a = await migratePass(r.d)
    expect(a.skipped).toContainEqual({ kind: 'credential', code: 'conflict' })
    expect(readFileSync(mine, 'utf8')).toBe('not sealed by this key')
    expect(existsSync(join(r.data, cloudSealedName('credential')))).toBe(true)
  })

  test('a stray `.tmp-` of a crashed machine write is removed and never read', async () => {
    const r = await rig()
    await writeFile(join(r.data, `${cloudMachineSealedName('credential')}.tmp-abc123`), enc('half'), { mode: 0o600 })
    await migratePass(r.d)
    expect(listing(r.data).some(n => n.includes('.tmp-'))).toBe(false)
  })

  test('a machine write that does not read back as the same plaintext is removed, never journaled, and the legacy copy is untouched', async () => {
    const r = await rig()
    await r.mk.ready()
    const liar: MigrateDeps = { ...r.d, mk: { ...r.mk, unseal: async () => ({ ok: true as const, plaintext: enc('a different value') }) } }
    const a = await migratePass(liar)
    expect(a.skipped.map(s => s.code)).toEqual(['verify-failed', 'verify-failed', 'verify-failed'])
    expect(listing(r.data)).toEqual(KINDS.map(k => cloudSealedName(k)).sort())
    const j = await readMigrateJournal(r.d)
    expect(j?.files).toEqual({}) // never journaled as staged — only the reason, audited once per kind (A7)
    expect(j?.skips).toEqual(Object.fromEntries(KINDS.map(k => [k, 'verify-failed'])))
    expect(await readAll(r)).toEqual(KINDS.map(SECRET))
  })

  test('the vault locked: nothing is touched (a legacy file cannot be opened)', async () => {
    const r = await rig()
    lockVault()
    const before = snapshot(r.data)
    const a = await migratePass(r.d)
    expect(a.skipped).toEqual([{ kind: 'all', code: 'vault-locked' }])
    expect(snapshot(r.data)).toEqual(before)
  })
})

describe('the confirmation', () => {
  test('never in the process that staged; in a later one with the vault LOCKED the legacy copies go, last', async () => {
    const r = await rig()
    await migratePass(r.d)
    expect((await confirmPass(r.d)).confirmed).toBe(false) // same process
    expect(listing(r.data)).toContain(cloudSealedName('identity'))
    __cloudMkNewProcessForTests(); r.newMk(); lockVault()
    expect((await confirmPass(r.d)).confirmed).toBe(true)
    expect(listing(r.data)).toEqual(SETTLED.slice().sort())
    const j = await readMigrateJournal(r.d)
    expect(j?.phase).toBe('confirmed'); expect(Object.keys(j!.files).sort()).toEqual([...KINDS].sort()) // the hashes stay (A1)
    expect(j?.stagedBy).toBeUndefined()
    expect(auditLines(r).map(l => l.type)).toEqual(['cloud.mk-migrated', 'cloud.mk-confirmed'])
    // the connection still opens with the vault locked
    expect(await readAll(r)).toEqual(KINDS.map(SECRET))
  })

  test('it waits when the key cannot open a file after the restart: the legacy copies stay', async () => {
    const r = await rig()
    await migratePass(r.d)
    __cloudMkNewProcessForTests(); r.p.b.unwrap = 'unavailable'; r.newMk()
    expect((await confirmPass(r.d)).confirmed).toBe(false)
    expect(listing(r.data)).toContain(cloudSealedName('credential'))
  })

  test('it waits when ONE journaled machine file does not open (damaged): no legacy copy is scrubbed', async () => {
    const r = await rig()
    await migratePass(r.d); __cloudMkNewProcessForTests(); r.newMk()
    const p = join(r.data, cloudMachineSealedName('audit'))
    const b = new Uint8Array(await readFile(p)); b[b.length - 1] = b[b.length - 1]! ^ 1
    await writeFile(p, b, { mode: 0o600 }); await chmod(p, 0o600)
    expect((await confirmPass(r.d)).confirmed).toBe(false)
    expect(listing(r.data)).toEqual([...KINDS.map(k => cloudSealedName(k)), ...SETTLED].sort())
    expect((await readMigrateJournal(r.d))?.phase).toBe('staged')
  })

  test('confirming twice writes nothing the second time', async () => {
    const r = await rig()
    await migratePass(r.d); __cloudMkNewProcessForTests(); r.newMk()
    await confirmPass(r.d)
    const before = snapshot(r.data, r.mkDir)
    expect((await confirmPass(r.d)).confirmed).toBe(false)
    expect((await migratePass(r.d)).wrote).toBe(false)
    expect(snapshot(r.data, r.mkDir)).toEqual(before)
  })

  test('a legacy copy that reappears beside a confirmed machine file with the SAME content is scrubbed by the next pass', async () => {
    const r = await rig()
    await migratePass(r.d); __cloudMkNewProcessForTests(); r.newMk(); await confirmPass(r.d)
    await sealToFile(join(r.data, cloudSealedName('credential')), 'cloud-credential', 'cloud-credential', enc(SECRET('credential')))
    await migratePass(r.d)
    expect(listing(r.data)).toEqual(SETTLED.slice().sort())
  })

  test('the lock: while another process holds migrate.lock, the confirmation at start does nothing', async () => {
    const r = await rig()
    await migratePass(r.d); __cloudMkNewProcessForTests(); r.newMk()
    const inside = await withMigrationLock(async () => confirmCloudMachineMigration(r.d))
    expect(inside).toBe(false) // the inner lock attempt found the outer one held
    expect(listing(r.data)).toContain(cloudSealedName('identity'))
    expect(await confirmCloudMachineMigration(r.d)).toBe(true)
  })
})

describe('the automatic reversal (A1): a read through the legacy copy, only while the journal says it is the migrated one', () => {
  async function staged() {
    const r = await rig()
    await migratePass(r.d)
    __cloudMkNewProcessForTests(); r.p.b.unwrap = 'unavailable'; r.newMk() // the keychain does not answer after the restart
    return r
  }
  test('identity/credential: the key does not answer, unconfirmed → the legacy copy is read (vault open)', async () => {
    const r = await staged()
    expect(dec(await r.store.read(cloudSealedName('identity'), 'cloud-identity'))).toBe(SECRET('identity'))
    expect(dec(await r.store.read(cloudSealedName('credential'), 'cloud-credential'))).toBe(SECRET('credential'))
  })
  test('audit never falls back', async () => {
    const r = await staged()
    await expect(r.store.read(cloudSealedName('audit'), 'cloud-audit')).rejects.toThrow()
  })
  test('with the vault locked it still refuses (the legacy copy opens only through the vault)', async () => {
    const r = await staged(); lockVault()
    await expect(r.store.read(cloudSealedName('credential'), 'cloud-credential')).rejects.toThrow()
  })
  test('after the confirmation there is no legacy copy and no fallback', async () => {
    const r = await rig()
    await migratePass(r.d); __cloudMkNewProcessForTests(); r.newMk(); await confirmPass(r.d)
    r.p.b.unwrap = 'unavailable'; r.newMk()
    await expect(r.store.read(cloudSealedName('credential'), 'cloud-credential')).rejects.toThrow()
  })
  test('a machine file changed since the migration is NOT answered from the old copy', async () => {
    const r = await staged()
    const p = join(r.data, cloudMachineSealedName('credential'))
    const b = new Uint8Array(await readFile(p)); b[b.length - 1] = b[b.length - 1]! ^ 1
    await writeFile(p, b, { mode: 0o600 }); await chmod(p, 0o600)
    await expect(r.store.read(cloudSealedName('credential'), 'cloud-credential')).rejects.toThrow()
  })
  test('a legacy file rewritten AFTER the migration (machine file unchanged) is the newer one and answers (r2, A1 / spec §3.4)', async () => {
    // Leader decision (S4 r2): a legacy copy whose hash differs from the journal while the machine file is the recorded one
    // was written after the migration — an older binary that re-paired — so it is the NEWER data. A stale copy can only be
    // put there by someone who can already write the data dir with a copy sealed by this very vault (same trust level).
    const r = await staged()
    await sealToFile(join(r.data, cloudSealedName('credential')), 'cloud-credential', 'cloud-credential', enc('written after'))
    expect(dec(await r.store.read(cloudSealedName('credential'), 'cloud-credential'))).toBe('written after')
  })
  test('the fallback is a read: nothing is written, and a write is still refused (never split across two keys)', async () => {
    const r = await staged()
    const before = snapshot(r.data)
    await r.store.read(cloudSealedName('identity'), 'cloud-identity')
    expect(snapshot(r.data)).toEqual(before)
    await expect(r.store.write(cloudSealedName('identity'), 'cloud-identity', enc('fresh'))).rejects.toThrow()
    expect(snapshot(r.data)).toEqual(before)
  })
  test('journalAllowsLegacy: no journal, a wrong hash, audit and a confirmed phase are all false; the migrated pair is true', async () => {
    const r = await rig()
    const a = enc('a'), b = enc('b')
    const bytes = async (n: string) => new Uint8Array(await readFile(join(r.data, n)))
    expect(journalAllowsLegacy(null, 'credential', a, b)).toBe(false)
    await migratePass(r.d)
    const j = new Uint8Array(await readFile(join(r.mkDir, 'migrate.json')))
    expect(journalAllowsLegacy(j, 'credential', a, b)).toBe(false)
    expect(journalAllowsLegacy(j, 'audit', await bytes(cloudMachineSealedName('audit')), await bytes(cloudSealedName('audit')))).toBe(false)
    expect(journalAllowsLegacy(j, 'credential', await bytes(cloudMachineSealedName('credential')), await bytes(cloudSealedName('credential')))).toBe(true)
    expect(journalAllowsLegacy(j, 'credential', await bytes(cloudMachineSealedName('identity')), await bytes(cloudSealedName('credential')))).toBe(false)
    const confirmed = new TextEncoder().encode(JSON.stringify({ ...JSON.parse(new TextDecoder().decode(j)), phase: 'confirmed' }))
    expect(journalAllowsLegacy(confirmed, 'credential', await bytes(cloudMachineSealedName('credential')), await bytes(cloudSealedName('credential')))).toBe(false)
  })
})

describe('the explicit reversal', () => {
  test('moves every kind back under the vault key, removes the key and its keystore entry last, writes opt-out', async () => {
    const r = await rig()
    await migratePass(r.d); __cloudMkNewProcessForTests(); r.newMk(); await confirmPass(r.d)
    expect((await revertPass(r.d)).ok).toBe(true)
    expect(listing(r.data)).toEqual(KINDS.map(k => cloudSealedName(k)).sort())
    for (const k of KINDS) { const o = await openBytes(`cloud-${k}`, `cloud-${k}`, new Uint8Array(await readFile(join(r.data, cloudSealedName(k))))); expect(o.ok && dec(o.plaintext)).toBe(SECRET(k)) }
    expect(r.p.removed.length).toBe(1)
    expect(listing(r.mkDir)).toEqual(['migrate.json', 'opt-out'])
    expect((await readMigrateJournal(r.d))?.phase).toBe('reverted')
    expect(await cloudMkOptedOut(r.d)).toBe(true)
    expect(auditLines(r).map(l => l.type)).toEqual(['cloud.mk-migrated', 'cloud.mk-confirmed', 'cloud.mk-reverted'])
    expect(await readAll(r)).toEqual(KINDS.map(SECRET)) // through the store: no machine file → legacy
  })

  test('before the confirmation too (the legacy copy is replaced by the current machine content)', async () => {
    const r = await rig()
    await migratePass(r.d)
    const s = await r.mk.seal('cloud-credential', 'cloud-credential', enc('refreshed')); if (!s.ok) throw new Error('seal')
    await writeFile(join(r.data, cloudMachineSealedName('credential')), s.sealed, { mode: 0o600 })
    expect((await revertPass(r.d)).ok).toBe(true)
    expect(dec(await r.store.read(cloudSealedName('credential'), 'cloud-credential'))).toBe('refreshed')
  })

  test('a second reversal writes nothing; the migration never redoes it; the key is not recreated', async () => {
    const r = await rig()
    await migratePass(r.d); await revertPass(r.d)
    const before = snapshot(r.data, r.mkDir); const audits = auditLines(r)
    const again = await revertPass(r.d)
    expect(again).toEqual({ ok: true, already: true })
    expect((await migratePass(r.d)).wrote).toBe(false)
    expect(snapshot(r.data, r.mkDir)).toEqual(before)
    expect(auditLines(r)).toEqual(audits)
    expect(existsSync(join(r.mkDir, 'machine.json'))).toBe(false)
  })

  test('with the vault locked it refuses and changes nothing', async () => {
    const r = await rig()
    await migratePass(r.d); lockVault()
    const before = snapshot(r.data, r.mkDir)
    const a = await revertPass(r.d)
    expect(a.ok).toBe(false); if (!a.ok) expect(a.code).toBe('locked')
    expect(snapshot(r.data, r.mkDir)).toEqual(before)
  })

  test('a kind the key cannot open and with no matching legacy copy: the WHOLE reversal refuses before changing anything', async () => {
    const r = await rig({ legacy: false })
    await r.mk.ready()
    for (const k of KINDS) { const s = await r.mk.seal(`cloud-${k}`, `cloud-${k}`, enc(SECRET(k))); if (!s.ok) throw new Error('seal'); await writeFile(join(r.data, cloudMachineSealedName(k)), s.sealed, { mode: 0o600 }) }
    r.p.b.unwrap = 'unavailable'; r.newMk()
    const before = snapshot(r.data, r.mkDir)
    const a = await revertPass(r.d)
    expect(a.ok).toBe(false); if (!a.ok) expect(a.code).toBe('not-reversible')
    expect(snapshot(r.data, r.mkDir)).toEqual(before)
    expect(r.p.removed).toEqual([])
  })

  test('key unavailable but the journal proves the legacy copy is the migrated one: the machine file is dropped, the legacy stays', async () => {
    const r = await rig()
    await migratePass(r.d)
    r.p.b.unwrap = 'unavailable'; r.newMk()
    expect((await revertPass(r.d)).ok).toBe(true)
    expect(listing(r.data)).toEqual(KINDS.map(k => cloudSealedName(k)).sort())
    expect(await readAll(r)).toEqual(KINDS.map(SECRET))
  })

  test('the CLI/UI entry takes the lock and says so when another process holds it (busy: try again, A7)', async () => {
    const r = await rig()
    await migratePass(r.d)
    const inside = await withMigrationLock(async () => revertCloudMachineKey(r.d))
    expect(inside && !inside.ok && inside.code).toBe('busy')
    if (inside && !inside.ok) expect(inside.sentence).toContain('Try again')
    expect(listing(r.data)).toContain(cloudMachineSealedName('identity'))
  })
})

describe('crash at every point: what was there still opens, and a rerun converges', () => {
  async function fullRun(): Promise<string[]> {
    const r = await rig()
    await migratePass(r.d); __cloudMkNewProcessForTests(); r.newMk(); await confirmPass(r.d); await revertPass(r.d)
    return __cloudMkPoints()
  }
  let memo: Promise<string[]> | null = null
  const POINTS = () => (memo ??= fullRun())

  test('the recorded points cover every step of the three phases', async () => {
    const pts = await POINTS()
    for (const k of KINDS) for (const s of ['stage:sealed', 'stage:written', 'stage:verified', 'stage:journaled', 'confirm:scrubbed', 'revert:legacy', 'revert:machine']) expect(pts).toContain(`${s}:${k}`)
    for (const s of ['stage:audited', 'stage:phase', 'confirm:audited', 'confirm:journal', 'revert:journal', 'revert:forgot', 'revert:optout', 'revert:journal-final']) expect(pts).toContain(s)
  })

  for (const phase of ['stage', 'confirm', 'revert'] as const) {
    test(`${phase}: a crash at each of its points leaves the connection readable and the rerun finishes the job`, async () => {
      const pts = (await POINTS()).filter(p => p.startsWith(`${phase}:`))
      for (const point of pts) {
        const r = await rig()
        if (phase !== 'stage') { await migratePass(r.d); __cloudMkNewProcessForTests(); r.newMk() }
        if (phase === 'revert') await confirmPass(r.d)
        const run = () => (phase === 'stage' ? migratePass(r.d) : phase === 'confirm' ? confirmPass(r.d) : revertPass(r.d))
        __resetCloudMkForTests(); __cloudMkCrashAt(point)
        let crashed = false
        try { await run() } catch (e) { crashed = String(e).includes(point) }
        expect(crashed, point).toBe(true)
        // 1. whatever the crash left, every kind still reads (vault open) — never a refusal, never another value
        r.newMk()
        expect(await readAll(r), `read after crash at ${point}`).toEqual(KINDS.map(SECRET))
        // 2. a rerun (a new process) converges
        __cloudMkNewProcessForTests(); r.newMk()
        if (phase === 'stage') { await run(); expect((await readMigrateJournal(r.d))?.phase, point).toBe('staged'); expect(await readAll(r)).toEqual(KINDS.map(SECRET)); __cloudMkNewProcessForTests(); r.newMk(); await confirmPass(r.d) }
        else if (phase === 'confirm') { await run() }
        else { expect(((await run()) as { ok: boolean }).ok, point).toBe(true) }
        r.newMk()
        const names = listing(r.data)
        expect(names.some(n => n.includes('.tmp-') || n.endsWith('.scrub')), `${point}: no stray ${names.join()}`).toBe(false)
        if (phase === 'revert') {
          expect(names, point).toEqual(KINDS.map(k => cloudSealedName(k)).sort())
          expect(listing(r.mkDir), point).toEqual(['migrate.json', 'opt-out'])
        } else {
          expect(names, point).toEqual(SETTLED.slice().sort())
          expect((await readMigrateJournal(r.d))?.phase, point).toBe('confirmed')
        }
        expect(await readAll(r), `final read after ${point}`).toEqual(KINDS.map(SECRET))
      }
    }, 60_000) // one rig per crash point: slow under a loaded hook process, never a hang
  }

  test('the legacy copy is removed only LAST: at no stage crash point is a legacy file missing', async () => {
    const pts = (await POINTS()).filter(p => p.startsWith('stage:'))
    for (const point of pts) {
      const r = await rig()
      __cloudMkCrashAt(point)
      await migratePass(r.d).catch(() => {})
      for (const k of KINDS) expect(existsSync(join(r.data, cloudSealedName(k))), point).toBe(true)
    }
  })
})

describe('audit: enums only, never a value, path or stderr', () => {
  test('every cloud.mk-* line is {at, type, code?} with a code from the closed list, across all outcomes', async () => {
    const r = await rig({ probe: false })
    await migratePass(r.d)
    const r2 = await rig()
    await migratePass(r2.d); __cloudMkNewProcessForTests(); r2.newMk(); await confirmPass(r2.d); await revertPass(r2.d)
    for (const rr of [r, r2]) {
      const lines = auditLines(rr)
      expect(lines.length).toBeGreaterThan(0)
      for (const l of lines) {
        expect(Object.keys(l).every(k => ['at', 'type', 'code'].includes(k)), JSON.stringify(l)).toBe(true)
        if (l.code !== undefined) expect((CLOUD_MK_CODES as readonly string[]).includes(String(l.code))).toBe(true)
      }
      const raw = readFileSync(join(rr.vault, 'audit.jsonl'), 'utf8')
      for (const needle of [SECRET('identity'), SECRET('credential'), rr.root, 'cloud-credential', 'machine.sealed', '/home/']) expect(raw.includes(needle), needle).toBe(false)
    }
  })

  test('source lint: the logic audits only through `audit(type, code?)` with enum types; the host binds ONE door that forwards just those two', () => {
    const strip = (f: string) => readFileSync(join(import.meta.dir, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    const logic = strip('cloud-machine-migrate.ts'), host = strip('machine-secrets-host.ts')
    expect(logic).toContain('audit: (type: CloudMkAuditType, code?: CloudMkCode) => void')
    expect(logic.includes('vaultAudit')).toBe(false)
    expect(/\b(stderr|reason|firstLine|message)\b/.test(logic.replace(/injected crash/g, ''))).toBe(false)
    for (const m of logic.matchAll(/d\.audit\(([^)]*)\)/g)) expect(m[1]).toMatch(/^'cloud\.mk-[a-z]+'(, ('[a-z-]+'|code))?$/)
    expect(host.match(/vaultAudit\(/g)?.length).toBe(1)
    expect(host).toContain('audit: (type, code) => vaultAudit(code ? { type, code } : { type })')
  })
})

describe('what the host does around it', () => {
  test('`vault status`/`vault reset` do not list the machine files: a reset must not delete a connection that does not depend on the data key', async () => {
    const { sealedFiles } = await import('./boot')
    const { resolvedDataDir } = await import('../data-dir')
    const dir = resolvedDataDir()
    const f = join(dir, cloudMachineSealedName('credential'))
    await writeFile(f, enc('x'), { mode: 0o600 })
    try { expect(sealedFiles().includes(f)).toBe(false) } finally { await import('node:fs/promises').then(m => m.unlink(f)) }
  })

  test('a person who opted out is not migrated again (opt-out gates the pass and the pairing can read it)', async () => {
    const r = await rig({ legacy: false })
    await mkdir(r.mkDir, { recursive: true })
    await writeFile(join(r.mkDir, 'opt-out'), '{"v":1}\n', { mode: 0o600 })
    await sealToFile(join(r.data, cloudSealedName('credential')), 'cloud-credential', 'cloud-credential', enc(SECRET('credential')))
    expect((await migratePass(r.d)).wrote).toBe(false)
    expect(existsSync(join(r.data, cloudMachineSealedName('credential')))).toBe(false)
  })
})

// ── r2: the security QA's findings (leader/qa/cv6b-s4-seg.md), each pinned by its probe ──────────────────────────────────

const NEWER = 'TEST-NOT-A-SECRET-newer-pairing'
const legacyWrite = (r: Rig, k: string, v: string) => sealToFile(join(r.data, cloudSealedName(k as 'credential')), `cloud-${k}`, `cloud-${k}`, enc(v))
const readOne = async (r: Rig, k: string) => dec(await r.store.read(cloudSealedName(k as 'credential'), `cloud-${k}`))
const tick = (ms = 25) => new Promise(res => setTimeout(res, ms))

describe('A1 — a legacy copy written after the machine copy is the NEWER pairing: never scrubbed, never shadowed', () => {
  test('Q1 staged → an older binary re-pairs → the confirmation keeps it, a read answers it, the next pass re-stages it', async () => {
    const r = await rig()
    await migratePass(r.d)
    await legacyWrite(r, 'credential', NEWER) // the old binary only knows cloud-credential.sealed
    __cloudMkNewProcessForTests(); r.newMk()
    expect((await confirmPass(r.d)).confirmed).toBe(false)
    expect(existsSync(join(r.data, cloudSealedName('credential')))).toBe(true)
    expect(await readOne(r, 'credential')).toBe(NEWER) // never the older machine copy
    const rep = await migratePass(r.d)
    expect(rep.staged).toEqual(['credential'])
    expect((await readMigrateJournal(r.d))?.phase).toBe('staged')
    expect((await confirmPass(r.d)).confirmed).toBe(false) // re-staged here: a later process confirms
    __cloudMkNewProcessForTests(); r.newMk(); lockVault()
    expect((await confirmPass(r.d)).confirmed).toBe(true)
    expect(listing(r.data)).toEqual(SETTLED.slice().sort())
    expect(await readOne(r, 'credential')).toBe(NEWER)
    expect(auditLines(r).map(l => l.type)).toEqual(['cloud.mk-migrated', 'cloud.mk-migrated', 'cloud.mk-confirmed'])
  })

  test('Q2 confirmed → downgrade re-pairs → upgrade: the pass re-stages the newer legacy copy instead of scrubbing it', async () => {
    const r = await rig()
    await migratePass(r.d); __cloudMkNewProcessForTests(); r.newMk()
    expect((await confirmPass(r.d)).confirmed).toBe(true)
    await legacyWrite(r, 'credential', NEWER)
    expect(await readOne(r, 'credential')).toBe(NEWER)
    await migratePass(r.d)
    expect(existsSync(join(r.data, cloudSealedName('credential')))).toBe(true)
    expect((await readMigrateJournal(r.d))?.phase).toBe('staged')
    __cloudMkNewProcessForTests(); r.newMk()
    expect((await confirmPass(r.d)).confirmed).toBe(true)
    expect(listing(r.data)).toEqual(SETTLED.slice().sort())
    expect(await readOne(r, 'credential')).toBe(NEWER)
  })

  test('a machine file that ALSO changed behind the journal’s back: a conflict — both kept, the machine copy answers, audited once', async () => {
    const r = await rig()
    await migratePass(r.d); __cloudMkNewProcessForTests(); r.newMk(); await confirmPass(r.d)
    // NOT through the store (whose writes the journal follows, B2): a machine file the journal never heard of
    const s = await r.mk.seal('cloud-credential', 'cloud-credential', enc('machine-newer'))
    if (!s.ok) throw new Error('seal')
    await writeFile(join(r.data, cloudMachineSealedName('credential')), s.sealed, { mode: 0o600 })
    await legacyWrite(r, 'credential', NEWER)
    expect(await readOne(r, 'credential')).toBe('machine-newer')
    const rep = await migratePass(r.d)
    expect(rep.skipped).toEqual([{ kind: 'credential', code: 'conflict' }])
    expect(existsSync(join(r.data, cloudSealedName('credential')))).toBe(true)
    expect(auditLines(r).filter(l => l.code === 'conflict').length).toBe(1)
  })

  test('the newer legacy copy is read only through the vault: locked, it refuses (never the stale machine copy, never null)', async () => {
    const r = await rig()
    await migratePass(r.d)
    await legacyWrite(r, 'credential', NEWER)
    lockVault()
    await expect(r.store.read(cloudSealedName('credential'), 'cloud-credential')).rejects.toThrow()
  })

  test('journalAllowsLegacy: a newer legacy beside the recorded machine file answers even when the machine opens; a changed machine file never yields', async () => {
    const r = await rig()
    await migratePass(r.d)
    const bytes = async (n: string) => new Uint8Array(await readFile(join(r.data, n)))
    const j = new Uint8Array(await readFile(join(r.mkDir, 'migrate.json')))
    const M = await bytes(cloudMachineSealedName('audit')), L = await bytes(cloudSealedName('audit'))
    expect(journalAllowsLegacy(j, 'audit', M, L, true)).toBe(false) // the migrated copy, machine opens: the machine answers
    const later = enc(JSON.stringify({ sealedAt: '2999-01-01T00:00:00.000Z' })), earlier = enc(JSON.stringify({ sealedAt: '2000-01-01T00:00:00.000Z' }))
    expect(journalAllowsLegacy(j, 'audit', M, later, true)).toBe(true) // newer legacy: every kind
    expect(journalAllowsLegacy(j, 'audit', M, earlier, true)).toBe(false) // sealed before the machine file: a replay, not newer
    expect(journalAllowsLegacy(j, 'audit', M, enc('junk'), true)).toBe(false) // not a sealed file: never newer
    expect(journalAllowsLegacy(j, 'audit', enc('other machine'), later, false)).toBe(false)
    for (const phase of ['idle', 'reverted']) {
      const jj = enc(JSON.stringify({ ...JSON.parse(dec(j)!), phase }))
      expect(journalAllowsLegacy(jj, 'audit', M, later, true), phase).toBe(false)
    }
  })
})

describe('A2 — a store write during a step is queued behind it, never overwritten by older content', () => {
  test('Q3 a store write fired while the pass seals that kind lands AFTER it and survives', async () => {
    const r = await rig()
    const real = r.mk
    let pending: Promise<void> | null = null
    const wrapped: CloudMachineKey = {
      status: () => real.status(), ready: () => real.ready(), look: () => real.look(), recreate: () => real.recreate(),
      open: (a, b, c) => real.open(a, b, c), unseal: (a, b, c) => real.unseal(a, b, c), dispose: () => real.dispose(),
      seal: async (purpose, name, plaintext) => {
        const s = await real.seal(purpose, name, plaintext)
        if (!pending && purpose === 'cloud-audit') { pending = r.store.write(cloudSealedName('audit'), 'cloud-audit', enc('NEWER-AUDIT-ENTRY')); await tick() }
        return s
      },
    }
    await migratePass({ ...r.d, mk: wrapped })
    expect(pending).not.toBeNull()
    await pending
    expect(await readOne(r, 'audit')).toBe('NEWER-AUDIT-ENTRY')
  })

  test('Q4 a store write fired while the reversal reseals that kind lands AFTER it and survives', async () => {
    const r = await rig()
    await migratePass(r.d)
    let pending: Promise<void> | null = null
    const d2: MigrateDeps = {
      ...r.d,
      sealLegacy: async (purpose, plaintext) => {
        if (!pending && purpose === 'cloud-audit') { pending = r.store.write(cloudSealedName('audit'), 'cloud-audit', enc('NEWER-AUDIT-ENTRY')); await tick() }
        return r.d.sealLegacy(purpose, plaintext)
      },
    }
    expect((await revertPass(d2)).ok).toBe(true)
    await pending
    expect(await readOne(r, 'audit')).toBe('NEWER-AUDIT-ENTRY')
    expect(existsSync(join(r.data, cloudMachineSealedName('audit')))).toBe(false) // after the reversal the key is gone: vault
  })

  test('a store remove fired during the confirmation waits for it', async () => {
    const r = await rig()
    await migratePass(r.d); __cloudMkNewProcessForTests(); r.newMk()
    const real = r.mk
    let pending: Promise<void> | null = null
    const d2: MigrateDeps = { ...r.d, mk: { ...real, look: async () => { const s = await real.look(); if (!pending) { pending = r.store.remove(cloudSealedName('identity')); await tick() } return s } } }
    expect((await confirmPass(d2)).confirmed).toBe(true)
    await pending
    expect(listing(r.data)).toEqual(SETTLED.filter(n => !n.startsWith('cloud-identity')).sort())
  })
})

describe('A3 — the migration never creates the machine key; only the person’s gesture does', () => {
  test('no key yet: the pass looks, touches nothing, audits key-absent ONCE; after the gesture (ready) the next pass stages', async () => {
    const r = await rig({ keyReady: false })
    const before = snapshot(r.data)
    const a = await migratePass(r.d)
    expect(a.skipped).toEqual([{ kind: 'all', code: 'key-absent' }])
    expect(existsSync(join(r.mkDir, 'machine.json'))).toBe(false)
    expect(r.p.store.size).toBe(0) // no keystore entry either
    expect(snapshot(r.data)).toEqual(before)
    await migratePass(r.d); await runCloudMkMigration(r.d)
    expect(auditLines(r).map(l => [l.type, l.code])).toEqual([['cloud.mk-skipped', 'key-absent']])
    expect(existsSync(join(r.mkDir, 'machine.json'))).toBe(false)
    await r.mk.ready() // the pairing/unlock gesture
    expect((await migratePass(r.d)).staged.sort()).toEqual([...KINDS].sort())
  })

  test('the confirmation does not create the key either (a staged journal with no key)', async () => {
    const r = await rig({ keyReady: false })
    await mkdir(r.mkDir, { recursive: true })
    await writeFile(join(r.mkDir, 'migrate.json'), JSON.stringify({ v: 1, phase: 'staged', stagedBy: 'another', files: { credential: { legacy: 'x', machine: 'y' } } }), { mode: 0o600 })
    expect((await confirmPass(r.d)).confirmed).toBe(false)
    expect(existsSync(join(r.mkDir, 'machine.json'))).toBe(false)
    expect(r.p.store.size).toBe(0)
  })

  test('source lint: nothing on the migration/boot path calls ready() or recreate() (the key is created only by a gesture)', () => {
    const strip = (f: string) => readFileSync(join(import.meta.dir, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    for (const f of ['cloud-machine-migrate.ts', 'machine-secrets-host.ts', 'boot.ts']) expect(/\.(ready|recreate)\s*\(/.test(strip(f)), f).toBe(false)
  })
})

describe('A4 — a reversal interrupted while the key went away still ends, and the pairing stays readable meanwhile', () => {
  async function crashedReversal() {
    const r = await rig()
    await migratePass(r.d)
    __cloudMkCrashAt('revert:legacy:identity')
    await expect(revertPass(r.d)).rejects.toThrow('injected crash')
    __cloudMkNewProcessForTests(); r.p.b.unwrap = 'unavailable'; r.newMk()
    return r
  }
  test('Q7 identity and credential still read (through the rewritten / migrated legacy copies)', async () => {
    const r = await crashedReversal()
    expect(await readOne(r, 'identity')).toBe(SECRET('identity'))
    expect(await readOne(r, 'credential')).toBe(SECRET('credential'))
  })
  test('Q6 the re-run ends the reversal with the key still unavailable', async () => {
    const r = await crashedReversal()
    expect((await revertPass(r.d)).ok).toBe(true)
    expect(listing(r.data)).toEqual(KINDS.map(k => cloudSealedName(k)).sort())
    expect(await readAll(r)).toEqual(KINDS.map(SECRET))
  })
})

describe('A5 — the gaps the QA mutants found', () => {
  test('N2 the confirmation refuses a machine file with an open mode (no legacy copy is scrubbed)', async () => {
    const r = await rig()
    await migratePass(r.d); __cloudMkNewProcessForTests(); r.newMk()
    await chmod(join(r.data, cloudMachineSealedName('identity')), 0o644)
    expect((await confirmPass(r.d)).confirmed).toBe(false)
    for (const k of KINDS) expect(existsSync(join(r.data, cloudSealedName(k)))).toBe(true)
  })

  test('N3 the reversal preflight refuses when the machine file changed since the journal and the key cannot open it', async () => {
    const r = await rig()
    await migratePass(r.d)
    r.p.b.unwrap = 'unavailable'; r.newMk()
    const p = join(r.data, cloudMachineSealedName('credential'))
    const b = new Uint8Array(await readFile(p)); b[b.length - 1] = b[b.length - 1]! ^ 1
    await writeFile(p, b, { mode: 0o600 })
    const before = snapshot(r.data, r.mkDir)
    const a = await revertPass(r.d)
    expect(a.ok).toBe(false); if (!a.ok) expect(a.code).toBe('not-reversible')
    expect(snapshot(r.data, r.mkDir)).toEqual(before)
  })

  test('N4 the pass never migrates a legacy file with an open mode', async () => {
    const r = await rig()
    await chmod(join(r.data, cloudSealedName('identity')), 0o644)
    const a = await migratePass(r.d)
    expect(a.skipped).toEqual([{ kind: 'identity', code: 'legacy-unreadable' }])
    expect(existsSync(join(r.data, cloudMachineSealedName('identity')))).toBe(false)
  })

  test('N7 the automatic reversal never reads a legacy copy with an open mode', async () => {
    const r = await rig()
    await migratePass(r.d); __cloudMkNewProcessForTests(); r.p.b.unwrap = 'unavailable'; r.newMk()
    await chmod(join(r.data, cloudSealedName('credential')), 0o644)
    await expect(r.store.read(cloudSealedName('credential'), 'cloud-credential')).rejects.toThrow()
  })

  test('N7 a "newer" legacy copy with an open mode is not trusted: the machine copy answers (no refusal)', async () => {
    // On the fallback path the vault's own open refuses an open mode anyway; on the newer-legacy path the store's own mode
    // check is what keeps a world-readable legacy file from shadowing a machine file that opens.
    const r = await rig()
    await migratePass(r.d)
    await legacyWrite(r, 'credential', NEWER)
    await chmod(join(r.data, cloudSealedName('credential')), 0o644)
    expect(await readOne(r, 'credential')).toBe(SECRET('credential'))
    // never even tried (the mode check comes first): not reported as a damaged copy either
    expect(auditLines(r).filter(l => l.code === 'legacy-unreadable')).toEqual([])
  })

  test('N8 a successful stage clears the whole-pass skip reason (a later skip is audited again)', async () => {
    const r = await rig()
    r.p.b.unwrap = 'unavailable'; r.newMk()
    await migratePass(r.d)
    expect((await readMigrateJournal(r.d))?.skip).toBe('key-unavailable')
    r.p.b.unwrap = 'ok'; r.newMk()
    await migratePass(r.d)
    expect((await readMigrateJournal(r.d))?.skip).toBeUndefined()
  })

  test('N9 the reversal verifies every rewritten legacy copy: a bad one stops it and no machine file is dropped', async () => {
    const r = await rig()
    await migratePass(r.d)
    const a = await revertPass({ ...r.d, sealLegacy: async () => enc('not a sealed file') })
    expect(a.ok).toBe(false); if (!a.ok) expect(a.code).toBe('verify-failed')
    for (const k of KINDS) expect(existsSync(join(r.data, cloudMachineSealedName(k)))).toBe(true)
    expect(existsSync(join(r.mkDir, 'machine.json'))).toBe(true)
    expect(await readAll(r)).toEqual(KINDS.map(SECRET)) // the bad copy was put back: every read still answers
    expect((await revertPass(r.d)).ok).toBe(true) // the honest re-run ends it
    expect(await readAll(r)).toEqual(KINDS.map(SECRET))
  })

  test('N10 opt-out is written only after every file moved (a crash before it leaves no opt-out)', async () => {
    for (const point of ['revert:journal', ...KINDS.map(k => `revert:machine:${k}`), 'revert:forgot']) {
      const r = await rig()
      await migratePass(r.d)
      __cloudMkCrashAt(point)
      await expect(revertPass(r.d)).rejects.toThrow('injected crash')
      expect(await cloudMkOptedOut(r.d), point).toBe(false)
    }
  })

  test('N11 every per-kind journal write names the process that staged', async () => {
    const r = await rig()
    __cloudMkCrashAt(`stage:journaled:${KINDS[0]}`)
    await expect(migratePass(r.d)).rejects.toThrow('injected crash')
    const j = await readMigrateJournal(r.d)
    expect(Object.keys(j!.files)).toEqual([KINDS[0]])
    expect(typeof j?.stagedBy).toBe('string')
  })

  test('N12 the process that closes the phase is the one a confirmation must differ from', async () => {
    const r = await rig()
    __cloudMkCrashAt('stage:audited')
    await expect(migratePass(r.d)).rejects.toThrow('injected crash')
    __cloudMkNewProcessForTests(); r.newMk()
    await migratePass(r.d) // this process says "everything is staged"
    expect((await readMigrateJournal(r.d))?.phase).toBe('staged')
    expect((await confirmPass(r.d)).confirmed).toBe(false)
    __cloudMkNewProcessForTests(); r.newMk()
    expect((await confirmPass(r.d)).confirmed).toBe(true)
  })

  test('stagedBy is REQUIRED: a staged journal that does not say who staged confirms nothing', async () => {
    const r = await rig()
    await migratePass(r.d)
    const j = (await readMigrateJournal(r.d))!
    delete j.stagedBy
    await writeFile(join(r.mkDir, 'migrate.json'), JSON.stringify(j), { mode: 0o600 })
    __cloudMkNewProcessForTests(); r.newMk()
    expect((await confirmPass(r.d)).confirmed).toBe(false)
    for (const k of KINDS) expect(existsSync(join(r.data, cloudSealedName(k)))).toBe(true)
  })

  test('N16 a journal with an unknown phase is not ours', () => {
    expect(parseJournal(enc(JSON.stringify({ v: 1, phase: 'bogus', files: {} })))).toBeNull()
    expect(parseJournal(enc(JSON.stringify({ v: 1, phase: 'staged', files: {} })))?.phase).toBe('staged')
  })

  test('N17 no confirmation from `staging` (a kind is not staged yet): nothing is scrubbed', async () => {
    const r = await rig()
    await writeFile(join(r.data, cloudSealedName('identity')), enc('not a sealed file'), { mode: 0o600 })
    await migratePass(r.d)
    expect((await readMigrateJournal(r.d))?.phase).toBe('staging')
    __cloudMkNewProcessForTests(); r.newMk()
    expect((await confirmPass(r.d)).confirmed).toBe(false)
    for (const k of KINDS) expect(existsSync(join(r.data, cloudSealedName(k)))).toBe(true)
  })

  test('N18 the pass does nothing while a reversal is in flight (a crashed one)', async () => {
    const r = await rig()
    await migratePass(r.d); __cloudMkNewProcessForTests(); r.newMk(); await confirmPass(r.d)
    __cloudMkCrashAt('revert:legacy:identity')
    await expect(revertPass(r.d)).rejects.toThrow('injected crash')
    const before = snapshot(r.data, r.mkDir)
    expect((await migratePass(r.d)).wrote).toBe(false)
    expect(snapshot(r.data, r.mkDir)).toEqual(before)
  })

  test('N20 after a reversal this process seals nothing with the removed key: a write goes to the vault file', async () => {
    const r = await rig()
    await migratePass(r.d)
    expect((await revertPass(r.d)).ok).toBe(true)
    await r.store.write(cloudSealedName('credential'), 'cloud-credential', enc('fresh'))
    expect(existsSync(join(r.data, cloudMachineSealedName('credential')))).toBe(false)
    expect(await readOne(r, 'credential')).toBe('fresh')
  })

  test('M24 the registered step confirms BEFORE it passes (a later process ends a staged migration)', async () => {
    const r = await rig()
    await migratePass(r.d)
    __cloudMkNewProcessForTests(); r.newMk()
    await runCloudMkMigration(r.d)
    expect((await readMigrateJournal(r.d))?.phase).toBe('confirmed')
    expect(listing(r.data)).toEqual(SETTLED.slice().sort())
  })
})

// The re-QA (r2 → r3): B1 the reversal never writes over a newer legacy copy, B2 the journal follows the store's writes,
// B3 a damaged legacy copy does not take an intact machine copy down, and the test gaps S2/S4/S5/S14.
const lpathOf = (r: Rig, k: string) => join(r.data, cloudSealedName(k as 'credential'))
const mpathOf = (r: Rig, k: string) => join(r.data, cloudMachineSealedName(k as 'credential'))
const sealLegacy = (r: Rig, k: string, v: string) => sealToFile(lpathOf(r, k), `cloud-${k}`, `cloud-${k}`, enc(v))
const tryReadOne = async (r: Rig, k: string) => { try { return await readOne(r, k) } catch (e) { return `refused:${(e as { code?: string }).code}` } }

describe('B1 — the explicit reversal never writes the machine copy over a NEWER legacy copy', () => {
  test('staged, an older binary re-pairs, the reversal runs before the pass: the newer pairing is what stays', async () => {
    const r = await rig()
    await migratePass(r.d)
    await sealLegacy(r, 'credential', 'NEWER-PAIRING')
    expect((await revertPass(r.d)).ok).toBe(true)
    expect(await readOne(r, 'credential')).toBe('NEWER-PAIRING')
    for (const k of ['identity', 'audit']) expect(await readOne(r, k)).toBe(SECRET(k))
    for (const k of KINDS) expect(existsSync(mpathOf(r, k))).toBe(false)
  })

  test('confirmed, a downgrade re-pairs, the reversal runs before the pass: the newer pairing stays', async () => {
    const r = await rig()
    await migratePass(r.d)
    __cloudMkNewProcessForTests(); r.newMk()
    expect((await confirmPass(r.d)).confirmed).toBe(true)
    await sealLegacy(r, 'credential', 'NEWER-PAIRING')
    expect((await revertPass(r.d)).ok).toBe(true)
    expect(await readOne(r, 'credential')).toBe('NEWER-PAIRING')
  })

  test('confirmed, the new binary re-pairs, a downgrade re-pairs again, a pass, then the reversal: the NEWEST stays', async () => {
    const r = await rig()
    await migratePass(r.d)
    __cloudMkNewProcessForTests(); r.newMk()
    expect((await confirmPass(r.d)).confirmed).toBe(true)
    await r.store.write(cloudSealedName('credential'), 'cloud-credential', enc('PAIRING-2-NEW-BINARY'))
    await sealLegacy(r, 'credential', 'PAIRING-3-OLD-BINARY')
    await migratePass(r.d)
    expect(existsSync(lpathOf(r, 'credential'))).toBe(true)
    expect((await revertPass(r.d)).ok).toBe(true)
    expect(await readOne(r, 'credential')).toBe('PAIRING-3-OLD-BINARY')
  })

  test('a legacy copy OLDER than the machine file and different (a replayed copy): the reversal refuses `conflict`, keeps both, audits once', async () => {
    const r = await rig()
    await sealLegacy(r, 'credential', 'OLD-PAIRING')
    const old = readFileSync(lpathOf(r, 'credential')) // sealed before anything below, and never the migrated copy
    await sealLegacy(r, 'credential', SECRET('credential'))
    await migratePass(r.d)
    __cloudMkNewProcessForTests(); r.newMk()
    expect((await confirmPass(r.d)).confirmed).toBe(true)
    await tick()
    await r.store.write(cloudSealedName('credential'), 'cloud-credential', enc('CURRENT'))
    await writeFile(lpathOf(r, 'credential'), old, { mode: 0o600 })
    const before = snapshot(r.data)
    const a = await revertPass(r.d)
    expect(a.ok).toBe(false)
    expect(a.ok ? '' : a.code).toBe('conflict')
    expect(a.ok ? '' : a.sentence).toBe(REVERT_SENTENCES.conflict.en)
    await revertPass(r.d)
    expect(snapshot(r.data)).toEqual(before) // nothing written over, nothing removed
    expect(auditLines(r).filter(l => l.code === 'conflict').length).toBe(1)
    expect(await readOne(r, 'credential')).toBe('CURRENT')
    expect(existsSync(join(r.mkDir, 'machine.json'))).toBe(true) // the key is not forgotten either
  })

  test('a legacy copy with the SAME content as the machine file, sealed before it: kept, the reversal completes', async () => {
    const r = await rig()
    await migratePass(r.d)
    __cloudMkNewProcessForTests(); r.newMk()
    expect((await confirmPass(r.d)).confirmed).toBe(true)
    await sealLegacy(r, 'credential', 'CURRENT')
    const early = readFileSync(lpathOf(r, 'credential')) // same content, sealed BEFORE the machine file below
    await r.d.io.scrub(lpathOf(r, 'credential'))
    await tick()
    await r.store.write(cloudSealedName('credential'), 'cloud-credential', enc('CURRENT'))
    await writeFile(lpathOf(r, 'credential'), early, { mode: 0o600 })
    expect((await revertPass(r.d)).ok).toBe(true)
    expect(Buffer.from(readFileSync(lpathOf(r, 'credential'))).equals(early)).toBe(true)
    expect(await readOne(r, 'credential')).toBe('CURRENT')
  })

  test('a legacy copy that does not open (not the migrated one): the reversal refuses and changes nothing', async () => {
    const r = await rig()
    await migratePass(r.d)
    await writeFile(lpathOf(r, 'identity'), 'not a sealed file', { mode: 0o600 })
    const before = snapshot(r.data, r.mkDir)
    const a = await revertPass(r.d)
    expect(a.ok ? '' : a.code).toBe('not-reversible')
    expect(snapshot(r.data, r.mkDir)).toEqual(before)
    expect(auditLines(r).map(l => l.code)).toContain('legacy-unreadable')
  })

  test('the legacy copy already holds the machine content (a crashed reversal rewrote it): kept as is, not rewritten', async () => {
    const r = await rig()
    await migratePass(r.d)
    __cloudMkCrashAt('revert:legacy:credential')
    await expect(revertPass(r.d)).rejects.toThrow('injected crash')
    const rewritten = readFileSync(lpathOf(r, 'credential'))
    expect((await revertPass(r.d)).ok).toBe(true)
    expect(Buffer.from(readFileSync(lpathOf(r, 'credential'))).equals(rewritten)).toBe(true)
    expect(await readOne(r, 'credential')).toBe(SECRET('credential'))
  })
})

describe('B2 — the journal follows the store’s own writes, so the newer-legacy rule does not expire', () => {
  test('a store write of a staged/confirmed kind moves the recorded machine hash to the new file', async () => {
    const r = await rig()
    await migratePass(r.d)
    const before = (await readMigrateJournal(r.d))!.files.audit!
    await r.store.write(cloudSealedName('audit'), 'cloud-audit', enc('AUDIT-V2'))
    const after = (await readMigrateJournal(r.d))!.files.audit!
    expect(after.legacy).toBe(before.legacy)
    expect(after.machine).not.toBe(before.machine)
    expect(after.machine).toBe(createHash('sha256').update(readFileSync(mpathOf(r, 'audit'))).digest('hex'))
  })

  test('confirmed, the new binary re-pairs, a downgrade re-pairs again: the read answers the newest (legacy)', async () => {
    const r = await rig()
    await migratePass(r.d)
    __cloudMkNewProcessForTests(); r.newMk()
    expect((await confirmPass(r.d)).confirmed).toBe(true)
    await r.store.write(cloudSealedName('credential'), 'cloud-credential', enc('PAIRING-2-NEW-BINARY'))
    await sealLegacy(r, 'credential', 'PAIRING-3-OLD-BINARY')
    expect(await readOne(r, 'credential')).toBe('PAIRING-3-OLD-BINARY')
    await migratePass(r.d) // re-staged, not a conflict
    __cloudMkNewProcessForTests(); r.newMk()
    expect((await confirmPass(r.d)).confirmed).toBe(true)
    expect(existsSync(lpathOf(r, 'credential'))).toBe(false)
    expect(await readOne(r, 'credential')).toBe('PAIRING-3-OLD-BINARY')
  })

  test('PURE journalAfterMachineWrite: only a phase with hashes and a journaled kind; already current = null', () => {
    const e = enc
    const m = enc('machine-bytes')
    const h = createHash('sha256').update(m).digest('hex')
    const j = (phase: string, files: object) => e(JSON.stringify({ v: 1, phase, files }))
    expect(journalAfterMachineWrite(null, 'audit', m)).toBeNull()
    for (const p of ['idle', 'reverting', 'reverted']) expect(journalAfterMachineWrite(j(p, { audit: { legacy: 'l', machine: 'x' } }), 'audit', m), p).toBeNull()
    expect(journalAfterMachineWrite(j('staged', { credential: { legacy: 'l', machine: 'x' } }), 'audit', m)).toBeNull()
    expect(journalAfterMachineWrite(j('staged', { audit: { legacy: 'l', machine: h } }), 'audit', m)).toBeNull()
    for (const p of ['staging', 'staged', 'confirmed']) {
      const next = parseJournal(journalAfterMachineWrite(j(p, { audit: { legacy: 'l', machine: 'x' } }), 'audit', m))
      expect(next?.files.audit, p).toEqual({ legacy: 'l', machine: h })
      expect(next?.phase).toBe(p as never)
    }
  })

  test('PURE legacyNotOlder: sealed no earlier than the machine file; junk never; an unparseable machine file does not block', () => {
    const at = (t: string) => enc(JSON.stringify({ sealedAt: t }))
    expect(legacyNotOlder(at('2026-12-17T00:00:01.000Z'), at('2026-12-17T00:00:00.000Z'))).toBe(true)
    expect(legacyNotOlder(at('2026-12-17T00:00:00.000Z'), at('2026-12-17T00:00:00.000Z'))).toBe(true)
    expect(legacyNotOlder(at('2026-12-16T23:59:59.999Z'), at('2026-12-17T00:00:00.000Z'))).toBe(false)
    expect(legacyNotOlder(enc('junk'), at('2026-12-17T00:00:00.000Z'))).toBe(false)
    expect(legacyNotOlder(at('not a date'), at('2026-12-17T00:00:00.000Z'))).toBe(false)
    expect(legacyNotOlder(at('2026-12-17T00:00:00.000Z'), enc('junk'))).toBe(true)
  })
})

describe('B3 — a damaged legacy copy does not take an intact machine copy down while the vault is open', () => {
  test('junk at the legacy path: the machine copy answers', async () => {
    const r = await rig()
    await migratePass(r.d)
    await writeFile(lpathOf(r, 'credential'), 'not a sealed file', { mode: 0o600 })
    expect(await tryReadOne(r, 'credential')).toBe(SECRET('credential'))
  })

  test('a newer-looking sealed file that does not open: the machine copy answers, `legacy-unreadable` audited ONCE; locked = refused', async () => {
    const r = await rig()
    await migratePass(r.d)
    const forged = JSON.parse(readFileSync(lpathOf(r, 'credential'), 'utf8')) as Record<string, string>
    await writeFile(lpathOf(r, 'credential'), JSON.stringify({ ...forged, ct: Buffer.from('garbage garbage garbage!').toString('base64'), sealedAt: '2999-01-01T00:00:00.000Z' }), { mode: 0o600 })
    expect(await tryReadOne(r, 'credential')).toBe(SECRET('credential'))
    expect(await tryReadOne(r, 'credential')).toBe(SECRET('credential'))
    expect(auditLines(r).filter(l => l.code === 'legacy-unreadable').length).toBe(1)
    lockVault()
    expect(await tryReadOne(r, 'credential')).toBe('refused:locked')
  })
})

describe('re-QA test gaps — S2 S4 S5 S14', () => {
  test('S2 a LOST key: the pass does not recreate it (no new key, nothing staged, key-lost audited)', async () => {
    const r = await rig()
    const meta = readFileSync(join(r.mkDir, 'machine.json'))
    r.p.store.clear(); __cloudMkNewProcessForTests(); r.newMk() // the keystore says "no such key"
    const a = await migratePass(r.d)
    expect(a.staged).toEqual([])
    expect(a.skipped).toEqual([{ kind: 'all', code: 'key-lost' }])
    expect(Buffer.from(readFileSync(join(r.mkDir, 'machine.json'))).equals(meta)).toBe(true)
    expect(r.p.store.size).toBe(0)
    for (const k of KINDS) expect(existsSync(mpathOf(r, k))).toBe(false)
  })

  test('S4 the start-of-service confirmation works with the vault LOCKED (it needs only the key)', async () => {
    const r = await rig()
    await migratePass(r.d)
    __cloudMkNewProcessForTests(); r.newMk()
    lockVault()
    expect(await confirmCloudMachineMigration(r.d)).toBe(true)
    for (const k of KINDS) expect(existsSync(lpathOf(r, k))).toBe(false)
    expect(listing(r.data)).toEqual(SETTLED.slice().sort())
  })

  test('S4 wiring: bootVault awaits the confirmation unconditionally, OUTSIDE the vault-open branch and its try', () => {
    const src = readFileSync(join(import.meta.dir, 'boot.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    const body = src.slice(src.indexOf('export async function bootVault'))
    const call = body.indexOf('await confirmCloudMachineMigration()')
    expect(call).toBeGreaterThan(0)
    expect(call).toBeGreaterThan(body.indexOf('} catch {')) // after the vault block, so a locked or broken vault does not skip it
    expect(call).toBeLessThan(body.indexOf('\n}\n'))
  })

  test('S5 the registered step confirms BEFORE it passes: a kind that appears after staging does not delay the confirmation', async () => {
    const r = await rig({ legacy: false })
    for (const k of ['identity', 'credential']) await sealLegacy(r, k, SECRET(k))
    await migratePass(r.d)
    await sealLegacy(r, 'audit', SECRET('audit')) // an older binary queued an audit entry meanwhile
    __cloudMkNewProcessForTests(); r.newMk()
    await runCloudMkMigration(r.d)
    for (const k of ['identity', 'credential']) expect(existsSync(lpathOf(r, k)), k).toBe(false) // confirmed in THIS run
    expect(existsSync(mpathOf(r, 'audit'))).toBe(true) // and the new kind staged right after
    expect(await readAll(r)).toEqual(KINDS.map(SECRET))
  })

  test('S14 the confirmation audits BEFORE it scrubs: a crash at the first scrub still leaves the audit line', async () => {
    const r = await rig()
    await migratePass(r.d)
    __cloudMkNewProcessForTests(); r.newMk()
    __cloudMkCrashAt('confirm:scrubbed:identity')
    await expect(confirmPass(r.d)).rejects.toThrow('injected crash')
    expect(existsSync(lpathOf(r, 'identity'))).toBe(false)
    expect(auditLines(r).map(l => l.type)).toContain('cloud.mk-confirmed')
  })
})
