/**
 * CV.6-b S9 — sign out, forget this computer, renew the machine key.
 *
 * Real pieces: a passphrase vault, the sealed-file store, the keyring on a FAKE OS protector (no keychain is ever probed),
 * the real disk. Every verb is also run with the network dropping, and every rotation phase with a crash.
 */
import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rename, symlink, writeFile, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { destroyVault, initVault, passphraseProtector, sealToBytes, type Protector, type UnwrapResult, type WrapperRecord } from '@agentistics/vault'
import { CLOUD_MACHINE_KINDS, cloudMachineSealedName, cloudSealedName } from '../data-dir'
import { handleCloudOp } from '../cloud/ops'
import { loadCredential, loadOrCreateIdentity, saveCredential } from '../cloud/identity'
import {
  __cloudMkAdminCrashAt, __cloudMkAdminPoints, __resetCloudMkAdminForTests, ADMIN_SENTENCES, cloudFilesOf, finishRotationPass, forgetPass,
  rotatePass, type AdminDeps,
} from './cloud-machine-admin'
import { type CloudMachineKey } from './cloud-machine-key'
import { __resetCloudMkForTests, revertPass } from './cloud-machine-migrate'
import { defaultMigrateDeps } from './machine-secrets-host'
import { createCloudMachineKeyOnDisk, removeEmptyDir } from './machine-secrets'
import { realProtectorIo, realSecretFs } from './io'
import type { SecretFs } from '@agentistics/vault'
import { cloudSealedStore } from './ops'
import { finishRekey, prepareRekey } from './rekey'
import { __resetVaultForTests, lockVault, sealToFile, unlockVault } from './service'

const FAST = { N: 2 ** 10, r: 8, p: 1 }
const PASS = 'a long test passphrase'
const enc = (s: string) => new TextEncoder().encode(s)
const dec = (b: Uint8Array | null) => (b ? new TextDecoder().decode(b) : null)
const SECRET = (k: string) => `TEST-NOT-A-SECRET-${k}`
const KINDS = CLOUD_MACHINE_KINDS
const NOISE = '/home/alice/.config sk-live-TESTNOTASECRET'

interface Fake { id: string; store: Map<string, Uint8Array>; b: { probe?: boolean; unwrap?: 'ok' | 'missing' | 'unavailable' | 'denied' }; removed: string[]; onRemove?: (kid: string) => void }
/** A keychain-shaped protector: one entry per kid, held outside the key's directory. */
function fake(b: Fake['b'] = {}): Fake & Protector {
  const store = new Map<string, Uint8Array>()
  const removed: string[] = []
  const p: Fake = {
    id: 'libsecret', store, b, removed,
    label: () => 'fake libsecret', probe: async () => (b.probe === false ? { ok: false, reason: NOISE } : { ok: true }),
    wrap: async (dek: Uint8Array, kid: string) => { store.set(kid, new Uint8Array(dek)); return { ok: true, record: { type: 'libsecret', createdAt: 'now', params: {} } as WrapperRecord } },
    unwrap: async (_r: WrapperRecord, kid: string): Promise<UnwrapResult> => {
      if (b.unwrap && b.unwrap !== 'ok') return { ok: false, kind: b.unwrap, reason: NOISE }
      const v = store.get(kid)
      return v ? { ok: true, dek: new Uint8Array(v) } : { ok: false, kind: 'missing', reason: NOISE }
    },
    remove: async (_r: WrapperRecord, kid: string) => { p.onRemove?.(kid); removed.push(kid); store.delete(kid) },
  } as unknown as Fake
  return p as unknown as Fake & Protector
}
/** A DPAPI-shaped protector: ONE blob file per directory (`dek.dpapi`), bound to the kid. */
function blobProtector(dir: string, spy: { removed: string[]; onRemove?: () => void }): Protector {
  const file = join(dir, 'dek.dpapi')
  return {
    id: 'dpapi', label: () => 'fake dpapi', probe: async () => ({ ok: true }),
    wrap: async (dek: Uint8Array, kid: string) => { await mkdir(dir, { recursive: true }); await writeFile(file, JSON.stringify({ kid, dek: Buffer.from(dek).toString('hex') })); return { ok: true, record: { type: 'dpapi', createdAt: 'now', params: {} } as WrapperRecord } },
    unwrap: async (_r: WrapperRecord, kid: string): Promise<UnwrapResult> => {
      try { const j = JSON.parse(await readFile(file, 'utf8')) as { kid: string; dek: string }; return j.kid === kid ? { ok: true, dek: new Uint8Array(Buffer.from(j.dek, 'hex')) } : { ok: false, kind: 'missing', reason: NOISE } } catch { return { ok: false, kind: 'missing', reason: NOISE } }
    },
    remove: async () => { spy.onRemove?.(); spy.removed.push(dir); await unlink(file).catch(() => {}) },
  } as unknown as Protector
}

interface Rig {
  root: string; vault: string; data: string; mkDir: string; p: Fake & Protector; blobRemoved: string[]; d: AdminDeps
  store: ReturnType<typeof cloudSealedStore>; restart(): CloudMachineKey; liveKid(): string | null
}

async function rig(o: { blob?: boolean; legacy?: boolean; files?: boolean } = {}): Promise<Rig> {
  const root = await mkdtemp(join(tmpdir(), 'cloud-forget-'))
  const vault = join(root, 'vault'), data = join(root, 'data'), mkDir = join(vault, 'cloud-machine')
  await mkdir(data, { recursive: true })
  __resetCloudMkForTests(); __resetCloudMkAdminForTests()
  __resetVaultForTests({ dir: vault, scrypt: FAST, lang: 'en' })
  expect((await initVault(realProtectorIo(), vault, passphraseProtector({ io: realProtectorIo(), vaultDir: vault, passphrase: PASS, params: FAST }))).ok).toBe(true)
  __resetVaultForTests({ dir: vault, scrypt: FAST, lang: 'en' })
  expect((await unlockVault(PASS)).ok).toBe(true)
  const p = fake()
  const blobRemoved: string[] = []
  const at = (dir: string): Protector[] => (o.blob ? [blobProtector(dir, { removed: blobRemoved })] : [p])
  const cur = { mk: createCloudMachineKeyOnDisk({ dir: mkDir, protectors: (_n, d) => at(d) }) }
  const d: AdminDeps = {
    ...defaultMigrateDeps(), dataDir: data, mkDir,
    get mk() { return cur.mk },
    protectors: () => at(mkDir), protectorsAt: dir => at(dir),
    newKey: dir => createCloudMachineKeyOnDisk({ dir, protectors: (_n, dd) => at(dd) }),
    removeDir: removeEmptyDir,
    now: () => '2026-12-17T00:00:00.000Z',
  }
  const r: Rig = {
    root, vault, data, mkDir, p, blobRemoved, d,
    store: cloudSealedStore(data, () => cur.mk, mkDir),
    restart() { cur.mk.dispose(); cur.mk = createCloudMachineKeyOnDisk({ dir: mkDir, protectors: (_n, dd) => at(dd) }); return cur.mk },
    liveKid: () => { try { return (JSON.parse(readFileSync(join(mkDir, 'machine.json'), 'utf8')) as { kid: string }).kid } catch { return null } },
  }
  if (o.files !== false) {
    expect((await cur.mk.ready()).state).toBe('os')
    for (const k of KINDS) await r.store.write(cloudSealedName(k), `cloud-${k}`, enc(SECRET(k)))
  }
  if (o.legacy) for (const k of KINDS) await sealToFile(join(data, cloudSealedName(k)), `cloud-${k}`, `cloud-${k}`, enc(SECRET(k)))
  // the person's own files, behind the vault's key: forgetting this computer never touches them
  await sealToFile(join(data, cloudSealedName('backup')), 'cloud-backup', 'cloud-backup', enc('TEST-NOT-A-SECRET-backup'))
  await sealToFile(join(data, cloudSealedName('viewers')), 'cloud-viewers', 'cloud-viewers', enc('TEST-NOT-A-SECRET-viewers'))
  return r
}

const readOne = async (r: Rig, k: string) => dec(await r.store.read(cloudSealedName(k as 'identity'), `cloud-${k}`))
const readAll = (r: Rig) => Promise.all(KINDS.map(k => readOne(r, k)))
const SECRETS = KINDS.map(SECRET)
/** Every path under `dir`, relative, directories included. */
function tree(dir: string, base = ''): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir).sort().flatMap(n => { const rel = base ? `${base}/${n}` : n; return statSync(join(dir, n)).isDirectory() ? [rel + '/', ...tree(join(dir, n), rel)] : [rel] })
}
const auditLines = (r: Rig) => (existsSync(join(r.vault, 'audit.jsonl')) ? readFileSync(join(r.vault, 'audit.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>) : []).filter(l => String(l.type).startsWith('cloud.mk-'))
const dropped: Fetch = async () => { throw new TypeError(`network down ${NOISE}`) }
type Fetch = (req: Request) => Promise<Response>

afterAll(async () => {
  __resetCloudMkForTests(); __resetCloudMkAdminForTests()
  __resetVaultForTests({ dir: join(await mkdtemp(join(tmpdir(), 'cloud-forget-done-')), 'vault') })
})

describe('forget this computer', () => {
  test('removes identity, credential and audit in BOTH formats and every leftover, the key and its directory — and keeps the personal files', async () => {
    const r = await rig({ legacy: true })
    for (const n of ['cloud-credential.machine.sealed.prev', 'cloud-audit.machine.sealed.rekey', 'cloud-identity.machine.sealed.tmp-abc123']) await writeFile(join(r.data, n), 'leftover')
    expect(r.p.store.size).toBe(1)
    expect(await forgetPass(r.d)).toEqual({ ok: true })
    expect(cloudFilesOf(readdirSync(r.data))).toEqual([])
    expect(tree(r.data).sort()).toEqual([cloudSealedName('backup'), cloudSealedName('viewers')].sort())
    expect(existsSync(r.mkDir)).toBe(false) // nothing orphaned in <vault>/cloud-machine
    expect(r.p.store.size).toBe(0) // the keystore entry is gone
    expect(auditLines(r)).toEqual([expect.objectContaining({ type: 'cloud.mk-forgotten' })])
    expect(Object.keys(auditLines(r)[0]!).sort()).toEqual(['at', 'type'])
  })

  test('the keystore entry goes LAST: when it is removed every sealed file is already gone and the meta still names it', async () => {
    const r = await rig({ legacy: true })
    const seen: { files: string[]; meta: boolean }[] = []
    r.p.onRemove = () => seen.push({ files: cloudFilesOf(readdirSync(r.data)), meta: existsSync(join(r.mkDir, 'machine.json')) })
    await forgetPass(r.d)
    expect(seen).toEqual([{ files: [], meta: true }])
  })

  test('MUTANT forget-not-idempotent: a second forget answers `already`, writes nothing and adds no audit line', async () => {
    const r = await rig()
    await forgetPass(r.d)
    const audits = auditLines(r).length
    expect(await forgetPass(r.d)).toEqual({ ok: true, already: true })
    expect(await forgetPass(r.d)).toEqual({ ok: true, already: true })
    expect(auditLines(r)).toHaveLength(audits)
  })

  test('on a computer that never paired it is a clean no-op (nothing is created)', async () => {
    const r = await rig({ files: false })
    expect(await forgetPass(r.d)).toEqual({ ok: true, already: true })
    expect(existsSync(r.mkDir)).toBe(false)
  })

  test('works with the key LOST and with the vault LOCKED (nothing is opened, only removed)', async () => {
    const r = await rig()
    r.p.store.clear(); r.restart() // the keychain was wiped: the key is lost
    expect((await r.d.mk.look()).state).toBe('lost')
    lockVault()
    expect(await forgetPass(r.d)).toEqual({ ok: true })
    expect(tree(r.data)).toEqual([cloudSealedName('backup'), cloudSealedName('viewers')].sort())
    expect(existsSync(r.mkDir)).toBe(false)
  })

  test('a crash at ANY forget step is finished by the next forget: nothing orphaned, no entry left', async () => {
    const probe = await rig({ legacy: true })
    await forgetPass(probe.d)
    const points = __cloudMkAdminPoints().filter(x => x.startsWith('forget:'))
    expect(points).toEqual(['forget:files', 'forget:stage', 'forget:entry', 'forget:key-files', 'forget:meta'])
    for (const point of points) {
      const r = await rig({ legacy: true })
      __cloudMkAdminCrashAt(point)
      await expect(forgetPass(r.d)).rejects.toThrow('injected crash')
      expect(await forgetPass(r.d)).toMatchObject({ ok: true })
      expect(tree(r.data), point).toEqual([cloudSealedName('backup'), cloudSealedName('viewers')].sort())
      expect(existsSync(r.mkDir), point).toBe(false)
      expect(r.p.store.size, point).toBe(0)
    }
  })

  test('removes the entries of keys `recreate()` set aside (`machine.json.lost-…`) and a half-made rotation, with their files', async () => {
    const r = await rig()
    r.p.b.unwrap = 'missing'; r.restart()
    expect((await r.d.mk.recreate()).state).toBe('os') // the explicit gesture: a new key, the old meta set aside as `.lost-<ts>`
    r.p.b.unwrap = 'ok'
    expect(tree(r.mkDir).some(n => n.startsWith('machine.json.lost-'))).toBe(true)
    // the files the lost key sealed cannot be opened by the new one: drop them, so the rotation reaches its key step
    for (const n of readdirSync(r.data)) if (n.startsWith('cloud-') && n.includes('.machine.sealed')) await unlink(join(r.data, n))
    // a rotation that stopped after making its key
    __cloudMkAdminCrashAt('rotate:new-key')
    await expect(rotatePass(r.d)).rejects.toThrow('injected crash')
    expect(r.p.store.size).toBeGreaterThanOrEqual(2)
    await forgetPass(r.d)
    expect(existsSync(r.mkDir)).toBe(false)
    expect(r.p.store.size).toBe(0)
  })

  test('a DPAPI-style protector (one blob per directory): the blob and the entry go, the directory with them', async () => {
    const r = await rig({ blob: true })
    expect(existsSync(join(r.mkDir, 'dek.dpapi'))).toBe(true)
    await forgetPass(r.d)
    expect(existsSync(r.mkDir)).toBe(false)
    expect(r.blobRemoved).toContain(r.mkDir)
  })

  test('the opt-out marker goes too: forgetting returns the directory to "never paired"', async () => {
    const r = await rig()
    await writeFile(join(r.mkDir, 'opt-out'), '{"v":1}\n')
    await forgetPass(r.d)
    expect(existsSync(r.mkDir)).toBe(false)
  })

  test('a vault reset leaves the Cloud machine key and its files alone (decision: the key is the computer\'s, not the vault\'s)', async () => {
    const r = await rig()
    await destroyVault(realProtectorIo(), r.vault, [])
    expect(existsSync(join(r.vault, 'cloud-machine', 'machine.json'))).toBe(true)
    expect(r.p.store.size).toBe(1)
    expect(await readAll(r)).toEqual(SECRETS) // still opens: no vault key is involved
  })
})

describe('sign out', () => {
  const credential = { cloudUrl: 'https://cloud.example.test', machineId: 'm-1', workspaceId: 'w-1', refreshToken: 'rt-TEST-NOT-A-SECRET' }
  const withMachine = (r: Rig) => ({ forget: () => forgetPass(r.d), rotate: () => rotatePass(r.d), revert: () => revertPass(r.d) })
  async function paired(o: { legacy?: boolean } = {}) {
    const r = await rig({ files: false })
    await r.d.mk.ready()
    await loadOrCreateIdentity(r.store)
    await saveCredential(r.store, credential)
    await r.store.write(cloudSealedName('audit'), 'cloud-audit', enc('{"events":[]}'))
    if (o.legacy) await sealToFile(join(r.data, cloudSealedName('credential')), 'cloud-credential', 'cloud-credential', enc(JSON.stringify({ version: 1, ...credential })))
    return r
  }

  test('MUTANT logout-removes-only-one-format: --local removes the credential and the queue in BOTH formats, the identity stays', async () => {
    for (const legacy of [false, true]) {
      const r = await paired({ legacy })
      const reply = await handleCloudOp('cloud-logout', { local: true }, { store: r.store, fetch: dropped })
      expect(reply).toMatchObject({ ok: true, connected: true, outcome: 'removed-locally' })
      const left = readdirSync(r.data)
      for (const name of ['cloud-credential', 'cloud-audit']) expect(left.filter(n => n.startsWith(`${name}.`)), `${name} legacy=${legacy}`).toEqual([])
      expect(left).toContain(cloudMachineSealedName('identity'))
    }
  })

  test('--local removes a credential that cannot be opened at all (the key is lost) and says so', async () => {
    const r = await paired()
    r.p.store.clear(); r.restart()
    await expect(loadCredential(r.store)).rejects.toBeDefined()
    const reply = await handleCloudOp('cloud-logout', { local: true }, { store: r.store, fetch: dropped })
    expect(reply).toMatchObject({ ok: true, outcome: 'removed-locally' })
    expect(readdirSync(r.data).filter(n => n.startsWith('cloud-credential.'))).toEqual([])
  })

  test('signing out with the Cloud unreachable keeps everything and says so; --local then works; a repeat says not connected', async () => {
    const r = await paired()
    const down = await handleCloudOp('cloud-logout', { local: false }, { store: r.store, fetch: dropped })
    expect(down).toMatchObject({ ok: false, code: 'unreachable' })
    expect(JSON.stringify(down)).not.toContain('alice')
    expect(await loadCredential(r.store)).toMatchObject({ cloudUrl: credential.cloudUrl })
    expect(await handleCloudOp('cloud-logout', { local: true }, { store: r.store, fetch: dropped })).toMatchObject({ ok: true, outcome: 'removed-locally' })
    expect(await handleCloudOp('cloud-logout', { local: true }, { store: r.store, fetch: dropped })).toEqual({ ok: true, connected: false })
  })

  test('a signed-out computer that answers the Cloud: the queue goes with the credential', async () => {
    const r = await paired()
    const ok: Fetch = async req => (new URL(req.url).pathname.endsWith('/token') ? new Response(JSON.stringify({ access_token: 'at', token_type: 'DPoP', expires_in: 900, machine_id: 'm-1', workspace_id: 'w-1', flows: {} }), { status: 200, headers: { 'content-type': 'application/json' } }) : new Response(null, { status: 204 }))
    const reply = await handleCloudOp('cloud-logout', { local: false }, { store: r.store, fetch: ok })
    expect(reply).toMatchObject({ ok: true, connected: true })
    expect(readdirSync(r.data).filter(n => n.startsWith('cloud-credential.') || n.startsWith('cloud-audit.'))).toEqual([])
  })

  test('forget, rotate and revert never touch the network, so the Cloud being down changes nothing', async () => {
    let calls = 0
    const counting: Fetch = async () => { calls++; throw new TypeError('network down') }
    const r = await paired()
    expect(await handleCloudOp('cloud-mk-rotate', {}, { store: r.store, fetch: counting, machine: withMachine(r) })).toEqual({ ok: true })
    expect(await readOne(r, 'identity')).toBeTruthy()
    expect(await handleCloudOp('cloud-mk-revert', {}, { store: r.store, fetch: counting, machine: withMachine(r) })).toEqual({ ok: true })
    expect(await handleCloudOp('cloud-forget', {}, { store: r.store, fetch: counting, machine: withMachine(r) })).toMatchObject({ ok: true, forgotten: true })
    expect(await handleCloudOp('cloud-forget', {}, { store: r.store, fetch: counting, machine: withMachine(r) })).toMatchObject({ ok: true, forgotten: true, already: true })
    expect(calls).toBe(0)
    expect(readdirSync(r.data).filter(n => n.startsWith('cloud-credential.') || n.startsWith('cloud-identity.') || n.startsWith('cloud-audit.'))).toEqual([])
  })

  test('forget cuts the pairing for the listeners (leases, the audit queue) before the key goes', async () => {
    const r = await paired()
    let heard = ''
    const { onCredentialChange } = await import('../cloud/identity')
    const off = onCredentialChange(c => { heard += c })
    await handleCloudOp('cloud-forget', {}, { store: r.store, fetch: dropped, machine: withMachine(r) })
    off()
    expect(heard).toBe('removed')
  })

  test('without the host\'s machine admin the new ops refuse in words, never a silent success', async () => {
    const r = await paired()
    for (const op of ['cloud-forget', 'cloud-mk-rotate', 'cloud-mk-revert'] as const) expect(await handleCloudOp(op, {}, { store: r.store })).toMatchObject({ ok: false, code: 'unsupported' })
  })
})

describe('rotate the machine key', () => {
  test('a new key replaces the old: the files read the same, one keystore entry is left, nothing is staged', async () => {
    const r = await rig({ legacy: false })
    const before = r.liveKid()
    expect(await rotatePass(r.d)).toEqual({ ok: true })
    r.restart()
    expect(r.liveKid()).not.toBe(before)
    expect(await readAll(r)).toEqual(SECRETS)
    expect([...r.p.store.keys()]).toEqual([r.liveKid()!])
    expect(tree(r.mkDir).sort()).toEqual(['machine.json'])
    expect(readdirSync(r.data).filter(n => n.endsWith('.rekey'))).toEqual([])
    expect(auditLines(r)).toEqual([expect.objectContaining({ type: 'cloud.mk-rotated' })])
  })

  test('it works with the vault LOCKED (the key and the files are all it needs)', async () => {
    const r = await rig()
    lockVault()
    expect(await rotatePass(r.d)).toEqual({ ok: true })
    r.restart()
    expect(await readAll(r)).toEqual(SECRETS)
  })

  test('MUTANT removes-before-publish: the old keystore entry is removed only after the new meta is live and every file is swapped and readable', async () => {
    const r = await rig()
    const oldKid = r.liveKid()!
    const seen: { live: string | null; rekeys: string[]; journal: boolean; swapped: string[] }[] = []
    r.p.onRemove = kid => {
      expect(kid).toBe(oldKid)
      seen.push({ live: r.liveKid(), rekeys: readdirSync(r.data).filter(n => n.endsWith('.rekey')), journal: existsSync(join(r.mkDir, 'rotate.json')), swapped: tree(r.data) })
    }
    await rotatePass(r.d)
    expect(seen).toHaveLength(1)
    expect(seen[0]!.live).not.toBe(oldKid)
    expect(seen[0]!.rekeys).toEqual([])
    expect(seen[0]!.journal).toBe(true) // the journal is the last thing to go
    r.restart()
    expect(await readAll(r)).toEqual(SECRETS)
  })

  test('a crash at EVERY phase leaves a pairing that opens, and the next pass settles it with one entry and no leftovers', async () => {
    const probe = await rig()
    await rotatePass(probe.d)
    const points = __cloudMkAdminPoints().filter(x => x.startsWith('rotate:'))
    expect(points).toEqual([
      'rotate:journal-staging', 'rotate:new-key', ...KINDS.map(k => `rotate:staged:${k}`), 'rotate:prepared', 'rotate:committing', 'rotate:blob', 'rotate:published',
      ...KINDS.map(k => `rotate:swapped:${k}`), 'rotate:old-entry', 'rotate:journal-dropped',
    ])
    const publishedAt = points.indexOf('rotate:published')
    for (const [i, point] of points.entries()) {
      const r = await rig()
      const oldKid = r.liveKid()
      __cloudMkAdminCrashAt(point)
      await expect(rotatePass(r.d)).rejects.toThrow('injected crash')
      r.restart() // a new process
      expect(await readAll(r), `${point}: reads before recovery`).toEqual(SECRETS)
      expect(await finishRotationPass(r.d), point).toMatchObject({ pending: false })
      r.restart()
      expect(await readAll(r), `${point}: reads after recovery`).toEqual(SECRETS)
      // before the new meta is live the rotation is ROLLED BACK; from then on it is FINISHED
      expect(r.liveKid() === oldKid, `${point}: which key is live`).toBe(i < publishedAt)
      expect(tree(r.mkDir), point).toEqual(['machine.json'])
      expect(readdirSync(r.data).filter(n => n.endsWith('.rekey')), point).toEqual([])
      expect([...r.p.store.keys()], point).toEqual([r.liveKid()!])
      // and a fresh rotation on what is left works
      expect(await rotatePass(r.d), point).toEqual({ ok: true })
      r.restart()
      expect(await readAll(r), point).toEqual(SECRETS)
      expect([...r.p.store.keys()], point).toEqual([r.liveKid()!])
    }
  }, 120_000)

  test('a protector with ONE blob per directory: a crash between the blob and the meta is rolled back from the copies, and a full rotation keeps the new blob', async () => {
    for (const point of ['rotate:committing', 'rotate:blob', 'rotate:published'] as const) {
      const r = await rig({ blob: true })
      const oldKid = r.liveKid()
      __cloudMkAdminCrashAt(point)
      await expect(rotatePass(r.d)).rejects.toThrow('injected crash')
      expect(await finishRotationPass(r.d)).toMatchObject({ pending: false })
      r.restart()
      expect(await readAll(r), point).toEqual(SECRETS)
      expect(r.liveKid() === oldKid, point).toBe(point !== 'rotate:published')
      expect(tree(r.mkDir).sort(), point).toEqual(['dek.dpapi', 'machine.json'])
    }
    const r = await rig({ blob: true })
    expect(await rotatePass(r.d)).toEqual({ ok: true })
    r.restart()
    expect(await readAll(r)).toEqual(SECRETS)
    expect(r.blobRemoved).toEqual([]) // the blob is shared: removing "the old entry" would have removed the new key's
    expect(tree(r.mkDir).sort()).toEqual(['dek.dpapi', 'machine.json'])
  })

  test('refusals change nothing: a lost key, an unavailable keychain, the opt-out marker, a new key that cannot be made', async () => {
    const lost = await rig()
    lost.p.store.clear(); lost.restart()
    const snap = (r: Rig) => [tree(r.data), tree(r.mkDir)]
    const before = snap(lost)
    expect(await rotatePass(lost.d)).toMatchObject({ ok: false, code: 'key-lost' })
    expect(snap(lost)).toEqual(before)

    const away = await rig()
    away.p.b.unwrap = 'unavailable'; away.restart()
    expect(await rotatePass(away.d)).toMatchObject({ ok: false, code: 'key-unavailable' })

    const out = await rig()
    await writeFile(join(out.mkDir, 'opt-out'), '{"v":1}\n')
    const entries = out.p.store.size
    expect(await rotatePass(out.d)).toMatchObject({ ok: false, code: 'key-none' })
    expect(out.p.store.size).toBe(entries) // the key was not asked to make anything
    expect(existsSync(join(out.mkDir, 'rotate'))).toBe(false)

    const stuck = await rig()
    stuck.p.b.probe = false // the keychain stops answering AFTER the first key
    const snap2 = snap(stuck)
    expect(await rotatePass(stuck.d)).toMatchObject({ ok: false, code: 'key-none' })
    expect(snap(stuck)).toEqual(snap2) // the half-made new key and its journal are cleaned up
    stuck.p.b.probe = true
    stuck.restart()
    expect(await readAll(stuck)).toEqual(SECRETS)
  })

  test('a machine file the old key cannot open stops the rotation before anything is created', async () => {
    const r = await rig()
    await writeFile(join(r.data, cloudMachineSealedName('audit')), 'not sealed by this key')
    const entries = r.p.store.size
    expect(await rotatePass(r.d)).toMatchObject({ ok: false, code: 'verify-failed' })
    expect(r.p.store.size).toBe(entries)
    expect(existsSync(join(r.mkDir, 'rotate'))).toBe(false)
    expect(existsSync(join(r.mkDir, 'rotate.json'))).toBe(false)
  })

  test('audit lines and replies carry only closed words: no stderr, path, kid or token ever', async () => {
    const r = await rig()
    r.p.b.probe = false
    const refused = await rotatePass(r.d)
    r.p.b.probe = true
    await rotatePass(r.d)
    await forgetPass(r.d)
    const raw = existsSync(join(r.vault, 'audit.jsonl')) ? readFileSync(join(r.vault, 'audit.jsonl'), 'utf8') : ''
    for (const bad of ['alice', 'sk-live', '/home', r.root, 'TEST-NOT-A-SECRET']) { expect(raw).not.toContain(bad); expect(JSON.stringify(refused)).not.toContain(bad) }
    for (const l of auditLines(r)) expect(Object.keys(l).every(k => ['at', 'type', 'code'].includes(k))).toBe(true)
  })

  test('every refusal code has a sentence in both languages', () => {
    for (const k of Object.keys(ADMIN_SENTENCES) as (keyof typeof ADMIN_SENTENCES)[]) { expect(ADMIN_SENTENCES[k].en.length).toBeGreaterThan(10); expect(ADMIN_SENTENCES[k].pt.length).toBeGreaterThan(10) }
  })
})

describe('the reversal sweeps what the key left beside its files', () => {
  test('a `.prev` or `.rekey` leftover goes with the machine file, and the keystore entry with the key', async () => {
    const r = await rig()
    await writeFile(join(r.data, 'cloud-credential.machine.sealed.prev'), 'old')
    expect(await revertPass(r.d)).toEqual({ ok: true })
    expect(readdirSync(r.data).filter(n => n.includes('.machine.sealed'))).toEqual([])
    expect(r.p.store.size).toBe(0)
  })
})

describe('after a crashed rotation, and never through a link (security QA of S9)', () => {
  const credential = { cloudUrl: 'https://cloud.example.test', machineId: 'm-1', workspaceId: 'w-1', refreshToken: 'rt-TEST-NOT-A-SECRET' }

  test('QA-1 logout --local after a rotation crashed between publish and swap: the credential does not come back on the next pass', async () => {
    const r = await rig({ files: false })
    await r.d.mk.ready()
    await loadOrCreateIdentity(r.store)
    await saveCredential(r.store, credential)
    await r.store.write(cloudSealedName('audit'), 'cloud-audit', enc('{"events":[]}'))
    __cloudMkAdminCrashAt('rotate:published')
    await expect(rotatePass(r.d)).rejects.toThrow('injected crash')
    r.restart(); lockVault() // the service restarts with the vault locked; no recovery pass yet
    expect(await handleCloudOp('cloud-logout', { local: true }, { store: r.store, fetch: dropped })).toMatchObject({ ok: true, outcome: 'removed-locally' })
    expect(readdirSync(r.data).filter(n => n.startsWith('cloud-credential.'))).toEqual([]) // the staged copy went with it
    expect(await finishRotationPass(r.d)).toMatchObject({ pending: false })
    r.restart()
    expect(readdirSync(r.data).filter(n => n.startsWith('cloud-credential.'))).toEqual([]) // and nothing was recreated
    expect(await loadCredential(r.store).catch(() => 'refused')).toBeNull()
  })

  test('QA-2 a write between a crashed publish and the recovery is not overwritten by the stale staged copy', async () => {
    const r = await rig()
    __cloudMkAdminCrashAt('rotate:published')
    await expect(rotatePass(r.d)).rejects.toThrow('injected crash')
    r.restart(); lockVault()
    await r.store.write(cloudSealedName('audit'), 'cloud-audit', enc('NEWER-AUDIT'))
    expect(await readOne(r, 'audit')).toBe('NEWER-AUDIT')
    expect(readdirSync(r.data).filter(n => n.startsWith('cloud-audit.') && n.endsWith('.rekey'))).toEqual([]) // the write took its staged copy away
    await finishRotationPass(r.d)
    r.restart()
    expect(await readOne(r, 'audit')).toBe('NEWER-AUDIT')
    expect(await readOne(r, 'identity')).toBe(SECRET('identity')) // the kinds nobody wrote are still swapped
  })

  test('the finish never swaps a kind that already opens with the live key, and never recreates one that is gone', async () => {
    const r = await rig()
    __cloudMkAdminCrashAt('rotate:published')
    await expect(rotatePass(r.d)).rejects.toThrow('injected crash')
    r.restart()
    // a stale staged copy beside a file that already opens with the live key: the file stays, the copy goes
    const live = readFileSync(join(r.data, cloudMachineSealedName('audit')))
    await unlink(join(r.data, cloudMachineSealedName('audit')))
    await r.store.write(cloudSealedName('audit'), 'cloud-audit', enc('LIVE-AUDIT'))
    await writeFile(join(r.data, cloudMachineSealedName('audit') + '.rekey'), live)
    // and a staged copy whose machine file is gone
    await unlink(join(r.data, cloudMachineSealedName('credential')))
    await finishRotationPass(r.d)
    r.restart()
    expect(await readOne(r, 'audit')).toBe('LIVE-AUDIT')
    expect(readdirSync(r.data).filter(n => n.startsWith('cloud-credential.'))).toEqual([])
    expect(readdirSync(r.data).filter(n => n.endsWith('.rekey'))).toEqual([])
  })

  test('QA-3 forget never follows a symlinked `rotate/` out of the key directory (the link goes, its target stays)', async () => {
    const r = await rig()
    const outside = join(r.root, 'outside')
    await mkdir(outside, { recursive: true })
    await writeFile(join(outside, 'victim.txt'), 'PERSONAL-FILE-CONTENT')
    await symlink(outside, join(r.mkDir, 'rotate'))
    await forgetPass(r.d)
    expect(readFileSync(join(outside, 'victim.txt'), 'utf8')).toBe('PERSONAL-FILE-CONTENT')
    expect(existsSync(r.mkDir)).toBe(false)
  })

  test('forget never follows a symlinked key directory either, and an abandoned rotation never follows `rotate/`', async () => {
    const r = await rig()
    const outside = join(r.root, 'outside2')
    await mkdir(outside, { recursive: true })
    await writeFile(join(outside, 'victim.txt'), 'PERSONAL-FILE-CONTENT')
    __cloudMkAdminCrashAt('rotate:prepared')
    await expect(rotatePass(r.d)).rejects.toThrow('injected crash')
    await rename(join(r.mkDir, 'rotate'), join(r.root, 'rotate-real'))
    await symlink(outside, join(r.mkDir, 'rotate'))
    await finishRotationPass(r.d) // rolls back: `rotate/` is emptied
    expect(readFileSync(join(outside, 'victim.txt'), 'utf8')).toBe('PERSONAL-FILE-CONTENT')
    const gone = await rig()
    const real = join(gone.root, 'real-keydir')
    await rename(gone.mkDir, real)
    await writeFile(join(outside, 'machine.json'), 'PERSONAL-FILE-CONTENT')
    await symlink(outside, gone.mkDir)
    await forgetPass(gone.d)
    expect(readFileSync(join(outside, 'machine.json'), 'utf8')).toBe('PERSONAL-FILE-CONTENT')
    expect(readFileSync(join(outside, 'victim.txt'), 'utf8')).toBe('PERSONAL-FILE-CONTENT')
  })

  test('QA-4 forget never writes through a symlinked cloud-* name in the data dir (the link goes, its target is untouched)', async () => {
    const r = await rig()
    const outside = join(r.root, 'victim2.txt')
    const text = 'PERSONAL-FILE-CONTENT-THAT-IS-LONG-ENOUGH-TO-SHOW-OVERWRITE'
    await writeFile(outside, text)
    await symlink(outside, join(r.data, 'cloud-audit.sealed.prev'))
    await forgetPass(r.d)
    expect(readFileSync(outside, 'utf8')).toBe(text)
    expect(cloudFilesOf(readdirSync(r.data))).toEqual([])
  })

  test('F7 local logout with a vault data-key rotation pending (legacy `<file>.rekey`): the credential does not come back when the rekey finishes', async () => {
    const r = await rig({ files: false })
    const credential = { cloudUrl: 'https://cloud.example.test', machineId: 'm-1', workspaceId: 'w-1', refreshToken: 'rt-TEST-NOT-A-SECRET' }
    await loadOrCreateIdentity(r.store)
    await saveCredential(r.store, credential)
    const legacy = join(r.data, cloudSealedName('credential'))
    expect(existsSync(legacy)).toBe(true) // no machine key: the vault's format holds it
    await writeFile(`${legacy}.rekey`, readFileSync(legacy), { mode: 0o600 }) // a vault rotation staged, not finished
    lockVault()
    expect(await handleCloudOp('cloud-logout', { local: true }, { store: r.store, fetch: dropped })).toMatchObject({ ok: true, outcome: 'removed-locally' })
    const left = readdirSync(r.data).filter(n => n.startsWith('cloud-credential.'))
    await finishRekey([legacy]) // what the next unlock does
    const back = await unlockVault(PASS).then(() => loadCredential(r.store)).catch(() => 'refused')
    expect({ left, back }).toEqual({ left: [], back: null })
  })

  test('F7 the leftover sweep takes only `<file>.*` and `<machine file>.*` of the removed kind: other kinds and look-alikes stay', async () => {
    const r = await rig()
    for (const k of KINDS) await sealToFile(join(r.data, cloudSealedName(k)), `cloud-${k}`, `cloud-${k}`, enc(SECRET(k))) // legacy copies too
    const keep = [
      `${cloudSealedName('identity')}.rekey`, `${cloudMachineSealedName('identity')}.rekey`, `${cloudSealedName('audit')}.prev`,
      `${cloudSealedName('credential')}X`, 'cloud-credential.sealedbak', 'notes-cloud-credential.sealed.txt', `${cloudSealedName('backup')}.rekey`,
    ]
    for (const n of keep) await writeFile(join(r.data, n), 'USER', { mode: 0o600 })
    const gone = ['.rekey', '.prev', '.tmp-123', '.scrub'].flatMap(x => [`${cloudSealedName('credential')}${x}`, `${cloudMachineSealedName('credential')}${x}`])
    for (const n of gone) await writeFile(join(r.data, n), 'STALE', { mode: 0o600 })
    await r.store.remove(cloudSealedName('credential'))
    const now = readdirSync(r.data)
    expect({ kept: keep.filter(n => now.includes(n)), leftover: gone.concat(cloudSealedName('credential'), cloudMachineSealedName('credential')).filter(n => now.includes(n)) }).toEqual({ kept: keep, leftover: [] })
    expect(await readOne(r, 'identity')).toBe(SECRET('identity'))
  })

  test('F7 a machine write sweeps the superseded vault-format file and its leftovers', async () => {
    const r = await rig({ files: false })
    const legacy = cloudSealedName('credential')
    await sealToFile(join(r.data, legacy), 'cloud-credential', 'cloud-credential', enc('OLD'))
    for (const x of ['.rekey', '.prev', '.tmp-9']) await writeFile(join(r.data, `${legacy}${x}`), 'STALE', { mode: 0o600 })
    expect((await r.restart().ready()).state).toBe('os')
    await r.store.write(legacy, 'cloud-credential', enc('NEW'))
    expect(readdirSync(r.data).filter(n => n.startsWith('cloud-credential.sealed'))).toEqual([])
    expect(await readOne(r, 'credential')).toBe('NEW')
  })

  test('M23 forget never reads `rotate/machine.json` through a symlinked `rotate/` (the entry its meta names stays)', async () => {
    const r = await rig()
    const outside = join(r.root, 'outside-meta')
    await mkdir(outside, { recursive: true })
    const planted = 'PLANTED-KID-OF-ANOTHER-KEY'
    r.p.store.set(planted, new Uint8Array(32))
    await writeFile(join(outside, 'machine.json'), JSON.stringify({ kid: planted, wrapper: { type: 'libsecret', createdAt: 'now', params: {} } }))
    await symlink(outside, join(r.mkDir, 'rotate'))
    await forgetPass(r.d)
    expect(r.p.removed).not.toContain(planted)
    expect(r.p.store.has(planted)).toBe(true)
    expect(existsSync(join(outside, 'machine.json'))).toBe(true)
  })

  test('QA-5 mixed protectors (old libsecret, new one-blob): a rollback leaves no orphan blob in the key directory', async () => {
    const r = await rig()
    const spy = { removed: [] as string[] }
    const d: AdminDeps = { ...r.d, get mk() { return r.d.mk }, newKey: dir => createCloudMachineKeyOnDisk({ dir, protectors: () => [blobProtector(dir, spy)] }), protectorsAt: dir => [blobProtector(dir, spy)] }
    __cloudMkAdminCrashAt('rotate:blob')
    await expect(rotatePass(d)).rejects.toThrow('injected crash')
    await finishRotationPass(d)
    r.restart()
    expect(await readAll(r)).toEqual(SECRETS)
    expect(tree(r.mkDir).sort()).toEqual(['machine.json'])
  })

  test('QA-6 rotate then forget: no entry, no file, no directory', async () => {
    const r = await rig({ legacy: true })
    expect(await rotatePass(r.d)).toEqual({ ok: true })
    expect(await forgetPass(r.d)).toEqual({ ok: true })
    expect(r.p.store.size).toBe(0)
    expect(existsSync(r.mkDir)).toBe(false)
    expect(cloudFilesOf(readdirSync(r.data))).toEqual([])
  })

  test('QA-7 a crash during forget, a re-pair, then a second forget: it still leaves nothing', async () => {
    for (const point of ['forget:files', 'forget:stage', 'forget:entry', 'forget:key-files']) {
      const r = await rig()
      __cloudMkAdminCrashAt(point)
      await expect(forgetPass(r.d)).rejects.toThrow('injected crash')
      r.restart()
      await r.d.mk.ready().catch(() => null) // the pairing gesture
      expect(await forgetPass(r.d), point).toMatchObject({ ok: true })
      expect(r.p.store.size, point).toBe(0)
      expect(existsSync(r.mkDir), point).toBe(false)
    }
  })

  test('F8 (R3-B2) sign-out racing the FINISH of a vault rekey (the rename lands at the first listing): the credential does not survive', async () => {
    const r = await rig({ files: false })
    const credential = { cloudUrl: 'https://cloud.example.test', machineId: 'm-1', workspaceId: 'w-1', refreshToken: 'rt-TEST-NOT-A-SECRET' }
    await saveCredential(r.store, credential)
    const legacy = join(r.data, cloudSealedName('credential'))
    await writeFile(legacy + '.rekey', readFileSync(legacy), { mode: 0o600 })
    let fired = false
    const racing: SecretFs = { ...realSecretFs, async readdir(dir: string) {
      if (!fired && dir === r.data && existsSync(legacy + '.rekey')) { fired = true; await rename(legacy + '.rekey', legacy) }
      return realSecretFs.readdir(dir)
    } }
    __resetVaultForTests({ dir: r.vault, scrypt: FAST, lang: 'en', fs: racing })
    try {
      expect(await handleCloudOp('cloud-logout', { local: true }, { store: r.store, fetch: dropped })).toMatchObject({ ok: true })
    } finally { __resetVaultForTests({ dir: r.vault, scrypt: FAST, lang: 'en' }) }
    const left = readdirSync(r.data).filter(n => n.startsWith('cloud-credential.'))
    const back = await unlockVault(PASS).then(() => loadCredential(r.store)).catch(() => 'refused')
    expect({ fired, left, back }).toEqual({ fired: true, left: [], back: null })
  })

  test('M27 a look-alike `cloud-<kind>.sealedbak` survives a machine-format write (the sweep prefix keeps its dot)', async () => {
    const r = await rig({ files: false })
    expect((await r.restart().ready()).state).toBe('os')
    const alike = KINDS.map(k => `${cloudSealedName(k)}bak`)
    for (const n of alike) await writeFile(join(r.data, n), 'USER', { mode: 0o600 })
    for (const k of KINDS) await r.store.write(cloudSealedName(k), `cloud-${k}`, enc(SECRET(k)))
    const now = readdirSync(r.data)
    expect(alike.filter(n => now.includes(n))).toEqual(alike)
    expect(await readAll(r)).toEqual(SECRETS)
  })

  test('R4 a vault rekey prepared during logout --local never brings the credential back', async () => {
    // state D: no keychain, so the credential lives only in the vault-format file (sealed with a 16-hex kid, or the sweep finds nothing)
    const r = await rig({ files: false })
    const mk = createCloudMachineKeyOnDisk({ dir: r.mkDir, protectors: () => [] })
    const store = cloudSealedStore(r.data, () => mk, r.mkDir)
    const legacy = join(r.data, cloudSealedName('credential'))
    const machine = join(r.data, cloudMachineSealedName('credential'))
    const old = { dek: new Uint8Array(randomBytes(32)), kid: 'a0a0a0a0a0a0a0a0' }, next = { dek: new Uint8Array(randomBytes(32)), kid: 'b1b1b1b1b1b1b1b1' }
    await writeFile(legacy, sealToBytes({ dek: old.dek, kid: old.kid, purpose: 'cloud-credential', name: 'cloud-credential', plaintext: enc('{"refreshToken":"rt-TEST-NOT-A-SECRET"}') }), { mode: 0o600 })
    let listed = false, fired = false
    let prep: ReturnType<typeof prepareRekey> | null = null
    const racing: SecretFs = { ...realSecretFs,
      async readdir(dir: string) { if (dir === r.data) listed = true; return realSecretFs.readdir(dir) },
      async lstat(p: string) {
        if (listed && !fired && p === machine) {
          fired = true
          prep = prepareRekey(old, next) // a presence enrolment starting right now, in this same process
          await Promise.race([prep, new Promise(res => setTimeout(res, 300))]) // never waits for a queued prepare forever
        }
        return realSecretFs.lstat(p)
      } }
    __resetVaultForTests({ dir: r.vault, scrypt: FAST, lang: 'en', fs: racing })
    try {
      expect(await handleCloudOp('cloud-logout', { local: true }, { store, fetch: dropped })).toMatchObject({ ok: true })
      const p = await prep!
      if (p.ok) await finishRekey(p.files) // the enrolment commits and finishes
    } finally { __resetVaultForTests({ dir: r.vault, scrypt: FAST, lang: 'en' }) }
    const left = readdirSync(r.data).filter(n => n.startsWith('cloud-credential.'))
    expect({ fired, left }).toEqual({ fired: true, left: [] })
    mk.dispose()
  })

  test('M05 removeEmptyDir leaves a directory that is not empty alone (a stray file, a sub-directory) and removes an empty one', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cloud-rmdir-'))
    const withFile = join(root, 'a'), withDir = join(root, 'b'), empty = join(root, 'c')
    await mkdir(withFile); await writeFile(join(withFile, 'stray'), 'x')
    await mkdir(join(withDir, 'sub'), { recursive: true }); await writeFile(join(withDir, 'sub', 'deep'), 'y')
    await mkdir(empty)
    for (const dir of [withFile, withDir, empty, join(root, 'missing')]) await removeEmptyDir(dir)
    expect(existsSync(join(withFile, 'stray'))).toBe(true)
    expect(existsSync(join(withDir, 'sub', 'deep'))).toBe(true)
    expect(existsSync(empty)).toBe(false)
  })
})

describe('source rules', () => {
  const strip = (f: string) => readFileSync(join(import.meta.dir, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  test('only the rotation makes a key: forget, the host and the ops never call ready() or recreate()', () => {
    for (const f of ['machine-secrets-host.ts', 'boot.ts', '../cloud/ops.ts']) expect(/\.(ready|recreate)\s*\(/.test(strip(f)), f).toBe(false)
    const admin = strip('cloud-machine-admin.ts')
    expect(admin.match(/\.ready\s*\(/g)).toHaveLength(1)
    expect(admin.slice(admin.indexOf('async function forgetNow'), admin.indexOf('export type RotatePhase'))).not.toMatch(/\.(ready|recreate)\s*\(/)
  })
  test('the audit door takes a type and an enum code, never a string of its own', () => {
    const admin = strip('cloud-machine-admin.ts')
    for (const m of admin.matchAll(/d\.audit\(([^)]*)\)/g)) expect(m[1], m[0]).toMatch(/^'cloud\.mk-[a-z]+'(, ('[a-z-]+'|c|e\.code|SKIP_CODE\[[^\]]+\] \?\? '[a-z-]+'))?$/)
  })
})
