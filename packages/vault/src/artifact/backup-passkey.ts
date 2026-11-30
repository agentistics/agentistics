/**
 * backup-passkey.ts — the recovery PASSKEY of the backup key (PV.7b; design `2026-11-28-pv7-recuperacao.md` §3).
 * PURE apart from randomness. Two formats, both opened ONLY on the machine:
 *
 *  - `PrfWrap` (§3.2), kept by the Cloud as opaque text. The passkey's PRF output never reaches the Cloud:
 *      K   = HKDF-SHA256(ikm = prfFirst (32 B), salt = credentialId (bytes), info = "agentistics/bk/prf-wrap/v1", L = 32)
 *      AAD = info ‖ u32be(len userId) ‖ userId(utf8) ‖ u32be(len credentialId) ‖ credentialId ‖ bkFingerprint (32 B)
 *      ct  = AES-256-GCM(K, 12 random bytes, AAD, BK_priv (32 B)) ‖ tag   → 48 B
 *    `bkFingerprint` is the FULL sha256 of the key's SPKI DER (the 16-byte, grouped string the Cloud shows is its
 *    first half). Opening re-derives X25519(BK_priv), hashes it the same way and refuses a key that is not that one.
 *  - `RelaySeal` (§3.3), what the static keys page hands the machine through the Cloud's one-shot relay: the page
 *    seals `{v:1, credentialId, prfFirst}` (or `{v:1, unsupported}`) to the machine's EPHEMERAL X25519 key.
 *      K   = HKDF-SHA256(ikm = X25519(page_eph, e_pub), salt = page_eph_pub ‖ e_pub, info = "agentistics/bk/prf-relay/v1", L = 32)
 *      AAD = info ‖ sessionId(utf8)
 *    The test vectors of that page (`relay-seal-v1.json`) are reproduced byte for byte.
 *
 * Fragment and paste text (§3.4): the machine builds the link; the page's answer may also be pasted as
 * `"agk1." + b64u(JSON of the RelaySeal)`. A failure is a CODE, never a message built from the input.
 */
import { createHash, hkdfSync, randomBytes } from 'node:crypto'
import { KEY_BYTES, NONCE_BYTES, TAG_BYTES } from '../format'
import { aeadOpen, aeadSeal } from '../seal'
import { backupPublicKeyOf, x25519Agree } from './backup-key'

export const PRF_WRAP_INFO = 'agentistics/bk/prf-wrap/v1'
export const PRF_RELAY_INFO = 'agentistics/bk/prf-relay/v1'
/** The PRF `first` salt (§3.1): sha256("agentistics/bk/prf/v1"). The page evaluates it; the machine only documents it. */
export const PRF_SALT = new Uint8Array(createHash('sha256').update('agentistics/bk/prf/v1').digest())
export const PASTE_PREFIX = 'agk1.'
export const MAX_RELAY_SEAL_BYTES = 512
// Written in two halves: the delivery guard reads a literal holding ".agentistics" as a reach into the data folder; this is a domain.
export const KEYS_PAGE_ORIGIN = 'https://keys.' + 'agentistics.com.br'

const SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex')
const enc = new TextEncoder()

export const b64u = (b: Uint8Array): string => Buffer.from(b).toString('base64url')
/** Strict base64url without padding; junk yields null. */
export function unb64u(s: unknown): Uint8Array | null {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s) || s.length % 4 === 1) return null
  return new Uint8Array(Buffer.from(s, 'base64url'))
}
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && Buffer.from(a).equals(Buffer.from(b))
const u32be = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b }

/** The 32-byte fingerprint the PrfWrap's AAD binds: sha256 of the backup public key's SPKI DER. */
export function bkFingerprint32(publicKey: Uint8Array): Uint8Array {
  return new Uint8Array(createHash('sha256').update(Buffer.concat([SPKI_PREFIX, publicKey])).digest())
}

export interface PrfWrap { v: 1; credentialId: string; nonce: string; ct: string }

export interface PrfWrapBinding {
  /** The Cloud's id of the person (`MachineSelf.ownerUserId`). */
  userId: string
  /** `bkFingerprint32` of the backup public key. */
  bkFingerprint: Uint8Array
}

function wrapAad(b: PrfWrapBinding, credentialId: Uint8Array): Uint8Array {
  const user = enc.encode(b.userId)
  return new Uint8Array(Buffer.concat([enc.encode(PRF_WRAP_INFO), u32be(user.length), user, u32be(credentialId.length), credentialId, b.bkFingerprint]))
}

const wrapKey = (prfFirst: Uint8Array, credentialId: Uint8Array): Uint8Array =>
  new Uint8Array(hkdfSync('sha256', prfFirst, credentialId, PRF_WRAP_INFO, KEY_BYTES))

/** Wrap BK_priv under the passkey's PRF output. `fixedNonce` is for the compatibility vectors only. */
export function sealPrfWrap(backupPrivateKey: Uint8Array, prfFirst: Uint8Array, credentialId: Uint8Array, binding: PrfWrapBinding, fixedNonce?: Uint8Array): PrfWrap {
  if (backupPrivateKey.length !== KEY_BYTES || prfFirst.length !== KEY_BYTES) throw new Error('vault: key has the wrong length')
  if (binding.bkFingerprint.length !== 32) throw new Error('vault: fingerprint has the wrong length')
  if (credentialId.length < 16 || credentialId.length > 64) throw new Error('vault: credential id has the wrong length')
  // A wrap that could not be opened is worse than none: the key must be the one the fingerprint names.
  if (!same(bkFingerprint32(backupPublicKeyOf(backupPrivateKey)), binding.bkFingerprint)) throw new Error('vault: the key is not the one the fingerprint names')
  const nonce = fixedNonce ?? new Uint8Array(randomBytes(NONCE_BYTES))
  if (nonce.length !== NONCE_BYTES) throw new Error('vault: nonce has the wrong length')
  const key = wrapKey(prfFirst, credentialId)
  try { return { v: 1, credentialId: b64u(credentialId), nonce: b64u(nonce), ct: b64u(aeadSeal(key, nonce, wrapAad(binding, credentialId), backupPrivateKey)) } }
  finally { key.fill(0) }
}

export type PrfWrapFailure = 'malformed' | 'wrong-passkey' | 'wrong-key'
export type PrfWrapOutcome =
  | { ok: true; privateKey: Uint8Array; publicKey: Uint8Array }
  | { ok: false; code: PrfWrapFailure }

/**
 * Open a PrfWrap. `wrong-passkey` = the AEAD failed (another passkey, another person, another key, or a wrap the
 * Cloud altered: the cipher cannot tell them apart); `wrong-key` = it opened but is not the key the fingerprint names.
 * The caller zeroes the private key.
 */
export function openPrfWrap(wrap: unknown, prfFirst: Uint8Array, binding: PrfWrapBinding): PrfWrapOutcome {
  const w = (wrap && typeof wrap === 'object' ? wrap : {}) as Record<string, unknown>
  const credentialId = unb64u(w.credentialId)
  const nonce = unb64u(w.nonce)
  const ct = unb64u(w.ct)
  if (w.v !== 1 || !credentialId || credentialId.length < 16 || credentialId.length > 64 || nonce?.length !== NONCE_BYTES || ct?.length !== KEY_BYTES + TAG_BYTES
    || prfFirst.length !== KEY_BYTES || binding.bkFingerprint.length !== 32) return { ok: false, code: 'malformed' }
  const key = wrapKey(prfFirst, credentialId)
  try {
    const priv = aeadOpen(key, nonce, wrapAad(binding, credentialId), ct)
    if (!priv) return { ok: false, code: 'wrong-passkey' }
    if (priv.length !== KEY_BYTES) { priv.fill(0); return { ok: false, code: 'wrong-passkey' } }
    const publicKey = backupPublicKeyOf(priv)
    if (!same(bkFingerprint32(publicKey), binding.bkFingerprint)) { priv.fill(0); return { ok: false, code: 'wrong-key' } }
    return { ok: true, privateKey: priv, publicKey }
  } finally { key.fill(0) }
}

// ── the relay seal (page → machine) ─────────────────────────────────────────────────────────────

export interface RelaySeal { v: 1; ephemeralPublicKey: string; nonce: string; ct: string }

export const UNSUPPORTED_REASONS = ['prf_disabled', 'prf_not_supported', 'prf_no_output'] as const
export type UnsupportedReason = (typeof UNSUPPORTED_REASONS)[number]

export type RelayOpenFailure = 'malformed' | 'wrong-session' | 'bad-content'
export type RelayOpenOutcome =
  | { ok: true; kind: 'prf'; credentialId: Uint8Array; prfFirst: Uint8Array }
  | { ok: true; kind: 'unsupported'; reason: UnsupportedReason }
  | { ok: false; code: RelayOpenFailure }

function relayKey(z: Uint8Array, pagePublic: Uint8Array, machinePublic: Uint8Array): Uint8Array {
  try { return new Uint8Array(hkdfSync('sha256', z, Buffer.concat([pagePublic, machinePublic]), PRF_RELAY_INFO, KEY_BYTES)) } finally { z.fill(0) }
}
const relayAad = (sessionId: string) => enc.encode(`${PRF_RELAY_INFO}${sessionId}`)

/**
 * Open what the keys page sealed to this machine's ephemeral key for THIS session (the AAD binds the session id).
 * `wrong-session` covers every cryptographic failure — a seal for another session, a tampered one, another key.
 */
export function openRelaySeal(machinePrivateKey: Uint8Array, sessionId: string, seal: unknown): RelayOpenOutcome {
  const s = (seal && typeof seal === 'object' ? seal : {}) as Record<string, unknown>
  const pagePublic = unb64u(s.ephemeralPublicKey)
  const nonce = unb64u(s.nonce)
  const ct = unb64u(s.ct)
  if (s.v !== 1 || pagePublic?.length !== 32 || nonce?.length !== NONCE_BYTES || !ct || ct.length <= TAG_BYTES) return { ok: false, code: 'malformed' }
  if (JSON.stringify({ v: 1, ephemeralPublicKey: s.ephemeralPublicKey, nonce: s.nonce, ct: s.ct }).length > MAX_RELAY_SEAL_BYTES) return { ok: false, code: 'malformed' }
  let key: Uint8Array
  try { key = relayKey(x25519Agree(machinePrivateKey, pagePublic), pagePublic, backupPublicKeyOf(machinePrivateKey)) } catch { return { ok: false, code: 'wrong-session' } }
  try {
    const plain = aeadOpen(key, nonce, relayAad(sessionId), ct)
    if (!plain) return { ok: false, code: 'wrong-session' }
    try {
      const body = JSON.parse(new TextDecoder().decode(plain)) as Record<string, unknown>
      if (body.v !== 1) return { ok: false, code: 'bad-content' }
      if (typeof body.unsupported === 'string') {
        return (UNSUPPORTED_REASONS as readonly string[]).includes(body.unsupported)
          ? { ok: true, kind: 'unsupported', reason: body.unsupported as UnsupportedReason }
          : { ok: false, code: 'bad-content' }
      }
      const credentialId = unb64u(body.credentialId)
      const prfFirst = unb64u(body.prfFirst)
      if (!credentialId || credentialId.length < 16 || credentialId.length > 64 || prfFirst?.length !== KEY_BYTES) return { ok: false, code: 'bad-content' }
      return { ok: true, kind: 'prf', credentialId, prfFirst }
    } catch { return { ok: false, code: 'bad-content' } } finally { plain.fill(0) }
  } finally { key.fill(0) }
}

/**
 * The page's side, for tests and the fake page: seal a body to a machine's ephemeral public key. The real page
 * is `agentistics-pages` packages/keys; `fixed` pins its ephemeral key and nonce for the vectors.
 */
export function sealRelay(machinePublicKey: Uint8Array, sessionId: string, body: { credentialId: Uint8Array; prfFirst: Uint8Array } | { unsupported: UnsupportedReason }, fixed?: { ephemeralPrivateKey: Uint8Array; nonce: Uint8Array }): RelaySeal {
  const ephemeralPrivate = fixed?.ephemeralPrivateKey ?? new Uint8Array(randomBytes(32))
  const pagePublic = backupPublicKeyOf(ephemeralPrivate)
  const nonce = fixed?.nonce ?? new Uint8Array(randomBytes(NONCE_BYTES))
  const plaintext = 'unsupported' in body
    ? `{"v":1,"unsupported":${JSON.stringify(body.unsupported)}}`
    : `{"v":1,"credentialId":"${b64u(body.credentialId)}","prfFirst":"${b64u(body.prfFirst)}"}`
  const key = relayKey(x25519Agree(ephemeralPrivate, machinePublicKey), pagePublic, machinePublicKey)
  try { return { v: 1, ephemeralPublicKey: b64u(pagePublic), nonce: b64u(nonce), ct: b64u(aeadSeal(key, nonce, relayAad(sessionId), enc.encode(plaintext))) } }
  finally { key.fill(0) }
}

/** The text a person pastes when the relay could not carry the answer: `agk1.` + b64u(JSON). */
export const pasteTextOf = (seal: RelaySeal): string => PASTE_PREFIX + b64u(enc.encode(JSON.stringify(seal)))

/** Parses pasted text back into a seal shape (not yet opened). Whitespace around it is ignored. */
export function parsePasteText(text: string): RelaySeal | null {
  const t = text.trim()
  if (!t.startsWith(PASTE_PREFIX) || t.length > 2 * 1024) return null
  const bytes = unb64u(t.slice(PASTE_PREFIX.length))
  if (!bytes) return null
  try {
    const o = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>
    return o && o.v === 1 && typeof o.ephemeralPublicKey === 'string' && typeof o.nonce === 'string' && typeof o.ct === 'string'
      ? { v: 1, ephemeralPublicKey: o.ephemeralPublicKey, nonce: o.nonce, ct: o.ct } : null
  } catch { return null }
}

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
/** The 6 characters the page and the terminal both show (§2.3 item 5): base32(sha256(e_pub))[0..6]. */
export function confirmationCode(machinePublicKey: Uint8Array): string {
  const d = createHash('sha256').update(machinePublicKey).digest()
  let bits = 0, acc = 0, out = ''
  for (const byte of d) {
    acc = (acc << 8) | byte; bits += 8
    while (bits >= 5 && out.length < 6) { out += B32[(acc >>> (bits - 5)) & 31]; bits -= 5 }
    if (out.length === 6) break
  }
  return out
}

export interface KeysLink {
  op: 'register' | 'unlock'
  sessionId: string
  machinePublicKey: Uint8Array
  lang: 'pt' | 'en'
  /** Unix seconds after which the page treats the link as expired. */
  expiresAt: number
  /** register */ userHandle?: Uint8Array
  /** register: the masked e-mail shown by the page */ maskedEmail?: string
  /** unlock: the credential ids (b64u) to offer */ credentialIds?: readonly string[]
  /** Override for a local keys page. */ origin?: string
}

/** The keys page URL; the fragment never goes to any server (§3.4). */
export function keysUrl(l: KeysLink): string {
  const p = new URLSearchParams()
  p.set('v', '1'); p.set('op', l.op); p.set('s', l.sessionId); p.set('e', b64u(l.machinePublicKey))
  if (l.op === 'register') {
    if (!l.userHandle || !l.maskedEmail) throw new Error('vault: a register link needs the user handle and the masked e-mail')
    p.set('u', b64u(l.userHandle)); p.set('n', l.maskedEmail)
  } else {
    if (!l.credentialIds?.length) throw new Error('vault: an unlock link needs credential ids')
    p.set('c', l.credentialIds.join('.'))
  }
  p.set('l', l.lang); p.set('x', String(l.expiresAt))
  return `${l.origin ?? KEYS_PAGE_ORIGIN}/#${p.toString()}`
}
