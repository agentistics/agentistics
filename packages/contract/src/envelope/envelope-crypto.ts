/**
 * envelope-crypto.ts — the sealed envelope, v2, ISOMORPHIC.
 *
 * One async API that runs on two crypto backends with byte-identical output:
 *   - WebCrypto (`backend-webcrypto.ts`) — the viewer's browser, whose X25519 key is a
 *     NON-EXTRACTABLE `CryptoKey` kept in IndexedDB and never exported;
 *   - `node:crypto` (`backend-node.ts`) — the machine (agentop, Bun or Node).
 * Both are held to ONE vector set (`envelope-v2-vectors.json`), so a divergence between them is a
 * failing test, never an envelope one side seals and the other cannot open.
 *
 * Used by the Cloud tunnel's channel handshake (agentistics-cloud docs/specs/contract/02-tunnel.md
 * §1, decision T1: X25519 only, no P-256 fallback). `instanceId` there is
 * `cloudInstanceId(workspaceId)` = `"agentistics-cloud:" + workspaceId`.
 *
 * THE CONSTRUCTION — unchanged from the v2 machine-to-machine envelope it was lifted from, byte for
 * byte (the vector set carries an envelope sealed by that original `node:crypto`-only module, and
 * both backends open it):
 *
 *   ephemeral    E  = fresh X25519 keypair, ONE PER MESSAGE
 *   dh1          = X25519(E.priv,  recipient.pub)     — confidentiality + freshness
 *   dh2          = X25519(sender.priv, recipient.pub) — SENDER AUTHENTICITY
 *   key          = HKDF-SHA256(ikm = dh1 || dh2, salt = E.pub || recipient.pub, info = header)
 *   ciphertext   = AES-256-GCM(key, iv = 12 random bytes, aad = canonical header JSON)
 *
 * Public keys are base64 SPKI DER (44 bytes); private keys, where they exist as bytes at all, are
 * base64 PKCS#8 DER (48 bytes) — and in the SPKI form the salt is built from, exactly as before.
 *
 * WHY THE PIN IS LOAD-BEARING. `dh2` proves the sender holds the private key matching the header's
 * `senderPublicKey`; it cannot prove that key belongs to the party the header names, because the
 * key came from a directory the relay controls. `open` refuses when the header's sender key differs
 * from the PINNED one, BEFORE any key agreement. It also requires the caller to state the sender,
 * recipient and instance the transport claimed, and refuses any disagreement with the sealed header
 * — an authenticated header proves the relay could not REWRITE those fields, not that it did not
 * CHOOSE what it reports beside the ciphertext.
 */

/** Bumped whenever the sealed struct or the AAD changes. `open` refuses any other version. */
export const ENVELOPE_VERSION = 2

/** Domain separation (kept at `-v1`: it is part of the v2 AAD, and changing it breaks every seal). */
const HKDF_PREFIX = 'agentistics-envelope-v1'

const IV_BYTES = 12
const KEY_BYTES = 32
const TAG_BYTES = 16

/** How old a sealed envelope may be when opened (a mailbox exists because peers are offline). */
export const ENVELOPE_FRESH_MS = 7 * 24 * 60 * 60_000
/** Tolerance for two clocks disagreeing. Beyond it, a future date is a fabrication. */
export const ENVELOPE_SKEW_MS = 60 * 60_000

/** The Cloud tunnel's anti-re-scoping value (02-tunnel.md §1). */
export function cloudInstanceId(workspaceId: string): string {
  return `agentistics-cloud:${workspaceId}`
}

/** What the page says when the browser cannot do X25519 (T1: there is no fallback). */
export const X25519_UNSUPPORTED_MESSAGE = {
  en: 'Update your browser: Chrome 133+, Firefox 130+, Safari 17+',
  pt: 'Atualize o navegador: Chrome 133+, Firefox 130+, Safari 17+',
} as const

/**
 * The browser (or runtime) has no WebCrypto X25519, or no `crypto.subtle` at all (an insecure
 * context). Typed so the viewer page can tell it apart from every other failure and render
 * `X25519_UNSUPPORTED_MESSAGE` instead of a generic error.
 */
export class X25519UnsupportedError extends Error {
  readonly code = 'x25519_unsupported' as const
  constructor(readonly detail?: string) {
    super(X25519_UNSUPPORTED_MESSAGE.en)
    this.name = 'X25519UnsupportedError'
  }
}

/**
 * A local private key: base64 PKCS#8 DER (the machine's 0600 file), or — on the WebCrypto backend
 * only — a `CryptoKey`, which may be non-extractable.
 */
export type EnvelopePrivateKey = string | CryptoKey

/** The primitives the construction needs. Everything above them is shared code. */
export interface EnvelopeBackend {
  readonly name: 'webcrypto' | 'node'
  /** A fresh X25519 keypair; the public half as SPKI DER. */
  generateEphemeral(): Promise<{ privateKey: EnvelopePrivateKey; publicSpki: Uint8Array }>
  /** X25519(priv, peer) → 32 bytes. Throws on a key it cannot use. */
  x25519(privateKey: EnvelopePrivateKey, peerSpki: Uint8Array): Promise<Uint8Array>
  /** The SPKI DER public half of a PKCS#8 private key (base64). */
  publicSpkiOf(pkcs8B64: string): Promise<Uint8Array>
  hkdfSha256(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array>
  aesGcmEncrypt(key: Uint8Array, iv: Uint8Array, aad: Uint8Array, plaintext: Uint8Array): Promise<{ ciphertext: Uint8Array; tag: Uint8Array }>
  /** Throws when authentication fails. */
  aesGcmDecrypt(key: Uint8Array, iv: Uint8Array, aad: Uint8Array, ciphertext: Uint8Array, tag: Uint8Array): Promise<Uint8Array>
  randomBytes(n: number): Uint8Array
  sha256(data: Uint8Array): Promise<Uint8Array>
  /** A long-term keypair as base64 DER (machine side; the browser generates its own non-extractable key). */
  generateKeypair(): Promise<{ publicKey: string; privateKey: string }>
}

export interface SealedEnvelope {
  v: number
  /** Who sealed it. Authenticated by `dh2` AGAINST THE PINNED KEY, never on its own. */
  senderMachineId: string
  recipientMachineId: string
  /** The sender's long-term public key, base64 SPKI DER — compared against the pin by `open`. */
  senderPublicKey: string
  /** This message's ephemeral public key, base64 SPKI DER. */
  ephemeralPublicKey: string
  /** The scope this envelope is FOR (on the Cloud: `cloudInstanceId(workspaceId)`). In the AAD. */
  instanceId: string
  iv: string
  ciphertext: string
  tag: string
  createdAt: string
}

export type OpenFailure =
  | 'sender_key_changed'
  | 'malformed'
  | 'version_mismatch'
  | 'undecryptable'
  | 'sender_mismatch'
  | 'recipient_mismatch'
  | 'instance_mismatch'
  | 'stale'

export type OpenResult = { ok: true; plaintext: string } | { ok: false; reason: OpenFailure }

// ── base64 / bytes, without Buffer (the browser has none) ──────────────────────────────────────

const enc = new TextEncoder()
const dec = new TextDecoder('utf-8', { fatal: true })

export function toB64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

/** Strict: anything that does not re-encode to itself (junk, missing padding) is `null`. */
export function fromB64(b64: unknown): Uint8Array | null {
  if (typeof b64 !== 'string' || b64 === '') return null
  let bin: string
  try { bin = atob(b64) } catch { return null }
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out.length > 0 && toB64(out) === b64 ? out : null
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) { out.set(p, o); o += p.length }
  return out
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

// ── the construction ───────────────────────────────────────────────────────────────────────────

/** The exact bytes authenticated (GCM AAD) and mixed into the KDF `info`. Field ORDER is contract. */
function headerBytes(env: Omit<SealedEnvelope, 'ciphertext' | 'tag' | 'iv'>): Uint8Array {
  return enc.encode(JSON.stringify([
    HKDF_PREFIX,
    env.v,
    env.senderMachineId,
    env.recipientMachineId,
    env.senderPublicKey,
    env.ephemeralPublicKey,
    env.instanceId,
    env.createdAt,
  ]))
}

function deriveKey(b: EnvelopeBackend, dh1: Uint8Array, dh2: Uint8Array, ephemeralPub: Uint8Array, recipientPub: Uint8Array, header: Uint8Array): Promise<Uint8Array> {
  return b.hkdfSha256(concat(dh1, dh2), concat(ephemeralPub, recipientPub), header, KEY_BYTES)
}

/** A long-term keypair, base64 DER (SPKI public / PKCS#8 private). */
export function generateMachineKeypair(backend: EnvelopeBackend): Promise<{ publicKey: string; privateKey: string }> {
  return backend.generateKeypair()
}

/**
 * First 16 bytes of the key's SHA-256, eight groups of four hex characters. Total: junk → `''`.
 */
export async function fingerprintOf(backend: EnvelopeBackend, publicKeyB64: string): Promise<string> {
  const der = fromB64(publicKeyB64)
  if (!der) return ''
  const h = hex(await backend.sha256(der)).slice(0, 32)
  return (h.match(/.{4}/g) ?? []).join(' ')
}

export interface SealInput {
  plaintext: string
  senderMachineId: string
  senderPrivateKey: EnvelopePrivateKey
  senderPublicKey: string
  recipientMachineId: string
  recipientPublicKey: string
  instanceId: string
  createdAt?: string
  /**
   * TEST VECTORS ONLY. Fixes the ephemeral key (base64 PKCS#8) and the IV so a vector is
   * reproducible. Never set in production: a fixed ephemeral+IV under one recipient key reuses a
   * GCM nonce under one key.
   */
  deterministic?: { ephemeralPrivateKey: string; iv: string }
}

export async function seal(backend: EnvelopeBackend, input: SealInput): Promise<SealedEnvelope> {
  const recipientPub = fromB64(input.recipientPublicKey)
  if (!recipientPub) throw new Error('invalid recipient public key')
  if (typeof input.senderPrivateKey === 'string' && !fromB64(input.senderPrivateKey)) throw new Error('invalid sender private key')

  let ephemeralPriv: EnvelopePrivateKey
  let ephemeralPub: Uint8Array
  let iv: Uint8Array
  if (input.deterministic) {
    ephemeralPriv = input.deterministic.ephemeralPrivateKey
    ephemeralPub = await backend.publicSpkiOf(ephemeralPriv)
    const fixedIv = fromB64(input.deterministic.iv)
    if (!fixedIv || fixedIv.length !== IV_BYTES) throw new Error('invalid deterministic iv')
    iv = fixedIv
  } else {
    const e = await backend.generateEphemeral()
    ephemeralPriv = e.privateKey
    ephemeralPub = e.publicSpki
    iv = backend.randomBytes(IV_BYTES)
  }

  const header = {
    v: ENVELOPE_VERSION,
    senderMachineId: input.senderMachineId,
    recipientMachineId: input.recipientMachineId,
    senderPublicKey: input.senderPublicKey,
    ephemeralPublicKey: toB64(ephemeralPub),
    instanceId: input.instanceId,
    createdAt: input.createdAt ?? new Date().toISOString(),
  }
  const aad = headerBytes(header)
  const dh1 = await backend.x25519(ephemeralPriv, recipientPub)
  const dh2 = await backend.x25519(input.senderPrivateKey, recipientPub)
  const key = await deriveKey(backend, dh1, dh2, ephemeralPub, recipientPub, aad)
  const { ciphertext, tag } = await backend.aesGcmEncrypt(key, iv, aad, enc.encode(input.plaintext))
  return { ...header, iv: toB64(iv), ciphertext: toB64(ciphertext), tag: toB64(tag) }
}

/** Shape-validate WITHOUT cryptography, so the caller can look the pin up by the id INSIDE the seal. */
export function peekEnvelope(raw: unknown): SealedEnvelope | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const e = raw as Record<string, unknown>
  if (typeof e.v !== 'number') return null
  for (const k of ['senderMachineId', 'recipientMachineId', 'senderPublicKey', 'ephemeralPublicKey', 'instanceId', 'iv', 'ciphertext', 'tag', 'createdAt']) {
    if (typeof e[k] !== 'string') return null
  }
  return e as unknown as SealedEnvelope
}

/** sha256 hex of the SEALED BYTES (ciphertext NUL tag) — the replay key, never a relay-minted id. */
export async function envelopeDigest(backend: EnvelopeBackend, env: Pick<SealedEnvelope, 'ciphertext' | 'tag'>): Promise<string> {
  return hex(await backend.sha256(enc.encode(`${env.ciphertext}\0${env.tag}`)))
}

export interface OpenInput {
  envelope: unknown
  recipientPrivateKey: EnvelopePrivateKey
  /**
   * The recipient's own public key (base64 SPKI). REQUIRED when `recipientPrivateKey` is a
   * `CryptoKey` (a non-extractable key cannot yield it); derived from the PKCS#8 otherwise.
   */
  recipientPublicKey?: string
  /** The key PINNED for the named sender, or `null` at first sight. */
  pinnedSenderPublicKey: string | null
  /** REQUIRED: who the TRANSPORT said sent this. */
  expectedSenderMachineId: string
  /** REQUIRED: this party's own id. */
  expectedRecipientMachineId: string
  /** REQUIRED: the scope it arrived on (on the Cloud: `cloudInstanceId(workspaceId)`). */
  expectedInstanceId: string
  now?: Date
}

export async function open(backend: EnvelopeBackend, input: OpenInput): Promise<OpenResult> {
  const env = peekEnvelope(input.envelope)
  if (!env) return { ok: false, reason: 'malformed' }
  if (env.v !== ENVELOPE_VERSION) return { ok: false, reason: 'version_mismatch' }

  if (env.senderMachineId !== input.expectedSenderMachineId) return { ok: false, reason: 'sender_mismatch' }
  if (env.recipientMachineId !== input.expectedRecipientMachineId) return { ok: false, reason: 'recipient_mismatch' }
  if (env.instanceId !== input.expectedInstanceId) return { ok: false, reason: 'instance_mismatch' }

  const now = (input.now ?? new Date()).getTime()
  const created = Date.parse(env.createdAt)
  if (!(created <= now + ENVELOPE_SKEW_MS && created >= now - ENVELOPE_FRESH_MS)) return { ok: false, reason: 'stale' }

  if (input.pinnedSenderPublicKey !== null && input.pinnedSenderPublicKey !== env.senderPublicKey) {
    return { ok: false, reason: 'sender_key_changed' }
  }

  if (typeof input.recipientPrivateKey !== 'string' && input.recipientPublicKey === undefined) {
    throw new TypeError('open: recipientPublicKey is required when the private key is a CryptoKey')
  }

  const senderPub = fromB64(env.senderPublicKey)
  const ephemeralPub = fromB64(env.ephemeralPublicKey)
  const iv = fromB64(env.iv)
  const ciphertext = env.ciphertext === '' ? new Uint8Array(0) : fromB64(env.ciphertext)
  const tag = fromB64(env.tag)
  if (typeof input.recipientPrivateKey === 'string' && !fromB64(input.recipientPrivateKey)) return { ok: false, reason: 'malformed' }
  if (!senderPub || !ephemeralPub || !iv || !ciphertext || !tag || tag.length !== TAG_BYTES) return { ok: false, reason: 'malformed' }

  try {
    const recipientPub = input.recipientPublicKey !== undefined
      ? fromB64(input.recipientPublicKey)
      : await backend.publicSpkiOf(input.recipientPrivateKey as string)
    if (!recipientPub) return { ok: false, reason: 'malformed' }
    const aad = headerBytes(env)
    const dh1 = await backend.x25519(input.recipientPrivateKey, ephemeralPub)
    const dh2 = await backend.x25519(input.recipientPrivateKey, senderPub)
    const key = await deriveKey(backend, dh1, dh2, ephemeralPub, recipientPub, aad)
    const plaintext = await backend.aesGcmDecrypt(key, iv, aad, ciphertext, tag)
    return { ok: true, plaintext: dec.decode(plaintext) }
  } catch {
    return { ok: false, reason: 'undecryptable' }
  }
}
