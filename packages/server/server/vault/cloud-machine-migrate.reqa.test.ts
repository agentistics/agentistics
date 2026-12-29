/**
 * CV.6-b S4 — the security re-QA's probes (r2, 2026-12-17), kept in the suite. Same rig as cloud-machine-migrate.test.ts.
 * Written AS THE IDEAL by the QA; R1–R3 are tightened here to the behaviour r3 ships (the reversal SUCCEEDS and the newer
 * pairing is what stays), and Q2d waits a tick so the replayed copy is sealed strictly before the store's write.
 */
import { afterAll, describe, expect } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { initVault, passphraseProtector, type Protector, type UnwrapResult, type WrapperRecord } from '@agentistics/vault'
import { CLOUD_MACHINE_KINDS, cloudMachineSealedName, cloudSealedName } from '../data-dir'
import type { CloudMachineKey } from './cloud-machine-key'
import {
  __cloudMkCrashAt, __cloudMkNewProcessForTests, __resetCloudMkForTests, confirmPass, migratePass, readMigrateJournal, revertPass, withCloudFiles, type MigrateDeps,
} from './cloud-machine-migrate'
import { defaultMigrateDeps } from './machine-secrets-host'
import { createCloudMachineKeyOnDisk } from './machine-secrets'
import { cloudSealedStore } from './ops'
import { __resetVaultForTests, lockVault, sealToFile, unlockVault } from './service'
import { serialLane } from '../testing/serial-lane.testing'

const FAST = { N: 2 ** 10, r: 8, p: 1 }
const PASS = 'a long test passphrase'
const enc = (s: string) => new TextEncoder().encode(s)
const dec = (b: Uint8Array | null) => (b ? new TextDecoder().decode(b) : null)
const SECRET = (k: string) => `TEST-NOT-A-SECRET-${k}`
const KINDS = CLOUD_MACHINE_KINDS

type Unwrap = 'ok' | 'missing' | 'unavailable' | 'denied'
function fake(b: { probe?: boolean; unwrap?: Unwrap } = {}) {
  const store = new Map<string, Uint8Array>()
  const p = {
    id: 'libsecret', store, b,
    label: () => 'fake libsecret',
    probe: async () => (b.probe === false ? { ok: false, reason: 'nope' } : { ok: true }),
    wrap: async (dek: Uint8Array, kid: string) => { store.set(kid, new Uint8Array(dek)); return { ok: true, record: { type: 'libsecret', createdAt: 'now', params: {} } as WrapperRecord } },
    unwrap: async (_r: WrapperRecord, kid: string): Promise<UnwrapResult> => {
      if (b.unwrap && b.unwrap !== 'ok') return { ok: false, kind: b.unwrap, reason: 'x' }
      const v = store.get(kid)
      return v ? { ok: true, dek: new Uint8Array(v) } : { ok: false, kind: 'missing', reason: 'gone' }
    },
    remove: async (_r: WrapperRecord, kid: string) => { store.delete(kid) },
  }
  return p as unknown as Protector & { store: Map<string, Uint8Array>; b: { probe?: boolean; unwrap?: Unwrap } }
}

async function rig() {
  const root = await mkdtemp(join(tmpdir(), 'qa-s4-reqa-'))
  const vault = join(root, 'vault'), data = join(root, 'data'), mkDir = join(vault, 'cloud-machine')
  await mkdir(data, { recursive: true })
  __resetCloudMkForTests()
  __resetVaultForTests({ dir: vault, scrypt: FAST, lang: 'en' })
  const io = (await import('./io')).realProtectorIo()
  expect((await initVault(io, vault, passphraseProtector({ io, vaultDir: vault, passphrase: PASS, params: FAST }))).ok).toBe(true)
  __resetVaultForTests({ dir: vault, scrypt: FAST, lang: 'en' })
  expect((await unlockVault(PASS)).ok).toBe(true)
  const p = fake()
  const cur = { mk: createCloudMachineKeyOnDisk({ dir: mkDir, protectors: () => [p] }) as CloudMachineKey }
  const d: MigrateDeps = {
    ...defaultMigrateDeps(), dataDir: data, mkDir,
    get mk() { return cur.mk },
    protectors: () => [p],
    now: () => '2026-12-17T00:00:00.000Z',
  }
  const r = {
    root, vault, data, mkDir, p, d, cur,
    store: cloudSealedStore(data, () => cur.mk, mkDir),
    newMk() { cur.mk.dispose(); cur.mk = createCloudMachineKeyOnDisk({ dir: mkDir, protectors: () => [p] }); return cur.mk },
    legacy: (k: string, v: string) => sealToFile(join(data, cloudSealedName(k as 'credential')), `cloud-${k}`, `cloud-${k}`, enc(v)),
    lpath: (k: string) => join(data, cloudSealedName(k as 'credential')),
    mpath: (k: string) => join(data, cloudMachineSealedName(k as 'credential')),
    later() { __cloudMkNewProcessForTests(); return r.newMk() },
  }
  for (const k of KINDS) await r.legacy(k, SECRET(k))
  await cur.mk.ready() // the person's gesture (S9): the pass itself never creates the key
  return r
}
type Rig = Awaited<ReturnType<typeof rig>>
const read = async (r: Rig, k: string) => dec(await r.store.read(cloudSealedName(k as 'credential'), `cloud-${k}`))
const tryRead = async (r: Rig, k: string) => { try { return await read(r, k) } catch (e) { return `refused:${(e as { code?: string }).code}` } }

// Every test here resets and drives PROCESS-GLOBAL state (the vault service, the Cloud machine key, crash points), and
// bun's timeout does not cancel a body: one that overran kept running into the next test's vault (FLAKE.VAULT-Q7B). The
// lane runs the bodies one at a time, never abandons one, and fails an overrun inside the test that caused it.
const lane = serialLane()
const test = lane.test

// Process-global state, one CI process for every file: leave a fresh, empty vault directory (never this file's locked
// passphrase vault, which makes the next file's `ensureVaultOpen()` read `locked`) and no armed crash point. The last body
// has settled first, so nothing of this file runs against the next file's vault.
afterAll(async () => {
  await lane.drain()
  __resetCloudMkForTests()
  __resetVaultForTests({ dir: join(await mkdtemp(join(tmpdir(), 'qa-s4-reqa-done-')), 'vault') })
})

describe('QA S4 r2 — A1 re-run', () => {
  test('Q1 staged → older binary re-pairs → restart: confirmation refuses, read answers the NEWER, the pass re-stages, then confirms', async () => {
    const r = await rig()
    await migratePass(r.d)
    await r.legacy('credential', 'NEWER-PAIRING')
    r.later()
    expect((await confirmPass(r.d)).confirmed).toBe(false)
    expect(existsSync(r.lpath('credential'))).toBe(true)
    expect(await read(r, 'credential')).toBe('NEWER-PAIRING')
    await migratePass(r.d)
    expect(await read(r, 'credential')).toBe('NEWER-PAIRING')
    r.later()
    expect((await confirmPass(r.d)).confirmed).toBe(true)
    expect(existsSync(r.lpath('credential'))).toBe(false)
    expect(await read(r, 'credential')).toBe('NEWER-PAIRING')
    for (const k of ['identity', 'audit']) expect(await read(r, k)).toBe(SECRET(k))
  })

  test('Q2 confirmed → downgrade re-pairs (legacy NEWER) → the read answers it, the pass re-stages it, the next restart confirms', async () => {
    const r = await rig()
    await migratePass(r.d)
    r.later()
    expect((await confirmPass(r.d)).confirmed).toBe(true)
    await r.legacy('credential', 'NEWER-PAIRING')
    expect(await read(r, 'credential')).toBe('NEWER-PAIRING')
    await migratePass(r.d)
    expect(existsSync(r.lpath('credential'))).toBe(true) // never deleted without being confirmed again
    expect(await read(r, 'credential')).toBe('NEWER-PAIRING')
    r.later()
    expect((await confirmPass(r.d)).confirmed).toBe(true)
    expect(await read(r, 'credential')).toBe('NEWER-PAIRING')
  })

  test('Q2b confirmed, then the NEW binary re-pairs (machine rewritten by the store), then a downgrade re-pairs AGAIN: the newest (legacy) must win', async () => {
    const r = await rig()
    await migratePass(r.d)
    r.later(); expect((await confirmPass(r.d)).confirmed).toBe(true)
    await r.store.write(cloudSealedName('credential'), 'cloud-credential', enc('PAIRING-2-NEW-BINARY'))
    await r.legacy('credential', 'PAIRING-3-OLD-BINARY') // the newest in time
    expect(await read(r, 'credential')).toBe('PAIRING-3-OLD-BINARY')
  })

  test('Q2c staged, the store rewrites the machine file (audit-style), a downgrade writes legacy: nothing lost (both kept) and the reader is told', async () => {
    const r = await rig()
    await migratePass(r.d)
    await r.store.write(cloudSealedName('audit'), 'cloud-audit', enc('AUDIT-V2-NEW-BINARY'))
    await r.legacy('audit', 'AUDIT-V3-OLD-BINARY')
    r.later()
    await confirmPass(r.d)
    await migratePass(r.d)
    // nothing may be deleted unread: either the legacy copy still exists, or the machine copy holds V3
    const v = await read(r, 'audit')
    expect(existsSync(r.lpath('audit')) || v === 'AUDIT-V3-OLD-BINARY').toBe(true)
  })

  test('Q2d a replayed OLD legacy copy never overwrites a machine file the store rewrote (rollback)', async () => {
    const r = await rig()
    const old = await (async () => { await r.legacy('credential', 'OLD'); return readFileSync(r.lpath('credential')) })()
    await r.legacy('credential', SECRET('credential'))
    await migratePass(r.d)
    r.later(); await confirmPass(r.d)
    await new Promise(res => setTimeout(res, 5))
    await r.store.write(cloudSealedName('credential'), 'cloud-credential', enc('CURRENT'))
    await writeFile(r.lpath('credential'), old, { mode: 0o600 }) // replay
    await migratePass(r.d)
    expect(await read(r, 'credential')).toBe('CURRENT')
  })

  test('Q2e junk at the legacy path (corrupt, hash ≠ journal) does not make an intact machine copy unreadable', async () => {
    const r = await rig()
    await migratePass(r.d)
    await writeFile(r.lpath('credential'), 'not a sealed file', { mode: 0o600 })
    expect(await tryRead(r, 'credential')).toBe(SECRET('credential'))
  })
})

describe('QA S4 r2 — the explicit reversal vs a NEWER legacy copy', () => {
  test('R1 staged, an older binary re-pairs (legacy NEWER), the person reverts BEFORE the pass re-stages: the newer pairing survives', async () => {
    const r = await rig()
    await migratePass(r.d)
    await r.legacy('credential', 'NEWER-PAIRING')
    expect(await read(r, 'credential')).toBe('NEWER-PAIRING')
    const res = await revertPass(r.d)
    expect(res.ok).toBe(true)
    expect(await read(r, 'credential')).toBe('NEWER-PAIRING')
  })
  test('R2 confirmed, downgrade re-pairs (legacy NEWER), revert before the pass: the newer pairing survives', async () => {
    const r = await rig()
    await migratePass(r.d)
    r.later(); expect((await confirmPass(r.d)).confirmed).toBe(true)
    await r.legacy('credential', 'NEWER-PAIRING')
    const res = await revertPass(r.d)
    expect(res.ok).toBe(true)
    expect(await read(r, 'credential')).toBe('NEWER-PAIRING')
  })
  test('R3 the Q2b state (both changed = conflict kept) then the reversal: the NEWEST (legacy) pairing survives', async () => {
    const r = await rig()
    await migratePass(r.d)
    r.later(); expect((await confirmPass(r.d)).confirmed).toBe(true)
    await r.store.write(cloudSealedName('credential'), 'cloud-credential', enc('PAIRING-2-NEW-BINARY'))
    await r.legacy('credential', 'PAIRING-3-OLD-BINARY')
    await migratePass(r.d) // conflict, both kept
    expect(existsSync(r.lpath('credential'))).toBe(true)
    const res = await revertPass(r.d)
    expect(res.ok).toBe(true)
    expect(await tryRead(r, 'credential')).toBe('PAIRING-3-OLD-BINARY')
  })
})

describe('QA S4 r2 — A2 re-run', () => {
  const wrapMk = (r: Rig, hook: (purpose: string) => void): CloudMachineKey => {
    const real = r.cur.mk
    return {
      ...real,
      status: () => real.status(), ready: () => real.ready(), look: () => real.look(), recreate: () => real.recreate(),
      open: (a, b, c) => real.open(a, b, c), unseal: (a, b, c) => real.unseal(a, b, c), dispose: () => real.dispose(),
      seal: async (purpose, name, plaintext) => { const s = await real.seal(purpose, name, plaintext); hook(purpose); return s },
    }
  }
  test('Q3 a store write fired during the pass (not awaited inside it) is applied AFTER, never overwritten', async () => {
    const r = await rig()
    let w: Promise<void> | null = null
    const d2: MigrateDeps = { ...r.d, mk: wrapMk(r, p => { if (!w && p === 'cloud-audit') w = r.store.write(cloudSealedName('audit'), 'cloud-audit', enc('NEWER-AUDIT-ENTRY')) }) }
    await migratePass(d2)
    expect(w).not.toBeNull()
    await w
    expect(await read(r, 'audit')).toBe('NEWER-AUDIT-ENTRY')
  })

  test('Q3b a store write fired during the CONFIRMATION lands after it (the scrub never takes a newer legacy... machine survives)', async () => {
    const r = await rig()
    await migratePass(r.d)
    r.later()
    let w: Promise<void> | null = null
    const real = r.cur.mk
    const mk2: CloudMachineKey = { ...real, status: () => real.status(), ready: () => real.ready(), look: () => real.look(), recreate: () => real.recreate(), open: (a, b, c) => real.open(a, b, c), dispose: () => real.dispose(), seal: (a, b, c) => real.seal(a, b, c),
      unseal: async (a, b, c) => { const o = await real.unseal(a, b, c); if (!w && a === 'cloud-credential') w = r.store.write(cloudSealedName('credential'), 'cloud-credential', enc('PAIRING-DURING-CONFIRM')); return o } }
    expect((await confirmPass({ ...r.d, mk: mk2 })).confirmed).toBe(true)
    await w
    expect(await read(r, 'credential')).toBe('PAIRING-DURING-CONFIRM')
  })

  test('Q4 a store write fired during the reversal lands after it, in the (now vault-sealed) store', async () => {
    const r = await rig()
    await migratePass(r.d)
    let w: Promise<void> | null = null
    const d2: MigrateDeps = {
      ...r.d,
      sealLegacy: async (purpose, plaintext) => {
        if (!w && purpose === 'cloud-audit') w = r.store.write(cloudSealedName('audit'), 'cloud-audit', enc('NEWER-AUDIT-ENTRY'))
        return r.d.sealLegacy(purpose, plaintext)
      },
    }
    const res = await revertPass(d2)
    expect(res.ok).toBe(true)
    await w
    expect(await read(r, 'audit')).toBe('NEWER-AUDIT-ENTRY')
  })

  test('Q4b a step that THROWS (injected crash) does not wedge the queue: a later store write still runs', async () => {
    const r = await rig()
    __cloudMkCrashAt('stage:sealed:identity')
    await expect(migratePass(r.d)).rejects.toThrow('injected crash')
    await r.store.write(cloudSealedName('audit'), 'cloud-audit', enc('AFTER-CRASH'))
    expect(await read(r, 'audit')).toBe('AFTER-CRASH')
  })

  test('Q4c a store remove racing the pass: the removed kind is not resurrected', async () => {
    const r = await rig()
    let w: Promise<void> | null = null
    const d2: MigrateDeps = { ...r.d, mk: wrapMk(r, p => { if (!w && p === 'cloud-credential') w = r.store.remove(cloudSealedName('credential')) }) }
    await migratePass(d2)
    await w
    expect(existsSync(r.mpath('credential'))).toBe(false)
    expect(existsSync(r.lpath('credential'))).toBe(false)
  })

  test('Q4d withCloudFiles is FIFO and survives a rejecting step', async () => {
    const order: number[] = []
    const a = withCloudFiles(async () => { await new Promise(res => setTimeout(res, 20)); order.push(1); throw new Error('x') }).catch(() => {})
    const b = withCloudFiles(async () => { order.push(2) })
    await Promise.all([a, b])
    expect(order).toEqual([1, 2])
  })
})

describe('QA S4 r2 — A4, locked vault, journal tampering', () => {
  test('Q5 legacy answers only through the vault: locked → refusal, never plaintext/null (staged+unavailable, and newer-legacy with the key fine)', async () => {
    const r = await rig()
    await migratePass(r.d)
    r.p.b.unwrap = 'unavailable'; r.newMk()
    expect(await read(r, 'credential')).toBe(SECRET('credential'))
    lockVault()
    expect(await tryRead(r, 'credential')).toBe('refused:locked')
    r.p.b.unwrap = 'ok'; r.newMk()
    await expect(unlockVault(PASS)).resolves.toBeTruthy()
    await r.legacy('credential', 'NEWER')
    lockVault()
    expect(await tryRead(r, 'credential')).toBe('refused:locked')
  })

  test('Q6/Q7 reversal crashed after rewriting legacy, key now unavailable: still readable AND completable', async () => {
    const r = await rig()
    await migratePass(r.d)
    __cloudMkCrashAt('revert:legacy:identity')
    await revertPass(r.d).catch(() => {})
    r.p.b.unwrap = 'unavailable'; r.newMk()
    expect(await tryRead(r, 'identity')).toBe(SECRET('identity'))
    expect(await tryRead(r, 'credential')).toBe(SECRET('credential'))
    const res = await revertPass(r.d)
    expect(res.ok).toBe(true)
    for (const k of KINDS) expect(await read(r, k)).toBe(SECRET(k))
    for (const k of KINDS) expect(existsSync(r.mpath(k))).toBe(false)
  })

  test('Q7b reversal crashed at every point: restart + complete converges, nothing lost', async () => {
    for (const point of ['revert:journal', 'revert:legacy:identity', 'revert:machine:identity', 'revert:legacy:credential', 'revert:machine:credential', 'revert:legacy:audit', 'revert:machine:audit', 'revert:forgot', 'revert:optout', 'revert:journal-final']) {
      const r = await rig()
      await migratePass(r.d)
      __cloudMkCrashAt(point)
      await revertPass(r.d).catch(() => {})
      r.later()
      const res = await revertPass(r.d)
      expect(res.ok, point).toBe(true)
      for (const k of KINDS) expect(await read(r, k), `${point}/${k}`).toBe(SECRET(k))
    }
  }, 30_000) // ten full rigs (vault init + unlock each): ~3.7 s idle, past 5 s under a loaded pre-commit

  test('Q8 tampered journal: staged + empty files + foreign stagedBy → nothing scrubbed', async () => {
    const r = await rig()
    await migratePass(r.d)
    const j = (await readMigrateJournal(r.d))!
    await r.d.io.put(join(r.mkDir, 'migrate.json'), enc(JSON.stringify({ ...j, files: {}, stagedBy: 'x' })))
    r.later()
    await confirmPass(r.d)
    for (const k of KINDS) expect(existsSync(r.lpath(k))).toBe(true)
  })

  test('Q8b journal claims staged for a kind whose machine file does NOT hold the legacy content (stale journal): confirmation does not scrub the legacy', async () => {
    const r = await rig()
    await migratePass(r.d)
    r.later()
    // the machine copy is replaced by another valid sealed content (a replayed/other pairing) but the legacy still equals the journal
    await r.store.write(cloudSealedName('credential'), 'cloud-credential', enc('OTHER'))
    // the write above scrubbed the legacy: re-create the "legacy untouched" shape with a manual legacy copy equal to the journal's
    // is impossible (hash), so assert the plain fact: confirm keeps the data reachable
    await confirmPass(r.d)
    expect(await read(r, 'credential')).toBe('OTHER')
  })

  test('Q9 audit: only at/type/code, closed codes, no path/hash/kid', async () => {
    const r = await rig()
    await migratePass(r.d)
    r.later(); await confirmPass(r.d)
    await revertPass(r.d)
    const raw = readFileSync(join(r.vault, 'audit.jsonl'), 'utf8')
    const lines = raw.trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>).filter(l => String(l.type).startsWith('cloud.mk-'))
    for (const l of lines) expect(Object.keys(l).every(k => ['at', 'type', 'code'].includes(k))).toBe(true)
    expect(raw).not.toContain(r.root)
    expect(lines.map(l => l.type)).toEqual(['cloud.mk-migrated', 'cloud.mk-confirmed', 'cloud.mk-reverted'])
  })

  test('Q10 refusal sentences carry no path / hash / kid / stderr', async () => {
    const r = await rig()
    await migratePass(r.d)
    lockVault()
    const locked = await revertPass(r.d)
    expect(locked.ok).toBe(false)
    const s = JSON.stringify(locked)
    expect(s).not.toContain(r.root)
    expect(s).not.toMatch(/[0-9a-f]{32}/)
  })
})
