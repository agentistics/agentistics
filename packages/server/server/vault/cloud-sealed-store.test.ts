/**
 * CV.6-b S3 — `cloudSealedStore` by kind: identity|credential|audit prefer the Cloud machine key's file
 * (`<purpose>.machine.sealed`); the legacy file (sealed by the vault's data key) is read only when no machine file exists,
 * and only through an open vault; backup|viewers never leave the vault.
 *
 * The matrix: {machine key os / none / unavailable / denied} × {vault open / locked} × {legacy only / new only / both},
 * for reads, and the writes that follow from it. The vault is a REAL passphrase vault (unlocked / locked on demand), the
 * machine key a REAL keyring on a fake OS protector with a scripted behaviour.
 */
import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { initVault, passphraseProtector, VaultRefusalError, type Protector, type UnwrapResult, type WrapperRecord } from '@agentistics/vault'
import { cloudCliIo } from './client'
import { createCloudMachineKeyOnDisk } from './machine-secrets'
import type { CloudMachineKey } from './cloud-machine-key'
import { __resetVaultForTests, lockVault, openFromFile, sealToFile, unlockVault } from './service'
import { realProtectorIo } from './io'
import { cloudSealedStore } from './ops'
import { cloudMachineSealedName, cloudSealedName, rememberDataDir, resolvedDataDir } from '../data-dir'

const FAST = { N: 2 ** 10, r: 8, p: 1 }
const PASS = 'a long test passphrase'
const enc = (s: string) => new TextEncoder().encode(s)
const dec = (b: Uint8Array | null) => (b ? new TextDecoder().decode(b) : null)
const LEGACY = 'TEST-NOT-A-SECRET-legacy'
const NEW = 'TEST-NOT-A-SECRET-machine'
const AGAIN = /connect this computer to the cloud again/i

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
    remove: async () => {},
  }
  return p as unknown as Protector & { store: Map<string, Uint8Array>; b: { probe?: boolean; unwrap?: Unwrap } }
}

type MkState = 'os' | 'none' | 'unavailable' | 'denied' | 'lost'
interface Rig { data: string; mkDir: string; mk: () => CloudMachineKey; store: ReturnType<typeof cloudSealedStore> }

/** A passphrase vault (open), a data dir, and the machine key settled to `state` (for `none`: no protector; the others: created `os`, then the protector changed). */
async function rig(state: MkState): Promise<Rig> {
  const root = await mkdtemp(join(tmpdir(), 'cloud-sealed-store-'))
  const vault = join(root, 'vault'), data = join(root, 'data'), mkDir = join(root, 'cloud-machine')
  await mkdir(data, { recursive: true })
  __resetVaultForTests({ dir: vault, scrypt: FAST, lang: 'en' })
  expect((await initVault(realProtectorIo(), vault, passphraseProtector({ io: realProtectorIo(), vaultDir: vault, passphrase: PASS, params: FAST }))).ok).toBe(true)
  __resetVaultForTests({ dir: vault, scrypt: FAST, lang: 'en' })
  expect((await unlockVault(PASS)).ok).toBe(true)
  const p = fake({ probe: state !== 'none' })
  let mk = createCloudMachineKeyOnDisk({ dir: mkDir, protectors: () => [p] })
  await mk.ready() // creates it when a protector answers; `none` stays none
  // the machine file a settled-os key would have written (so `new only` / `both` cells exist for every state); for `none` it
  // comes from another key — a file of an earlier life of this computer, which this (absent) key cannot open
  {
    const maker = state === 'none' ? createCloudMachineKeyOnDisk({ dir: join(root, 'other-mk'), protectors: () => [fake()] }) : mk
    if (state === 'none') await maker.ready()
    for (const purpose of ['cloud-identity', 'cloud-credential', 'cloud-audit'] as const) {
      const s = await maker.seal(purpose, purpose, enc(NEW)); if (!s.ok) throw new Error('fixture seal')
      await writeFile(join(data, `${purpose}.machine.sealed.fixture`), s.sealed)
    }
    if (state !== 'os' && state !== 'none') {
      mk.dispose()
      p.b.unwrap = state === 'lost' ? 'missing' : state
      if (state === 'lost') p.store.clear()
      mk = createCloudMachineKeyOnDisk({ dir: mkDir, protectors: () => [p] })
      await mk.look()
    }
  }
  const settled = mk.status().state
  expect(settled).toBe(state)
  return { data, mkDir, mk: () => mk, store: cloudSealedStore(data, () => mk) }
}

/** Put a kind's file(s) in place: `legacy` sealed by the open vault, `new` the machine fixture, in 0600. */
async function place(r: Rig, kind: 'identity' | 'credential' | 'audit', what: 'legacy' | 'new' | 'both' | 'none') {
  const purpose = `cloud-${kind}`
  if (what === 'legacy' || what === 'both') await sealToFile(join(r.data, cloudSealedName(kind)), purpose, purpose, enc(LEGACY))
  if (what === 'new' || what === 'both') {
    const fixture = await readFile(join(r.data, `${purpose}.machine.sealed.fixture`))
    const dest = join(r.data, cloudMachineSealedName(kind))
    await writeFile(dest, fixture, { mode: 0o600 }); await chmod(dest, 0o600)
  }
}
const names = async (r: Rig) => (await readdir(r.data)).filter(n => !n.endsWith('.fixture')).sort()

const STATES: MkState[] = ['os', 'none', 'unavailable', 'denied']

// The service is process-global and CI runs every file in one process: leave it on a fresh, empty vault directory, never on
// this file's passphrase vault — the next file's `ensureVaultOpen()` would read `locked` and refuse to seal.
afterAll(async () => { __resetVaultForTests({ dir: join(await mkdtemp(join(tmpdir(), 'cloud-sealed-store-done-')), 'vault') }) })

describe('read — the matrix {machine key} × {vault} × {files}', () => {
  for (const state of STATES) for (const vault of ['open', 'locked'] as const) for (const files of ['legacy', 'new', 'both'] as const) {
    test(`mk ${state} · vault ${vault} · ${files} only`.replace('both only', 'both'), async () => {
      const r = await rig(state)
      await place(r, 'credential', files)
      if (vault === 'locked') lockVault()
      const read = () => r.store.read(cloudSealedName('credential'), 'cloud-credential')
      const expectNeverLegacy = (v: string | null) => expect(v).not.toBe(LEGACY)
      if (files === 'legacy') {
        // the machine key is not consulted; only an open vault gives the value
        if (vault === 'open') expect(dec(await read())).toBe(LEGACY)
        else await expect(read()).rejects.toThrow()
        return
      }
      if (state === 'os') {
        // the machine file wins, with the vault in either state, and the legacy copy beside it is never the answer
        expect(dec(await read())).toBe(NEW)
        return
      }
      // the machine key cannot open its file now: a refusal — never null, never the legacy copy (even with the vault open)
      let got: string | null = 'unset', err: unknown
      try { got = dec(await read()) } catch (e) { err = e }
      expect(err).toBeInstanceOf(Error)
      expect(got).toBe('unset')
      expectNeverLegacy(got)
    })
  }

  test('nothing anywhere reads as absent (null), with the vault open and with it locked', async () => {
    const r = await rig('os')
    expect(await r.store.read(cloudSealedName('audit'), 'cloud-audit')).toBeNull()
    lockVault()
    expect(await r.store.read(cloudSealedName('audit'), 'cloud-audit')).toBeNull()
  })

  test('a machine file readable by group/other is refused as tampered, whatever it holds', async () => {
    const r = await rig('os')
    await place(r, 'identity', 'new')
    await chmod(join(r.data, cloudMachineSealedName('identity')), 0o644)
    await expect(r.store.read(cloudSealedName('identity'), 'cloud-identity')).rejects.toThrow()
  })

  test('backup is read from the legacy file only, even with a machine key `os` and a machine-named file beside it', async () => {
    const r = await rig('os')
    await sealToFile(join(r.data, cloudSealedName('backup')), 'cloud-backup', 'cloud-backup', enc(LEGACY))
    await writeFile(join(r.data, 'cloud-backup.machine.sealed'), await readFile(join(r.data, 'cloud-credential.machine.sealed.fixture')), { mode: 0o600 })
    expect(dec(await r.store.read(cloudSealedName('backup'), 'cloud-backup'))).toBe(LEGACY)
    lockVault()
    await expect(r.store.read(cloudSealedName('backup'), 'cloud-backup')).rejects.toThrow()
  })
})

describe('write', () => {
  for (const kind of ['identity', 'credential', 'audit'] as const) for (const vault of ['open', 'locked'] as const) {
    test(`mk os · vault ${vault} · ${kind}: sealed by the machine key, the legacy copy of that kind removed, the others untouched`, async () => {
      const r = await rig('os')
      await place(r, 'identity', 'legacy'); await place(r, 'credential', 'legacy'); await place(r, 'audit', 'legacy')
      await sealToFile(join(r.data, cloudSealedName('backup')), 'cloud-backup', 'cloud-backup', enc(LEGACY))
      if (vault === 'locked') lockVault()
      await r.store.write(cloudSealedName(kind), `cloud-${kind}`, enc('fresh'))
      const expected = ['identity', 'credential', 'audit'].filter(k => k !== kind).map(k => cloudSealedName(k as 'identity')).concat('cloud-backup.sealed', cloudMachineSealedName(kind)).sort()
      expect(await names(r)).toEqual(expected)
      expect(Buffer.from(await readFile(join(r.data, cloudMachineSealedName(kind)))).includes(Buffer.from('fresh'))).toBe(false)
      expect(dec(await r.store.read(cloudSealedName(kind), `cloud-${kind}`))).toBe('fresh')
    })
  }

  for (const state of ['none', 'unavailable', 'denied'] as const) {
    test(`mk ${state} · no machine file · vault open: the legacy file is written and read back; no machine file appears`, async () => {
      const r = await rig(state)
      await r.store.write(cloudSealedName('credential'), 'cloud-credential', enc('fresh'))
      expect(await names(r)).toEqual([cloudSealedName('credential')])
      expect(dec(await r.store.read(cloudSealedName('credential'), 'cloud-credential'))).toBe('fresh')
    })
    test(`mk ${state} · no machine file · vault locked: the write is refused and nothing is written`, async () => {
      const r = await rig(state)
      lockVault()
      await expect(r.store.write(cloudSealedName('credential'), 'cloud-credential', enc('fresh'))).rejects.toThrow()
      expect(await names(r)).toEqual([])
    })
    test(`mk ${state} · a machine file exists: the write is refused — never split across two keys — and the legacy file is not touched`, async () => {
      const r = await rig(state)
      await place(r, 'credential', 'both')
      await expect(r.store.write(cloudSealedName('credential'), 'cloud-credential', enc('fresh'))).rejects.toThrow()
      const open = await openFromFile(join(r.data, cloudSealedName('credential')), 'cloud-credential', 'cloud-credential')
      expect(open.ok && dec(open.plaintext)).toBe(LEGACY)
    })
  }

  test('backup goes to the vault, with a machine key `os`: no machine file is ever created for it', async () => {
    const r = await rig('os')
    await r.store.write(cloudSealedName('backup'), 'cloud-backup', enc('fresh'))
    expect(await names(r)).toEqual(['cloud-backup.sealed'])
    // viewers is not a machine-key purpose either: it takes the vault's path (which accepts the purpose since 2.265.0), never the machine key
    await r.store.write(cloudSealedName('viewers'), 'cloud-viewers', enc('fresh'))
    expect(await names(r)).toEqual(['cloud-backup.sealed', 'cloud-viewers.sealed'])
    lockVault()
    await expect(r.store.write(cloudSealedName('backup'), 'cloud-backup', enc('x'))).rejects.toThrow()
  })

  test('a failed machine write leaves the legacy file in place (no delete before the new copy exists)', async () => {
    const r = await rig('os')
    await place(r, 'credential', 'legacy')
    // the machine file's own path is a DIRECTORY, so the atomic rename onto it fails: the legacy copy must still be there
    await mkdir(join(r.data, cloudMachineSealedName('credential')))
    await expect(r.store.write(cloudSealedName('credential'), 'cloud-credential', enc('fresh'))).rejects.toThrow()
    // (the atomic writer may leave its own ciphertext-only tmp file behind a failed rename; it is not a secret and not the subject here)
    expect((await names(r)).filter(n => !n.includes('.tmp-'))).toEqual([cloudMachineSealedName('credential'), cloudSealedName('credential')].sort())
    const legacy = await openFromFile(join(r.data, cloudSealedName('credential')), 'cloud-credential', 'cloud-credential')
    expect(legacy.ok && dec(legacy.plaintext)).toBe(LEGACY)
  })
})

describe('a seal that races a ready() (carry-over a)', () => {
  const racing = (inner: CloudMachineKey, refusals: number): CloudMachineKey => {
    let left = refusals
    return {
      ...inner,
      status: () => inner.status(),
      seal: async (purpose, name, plaintext) => (left-- > 0 ? { ok: false, code: 'uninitialized', sentence: 'x' } : inner.seal(purpose, name, plaintext)),
    }
  }

  test('one `uninitialized` refusal, then the key is settled: the write is retried once and lands on the machine key', async () => {
    const r = await rig('os')
    await place(r, 'credential', 'legacy')
    const store = cloudSealedStore(r.data, () => racing(r.mk(), 1))
    await store.write(cloudSealedName('credential'), 'cloud-credential', enc('fresh'))
    expect(await names(r)).toEqual([cloudMachineSealedName('credential')])
    expect(dec(await r.store.read(cloudSealedName('credential'), 'cloud-credential'))).toBe('fresh')
  })

  test('still `uninitialized` after the retry: the write falls back to the legacy file — it is never lost', async () => {
    const r = await rig('os')
    const store = cloudSealedStore(r.data, () => racing(r.mk(), 2))
    await store.write(cloudSealedName('credential'), 'cloud-credential', enc('fresh'))
    expect(await names(r)).toEqual([cloudSealedName('credential')])
    expect(dec(await store.read(cloudSealedName('credential'), 'cloud-credential'))).toBe('fresh')
  })
})

describe('remove', () => {
  test('takes both copies of the kind and nothing else', async () => {
    const r = await rig('os')
    await place(r, 'credential', 'both'); await place(r, 'identity', 'both')
    await r.store.remove(cloudSealedName('credential'))
    expect(await names(r)).toEqual([cloudMachineSealedName('identity'), cloudSealedName('identity')].sort())
    await r.store.remove(cloudSealedName('credential')) // idempotent
  })
})

describe('remove — the audit kind too', () => {
  test('remove(audit) takes the machine copy as well as the legacy one', async () => {
    const r = await rig('os')
    await place(r, 'audit', 'both'); await place(r, 'credential', 'both')
    await r.store.remove(cloudSealedName('audit'))
    expect(await names(r)).toEqual([cloudMachineSealedName('credential'), cloudSealedName('credential')].sort())
  })
  test('remove(audit) with only the machine copy leaves nothing behind', async () => {
    const r = await rig('os')
    await r.store.write(cloudSealedName('audit'), 'cloud-audit', enc('q'))
    expect(await names(r)).toEqual([cloudMachineSealedName('audit')])
    await r.store.remove(cloudSealedName('audit'))
    expect(await names(r)).toEqual([])
  })
})

describe('a background write never creates the machine key (T1)', () => {
  test('a protector that WOULD answer, no key made yet: the write goes to the legacy file and no key appears', async () => {
    const r = await rig('none')
    const root = await mkdtemp(join(tmpdir(), 'cloud-sealed-store-t1-'))
    const mkDir = join(root, 'cloud-machine')
    const mk = createCloudMachineKeyOnDisk({ dir: mkDir, protectors: () => [fake()] }) // never ready()'d
    const store = cloudSealedStore(r.data, () => mk)
    await store.write(cloudSealedName('audit'), 'cloud-audit', enc('q'))
    expect(existsSync(join(mkDir, 'meta.json'))).toBe(false)
    expect(await names(r)).toEqual([cloudSealedName('audit')])
    expect(dec(await store.read(cloudSealedName('audit'), 'cloud-audit'))).toBe('q')
  })
})

describe('copied machine file and file hygiene', () => {
  test('a machine file of ANOTHER key: wrong-machine, never the legacy copy (vault open); a fresh pairing can write over it', async () => {
    const r = await rig('os')
    const other = createCloudMachineKeyOnDisk({ dir: join(r.data, '..', 'other'), protectors: () => [fake()] }); await other.ready()
    const s = await other.seal('cloud-credential', 'cloud-credential', enc('elsewhere')); if (!s.ok) throw new Error('seal')
    await writeFile(join(r.data, cloudMachineSealedName('credential')), s.sealed, { mode: 0o600 })
    await sealToFile(join(r.data, cloudSealedName('credential')), 'cloud-credential', 'cloud-credential', enc(LEGACY))
    const e = await r.store.read(cloudSealedName('credential'), 'cloud-credential').then(() => null, (x: unknown) => x)
    expect(e).toBeInstanceOf(VaultRefusalError)
    expect((e as VaultRefusalError).code).toBe('wrong-machine')
    expect((e as Error).message).not.toContain(r.data)
    await r.store.write(cloudSealedName('credential'), 'cloud-credential', enc('fresh'))
    expect(dec(await r.store.read(cloudSealedName('credential'), 'cloud-credential'))).toBe('fresh')
    expect(await names(r)).toEqual([cloudMachineSealedName('credential')])
  })

  test('legacy only + vault locked: a refusal (never null, never plaintext), naming no absolute path', async () => {
    const r = await rig('os')
    await place(r, 'identity', 'legacy')
    lockVault()
    const e = await r.store.read(cloudSealedName('identity'), 'cloud-identity').then(() => null, (x: unknown) => x)
    expect(e).toBeInstanceOf(VaultRefusalError)
    expect(['locked', 'auto-locked', 'presence-required']).toContain((e as VaultRefusalError).code)
    expect((e as Error).message).not.toContain(r.data)
  })

  test('a tampered (0644) machine file: the sentence names no absolute path', async () => {
    const r = await rig('os')
    await r.store.write(cloudSealedName('identity'), 'cloud-identity', enc('x'))
    await chmod(join(r.data, cloudMachineSealedName('identity')), 0o644)
    const e = await r.store.read(cloudSealedName('identity'), 'cloud-identity').then(() => null, (x: unknown) => x)
    expect((e as VaultRefusalError).code).toBe('tampered')
    expect((e as Error).message).not.toContain(r.data)
    expect((e as Error).message).not.toContain(tmpdir())
  })

  test('the machine file is written 0600 and holds no plaintext, with the vault locked', async () => {
    const r = await rig('os')
    lockVault()
    await r.store.write(cloudSealedName('credential'), 'cloud-credential', enc('PLAINTEXT-MARKER'))
    const file = join(r.data, cloudMachineSealedName('credential'))
    expect((await stat(file)).mode & 0o777).toBe(0o600)
    expect(Buffer.from(await readFile(file)).includes(Buffer.from('PLAINTEXT-MARKER'))).toBe(false)
  })
})

describe('cloudCliIo().paired() sees either place', () => {
  async function inDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
    const was = resolvedDataDir()
    const dir = await mkdtemp(join(tmpdir(), 'cloud-paired-'))
    rememberDataDir(dir)
    try { return await fn(dir) } finally { rememberDataDir(was) }
  }
  test('neither file: not paired', async () => {
    expect(await inDir(() => cloudCliIo().paired())).toBe(false)
  })
  test('only the machine-key file: paired (logout must not say "not signed in")', async () => {
    expect(await inDir(async dir => { await writeFile(join(dir, cloudMachineSealedName('credential')), 'x', { mode: 0o600 }); return cloudCliIo().paired() })).toBe(true)
  })
  test('only the legacy file: paired', async () => {
    expect(await inDir(async dir => { await writeFile(join(dir, cloudSealedName('credential')), 'x', { mode: 0o600 }); return cloudCliIo().paired() })).toBe(true)
  })
  test('a file that cannot be looked at counts as paired', async () => {
    expect(await inDir(async dir => { await mkdir(join(dir, cloudMachineSealedName('credential'))); return cloudCliIo().paired() })).toBe(true)
  })
})

describe('NM7 — the "connect again" sentence belongs to a LOST key only', () => {
  for (const state of ['none', 'unavailable', 'denied'] as const) {
    test(`a refusal while the key is ${state} never tells the person to connect this computer again`, async () => {
      const r = await rig(state)
      await place(r, 'credential', 'new')
      const e = await r.store.read(cloudSealedName('credential'), 'cloud-credential').then(() => null, (x: Error) => x)
      expect(e).toBeInstanceOf(Error)
      expect(e!.message).not.toMatch(AGAIN)
      expect(e!.message.length).toBeGreaterThan(0)
    })
  }
  test('control: a lost key does say it', async () => {
    const r = await rig('lost')
    await place(r, 'credential', 'new')
    const e = await r.store.read(cloudSealedName('credential'), 'cloud-credential').then(() => null, (x: Error) => x)
    expect(e!.message).toMatch(AGAIN)
  })
})
