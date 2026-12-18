import { afterEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  bytes, dpapiProtector, keychainProtector, newDataKey, systemdCredsProtector, text, SECURITY, SYSTEMD_CREDS_PATHS, WSL_INTEROP, WSL_POWERSHELL,
  type Protector, type ProtectorIo, type RunResult, type UnwrapResult, type WrapperRecord,
} from '@agentistics/vault'
import { CLOUD_MK_NAMING, CLOUD_MK_PURPOSES, CLOUD_MK_SERVICE, cloudKeyState, type CloudMachineKey } from './cloud-machine-key'
import { createCloudMachineKeyOnDisk, createMachineSecrets } from './machine-secrets'

const KEY = 'TEST-NOT-A-SECRET-cloud-0123456789'
const pt = () => new TextEncoder().encode(KEY)
const root = async () => mkdtemp(join(tmpdir(), 'cloud-mk-'))
const files = async (dir: string) => (await readdir(dir).catch(() => [] as string[])).sort()

// ── a fake protector with a scripted behaviour (the state table) ──────────────────────────────────────────────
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
const cloudWith = (p: Protector, dir: string): CloudMachineKey => createCloudMachineKeyOnDisk({ dir, protectors: () => [p] })

describe('cloudKeyState (pure)', () => {
  test('every keyring state maps to the Cloud vocabulary; `file` cannot exist here and reads as lost', () => {
    for (const s of ['os', 'none', 'unavailable', 'denied', 'lost', 'unsettled'] as const) expect(cloudKeyState({ state: s })).toBe(s)
    expect(cloudKeyState({ state: 'file' })).toBe('lost')
  })
})

describe('the state table', () => {
  test('before anything looked: unsettled, and look() creates nothing', async () => {
    const dir = join(await root(), 'cm')
    const k = cloudWith(fake(), dir)
    expect(k.status()).toEqual({ state: 'unsettled', available: false })
    expect(await k.look()).toEqual({ state: 'unsettled', available: false })
    expect(await files(dir)).toEqual([])
  })
  test('os: ready() creates it and a restart reopens it with no vault involved', async () => {
    const dir = join(await root(), 'cm'), p = fake()
    const k = cloudWith(p, dir)
    expect(await k.ready()).toEqual({ state: 'os', available: true })
    const s = await k.seal('cloud-credential', 'c', pt()); if (!s.ok) throw new Error('seal')
    expect(Buffer.from(s.sealed).includes(Buffer.from(KEY))).toBe(false)
    k.dispose()
    const again = cloudWith(p, dir)
    expect(await again.look()).toEqual({ state: 'os', available: true })
    const o = await again.open('cloud-credential', 'c', s.sealed)
    expect(o.ok && new TextDecoder().decode(o.plaintext)).toBe(KEY)
    expect(await files(dir)).toEqual(['machine.json'])
  })
  test('none: no protector answers → nothing is created (no machine.key, no meta) and seal refuses', async () => {
    const dir = join(await root(), 'cm')
    const k = cloudWith(fake({ probe: false }), dir)
    expect(await k.ready()).toEqual({ state: 'none', available: false })
    expect(await k.seal('cloud-credential', 'c', pt())).toMatchObject({ ok: false, code: 'uninitialized' })
    expect(await files(dir)).toEqual([])
  })
  test('unavailable: retried, never recreated, meta untouched, nothing set aside', async () => {
    const dir = join(await root(), 'cm'), p = fake()
    await cloudWith(p, dir).ready()
    const before = await readFile(join(dir, 'machine.json'), 'utf8')
    p.b.unwrap = 'unavailable'
    const k = cloudWith(p, dir)
    expect(await k.look()).toEqual({ state: 'unavailable', available: false })
    expect(await k.ready()).toEqual({ state: 'unavailable', available: false })
    expect(await k.seal('cloud-credential', 'c', pt())).toMatchObject({ ok: false })
    expect(await files(dir)).toEqual(['machine.json'])
    expect(await readFile(join(dir, 'machine.json'), 'utf8')).toBe(before)
    p.b.unwrap = 'ok'
    k.dispose()
    expect(await cloudWith(p, dir).look()).toEqual({ state: 'os', available: true }) // it comes back by itself
  })
  test('denied is NOT lost: same handling as unavailable, no `.lost-` file, the meta stays', async () => {
    const dir = join(await root(), 'cm'), p = fake()
    await cloudWith(p, dir).ready()
    p.b.unwrap = 'denied'
    const k = cloudWith(p, dir)
    expect(await k.ready()).toEqual({ state: 'denied', available: false })
    expect(await k.seal('cloud-credential', 'c', pt())).toMatchObject({ ok: false })
    expect(await k.recreate()).toEqual({ state: 'denied', available: false }) // not even the gesture replaces a key that is merely refused
    expect((await files(dir)).filter(f => f.includes('lost'))).toEqual([])
    expect(await files(dir)).toEqual(['machine.json'])
  })
  test('lost: the protector says there is no such key; nothing recreated by seal or ready, only by the gesture', async () => {
    const dir = join(await root(), 'cm'), p = fake()
    await cloudWith(p, dir).ready()
    p.store.clear() // keychain wiped
    const k = cloudWith(p, dir)
    expect(await k.ready()).toEqual({ state: 'lost', available: false })
    expect(await k.seal('cloud-credential', 'c', pt())).toMatchObject({ ok: false, code: 'protector-lost' })
    expect(await k.ready()).toEqual({ state: 'lost', available: false })
    expect(await files(dir)).toEqual(['machine.json']) // no `.lost-` set aside by a plain seal/ready
    expect(await k.recreate()).toEqual({ state: 'os', available: true }) // the gesture
    expect((await files(dir)).some(f => f.startsWith('machine.json.lost-'))).toBe(true)
  })
})

describe('purposes', () => {
  test('exactly identity, credential and audit are accepted', async () => {
    expect([...CLOUD_MK_PURPOSES]).toEqual(['cloud-identity', 'cloud-credential', 'cloud-audit'])
    const k = cloudWith(fake(), join(await root(), 'cm'))
    await k.ready()
    for (const p of CLOUD_MK_PURPOSES) {
      const s = await k.seal(p, 'n', pt()); if (!s.ok) throw new Error('seal ' + p)
      expect((await k.open(p, 'n', s.sealed)).ok).toBe(true)
    }
  })
  test("'cloud-backup', 'cloud-viewers', an engine purpose and junk are refused before crypto, writing nothing", async () => {
    const dir = join(await root(), 'cm')
    const k = cloudWith(fake(), dir)
    for (const p of ['cloud-backup', 'cloud-viewers', 'engine/provider-key', 'cloud-', '', 'CLOUD-IDENTITY']) {
      expect(await k.seal(p as never, 'n', pt())).toMatchObject({ ok: false, code: 'purpose' })
      expect(await k.open(p as never, 'n', new Uint8Array(64))).toMatchObject({ ok: false, code: 'purpose' })
    }
    expect(await files(dir)).toEqual([]) // refused BEFORE a key was even created
  })
  test('a blob sealed for one purpose does not open as another', async () => {
    const k = cloudWith(fake(), join(await root(), 'cm'))
    await k.ready()
    const s = await k.seal('cloud-identity', 'n', pt()); if (!s.ok) throw new Error('seal')
    expect((await k.open('cloud-credential', 'n', s.sealed)).ok).toBe(false)
    expect((await k.open('cloud-identity', 'other-name', s.sealed)).ok).toBe(false)
  })
})

describe('an engine meta copied into the cloud directory', () => {
  test('is lost (a different `use`), is never adopted, and is not replaced by a plain seal', async () => {
    const base = await root(), engineDir = join(base, 'machine'), cloudDir = join(base, 'cloud-machine')
    const p = fake()
    const engine = createMachineSecrets({ dir: engineDir, protectors: () => [p], machineId: () => null })
    expect((await engine.ready()).available).toBe(true)
    await mkdir(cloudDir, { recursive: true })
    await writeFile(join(cloudDir, 'machine.json'), await readFile(join(engineDir, 'machine.json'))) // same kid, same wrapper: the protector WOULD open it
    const k = cloudWith(p, cloudDir)
    expect(await k.ready()).toEqual({ state: 'lost', available: false })
    expect(await k.seal('cloud-credential', 'c', pt())).toMatchObject({ ok: false, code: 'protector-lost' })
    expect(await files(cloudDir)).toEqual(['machine.json'])
  })
  test('a meta of the weaker `file` strength copied here is lost, and machine.key is never read', async () => {
    const base = await root(), engineDir = join(base, 'machine'), cloudDir = join(base, 'cloud-machine')
    const weak = createMachineSecrets({ dir: engineDir, protectors: () => [], machineId: () => 'abcdef0123456789abcdef' })
    expect((await weak.ready()).strength).toBe('file')
    await mkdir(cloudDir, { recursive: true })
    for (const f of ['machine.json', 'machine.key']) await writeFile(join(cloudDir, f), await readFile(join(engineDir, f)))
    expect(await cloudWith(fake({ probe: false }), cloudDir).look()).toEqual({ state: 'lost', available: false })
  })
  test('the other way: a cloud meta copied into the engine directory is lost to the engine', async () => {
    const base = await root(), engineDir = join(base, 'machine'), cloudDir = join(base, 'cloud-machine')
    const p = fake()
    await cloudWith(p, cloudDir).ready()
    await mkdir(engineDir, { recursive: true })
    await writeFile(join(engineDir, 'machine.json'), await readFile(join(cloudDir, 'machine.json')))
    const engine = createMachineSecrets({ dir: engineDir, protectors: () => [p], machineId: () => null })
    expect((await engine.ready()).available).toBe(false)
  })
})

describe('the vault is never consulted', () => {
  test('the module neither imports nor calls anything about the vault being open', async () => {
    const src = (await readFile(join(import.meta.dir, 'cloud-machine-key.ts'), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    expect(src).not.toMatch(/vaultIsOpen|ensureVaultOpen|isOpen|_opened|vaultStatus/)
  })
  test('with no vault open anywhere the key still settles to `os` (the default state of a test process)', async () => {
    const { vaultIsOpen, __resetVaultForTests } = await import('./service')
    // the hook runs many files in one process and another may leave the vault open: the key must settle to `os` either way
    const dir = join(await root(), 'cm')
    expect((await cloudWith(fake(), dir).ready()).state).toBe('os')
    __resetVaultForTests()
    expect(vaultIsOpen()).toBe(false)
    expect((await cloudWith(fake(), join(await root(), 'cm2')).ready()).state).toBe('os')
  })
})

// ── the REAL adapters on a fake machine: keychain, DPAPI, systemd-creds ──────────────────────────────────────
interface Machine {
  io: ProtectorIo
  /** `service\0account` → hex, the fake login keychain. */
  keychain: Map<string, string>
  /** every file the adapters wrote, by path. */
  fs: Map<string, Uint8Array>
  /** every argv the adapters used, and every stdin, for the "no secret in argv" check. */
  runs: Array<{ cmd: string; args: readonly string[]; stdin: string }>
}
const ok = (stdout = ''): RunResult => ({ code: 0, stdout: bytes(stdout), stderr: '' })
const fail = (stderr: string, code = 1): RunResult => ({ code, stdout: new Uint8Array(), stderr })

function machine(): Machine {
  const keychain = new Map<string, string>(), fs = new Map<string, Uint8Array>(), runs: Machine['runs'] = []
  const secrets = new Set<string>()
  const io: ProtectorIo = {
    async run(cmd, args, stdin) {
      const s = stdin ? text(stdin) : ''
      for (const tok of s.split(/[\s\n"]+/).filter(t => /^[0-9a-f]{32,}$/.test(t))) secrets.add(tok)
      for (const a of args) for (const sec of secrets) if (a.includes(sec)) throw new Error(`SECRET IN ARGV: ${cmd}`)
      runs.push({ cmd, args, stdin: s })
      if (cmd === SECURITY) {
        if (args[0] === '-i') {
          const m = /add-generic-password -U -s (\S+) -a (\S+) -l "[^"]*" -w ([0-9a-f]+)/.exec(s)
          if (!m) return fail('bad command')
          keychain.set(`${m[1]}\0${m[2]}`, m[3]!); return ok()
        }
        const get = (f: string) => args[args.indexOf(f) + 1]!
        if (args[0] === 'find-generic-password') {
          const v = keychain.get(`${get('-s')}\0${get('-a')}`)
          return v ? ok(v) : fail('security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.', 44)
        }
        if (args[0] === 'delete-generic-password') { keychain.delete(`${get('-s')}\0${get('-a')}`); return ok() }
      }
      if (cmd === WSL_POWERSHELL) { // a fake DPAPI: the blob carries the entropy it was protected with
        const [verb, ent, data] = s.split('\n')
        if (verb === 'protect') return ok(Buffer.from(`${ent}|${data}`).toString('base64'))
        const [e, d] = Buffer.from(data!, 'base64').toString().split('|')
        return e === ent ? ok(d!) : fail('DPAPI-ERROR System.Security.Cryptography.CryptographicException', 3)
      }
      if (SYSTEMD_CREDS_PATHS.includes(cmd as never)) {
        if (args[0] === 'has-tpm2') return ok('yes\n')
        const name = args.find(a => a.startsWith('--name='))!
        if (args[0] === 'encrypt') return ok(`${name}|${s}`)
        const [n, d] = s.split('|')
        return n === name ? ok(d!) : fail('Credential name does not match', 1)
      }
      return fail('unexpected ' + cmd)
    },
    readFile: async p => fs.get(p) ?? null,
    writeFile: async (p, d) => { fs.set(p, d) },
    removeFile: async p => { fs.delete(p) },
    createExclusive: async (p, d) => { if (fs.has(p)) return false; fs.set(p, d); return true },
    firstExisting: async c => c.find(x => [SECURITY, WSL_INTEROP, WSL_POWERSHELL, ...SYSTEMD_CREDS_PATHS].includes(x)) ?? null,
    which: async () => null,
  }
  return { io, keychain, fs, runs }
}

type Kind = 'keychain' | 'dpapi' | 'systemd-creds'
/** The real adapter of `kind`, rooted in `dir` and named by `naming` — what `machineProtectorCandidates(dir, naming)` builds. */
const adapter = (kind: Kind, m: Machine, dir: string, naming?: { service?: string; label?: string }): Protector =>
  kind === 'keychain' ? keychainProtector(m.io, naming)
  : kind === 'dpapi' ? dpapiProtector({ io: m.io, vaultDir: dir, wsl: true, naming })
  : systemdCredsProtector(m.io, dir, naming)

describe.each(['keychain', 'dpapi', 'systemd-creds'] as const)('engine and cloud instances on one machine: %s', kind => {
  const both = async () => {
    const m = machine(), base = await root()
    const engineDir = join(base, 'machine'), cloudDir = join(base, 'cloud-machine')
    const engine = createMachineSecrets({ dir: engineDir, protectors: () => [adapter(kind, m, engineDir)], machineId: () => null, retryMs: [] })
    const cloud = createCloudMachineKeyOnDisk({ dir: cloudDir, protectors: (naming, dir) => [adapter(kind, m, dir, naming)], retryMs: [] })
    return { m, engine, cloud, engineDir, cloudDir }
  }
  test('each creates its own key; neither overwrites the other; both keep opening across a restart', async () => {
    const { m, engine, cloud, engineDir, cloudDir } = await both()
    expect((await engine.ready()).strength).toBe('os')
    expect(await cloud.ready()).toEqual({ state: 'os', available: true })
    const e = await engine.seal('engine/provider-key', 'k', pt()); if (!e.ok) throw new Error('engine seal')
    const c = await cloud.seal('cloud-credential', 'k', pt()); if (!c.ok) throw new Error('cloud seal')
    // a protector's own files live under the instance's directory and nowhere else
    const paths = [...m.fs.keys()]
    for (const f of paths) expect(f.startsWith(engineDir + '/') || f.startsWith(cloudDir + '/')).toBe(true)
    if (kind !== 'keychain') {
      expect(paths.filter(f => f.startsWith(engineDir + '/')).length).toBe(1)
      expect(paths.filter(f => f.startsWith(cloudDir + '/')).length).toBe(1)
    } else {
      // two distinct keychain entries: one per service
      expect([...m.keychain.keys()].map(k => k.split('\0')[0]).sort()).toEqual(['agentistics-cloud-machine', 'agentistics-vault'])
    }
    // fresh instances (a restart) open their own blobs
    const m2engine = createMachineSecrets({ dir: engineDir, protectors: () => [adapter(kind, m, engineDir)], machineId: () => null, retryMs: [] })
    const m2cloud = createCloudMachineKeyOnDisk({ dir: cloudDir, protectors: (naming, dir) => [adapter(kind, m, dir, naming)], retryMs: [] })
    expect((await m2engine.open('engine/provider-key', 'k', e.sealed)).ok).toBe(true)
    expect((await m2cloud.open('cloud-credential', 'k', c.sealed)).ok).toBe(true)
    // …and never each other's
    expect((await m2engine.open('engine/provider-key', 'k', c.sealed)).ok).toBe(false)
    expect((await m2cloud.open('cloud-credential', 'k', e.sealed)).ok).toBe(false)
  })
  test('the cloud wrap does not overwrite the engine blob, and the engine blob is byte-identical after both ran', async () => {
    const { m, engine, cloud, engineDir } = await both()
    await engine.ready()
    const snapshot = new Map([...m.fs].map(([k, v]) => [k, Buffer.from(v).toString('hex')]))
    const keychainBefore = new Map(m.keychain)
    await cloud.ready()
    for (const [p, hex] of snapshot) expect(Buffer.from(m.fs.get(p)!).toString('hex')).toBe(hex)
    for (const [k, v] of keychainBefore) expect(m.keychain.get(k)).toBe(v)
    if (kind !== 'keychain') expect([...m.fs.keys()].some(f => f.startsWith(engineDir + '/'))).toBe(true)
  })
  test('the engine protector cannot unwrap the cloud entry, nor the cloud protector the engine one (same kid, entries swapped)', async () => {
    const m = machine(), base = await root()
    const engineDir = join(base, 'machine'), cloudDir = join(base, 'cloud-machine')
    const { dek, kid } = newDataKey()
    const eng = adapter(kind, m, engineDir), cld = adapter(kind, m, cloudDir, CLOUD_MK_NAMING)
    const we = await eng.wrap(dek, kid), wc = await cld.wrap(dek, kid)
    expect(we.ok && wc.ok).toBe(true)
    if (kind === 'keychain') {
      // same account (kid), two services: each lookup finds its own entry only
      expect(m.keychain.size).toBe(2)
      m.keychain.delete(`agentistics-vault\0${kid}`)
      expect((await eng.unwrap((we as { record: WrapperRecord }).record, kid)).ok).toBe(false)
      expect((await cld.unwrap((wc as { record: WrapperRecord }).record, kid)).ok).toBe(true)
    } else {
      // swap the two blob files: each protector now reads the other's blob and must refuse it (the entropy / name carries the service)
      const [a, b] = [...m.fs.keys()].filter(f => f.startsWith(engineDir + '/') || f.startsWith(cloudDir + '/'))
      const tmp = m.fs.get(a!)!; m.fs.set(a!, m.fs.get(b!)!); m.fs.set(b!, tmp)
      expect((await eng.unwrap((we as { record: WrapperRecord }).record, kid)).ok).toBe(false)
      expect((await cld.unwrap((wc as { record: WrapperRecord }).record, kid)).ok).toBe(false)
    }
  })
  test('probe and wrap keep every secret and every test value off the argv', async () => {
    const { m, cloud } = await both()
    await cloud.ready()
    const k = await cloud.seal('cloud-audit', 'a', pt()); expect(k.ok).toBe(true)
    // `machine()` throws SECRET IN ARGV on any hex token of a prior stdin that shows up in an argv; and the cloud service name is the only naming in argv
    for (const r of m.runs) for (const a of r.args) expect(a).not.toMatch(/[0-9a-f]{32,}/)
  })
})

describe('the keychain lookup and the DPAPI entropy carry the service (Q4, Q6)', () => {
  test('Q4: a keychain entry written under the cloud service is found only by a lookup that names that service', async () => {
    const m = machine(), { dek, kid } = newDataKey()
    const cld = keychainProtector(m.io, CLOUD_MK_NAMING), vault = keychainProtector(m.io)
    expect((await cld.wrap(dek, kid)).ok).toBe(true)
    expect((await vault.wrap(newDataKey().dek, kid)).ok).toBe(true) // the vault's entry, same account
    const r = await cld.unwrap({ type: 'keychain', createdAt: 'x' }, kid)
    expect(r.ok && Buffer.from(r.dek).toString('hex')).toBe(Buffer.from(dek).toString('hex'))
    const lookup = m.runs.filter(x => x.args[0] === 'find-generic-password').at(-1)!
    expect(lookup.args).toContain(CLOUD_MK_SERVICE)
    expect(lookup.args).not.toContain('agentistics-vault')
    // and the vault's lookup returns the VAULT's key, not the cloud's
    const v = await vault.unwrap({ type: 'keychain', createdAt: 'x' }, kid)
    expect(v.ok && Buffer.from(v.dek).toString('hex')).not.toBe(Buffer.from(dek).toString('hex'))
  })
  test('Q4: with only the vault entry present, the cloud lookup finds nothing (never the vault key)', async () => {
    const m = machine(), { dek, kid } = newDataKey()
    expect((await keychainProtector(m.io).wrap(dek, kid)).ok).toBe(true)
    expect(await keychainProtector(m.io, CLOUD_MK_NAMING).unwrap({ type: 'keychain', createdAt: 'x' }, kid)).toMatchObject({ ok: false, kind: 'missing' })
  })
  test('Q6: a DPAPI blob protected for the vault does not unprotect under the cloud entropy, and vice versa', async () => {
    const m = machine(), { dek, kid } = newDataKey()
    const vault = dpapiProtector({ io: m.io, vaultDir: '/v/a', wsl: true })
    const cloud = dpapiProtector({ io: m.io, vaultDir: '/v/b', wsl: true, naming: CLOUD_MK_NAMING })
    expect((await vault.wrap(dek, kid)).ok && (await cloud.wrap(dek, kid)).ok).toBe(true)
    const stdins = m.runs.map(r => r.stdin.split('\n')[1])
    expect(stdins).toContain(Buffer.from(`${CLOUD_MK_SERVICE}/v1/${kid}`).toString('base64'))
    expect(stdins).toContain(Buffer.from(`agentistics-vault/v1/${kid}`).toString('base64'))
    // copy each blob into the other's directory: the entropy refuses it
    m.fs.set('/v/b/dek.dpapi', m.fs.get('/v/a/dek.dpapi')!)
    expect(await cloud.unwrap({ type: 'dpapi', createdAt: 'x' }, kid)).toMatchObject({ ok: false, kind: 'missing' })
    m.fs.set('/v/a/dek.dpapi', (await (async () => { const w = dpapiProtector({ io: m.io, vaultDir: '/v/c', wsl: true, naming: CLOUD_MK_NAMING }); await w.wrap(dek, kid); return m.fs.get('/v/c/dek.dpapi')! })()))
    expect(await vault.unwrap({ type: 'dpapi', createdAt: 'x' }, kid)).toMatchObject({ ok: false, kind: 'missing' })
  })
})

describe('the same-directory trap', () => {
  test('a cloud instance whose factory ignores the directory it is handed would be caught: the host factory roots every protector in the instance dir', async () => {
    const m = machine(), base = await root()
    const cloudDir = join(base, 'cloud-machine')
    const seen: string[] = []
    const cloud = createCloudMachineKeyOnDisk({ dir: cloudDir, protectors: (naming, dir) => { seen.push(dir); return [adapter('dpapi', m, dir, naming)] }, retryMs: [] })
    await cloud.ready()
    expect(seen.length).toBeGreaterThan(0)
    for (const d of seen) expect(d).toBe(cloudDir)
    expect([...m.fs.keys()].every(f => f.startsWith(cloudDir + '/'))).toBe(true)
  })
})

describe('the engine keeps its pre-existing names byte for byte (an old engine key still opens)', () => {
  // A meta and a protector entry exactly as the code BEFORE the keyring wrote them: no `use` field, the vault's own service.
  const PRE_S1_ENGINE_META = (kid: string) => JSON.stringify({ v: 1, kid, createdAt: '2026-11-20T00:00:00.000Z', strength: 'os', wrapper: { type: 'keychain', createdAt: '2026-11-20T00:00:00.000Z', params: { service: 'agentistics-vault' } }, protectorLabel: 'the macOS Keychain' }, null, 2) + '\n'
  test('keychain: an old engine key, held under service agentistics-vault, opens and is looked up by that service', async () => {
    const m = machine(), base = await root(), dir = join(base, 'machine')
    const { dek, kid } = newDataKey()
    // seal something with the key, through a keyring that holds it, then recreate the on-disk state the old code left
    const writer = createMachineSecrets({ dir, protectors: () => [keychainProtector(m.io)], machineId: () => null })
    await writer.ready()
    const { readdir: ls } = await import('node:fs/promises')
    const meta = JSON.parse(await readFile(join(dir, 'machine.json'), 'utf8'))
    const s = await writer.seal('engine/provider-key', 'k', pt()); if (!s.ok) throw new Error('seal')
    const old = { ...meta }; delete old.use
    await writeFile(join(dir, 'machine.json'), PRE_S1_ENGINE_META(old.kid))
    expect(old.kid).not.toBe(kid)
    expect([...m.keychain.keys()]).toEqual([`agentistics-vault\0${old.kid}`])
    const reopened = createMachineSecrets({ dir, protectors: () => [keychainProtector(m.io)], machineId: () => null })
    const o = await reopened.open('engine/provider-key', 'k', s.sealed)
    expect(o.ok && new TextDecoder().decode(o.plaintext)).toBe(KEY)
    expect((await ls(dir)).filter(f => f.includes('lost'))).toEqual([])
  })
  test('the default names are the vault ones: service, DPAPI entropy and systemd credential name', async () => {
    const m = machine(), { dek, kid } = newDataKey()
    await keychainProtector(m.io).wrap(dek, kid)
    expect(m.keychain.has(`agentistics-vault\0${kid}`)).toBe(true)
    await dpapiProtector({ io: m.io, vaultDir: '/v', wsl: true }).wrap(dek, kid)
    expect(m.runs.at(-1)!.stdin.split('\n')[1]).toBe(Buffer.from(`agentistics-vault/v1/${kid}`).toString('base64'))
    await systemdCredsProtector(m.io, '/v').wrap(dek, kid)
    expect(m.runs.at(-1)!.args).toContain(`--name=agentistics-vault-${kid}`)
  })
})

describe('creation is the gesture of ready(), never of seal() (r2 M1)', () => {
  test('seal() on a machine with no key creates nothing and refuses `uninitialized`', async () => {
    const dir = join(await root(), 'cm'), p = fake()
    const k = cloudWith(p, dir)
    expect(await k.seal('cloud-audit', 'a', pt())).toMatchObject({ ok: false, code: 'uninitialized' })
    expect(await files(dir)).toEqual([])
    expect(p.store.size).toBe(0)
    expect((await k.ready()).state).toBe('os') // only ready() creates
    expect((await k.seal('cloud-audit', 'a', pt())).ok).toBe(true)
  })
  test('`none` + a protector that comes back: seal() and look() stay `none`; only ready() moves it to `os`', async () => {
    const dir = join(await root(), 'cm'), p = fake({ probe: false })
    const k = cloudWith(p, dir)
    expect((await k.ready()).state).toBe('none')
    p.b.probe = true // the protector answers now
    for (let i = 0; i < 3; i++) expect(await k.seal('cloud-audit', 'a', pt())).toMatchObject({ ok: false, code: 'uninitialized' })
    expect(await files(dir)).toEqual([])
    expect(p.store.size).toBe(0)
    expect((await k.ready()).state).toBe('os')
  })
  test('seal() never re-probes the protectors while the answer is `none`', async () => {
    const p = fake({ probe: false }); let probes = 0
    const orig = p.probe; p.probe = async () => { probes++; return orig() }
    const k = cloudWith(p, join(await root(), 'cm'))
    await k.ready(); const after = probes
    for (let i = 0; i < 5; i++) await k.seal('cloud-audit', 'a', pt())
    expect(probes).toBe(after)
  })
})

describe('`none` is stable (r2 B2) and recreate() never creates out of nothing (r2 B3)', () => {
  test('after ready() → none, look(), recreate() and seal() all keep saying none, never unsettled', async () => {
    const k = cloudWith(fake({ probe: false }), join(await root(), 'cm'))
    expect((await k.ready()).state).toBe('none')
    expect((await k.look()).state).toBe('none')
    expect((await k.recreate()).state).toBe('none')
    await k.seal('cloud-audit', 'a', pt())
    expect(k.status()).toEqual({ state: 'none', available: false })
  })
  test('recreate() on an unsettled or `none` machine creates no key and sets nothing aside', async () => {
    for (const probe of [true, false]) {
      const dir = join(await root(), 'cm'), p = fake({ probe })
      const k = cloudWith(p, dir)
      if (!probe) await k.ready()
      const s = await k.recreate()
      expect(s.state).toBe(probe ? 'unsettled' : 'none')
      expect(await files(dir)).toEqual([])
      expect(p.store.size).toBe(0)
    }
  })
})

describe('recreate() sets the protector blobs aside too (r2 B1)', () => {
  test('dek.dpapi / dek.cred next to a lost meta are renamed `.lost-<t>`, never overwritten or deleted', async () => {
    const dir = join(await root(), 'cm'), p = fake()
    await cloudWith(p, dir).ready()
    const meta = JSON.parse(await readFile(join(dir, 'machine.json'), 'utf8'))
    await writeFile(join(dir, 'machine.json'), JSON.stringify({ ...meta, use: 'engine' })) // not this instance's: lost
    await writeFile(join(dir, 'dek.dpapi'), 'OLD-DPAPI-BLOB'); await writeFile(join(dir, 'dek.cred'), 'OLD-CRED-BLOB')
    const k = cloudWith(p, dir)
    expect((await k.ready()).state).toBe('lost')
    expect(await files(dir)).toEqual(['dek.cred', 'dek.dpapi', 'machine.json']) // a plain ready() set nothing aside
    expect((await k.recreate()).state).toBe('os')
    const f = await files(dir)
    for (const n of ['dek.dpapi', 'dek.cred', 'machine.json']) expect(f.filter(x => x.startsWith(n + '.lost-')).length).toBe(1)
    expect(f.includes('dek.dpapi')).toBe(false) // the old blob is not where a new wrap would overwrite it
    const old = f.find(x => x.startsWith('dek.dpapi.lost-'))!
    expect(await readFile(join(dir, old), 'utf8')).toBe('OLD-DPAPI-BLOB')
  })
})

describe('the lost refusal is the Cloud\'s own sentence (r2 B5)', () => {
  test('seal and open on a lost key say reconnect, in both languages, never "store the key again"', async () => {
    for (const lang of ['en', 'pt'] as const) {
      const dir = join(await root(), 'cm'), p = fake()
      await cloudWith(p, dir).ready()
      p.store.clear()
      const k = createCloudMachineKeyOnDisk({ dir, protectors: () => [p], lang: () => lang })
      const s = await k.seal('cloud-audit', 'a', pt()), o = await k.open('cloud-audit', 'a', new Uint8Array(64))
      for (const r of [s, o]) {
        expect(r).toMatchObject({ ok: false, code: 'protector-lost' })
        const sentence = (r as { sentence: string }).sentence
        expect(sentence).not.toMatch(/Store the key again|Guarde a chave de novo/)
        expect(sentence).toMatch(lang === 'en' ? /Connect this computer to the Cloud again/ : /Conecte este computador à Cloud de novo/)
      }
    }
  })
  test('the engine keeps its sentence', async () => {
    const dir = join(await root(), 'machine'), p = fake()
    await createMachineSecrets({ dir, protectors: () => [p], machineId: () => null }).ready()
    p.store.clear()
    const e = createMachineSecrets({ dir, protectors: () => [p], machineId: () => null })
    expect(await e.open('engine/provider-key', 'k', new Uint8Array(64))).toMatchObject({ ok: false, sentence: expect.stringContaining('Store the key again') })
  })
})

describe('vault, engine and Cloud each get a DISTINCT protector (r2 B4)', () => {
  test('a collision between the instances would show: each protector holds only its own kid', async () => {
    const base = await root()
    const forVault = fake(), forEngine = fake(), forCloud = fake()
    const engine = createMachineSecrets({ dir: join(base, 'machine'), protectors: () => [forEngine], machineId: () => null })
    const cloud = createCloudMachineKeyOnDisk({ dir: join(base, 'cloud-machine'), protectors: () => [forCloud] })
    // a third keyring stands for the vault's own: it IS handed forVault, so the assertions below are about real traffic
    const vaultLike = createMachineSecrets({ dir: join(base, 'vault-like'), protectors: () => [forVault], machineId: () => null })
    await engine.ready(); await cloud.ready(); await vaultLike.ready()
    const kidOf = async (d: string) => JSON.parse(await readFile(join(base, d, 'machine.json'), 'utf8')).kid as string
    const engineKid = await kidOf('machine'), cloudKid = await kidOf('cloud-machine'), vaultKid = await kidOf('vault-like')
    expect([...forEngine.store.keys()]).toEqual([engineKid])
    expect([...forCloud.store.keys()]).toEqual([cloudKid])
    expect([...forVault.store.keys()]).toEqual([vaultKid]) // neither the engine's nor the Cloud's kid ever reached it
    expect(new Set([engineKid, cloudKid, vaultKid]).size).toBe(3)
  })
})

describe('the host wiring (machine-secrets-host.ts), real adapters on a fake machine (r2 M2)', () => {
  const saved = { smoke: process.env.AGENTISTICS_VAULT_SMOKE, wsl: process.env.WSL_DISTRO_NAME }
  afterEach(async () => {
    if (saved.smoke === undefined) delete process.env.AGENTISTICS_VAULT_SMOKE; else process.env.AGENTISTICS_VAULT_SMOKE = saved.smoke
    if (saved.wsl === undefined) delete process.env.WSL_DISTRO_NAME; else process.env.WSL_DISTRO_NAME = saved.wsl
    const { __resetVaultForTests } = await import('./service')
    __resetVaultForTests({ dir: await root() })
  })
  test.if(process.platform === 'linux')('cloudMachineKey() roots DPAPI under <vault>/cloud-machine with the Cloud entropy; the vault blob and the engine blob stay byte-identical', async () => {
    const m = machine(), vault = await root()
    const svc = await import('./service')
    svc.__resetVaultForTests({ dir: vault, io: m.io })
    process.env.AGENTISTICS_VAULT_SMOKE = '1'; process.env.WSL_DISTRO_NAME = 'cv6b'
    const sentinel = bytes('VAULT-DPAPI-BLOB-SENTINEL\n')
    m.fs.set(join(vault, 'dek.dpapi'), sentinel)
    const host = await import('./machine-secrets-host')
    expect((await host.engineMachineSecrets().ready()).strength).toBe('os')
    const engBlob = Buffer.from(m.fs.get(join(vault, 'machine', 'dek.dpapi'))!).toString('hex')
    expect(await host.cloudMachineKey().ready()).toEqual({ state: 'os', available: true })
    expect(m.fs.has(join(vault, 'cloud-machine', 'dek.dpapi'))).toBe(true)
    expect(Buffer.from(m.fs.get(join(vault, 'dek.dpapi'))!).toString()).toBe(Buffer.from(sentinel).toString())
    expect(Buffer.from(m.fs.get(join(vault, 'machine', 'dek.dpapi'))!).toString('hex')).toBe(engBlob)
    const cloudKid = JSON.parse(await readFile(join(vault, 'cloud-machine', 'machine.json'), 'utf8')).kid
    const entropies = m.runs.filter(r => r.cmd === WSL_POWERSHELL && r.stdin.startsWith('protect')).map(r => Buffer.from(r.stdin.split('\n')[1]!, 'base64').toString())
    expect(entropies).toContain(`${CLOUD_MK_SERVICE}/v1/${cloudKid}`) // the Cloud's naming reached the adapter
    expect(entropies.filter(e => e.startsWith(CLOUD_MK_SERVICE)).length).toBeGreaterThan(0)
    expect(entropies.filter(e => e.startsWith('agentistics-vault/v1/')).length).toBeGreaterThan(0) // the engine's own, under the vault naming
    for (const f of m.fs.keys()) expect(f === join(vault, 'dek.dpapi') || f.startsWith(join(vault, 'machine') + '/') || f.startsWith(join(vault, 'cloud-machine') + '/')).toBe(true)
    const cm = JSON.parse(await readFile(join(vault, 'cloud-machine', 'machine.json'), 'utf8'))
    expect(cm.use).toBe('cloud'); expect(cm.strength).toBe('os')
  })
})

describe('where the instance lives', () => {
  test('its directory is its own, never the engine\'s `machine` nor the vault directory itself', async () => {
    const { CLOUD_MK_DIR } = await import('./cloud-machine-key')
    expect(CLOUD_MK_DIR).toBe('cloud-machine')
    expect(CLOUD_MK_DIR).not.toBe('machine')
  })
})

describe('ready() while a non-creating settle is in flight still creates (r3 R1)', () => {
  test('seal() + ready() and look() + ready() started together end in `os` with the key created', async () => {
    for (const first of ['seal', 'look'] as const) {
      const dir = join(await root(), 'cm'), p = fake()
      const k = cloudWith(p, dir)
      const [, r] = await Promise.all([first === 'seal' ? k.seal('cloud-audit', 'q', pt()) : k.look(), k.ready()])
      expect(r).toEqual({ state: 'os', available: true })
      expect(k.status().state).toBe('os')
      expect(await files(dir)).toEqual(['machine.json'])
      expect(p.store.size).toBe(1)
    }
  })
  test('the same race while no protector answers ends in `none` (nothing created), and seal() alone still never creates', async () => {
    const dir = join(await root(), 'cm'), p = fake({ probe: false })
    const k = cloudWith(p, dir)
    const [, r] = await Promise.all([k.seal('cloud-audit', 'q', pt()), k.ready()])
    expect(r.state).toBe('none')
    expect(await files(dir)).toEqual([])
    const k2 = cloudWith(fake(), join(await root(), 'cm'))
    await k2.seal('cloud-audit', 'q', pt())
    expect(k2.status().state).toBe('unsettled')
  })
})

describe('the engine keeps its defaults byte for byte (r3 R2)', () => {
  test('none is not sticky for the engine: after ready()→none an open() leaves no sentence, and a later seal creates', async () => {
    const dir = join(await root(), 'machine'), p = fake({ probe: false })
    const e = createMachineSecrets({ dir, protectors: () => [p], machineId: () => null })
    expect((await e.ready()).available).toBe(false)
    expect(e.status().sentence).not.toBeNull()
    await e.open('engine/provider-key', 'k', new Uint8Array(40))
    expect(e.status().sentence).toBeNull() // the engine fell back to `unsettled` (a sticky none would keep the sentence)
    p.b.probe = true
    expect((await e.seal('engine/provider-key', 'k', pt())).ok).toBe(true)
  })
  test('the engine seal() without ready() creates, and its recreate leaves dek.dpapi where it was', async () => {
    const d1 = join(await root(), 'machine'), p = fake()
    expect((await createMachineSecrets({ dir: d1, protectors: () => [p], machineId: () => null }).seal('engine/provider-key', 'k', pt())).ok).toBe(true)
    expect(await files(d1)).toEqual(['machine.json'])
    const m = machine(), dir = join(await root(), 'machine2')
    const mkP = () => dpapiProtector({ io: m.io, vaultDir: dir, wsl: true })
    expect((await createMachineSecrets({ dir, protectors: () => [mkP()], machineId: () => null, retryMs: [] }).ready()).available).toBe(true)
    await writeFile(join(dir, 'dek.dpapi'), m.fs.get(join(dir, 'dek.dpapi'))!)
    const meta = JSON.parse(await readFile(join(dir, 'machine.json'), 'utf8'))
    await writeFile(join(dir, 'machine.json'), JSON.stringify({ ...meta, use: 'cloud' }))
    expect((await createMachineSecrets({ dir, protectors: () => [mkP()], machineId: () => null, retryMs: [] }).seal('engine/provider-key', 'k', pt())).ok).toBe(true)
    const disk = await files(dir)
    expect(disk.some(f => f.startsWith('machine.json.lost-'))).toBe(true)
    expect(disk.some(f => f.startsWith('dek.dpapi.lost-'))).toBe(false)
  })
  test('the engine lost refusal says "Store the key again", never the Cloud sentence', async () => {
    const dir = join(await root(), 'machine'), p = fake()
    const e = createMachineSecrets({ dir, protectors: () => [p], machineId: () => null })
    await e.ready()
    const s = await e.seal('engine/provider-key', 'k', pt()); if (!s.ok) throw new Error('seal')
    p.store.clear()
    const r = await createMachineSecrets({ dir, protectors: () => [p], machineId: () => null }).open('engine/provider-key', 'k', s.sealed)
    expect(r.ok).toBe(false)
    if (!r.ok) { expect(r.sentence).toMatch(/Store the key again/i); expect(r.sentence).not.toMatch(/Cloud/) }
    // a non-lost refusal (tampered) must not wear the lost sentence either
    const t = await createMachineSecrets({ dir: join(await root(), 'm3'), protectors: () => [fake()], machineId: () => null }).open('engine/provider-key', 'k', new Uint8Array(64))
    if (!t.ok) expect(t.sentence).not.toMatch(/Store the key again/i)
  })
})

describe('the set-aside list is plain names, frozen (r3 R3)', () => {
  test('CLOUD_MK_PROTECTOR_FILES is frozen and holds exactly the two protector blobs', async () => {
    const { CLOUD_MK_PROTECTOR_FILES } = await import('./cloud-machine-key')
    expect(Object.isFrozen(CLOUD_MK_PROTECTOR_FILES)).toBe(true)
    expect([...CLOUD_MK_PROTECTOR_FILES].sort()).toEqual(['dek.cred', 'dek.dpapi'])
    expect(() => (CLOUD_MK_PROTECTOR_FILES as string[]).push('../dek.dpapi')).toThrow()
  })
  test('the keyring refuses, at construction, an asideFiles name with a separator or `..`', async () => {
    const { createKeyring } = await import('./machine-keyring')
    const { keyringIo } = await import('./machine-secrets')
    for (const bad of ['../dek.dpapi', 'a/b', 'a\\b', '..', '']) {
      expect(() => createKeyring({ dir: join(tmpdir(), 'x'), io: keyringIo, protectors: () => [], machineId: () => null, purposes: () => true, asideFiles: [bad] })).toThrow()
    }
    expect(() => createKeyring({ dir: join(tmpdir(), 'x'), io: keyringIo, protectors: () => [], machineId: () => null, purposes: () => true, asideFiles: ['dek.dpapi'] })).not.toThrow()
  })
  test('an empty name is refused as a purpose refusal on seal and open', async () => {
    const k = cloudWith(fake(), join(await root(), 'cm'))
    await k.ready()
    expect(await k.seal('cloud-credential', '', pt())).toMatchObject({ ok: false, code: 'purpose' })
    expect(await k.open('cloud-credential', '', new Uint8Array(64))).toMatchObject({ ok: false, code: 'purpose' })
  })
})
