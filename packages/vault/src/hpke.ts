/**
 * hpke.ts — PURE (apart from the random ephemeral key of `hpkeSeal`). HPKE (RFC 9180), base mode, one
 * message: DHKEM(X25519, HKDF-SHA256), HKDF-SHA256, AES-128-GCM (suite 0x0020 / 0x0001 / 0x0001), over
 * `node:crypto`. It is the standard construction, held to the RFC's own vector (appendix A.1.1) and to the
 * contract's delivery fixture (`__fixtures__/vault-use-1.18.0.json`).
 *
 * What it is for (CLOUD.COFRE §6, contract 1.17 `POST /v1/vault/use`): the Cloud seals an organization or
 * workspace key to the machine's X25519 `envelope` key; the machine opens it IN MEMORY. Base mode does not
 * authenticate the sender — the TLS answer it came in does. What binds the value to ONE request is the AAD,
 * which the machine REBUILDS from what it knows (its pairing, the session, the ids it asked for) plus the
 * version and expiry the answer states — never copied from the answer as a whole.
 *
 * `hpkeSeal` exists for the vectors and for the tests' fake Cloud; the machine only ever opens.
 */
import { createCipheriv, createDecipheriv, createHmac, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, type KeyObject } from 'node:crypto'

const KEM_ID = 0x0020
const KDF_ID = 0x0001
const AEAD_ID = 0x0001
const KEY_BYTES = 16
const NONCE_BYTES = 12
const TAG_BYTES = 16
const RAW_BYTES = 32

const u16 = (n: number) => Buffer.from([n >> 8, n & 0xff])
const KEM_SUITE = Buffer.concat([Buffer.from('KEM'), u16(KEM_ID)])
const HPKE_SUITE = Buffer.concat([Buffer.from('HPKE'), u16(KEM_ID), u16(KDF_ID), u16(AEAD_ID)])
const VERSION = Buffer.from('HPKE-v1')
const NONE = Buffer.alloc(0)
/** PKCS#8 DER of an X25519 private key is this prefix and the 32 raw bytes. */
const PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex')

const hmac = (key: Buffer, data: Buffer) => createHmac('sha256', key).update(data).digest()
const extract = (suite: Buffer, salt: Buffer, label: string, ikm: Buffer) => hmac(salt, Buffer.concat([VERSION, suite, Buffer.from(label), ikm]))
/** HKDF-Expand for at most one hash block, which is all this suite asks for. */
const expand = (suite: Buffer, prk: Buffer, label: string, info: Buffer, length: number) =>
  hmac(prk, Buffer.concat([u16(length), VERSION, suite, Buffer.from(label), info, Buffer.from([1])])).subarray(0, length)

const rawOf = (publicKey: KeyObject) => (publicKey.export({ type: 'spki', format: 'der' }) as Buffer).subarray(-RAW_BYTES)

function publicFromSpki(spkiB64: string): KeyObject {
  const key = createPublicKey({ key: Buffer.from(spkiB64, 'base64'), format: 'der', type: 'spki' })
  if (key.asymmetricKeyType !== 'x25519') throw new Error('hpke: not an X25519 key')
  return key
}
const publicFromRaw = (raw: Buffer) => createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: raw.toString('base64url') }, format: 'jwk' })

/** An X25519 private key from its 32 raw bytes (RFC vectors). */
export const x25519PrivateFromRaw = (raw: Uint8Array): KeyObject => createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, Buffer.from(raw)]), format: 'der', type: 'pkcs8' })
/** An X25519 private key from base64 PKCS#8 DER (how the machine's identity stores its envelope key). */
export function x25519PrivateFromPkcs8(b64: string): KeyObject {
  const key = createPrivateKey({ key: Buffer.from(b64, 'base64'), format: 'der', type: 'pkcs8' })
  if (key.asymmetricKeyType !== 'x25519') throw new Error('hpke: not an X25519 key')
  return key
}

function sharedSecret(dh: Buffer, enc: Buffer, recipientRaw: Buffer): Buffer {
  return expand(KEM_SUITE, extract(KEM_SUITE, NONE, 'eae_prk', dh), 'shared_secret', Buffer.concat([enc, recipientRaw]), RAW_BYTES)
}

/** The key schedule of base mode: the AEAD key and the nonce of message 0. */
function schedule(shared: Buffer, info: Buffer): { key: Buffer; nonce: Buffer } {
  const context = Buffer.concat([Buffer.from([0]), extract(HPKE_SUITE, NONE, 'psk_id_hash', NONE), extract(HPKE_SUITE, NONE, 'info_hash', info)])
  const secret = extract(HPKE_SUITE, shared, 'secret', NONE)
  return { key: expand(HPKE_SUITE, secret, 'key', context, KEY_BYTES), nonce: expand(HPKE_SUITE, secret, 'base_nonce', context, NONCE_BYTES) }
}

export interface HpkeSealed {
  /** The ephemeral public key, base64 of the 32 raw bytes. */
  enc: string
  /** Ciphertext followed by the GCM tag, base64. */
  ct: string
}

/** Seal to an X25519 SPKI (base64 DER). `ephemeral` is for TEST VECTORS ONLY: a fixed key reuses a nonce. */
export function hpkeSeal(recipientSpkiB64: string, info: Uint8Array, aad: Uint8Array, plaintext: Uint8Array, ephemeral?: KeyObject): HpkeSealed {
  const recipient = publicFromSpki(recipientSpkiB64)
  const privateKey = ephemeral ?? generateKeyPairSync('x25519').privateKey
  const enc = Buffer.from(rawOf(createPublicKey(privateKey)))
  const { key, nonce } = schedule(sharedSecret(diffieHellman({ privateKey, publicKey: recipient }), enc, rawOf(recipient)), Buffer.from(info))
  const cipher = createCipheriv('aes-128-gcm', key, nonce)
  cipher.setAAD(Buffer.from(aad))
  return { enc: enc.toString('base64'), ct: Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]).toString('base64') }
}

/** The recipient's side. THROWS on anything that does not authenticate (wrong key, AAD, info or a changed byte). */
export function hpkeOpen(recipientPrivate: KeyObject, info: Uint8Array, aad: Uint8Array, sealed: HpkeSealed): Buffer {
  const enc = Buffer.from(sealed.enc, 'base64')
  const body = Buffer.from(sealed.ct, 'base64')
  if (enc.length !== RAW_BYTES || body.length < TAG_BYTES) throw new Error('hpke: malformed')
  const dh = diffieHellman({ privateKey: recipientPrivate, publicKey: publicFromRaw(enc) })
  const { key, nonce } = schedule(sharedSecret(dh, enc, rawOf(createPublicKey(recipientPrivate))), Buffer.from(info))
  const decipher = createDecipheriv('aes-128-gcm', key, nonce, { authTagLength: TAG_BYTES })
  decipher.setAAD(Buffer.from(aad))
  decipher.setAuthTag(body.subarray(-TAG_BYTES))
  return Buffer.concat([decipher.update(body.subarray(0, -TAG_BYTES)), decipher.final()])
}

// ── the delivery of `POST /v1/vault/use` (contract 1.17, x-agentistics-constants.vault) ─────────────────

/** `vault.hpke.info`. */
export const VAULT_USE_INFO = 'agentistics-vault-use-v1'
/** `vault.leaseS`: the longest a delivered value may be kept, whatever the answer says. */
export const VAULT_LEASE_MS = 3600_000

/**
 * What ONE delivery is for. Field ORDER is the wire contract (`vault.aadFields`):
 * `[workspaceId, machineId, sessionId, grantId, keyId, version, expiresAt]`.
 */
export interface VaultDeliveryBinding {
  workspaceId: string
  machineId: string
  sessionId: string
  grantId: string
  keyId: string
  version: number
  /** ISO 8601, exactly as answered. */
  expiresAt: string
}

/** The AAD: the UTF-8 JSON array of the seven fields, in the contract's order. */
export const vaultDeliveryAad = (b: VaultDeliveryBinding): Uint8Array =>
  new TextEncoder().encode(JSON.stringify([b.workspaceId, b.machineId, b.sessionId, b.grantId, b.keyId, b.version, b.expiresAt]))

/** What the machine knows on its own: its pairing, the session it asked for, and the ids it asked. */
export interface VaultUseAsk { workspaceId: string; machineId: string; sessionId: string; grantId: string; keyId: string }

export type VaultDeliveryOpen =
  | { ok: true; value: string; version: number; expiresAt: string; leaseUntilMs: number }
  | { ok: false; code: 'malformed' | 'mismatch' | 'expired' | 'unopenable' }

/**
 * Open one `VaultDelivery` answer for the request `ask`, at `nowMs`. The answer must name the very grant and
 * key that were asked (`mismatch`), carry a positive integer version and a parseable expiry still in the
 * future (`expired`), and authenticate under the AAD rebuilt from `ask` + that version and expiry. The lease
 * is `min(expiresAt, now + 1 h)`: never past the release's expiry, never longer than the contract allows.
 */
export function openVaultDelivery(body: unknown, ask: VaultUseAsk, envelopePrivate: KeyObject, nowMs: number): VaultDeliveryOpen {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const sealed = (b.sealed && typeof b.sealed === 'object' ? b.sealed : {}) as Record<string, unknown>
  if (typeof b.grantId !== 'string' || typeof b.keyId !== 'string' || typeof b.expiresAt !== 'string' || typeof sealed.enc !== 'string' || typeof sealed.ct !== 'string') return { ok: false, code: 'malformed' }
  if (typeof b.version !== 'number' || !Number.isSafeInteger(b.version) || b.version < 1) return { ok: false, code: 'malformed' }
  if (b.grantId !== ask.grantId || b.keyId !== ask.keyId) return { ok: false, code: 'mismatch' }
  const expiresMs = Date.parse(b.expiresAt)
  if (!Number.isFinite(expiresMs)) return { ok: false, code: 'malformed' }
  if (expiresMs <= nowMs) return { ok: false, code: 'expired' }
  const binding: VaultDeliveryBinding = { ...ask, version: b.version, expiresAt: b.expiresAt }
  let plain: Buffer
  try { plain = hpkeOpen(envelopePrivate, new TextEncoder().encode(VAULT_USE_INFO), vaultDeliveryAad(binding), { enc: sealed.enc, ct: sealed.ct }) } catch { return { ok: false, code: 'unopenable' } }
  const value = new TextDecoder('utf-8', { fatal: false }).decode(plain)
  plain.fill(0)
  return { ok: true, value, version: b.version, expiresAt: b.expiresAt, leaseUntilMs: Math.min(expiresMs, nowMs + VAULT_LEASE_MS) }
}

/** The `vault.revoked` tunnel frame (02-tunnel.md §3, contract 1.17), strictly parsed. */
export const VAULT_REVOKE_REASONS = ['grant_revoked', 'access_lost', 'machine_gone', 'not_released', 'key_deleted', 'release_changed', 'value_changed'] as const
export type VaultRevokeReason = typeof VAULT_REVOKE_REASONS[number]
/** `value_changed` and `release_changed` mean the machine MAY ask again; every other reason is final for that key. */
export const vaultRevokeIsFinal = (r: VaultRevokeReason): boolean => r !== 'value_changed' && r !== 'release_changed'
export function parseVaultRevoked(raw: unknown): { grantId: string; keyId: string; reason: VaultRevokeReason } | null {
  const f = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  if (f.t !== 'vault.revoked' || typeof f.grantId !== 'string' || !/^vgr_[0-9a-f]{32}$/.test(f.grantId)) return null
  if (typeof f.keyId !== 'string' || !/^vk_[A-Za-z0-9_-]{1,64}$/.test(f.keyId)) return null
  // An unknown reason is still a revocation (tolerant reader): treated as final.
  const reason = (VAULT_REVOKE_REASONS as readonly unknown[]).includes(f.reason) ? f.reason as VaultRevokeReason : 'grant_revoked'
  return { grantId: f.grantId, keyId: f.keyId, reason }
}
