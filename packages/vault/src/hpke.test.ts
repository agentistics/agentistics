import { describe, expect, test } from 'bun:test'
import { createPublicKey, generateKeyPairSync } from 'node:crypto'
import fixture from './__fixtures__/vault-use-1.18.0.json'
import {
  VAULT_LEASE_MS, VAULT_USE_INFO, hpkeOpen, hpkeSeal, openVaultDelivery, parseVaultRevoked, vaultDeliveryAad, vaultRevokeIsFinal,
  x25519PrivateFromPkcs8, x25519PrivateFromRaw, type VaultDeliveryBinding,
} from './hpke'

const hex = (s: string) => Buffer.from(s, 'hex')
const spkiOf = (k: ReturnType<typeof x25519PrivateFromRaw>) => (createPublicKey(k).export({ type: 'spki', format: 'der' }) as Buffer).toString('base64')
const INFO = new TextEncoder().encode(VAULT_USE_INFO)

// RFC 9180, appendix A.1.1 (base mode, X25519 / HKDF-SHA256 / AES-128-GCM), sequence number 0.
const RFC = {
  info: hex('4f6465206f6e2061204772656369616e2055726e'),
  skEm: hex('52c4a758a802cd8b936eceea314432798d5baf2d7e9235dc084ab1b9cfa2f736'),
  skRm: hex('4612c550263fc8ad58375df3f557aac531d26850903e55a9f23f21d8534e8ac8'),
  enc: hex('37fda3567bdbd628e88668c3c8d7e97d1d1253b6d4ea6d44c150f741f1bf4431'),
  aad: hex('436f756e742d30'),
  pt: hex('4265617574792069732074727574682c20747275746820626561757479'),
  ct: hex('f938558b5d72f1a23810b4be2ab4f84331acc02fc97babc53a52ae8218a355a96d8770ac83d07bea87e13c512a'),
}

describe('HPKE base mode (RFC 9180)', () => {
  test('A.1.1: seals to the published ciphertext and opens it', () => {
    const recipient = x25519PrivateFromRaw(RFC.skRm)
    const sealed = hpkeSeal(spkiOf(recipient), RFC.info, RFC.aad, RFC.pt, x25519PrivateFromRaw(RFC.skEm))
    expect(Buffer.from(sealed.enc, 'base64').toString('hex')).toBe(RFC.enc.toString('hex'))
    expect(Buffer.from(sealed.ct, 'base64').toString('hex')).toBe(RFC.ct.toString('hex'))
    expect(hpkeOpen(recipient, RFC.info, RFC.aad, sealed).toString('hex')).toBe(RFC.pt.toString('hex'))
  })
  test('only the recipient opens; a changed byte does not', () => {
    const mine = generateKeyPairSync('x25519'), other = generateKeyPairSync('x25519')
    const to = (mine.publicKey.export({ type: 'spki', format: 'der' }) as Buffer).toString('base64')
    const s = hpkeSeal(to, INFO, new Uint8Array([1]), Buffer.from('v'))
    expect(hpkeOpen(mine.privateKey, INFO, new Uint8Array([1]), s).toString()).toBe('v')
    expect(() => hpkeOpen(other.privateKey, INFO, new Uint8Array([1]), s)).toThrow()
    const ct = Buffer.from(s.ct, 'base64'); ct[0]! ^= 1
    expect(() => hpkeOpen(mine.privateKey, INFO, new Uint8Array([1]), { enc: s.enc, ct: ct.toString('base64') })).toThrow()
  })
})

describe('the contract delivery fixture (1.18.0)', () => {
  const key = x25519PrivateFromPkcs8(fixture.recipient.privateKey)
  const b = fixture.binding
  const ask = { workspaceId: b.workspaceId, machineId: b.machineId, sessionId: b.sessionId, grantId: b.grantId, keyId: b.keyId }
  const before = Date.parse(b.expiresAt) - 10 * 60_000

  test('the AAD is the contract string, byte for byte', () => {
    expect(new TextDecoder().decode(vaultDeliveryAad(b as VaultDeliveryBinding))).toBe(fixture.aad)
  })
  test('opens the fixture to its value, leasing until the release expiry when that is sooner than an hour', () => {
    expect(openVaultDelivery(fixture.response, ask, key, before)).toEqual({ ok: true, value: fixture.value, version: 2, expiresAt: b.expiresAt, leaseUntilMs: Date.parse(b.expiresAt) })
  })
  test('never leases longer than an hour, whatever the answer says', () => {
    const early = Date.parse(b.expiresAt) - 3 * 3600_000
    const r = openVaultDelivery(fixture.response, ask, key, early)
    expect(r.ok && r.leaseUntilMs).toBe(early + VAULT_LEASE_MS)
  })
  test('every field of the binding is load-bearing: the machine rebuilds it, a different one does not open', () => {
    for (const field of ['workspaceId', 'machineId', 'sessionId'] as const) {
      expect(openVaultDelivery(fixture.response, { ...ask, [field]: `${ask[field]}x` }, key, before)).toEqual({ ok: false, code: 'unopenable' })
    }
    // grant and key: the answer must name what was asked, and the AAD binds them too.
    expect(openVaultDelivery(fixture.response, { ...ask, grantId: 'vgr_22222222222222222222222222222222' }, key, before)).toEqual({ ok: false, code: 'mismatch' })
    expect(openVaultDelivery({ ...fixture.response, grantId: 'vgr_22222222222222222222222222222222' }, { ...ask, grantId: 'vgr_22222222222222222222222222222222' }, key, before)).toEqual({ ok: false, code: 'unopenable' })
    expect(openVaultDelivery({ ...fixture.response, keyId: 'vk_other' }, { ...ask, keyId: 'vk_other' }, key, before)).toEqual({ ok: false, code: 'unopenable' })
    // version and expiry come from the answer, and the seal holds them.
    expect(openVaultDelivery({ ...fixture.response, version: 3 }, ask, key, before)).toEqual({ ok: false, code: 'unopenable' })
    expect(openVaultDelivery({ ...fixture.response, expiresAt: '2026-12-08T13:00:00Z' }, ask, key, before)).toEqual({ ok: false, code: 'unopenable' })
  })
  test('expired, malformed and another machine’s key are refused, never opened', () => {
    expect(openVaultDelivery(fixture.response, ask, key, Date.parse(b.expiresAt))).toEqual({ ok: false, code: 'expired' })
    expect(openVaultDelivery({ ...fixture.response, version: 0 }, ask, key, before)).toEqual({ ok: false, code: 'malformed' })
    expect(openVaultDelivery({ ...fixture.response, expiresAt: 'soon' }, ask, key, before)).toEqual({ ok: false, code: 'malformed' })
    expect(openVaultDelivery(null, ask, key, before)).toEqual({ ok: false, code: 'malformed' })
    expect(openVaultDelivery(fixture.response, ask, generateKeyPairSync('x25519').privateKey, before)).toEqual({ ok: false, code: 'unopenable' })
  })
  test('the vault.revoked frame parses strictly; only value_changed and release_changed allow asking again', () => {
    expect(parseVaultRevoked(fixture.revoked)).toEqual({ grantId: b.grantId, keyId: b.keyId, reason: 'value_changed' })
    expect(parseVaultRevoked({ ...fixture.revoked, t: 'other' })).toBeNull()
    expect(parseVaultRevoked({ ...fixture.revoked, grantId: 'g' })).toBeNull()
    expect(parseVaultRevoked({ ...fixture.revoked, reason: 'brand_new' })?.reason).toBe('grant_revoked')
    expect(vaultRevokeIsFinal('value_changed')).toBe(false)
    expect(vaultRevokeIsFinal('release_changed')).toBe(false)
    for (const r of ['grant_revoked', 'access_lost', 'machine_gone', 'not_released', 'key_deleted'] as const) expect(vaultRevokeIsFinal(r)).toBe(true)
  })
})
