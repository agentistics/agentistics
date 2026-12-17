import { describe, expect, test } from 'bun:test'
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  decryptArgs, dpapiStdin, encryptArgs, keychainAddCommand, libsecretProtector, systemdCredsProtector, keychainProtector,
  type Protector, type ProtectorIo, type UnwrapResult, type WrapperRecord,
} from '@agentistics/vault'
import { createKeyring, type KeyringOptions } from './machine-keyring'
import { keyringIo } from './machine-secrets'
import type { KeyringIo } from './machine-keyring'

const KEY = 'TEST-NOT-A-SECRET-keyring-0123456789'
const pt = () => new TextEncoder().encode(KEY)
const fresh = async () => join(await mkdtemp(join(tmpdir(), 'machine-keyring-')), 'k')
const purposes = (p: string) => p === 'cloud-credential' || p === 'cloud-identity'

type Unwrap = 'ok' | 'missing' | 'unavailable' | 'denied'
function fake(behaviour: { probe?: boolean; unwrap?: Unwrap } = {}) {
  const store = new Map<string, Uint8Array>()
  const b = behaviour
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
const make = async (p: Protector, extra: Partial<KeyringOptions> = {}, dir?: string) =>
  createKeyring({ dir: dir ?? await fresh(), io: keyringIo, protectors: () => [p], machineId: () => 'abcdef0123456789abcdef', purposes, ...extra })
const files = async (dir: string) => (await readdir(dir).catch(() => [] as string[])).sort()

describe('allowFileStrength: false', () => {
  test('no protector answers: no machine.key, no meta, state none, seal refuses and nothing is written', async () => {
    const dir = await fresh()
    const k = await make(fake({ probe: false }), { allowFileStrength: false }, dir)
    const st = await k.ready()
    expect(st).toMatchObject({ available: false, strength: null, state: 'none' })
    expect(st.sentence).toBeTruthy()
    const s = await k.seal('cloud-credential', 'c', pt())
    expect(s).toMatchObject({ ok: false, code: 'uninitialized' })
    expect(await files(dir)).toEqual([]) // no machine.key, no machine.json
  })
  test('default (allowed) still takes the weaker mode on the same machine — the knob is the only difference', async () => {
    const dir = await fresh()
    const k = await make(fake({ probe: false }), {}, dir)
    expect(await k.ready()).toMatchObject({ available: true, strength: 'file', state: 'file' })
    expect(await files(dir)).toContain('machine.key')
  })
  test('a meta that says `file` is lost here and machine.key is never read', async () => {
    const dir = await fresh()
    const weak = await make(fake({ probe: false }), {}, dir); await weak.ready(); weak.dispose()
    const strict = await make(fake({ probe: false }), { allowFileStrength: false, autoRecreate: false }, dir)
    expect(await strict.look()).toMatchObject({ available: false, state: 'lost' })
    expect(await strict.unseal('cloud-credential', 'c', new Uint8Array(40))).toMatchObject({ ok: false, code: 'protector-lost' })
  })
  test('an os key works with the vault never involved, and survives a restart', async () => {
    const dir = await fresh(), p = fake()
    const one = await make(p, { allowFileStrength: false }, dir)
    const s = await one.seal('cloud-credential', 'c', pt()); if (!s.ok) throw new Error('seal')
    expect(Buffer.from(s.sealed).includes(Buffer.from(KEY))).toBe(false)
    one.dispose()
    const two = await make(p, { allowFileStrength: false }, dir)
    const o = await two.unseal('cloud-credential', 'c', s.sealed)
    expect(o.ok && new TextDecoder().decode(o.plaintext)).toBe(KEY)
    expect(await files(dir)).not.toContain('machine.key')
  })
})

describe('purposes', () => {
  test('a purpose outside the closed set is refused before it reaches crypto, with the instance sentence', async () => {
    const k = await make(fake(), { purposeSentence: { en: 'only cloud', pt: 'só cloud' } })
    expect(await k.seal('engine/provider-key', 'x', pt())).toMatchObject({ ok: false, code: 'purpose', sentence: 'only cloud' })
    expect(await k.unseal('cloud-backup', 'x', new Uint8Array(50))).toMatchObject({ ok: false, code: 'purpose' })
    expect(k.status().state).toBe('unsettled') // refused without even settling a key
  })
})

describe('deniedIsLost', () => {
  const lose = async (deniedIsLost: boolean) => {
    const dir = await fresh(), p = fake()
    const one = await make(p, { deniedIsLost, autoRecreate: false }, dir)
    const s = await one.seal('cloud-credential', 'c', pt()); if (!s.ok) throw new Error('seal')
    one.dispose(); p.b.unwrap = 'denied'
    const two = await make(p, { deniedIsLost, autoRecreate: false }, dir)
    return { dir, p, two, sealed: s.sealed }
  }
  test('false: denied is a temporary refusal — state denied, meta untouched, no .lost- file, and it opens once the prompt is allowed', async () => {
    const { dir, p, two, sealed } = await lose(false)
    expect(await two.look()).toMatchObject({ available: false, state: 'denied' })
    expect(await two.unseal('cloud-credential', 'c', sealed)).toMatchObject({ ok: false, code: 'uninitialized' })
    expect(await two.recreate()).toMatchObject({ available: false, state: 'denied' }) // even the gesture never replaces a key that is merely refused
    expect((await files(dir)).some(f => f.includes('.lost-'))).toBe(false)
    p.b.unwrap = 'ok'
    const o = await two.unseal('cloud-credential', 'c', sealed)
    expect(o.ok && new TextDecoder().decode(o.plaintext)).toBe(KEY)
  })
  test('true (default): denied counts as lost', async () => {
    const { two } = await lose(true)
    expect(await two.look()).toMatchObject({ available: false, state: 'lost' })
    expect(await two.unseal('cloud-credential', 'c', new Uint8Array(60))).toMatchObject({ ok: false, code: 'protector-lost' })
  })
})

describe('autoRecreate', () => {
  const lost = async (autoRecreate: boolean) => {
    const dir = await fresh(), p = fake()
    const one = await make(p, { autoRecreate }, dir)
    const s = await one.seal('cloud-credential', 'c', pt()); if (!s.ok) throw new Error('seal')
    one.dispose(); p.store.clear() // the protector lost its entry for good
    return { dir, p, two: await make(p, { autoRecreate }, dir), sealed: s.sealed }
  }
  test('false: a seal after the loss refuses and creates NOTHING; only the gesture starts a new key', async () => {
    const { dir, two, sealed } = await lost(false)
    const before = await readFile(join(dir, 'machine.json'), 'utf8')
    expect(await two.seal('cloud-credential', 'c', pt())).toMatchObject({ ok: false, code: 'protector-lost' })
    expect(await two.seal('cloud-credential', 'c', pt())).toMatchObject({ ok: false, code: 'protector-lost' })
    expect(await readFile(join(dir, 'machine.json'), 'utf8')).toBe(before)
    expect((await files(dir)).some(f => f.includes('.lost-'))).toBe(false)
    expect(await two.recreate()).toMatchObject({ available: true, state: 'os' }) // the gesture
    expect((await files(dir)).some(f => f.startsWith('machine.json.lost-'))).toBe(true)
    const s2 = await two.seal('cloud-credential', 'c', pt()); expect(s2.ok).toBe(true)
    expect(await two.unseal('cloud-credential', 'c', sealed)).toMatchObject({ ok: false, code: 'wrong-machine' }) // the old blob stays refused
  })
  test('true (default): the seal itself recreates', async () => {
    const { two } = await lost(true)
    expect((await two.seal('cloud-credential', 'c', pt())).ok).toBe(true)
  })
  test('a key that is only UNAVAILABLE is never recreated, not even by the gesture', async () => {
    const dir = await fresh(), p = fake()
    const one = await make(p, {}, dir); await one.ready(); one.dispose()
    p.b.unwrap = 'unavailable'
    const two = await make(p, {}, dir)
    expect(await two.seal('cloud-credential', 'c', pt())).toMatchObject({ ok: false })
    expect(await two.recreate()).toMatchObject({ available: false, state: 'unavailable' })
    expect((await files(dir)).some(f => f.includes('.lost-'))).toBe(false)
  })
})

describe('use tag', () => {
  test('a meta written by an instance with another use (or none) is lost, never adopted', async () => {
    const dir = await fresh(), p = fake()
    const a = await make(p, { use: 'cloud' }, dir); await a.ready(); a.dispose()
    expect(await (await make(p, { use: 'cloud' }, dir)).look()).toMatchObject({ available: true })
    expect(await (await make(p, {}, dir)).look()).toMatchObject({ available: false, state: 'lost' })
    expect(await (await make(p, { use: 'other' }, dir)).look()).toMatchObject({ available: false, state: 'lost' })
  })
})

describe('adapters take an optional service, default byte-identical', () => {
  const calls: { cmd: string; args: string[]; stdin: string }[] = []
  const io = (stdout = ''): ProtectorIo => ({
    run: async (cmd: string, args: string[], stdin?: Uint8Array | null) => { calls.push({ cmd, args, stdin: stdin ? new TextDecoder().decode(stdin) : '' }); return { code: 0, stdout: new TextEncoder().encode(stdout), stderr: '' } },
    firstExisting: async (c: readonly string[]) => c[0] ?? null, which: async () => null,
    readFile: async () => null, writeFile: async () => {}, removeFile: async () => {},
  } as unknown as ProtectorIo)

  test('keychain: default command is the vault one; a service and label replace both', () => {
    expect(keychainAddCommand('k1', 'ab')).toBe('add-generic-password -U -s agentistics-vault -a k1 -l "agentistics vault" -w ab\n')
    expect(keychainAddCommand('k1', 'ab', 'x-svc', 'My label')).toBe('add-generic-password -U -s x-svc -a k1 -l "My label" -w ab\n')
  })
  test('dpapi entropy and systemd-creds name follow the service; the default is the vault one', () => {
    const e = (s: string) => Buffer.from(s).toString('base64')
    expect(new TextDecoder().decode(dpapiStdin('protect', 'kid', new Uint8Array([1])))).toContain(e('agentistics-vault/v1/kid'))
    expect(new TextDecoder().decode(dpapiStdin('protect', 'kid', new Uint8Array([1]), 'svc-x'))).toContain(e('svc-x/v1/kid'))
    expect(encryptArgs('kid')).toContain('--name=agentistics-vault-kid')
    expect(encryptArgs('kid', 'svc-x')).toContain('--name=svc-x-kid')
    expect(decryptArgs('kid', 'svc-x')).toContain('--name=svc-x-kid')
  })
  test('libsecret and keychain protectors pass the service/label to the tool; a bad name throws', async () => {
    calls.length = 0
    const ls = libsecretProtector(io('00'.repeat(32)), { service: 'svc-x', label: 'L' })
    await ls.wrap(new Uint8Array(32), 'kid1')
    expect(calls[0]!.args).toEqual(['store', '--label=L', 'service', 'svc-x', 'account', 'kid1'])
    calls.length = 0
    await keychainProtector(io(), { service: 'svc-x', label: 'L' }).wrap(new Uint8Array(32), 'kid1')
    expect(calls[0]!.stdin).toContain('-s svc-x -a kid1 -l "L"')
    expect(() => libsecretProtector(io(), { service: 'a b' })).toThrow()
    expect(() => keychainProtector(io(), { label: 'x" -w y' })).toThrow()
    expect(() => systemdCredsProtector(io(), '/tmp/d', { service: '../x' })).toThrow()
  })
  test('systemd-creds never emits --with-key=host, with any service', async () => {
    calls.length = 0
    const p = systemdCredsProtector(io('yes'), '/tmp/d', { service: 'svc-x' })
    await p.probe(); await p.wrap(new Uint8Array(32), 'kid1')
    expect(calls.length).toBeGreaterThan(0)
    for (const c of calls) expect(c.args.join(' ')).not.toContain('--with-key=host')
    expect(calls.some(c => c.args.includes('--name=svc-x-kid1'))).toBe(true)
  })
})

describe('no secret in what the keyring writes or says', () => {
  test('the meta holds no plaintext and the refusals hold none', async () => {
    const dir = await fresh()
    const k = await make(fake(), { use: 'cloud' }, dir)
    const s = await k.seal('cloud-credential', 'c', pt()); if (!s.ok) throw new Error('seal')
    await writeFile(join(dir, 'probe.txt'), '') // unrelated file must not matter
    const meta = await readFile(join(dir, 'machine.json'), 'utf8')
    expect(meta).not.toContain(KEY)
    expect(JSON.stringify(await k.unseal('cloud-identity', 'c', s.sealed))).not.toContain(KEY)
  })
})

/** The real disk with every call recorded, so a test can say what a keyring did NOT touch. */
function spyIo() {
  const log: string[] = []
  const d = keyringIo.disk
  const io: KeyringIo = {
    crypto: keyringIo.crypto,
    disk: {
      readOrNull: p => { log.push(`read ${p}`); return d.readOrNull(p) },
      writeAtomic: (dir, n, x) => { log.push(`writeAtomic ${n}`); return d.writeAtomic(dir, n, x) },
      publishNew: (dir, n, x) => { log.push(`publishNew ${n}`); return d.publishNew(dir, n, x) },
      ensureDir: dir => d.ensureDir(dir),
      tryLock: l => { log.push('tryLock'); return d.tryLock(l) },
      lockAgeMs: l => d.lockAgeMs(l),
      touch: l => d.touch(l),
      unlock: l => d.unlock(l),
      setAside: (dir, names, t) => { log.push(`setAside ${names.join(',')}`); return d.setAside(dir, names, t) },
    },
  }
  return { io, log }
}

describe('mutation fences (security QA, CV.6-b S1)', () => {
  test('a strict instance never READS machine.key, even with a forged `file` meta and a VALID key beside it', async () => {
    const dir = await fresh()
    const weak = await make(fake({ probe: false }), {}, dir); await weak.ready(); weak.dispose() // a real `file` meta + machine.key
    expect(await files(dir)).toContain('machine.key')
    const { io, log } = spyIo()
    const strict = createKeyring({ dir, io, protectors: () => [fake({ probe: false })], machineId: () => 'abcdef0123456789abcdef', purposes, allowFileStrength: false, autoRecreate: false })
    expect(await strict.look()).toMatchObject({ state: 'lost', available: false })
    expect(await strict.unseal('cloud-credential', 'c', new Uint8Array(60))).toMatchObject({ ok: false, code: 'protector-lost' })
    expect(await strict.seal('cloud-credential', 'c', pt())).toMatchObject({ ok: false })
    expect(log.filter(l => l.includes('machine.key'))).toEqual([])
    expect(log.some(l => l.startsWith('writeAtomic'))).toBe(false)
  })
  test('the instance naming reaches every protector factory call, so the instance never shares the vault entry', async () => {
    const asked: Array<{ service?: string; label?: string } | undefined> = []
    const p = fake()
    const k = createKeyring({ dir: await fresh(), io: keyringIo, protectors: n => { asked.push(n); return [p] }, service: { service: 'svc-x', label: 'L' }, machineId: () => null, purposes })
    const s = await k.seal('cloud-credential', 'c', pt()); if (!s.ok) throw new Error('seal')
    k.dispose()
    const k2 = createKeyring({ dir: (await fresh()), io: keyringIo, protectors: n => { asked.push(n); return [p] }, service: { service: 'svc-x', label: 'L' }, machineId: () => null, purposes })
    await k2.ready()
    expect(asked.length).toBeGreaterThan(0)
    for (const n of asked) expect(n).toEqual({ service: 'svc-x', label: 'L' })
  })
  test('the `denied` sentence never carries the protector\'s own reason (it can hold paths or tool output)', async () => {
    const dir = await fresh(), p = fake()
    const one = await make(p, { deniedIsLost: false, autoRecreate: false }, dir); await one.ready(); one.dispose()
    p.unwrap = async () => ({ ok: false, kind: 'denied', reason: 'stderr /home/alice token=abc123' })
    const two = await make(p, { deniedIsLost: false, autoRecreate: false }, dir)
    const st = await two.look()
    expect(st.state).toBe('denied')
    expect(st.sentence).toBeTruthy()
    expect(JSON.stringify(st)).not.toMatch(/alice|token=|abc123/)
    expect(JSON.stringify(two.status())).not.toMatch(/alice|token=|abc123/)
  })
})
