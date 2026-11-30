// PV.7b — the recovery passkey, machine side, against a fake Cloud held to contract 1.4's schemas and a fake keys
// page that seals exactly as the real one (the vault's `sealRelay`, which reproduces the page's vectors byte for byte).
// The store is in memory: these tests reach no data directory.
import { beforeEach, describe, expect, test } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { openPrfWrap, bkFingerprint32, pasteTextOf, sealRelay, type RelaySeal } from '@agentistics/vault'
import { saveCredential, type SealedStore } from './identity'
import { realStreamFiles } from '../vault/io'
import { handleCloudBackupOp, type CloudBackupDeps, type CloudBackupOp } from './backup-ops'
import { backupKeyOf, readBackupState } from './backup-keys'
import { __resetPasskeyCeremonies, cleanLabel, keysOrigin } from './backup-keys'
import { FakeBackupCloud } from './backup-fake-cloud.testing'
import type { CloudReply } from './ops'

function memoryStore(): SealedStore {
  const files = new Map<string, Uint8Array>()
  return {
    dir: `mem-${randomBytes(4).toString('hex')}`,
    read: async (f) => (files.has(f) ? Uint8Array.from(files.get(f)!) : null),
    write: async (f, _p, bytes) => { files.set(f, Uint8Array.from(bytes)) },
    remove: async (f) => { files.delete(f) },
  }
}

let cloud: FakeBackupCloud
let a: SealedStore
const confirmOk: NonNullable<CloudBackupDeps['confirm']> = async () => ({ ok: true })
const op = (store: SealedStore, name: CloudBackupOp, header: Record<string, unknown> = {}, over: Partial<CloudBackupDeps> = {}): Promise<CloudReply> =>
  handleCloudBackupOp(name, { op: name, ...header }, { store, files: realStreamFiles, fetch: cloud.fetch, now: cloud.clock, sleep: async () => {}, ...over })
const ok = <T = Record<string, unknown>>(r: CloudReply): T & Record<string, unknown> => { expect(r).toMatchObject({ ok: true }); return r as never }
const refused = (r: CloudReply) => { expect(r.ok).toBe(false); return r as { ok: false; code: string; sentence: string } }

async function machine(): Promise<SealedStore> {
  const s = memoryStore()
  await saveCredential(s, { cloudUrl: cloud.url, machineId: cloud.machineId, workspaceId: cloud.workspaceId, refreshToken: 'r' })
  return s
}
async function setupKeys(store: SealedStore): Promise<void> {
  const b = ok<{ handle: string; words: string[]; positions: number[] }>(await op(store, 'cloud-keys-setup-begin'))
  ok(await op(store, 'cloud-keys-setup-commit', { handle: b.handle, typed: b.positions.map(p => b.words[p - 1]!) }))
}

const frag = (url: string) => new URLSearchParams(new URL(url).hash.slice(1))
const b64u = (u: Uint8Array) => Buffer.from(u).toString('base64url')

/** The keys page: a passkey is a (credentialId, prfFirst) pair; it seals to the link's `e` for the link's `s`. */
const passkey = { credentialId: new Uint8Array(randomBytes(32)), prfFirst: new Uint8Array(randomBytes(32)) }
function page(url: string, body: { credentialId: Uint8Array; prfFirst: Uint8Array } | { unsupported: 'prf_disabled' | 'prf_not_supported' | 'prf_no_output' } = passkey): { sessionId: string; seal: RelaySeal } {
  const f = frag(url)
  const sessionId = f.get('s')!
  return { sessionId, seal: sealRelay(new Uint8Array(Buffer.from(f.get('e')!, 'base64url')), sessionId, body) }
}

async function register(store: SealedStore, label = 'iPhone'): Promise<Record<string, unknown>> {
  const b = ok<{ handle: string; url: string }>(await op(store, 'cloud-passkey-begin', { purpose: 'register', label, lang: 'pt' }))
  const p = page(b.url)
  expect(cloud.relay(p.sessionId, p.seal)).toBe(204)
  return ok(await op(store, 'cloud-passkey-poll', { handle: b.handle, wait: 0 }))
}

beforeEach(async () => {
  __resetPasskeyCeremonies()
  cloud = new FakeBackupCloud()
  a = await machine()
  await setupKeys(a)
})

describe('register (§4.1)', () => {
  test('link, check code, the page\'s seal opened here, the PrfWrap PUT pending, and only ciphertext reaches the Cloud', async () => {
    const b = ok<{ handle: string; url: string; code: string; expiresIn: number }>(await op(a, 'cloud-passkey-begin', { purpose: 'register', label: '  iPhone  ', lang: 'pt' }))
    const f = frag(b.url)
    expect(b.url.startsWith('https://keys.agentistics.com.br/#v=1&op=register&')).toBe(true)
    expect(f.get('u')).toBe(cloud.prfUserHandle)
    expect(f.get('n')).toBe('agentistics backup key')
    expect(f.get('l')).toBe('pt')
    expect(Number(f.get('x'))).toBe(Math.floor((cloud.now + 600_000) / 1000))
    expect(b.code).toMatch(/^[A-Z2-7]{6}$/)
    // Nothing relayed yet: the long-poll answers waiting.
    expect(ok(await op(a, 'cloud-passkey-poll', { handle: b.handle, wait: 0 })).state).toBe('waiting')

    const p = page(b.url)
    expect(cloud.relay(p.sessionId, p.seal)).toBe(204)
    const r = ok(await op(a, 'cloud-passkey-poll', { handle: b.handle, wait: 25 }))
    expect(r).toMatchObject({ state: 'pending', label: 'iPhone', credentialId: b64u(passkey.credentialId) })
    expect(String(r.approveUrl)).toStartWith(cloud.url)
    expect(JSON.stringify(r)).not.toContain(b64u(passkey.prfFirst))

    const held = cloud.prfWraps.get(b64u(passkey.credentialId))!
    expect(held.state).toBe('pending')
    // The wrap opens with the passkey's PRF output, for this person, to THIS machine's backup key.
    const st = (await readBackupState(a))!
    const bk = backupKeyOf(st)
    const opened = openPrfWrap(held.wrap, passkey.prfFirst, { userId: cloud.ownerUserId, bkFingerprint: bkFingerprint32(bk.publicKey) })
    expect(opened.ok && Buffer.from(opened.privateKey).equals(Buffer.from(bk.privateKey))).toBe(true)
    expect(JSON.stringify(held)).not.toContain(st.backupKey.privateKey)
    // The state is not marked active by a pending wrap.
    expect(st.recoveryPasskey).toBeUndefined()
  })

  test('the test unlock after approval marks the passkey active + tested, and the words reminder goes monthly', async () => {
    await register(a)
    // Not approved yet: the test is refused in words, no ceremony opened.
    expect(refused(await op(a, 'cloud-passkey-begin', { purpose: 'test' })).code).toBe('no_prf_wraps')
    cloud.approve(b64u(passkey.credentialId))
    const b = ok<{ handle: string; url: string; passkeys: string[] }>(await op(a, 'cloud-passkey-begin', { purpose: 'test' }))
    expect(frag(b.url).get('op')).toBe('unlock')
    expect(frag(b.url).get('c')).toBe(b64u(passkey.credentialId))
    expect(b.passkeys).toEqual(['iPhone'])
    // The Cloud is told it is a test, so its warning says "tested" (contract 1.7).
    expect(cloud.prfSessions.get(frag(b.url).get('s')!)).toMatchObject({ purpose: 'unlock', test: true })
    const p = page(b.url)
    cloud.relay(p.sessionId, p.seal)
    expect(ok(await op(a, 'cloud-passkey-poll', { handle: b.handle }))).toMatchObject({ state: 'tested', label: 'iPhone' })
    expect((await readBackupState(a))!.recoveryPasskey).toEqual({ active: true, tested: true })
    expect(cloud.prfDone.at(-1)).toMatchObject({ ok: true, credentialId: b64u(passkey.credentialId) })
  })

  test('paste fallback: a register whose seal never reached the relay is refused by the Cloud in words', async () => {
    const b = ok<{ handle: string; url: string }>(await op(a, 'cloud-passkey-begin', { purpose: 'register' }))
    const p = page(b.url)
    const r = refused(await op(a, 'cloud-passkey-paste', { handle: b.handle, text: pasteTextOf(p.seal) }))
    expect(r.code).toBe('prf_session_not_read')
    expect(r.sentence).toContain('never received')
  })

  test('the browser has no PRF: said in words, nothing stored', async () => {
    const b = ok<{ handle: string; url: string }>(await op(a, 'cloud-passkey-begin', { purpose: 'register' }))
    const p = page(b.url, { unsupported: 'prf_disabled' })
    cloud.relay(p.sessionId, p.seal)
    const r = ok(await op(a, 'cloud-passkey-poll', { handle: b.handle }))
    expect(r).toMatchObject({ state: 'unsupported', reason: 'prf_disabled' })
    expect(String(r.sentence)).toContain('password manager')
    expect(cloud.prfWraps.size).toBe(0)
  })

  test('expired, used, foreign seal and bad labels', async () => {
    const b = ok<{ handle: string; url: string }>(await op(a, 'cloud-passkey-begin', { purpose: 'register' }))
    const other = ok<{ handle: string; url: string }>(await op(a, 'cloud-passkey-begin', { purpose: 'register' }))
    // A seal made for another ceremony does not open for this one; the ceremony stays open.
    const foreign = page(other.url)
    expect(refused(await op(a, 'cloud-passkey-paste', { handle: b.handle, text: pasteTextOf(foreign.seal) })).code).toBe('seal_refused')
    expect(refused(await op(a, 'cloud-passkey-paste', { handle: b.handle, text: 'hello' })).code).toBe('bad_paste')
    // First write wins at the relay.
    const p = page(b.url)
    expect(cloud.relay(p.sessionId, p.seal)).toBe(204)
    expect(cloud.relay(p.sessionId, p.seal)).toBe(409)
    // Ten minutes pass.
    cloud.now += 601_000
    expect(ok(await op(a, 'cloud-passkey-poll', { handle: other.handle })).state).toBe('expired')
    expect(refused(await op(a, 'cloud-passkey-poll', { handle: other.handle })).code).toBe('no_ceremony')
    expect(cleanLabel('')).toBeNull()
    expect(cleanLabel('x'.repeat(65))).toBeNull()
    expect(cleanLabel('a\u0007b')).toBeNull()
    expect(refused(await op(a, 'cloud-passkey-begin', { purpose: 'register', label: 'a\nb' })).code).toBe('bad-request')
  })
})

describe('unlock on a new machine (§4.2)', () => {
  test('a passkey opens the key on a machine that has only the login; its fingerprint matches; done is reported', async () => {
    await register(a)
    cloud.approve(b64u(passkey.credentialId))
    const b2 = await machine()
    // The status of the new machine lists the passkey for the restore choice.
    const st = ok(await op(b2, 'cloud-keys-status'))
    expect(st).toMatchObject({ local: false, cloud: true })
    expect((st.passkeys as { label: string }[]).map(p => p.label)).toEqual(['iPhone'])

    const b = ok<{ handle: string; url: string }>(await op(b2, 'cloud-passkey-begin', { purpose: 'unlock', lang: 'en' }, { confirm: confirmOk }))
    // A real opening is never marked as a test.
    expect(cloud.prfSessions.get(frag(b.url).get('s')!)!.test).toBeUndefined()
    const p = page(b.url)
    cloud.relay(p.sessionId, p.seal)
    const r = ok(await op(b2, 'cloud-passkey-poll', { handle: b.handle }, { confirm: confirmOk }))
    expect(r).toMatchObject({ state: 'opened', label: 'iPhone', fingerprint: cloud.key!.fingerprint })
    const mine = (await readBackupState(b2))!
    expect(mine.backupKey.privateKey).toBe((await readBackupState(a))!.backupKey.privateKey)
    expect(mine.origin).toBe('external')
    expect(mine.confirmed?.destination).toContain(mine.backupKey.fingerprint)
    expect(mine.recoveryPasskey).toEqual({ active: true, tested: true })
    expect(cloud.certs.size).toBe(2)
    expect(cloud.prfDone.at(-1)).toMatchObject({ ok: true })
  })

  test('paste works for an unlock; a different passkey opens nothing and is reported as failed', async () => {
    await register(a)
    cloud.approve(b64u(passkey.credentialId))
    const b2 = await machine()
    const b = ok<{ handle: string; url: string }>(await op(b2, 'cloud-passkey-begin', { purpose: 'unlock' }))
    const wrong = page(b.url, { credentialId: passkey.credentialId, prfFirst: new Uint8Array(32).fill(1) })
    expect(refused(await op(b2, 'cloud-passkey-paste', { handle: b.handle, text: pasteTextOf(wrong.seal) })).code).toBe('wrap_refused')
    expect(await readBackupState(b2)).toBeNull()
    expect(cloud.prfDone.at(-1)).toMatchObject({ ok: false })

    const again = ok<{ handle: string; url: string }>(await op(b2, 'cloud-passkey-begin', { purpose: 'unlock' }))
    const right = page(again.url)
    expect(ok(await op(b2, 'cloud-passkey-paste', { handle: again.handle, text: `  ${pasteTextOf(right.seal)}\n` })).state).toBe('opened')
    expect((await readBackupState(b2))!.backupKey.fingerprint).toBe(cloud.key!.fingerprint)
  })

  test('no approved passkey: refused before any ceremony; a machine that already holds the key is told so', async () => {
    const b2 = await machine()
    expect(refused(await op(b2, 'cloud-passkey-begin', { purpose: 'unlock' })).code).toBe('no_prf_wraps')
    expect(refused(await op(a, 'cloud-passkey-begin', { purpose: 'unlock' })).code).toBe('already_local')
    expect(cloud.prfSessions.size).toBe(0)
  })
})

describe('list and remove (§4.3)', () => {
  test('a machine with the key removes its wrap without step-up; with none left the reminder goes back to persistent', async () => {
    await register(a)
    const id = b64u(passkey.credentialId)
    cloud.approve(id)
    const l = ok(await op(a, 'cloud-passkey-list'))
    expect((l.passkeys as { credentialId: string }[]).map(p => p.credentialId)).toEqual([id])
    const b = ok<{ handle: string; url: string }>(await op(a, 'cloud-passkey-begin', { purpose: 'test' }))
    const p = page(b.url); cloud.relay(p.sessionId, p.seal)
    ok(await op(a, 'cloud-passkey-poll', { handle: b.handle }))
    // A short id (the last characters the list shows) names it.
    expect(ok(await op(a, 'cloud-passkey-remove', { credentialId: id.slice(-6) }))).toMatchObject({ removed: id, left: 0 })
    expect(cloud.prfDeleted).toEqual([id])
    expect((await readBackupState(a))!.recoveryPasskey).toEqual({ active: false, tested: false })
    expect(refused(await op(a, 'cloud-passkey-remove', { credentialId: id })).code).toBe('prf_wrap_not_found')
  })
})

test('a local keys page is accepted only on https or loopback http', () => {
  expect(keysOrigin({ AGENTISTICS_KEYS_URL: 'http://127.0.0.1:5173/' })).toBe('http://127.0.0.1:5173')
  expect(keysOrigin({ AGENTISTICS_KEYS_URL: 'http://evil.example' })).toBeUndefined()
  expect(keysOrigin({ AGENTISTICS_KEYS_URL: 'https://keys.example.test' })).toBe('https://keys.example.test')
  expect(keysOrigin({})).toBeUndefined()
})
