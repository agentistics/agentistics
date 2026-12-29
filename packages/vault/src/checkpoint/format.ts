/**
 * agentistics-checkpoint/v1: the constants, the error codes, the canonical JSON (JCS), the AAD and the
 * binary header. PURE: no I/O and no randomness.
 *
 * This file is shared word for word between every copy of the library. Only `index.ts` differs, because
 * it plugs in each copy's own HPKE. The spec: `docs/checkpoint-format.md`.
 *
 * Nothing here logs, and no failure carries input: a refusal is a CODE.
 */

export const CHECKPOINT_FORMAT = 'agentistics-checkpoint/v1'
/** The 8 bytes every sealed checkpoint starts with: "AGXCKPT" and the format version 0x01. */
export const MAGIC = new Uint8Array([0x41, 0x47, 0x58, 0x43, 0x4b, 0x50, 0x54, 0x01])
export const HEADER_MAX_BYTES = 64 * 1024
export const ALG = 'A256GCM-STREAM'
/** Plaintext bytes per STREAM segment. Every segment but the last is exactly this long. */
export const SEGMENT_BYTES = 64 * 1024
export const TAG_BYTES = 16
export const KEY_BYTES = 32
export const NONCE_PREFIX_BYTES = 7
export const AAD_LABEL = 'agx-ckpt/v1'
export const STREAM_KEY_INFO = 'agx-ckpt/v1/stream'
export const DEVICE_HPKE_INFO = 'agx-ckpt/v1/device'
export const KMS_PURPOSE = 'runner/checkpoint'
export const COMPRESSION = 'zstd'

const MIB = 1024 * 1024
/** The ceiling of one checkpoint: the assembled tar, before compression. */
export const CHECKPOINT_MAX_BYTES = 512 * MIB
/**
 * The ceiling of the sealed payload (the compressed tar). zstd can grow incompressible input by a few
 * bytes per 128 KiB block, so a tar at the ceiling must still seal: 1 MiB of slack covers it many times.
 */
export const PAYLOAD_MAX_BYTES = CHECKPOINT_MAX_BYTES + MIB
/** The ceiling of `untracked.tar`. What does not fit is left out and listed in `excluded`. */
export const UNTRACKED_MAX_BYTES = 100 * MIB

export type CheckpointFailure =
  | 'malformed' // the bytes are not a v1 checkpoint (magic, header, segment shape)
  | 'unsupported' // a version, algorithm, compression or envelope this code does not know
  | 'binding' // the header names a different session, seq, manifest, purpose or recipient than the reader expects
  | 'key' // the content key could not be unwrapped
  | 'tampered' // a segment did not authenticate (wrong AAD, swapped, reordered, forged last flag)
  | 'truncated' // the stream ended before its last segment
  | 'trailing' // bytes after the last segment
  | 'too-large' // over CHECKPOINT_MAX_BYTES / PAYLOAD_MAX_BYTES
  | 'entry-changed' // an entry's bytes did not match the size or sha256 it was declared with
  | 'manifest' // the manifest is invalid, or the entries do not match it

/** A checkpoint that cannot be built, sealed, opened or verified. The message holds the code only. */
export class CheckpointError extends Error {
  constructor(readonly code: CheckpointFailure) {
    super(`checkpoint: ${code}`)
    this.name = 'CheckpointError'
  }
}

/** A session id, as it travels in the AAD: no `|`, so the AAD splits one way only. */
export const ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/

export const utf8 = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, 'utf8'))
export const toHex = (b: Uint8Array): string => Buffer.from(b).toString('hex')
export const toB64 = (b: Uint8Array): string => Buffer.from(b).toString('base64')
export const toB64url = (b: Uint8Array): string => Buffer.from(b).toString('base64url')

/** Strict base64 / base64url decoding: anything that does not round-trip is refused. */
export function fromB64(s: unknown, url = false): Uint8Array {
  if (typeof s !== 'string') throw new CheckpointError('malformed')
  const b = Buffer.from(s, url ? 'base64url' : 'base64')
  if (b.toString(url ? 'base64url' : 'base64') !== s) throw new CheckpointError('malformed')
  return new Uint8Array(b)
}

export function concat(parts: readonly Uint8Array[]): Uint8Array {
  return new Uint8Array(Buffer.concat(parts.map(p => Buffer.from(p.buffer, p.byteOffset, p.byteLength))))
}

/** Collects pieces of any size into one growing buffer that hands out fixed-size units. */
export class Rebuffer {
  private parts: Uint8Array[] = []
  length = 0
  push(b: Uint8Array): void {
    if (b.length === 0) return
    this.parts.push(b)
    this.length += b.length
  }
  take(n: number): Uint8Array {
    const all = this.parts.length === 1 ? this.parts[0]! : concat(this.parts)
    const head = all.subarray(0, n)
    const rest = all.subarray(n)
    this.parts = rest.length > 0 ? [rest] : []
    this.length = rest.length
    return head
  }
}

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json }

/**
 * RFC 8785 (JCS) for the values this format uses: object keys sorted by UTF-16 code unit, no white space,
 * strings and numbers as ECMAScript `JSON.stringify` writes them. Non-finite numbers are refused.
 * `undefined` members are dropped, as `JSON.stringify` does.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new CheckpointError('malformed')
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) return `[${value.map(v => canonicalJson(v === undefined ? null : v)).join(',')}]`
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>
    const keys = Object.keys(obj).filter(k => obj[k] !== undefined).sort()
    return `{${keys.map(k => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`
  }
  throw new CheckpointError('malformed')
}

export interface Binding {
  sessionId: string
  seq: number
  /** Lower-case hex of sha256(manifest.json bytes). */
  manifestSha256: string
}

export function assertBinding(b: Binding): void {
  if (typeof b.sessionId !== 'string' || !ID_PATTERN.test(b.sessionId)) throw new CheckpointError('malformed')
  if (!Number.isSafeInteger(b.seq) || b.seq < 0) throw new CheckpointError('malformed')
  if (typeof b.manifestSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(b.manifestSha256)) throw new CheckpointError('malformed')
}

/** The AAD of every segment and of the content-key envelope: `agx-ckpt/v1|<sessionId>|<seq>|<sha256 hex>`. */
export function checkpointAad(b: Binding): Uint8Array {
  assertBinding(b)
  return utf8(`${AAD_LABEL}|${b.sessionId}|${b.seq}|${b.manifestSha256}`)
}

/** The content key wrapped by the session's KMS-backed key (L2). `keyRef` is opaque to this library. */
export interface KmsEnvelope {
  kind: 'kms-l2'
  purpose: typeof KMS_PURPOSE
  /** `<sessionId>/<seq>`. */
  name: string
  keyRef: string
  /** base64. */
  wrappedCek: string
}

/** The content key sealed by HPKE (X25519) to one machine's envelope key. */
export interface DeviceEnvelope {
  kind: 'device'
  recipientKeyId: string
  /** base64 of the 32-byte ephemeral public key. */
  enc: string
  /** base64 of ciphertext ‖ tag. */
  ct: string
}

export type Envelope = KmsEnvelope | DeviceEnvelope

export interface Header extends Binding {
  v: 1
  alg: typeof ALG
  segment: typeof SEGMENT_BYTES
  compression: typeof COMPRESSION
  /** base64url of the 7-byte nonce prefix, random per checkpoint. */
  noncePrefix: string
  envelope: Envelope
}

/** magic ‖ uint32-BE(len) ‖ JCS(header). */
export function encodeHeader(h: Header): Uint8Array {
  validateHeader(h)
  const json = utf8(canonicalJson(h))
  if (json.length > HEADER_MAX_BYTES) throw new CheckpointError('malformed')
  const len = Buffer.alloc(4)
  len.writeUInt32BE(json.length)
  return concat([MAGIC, new Uint8Array(len), json])
}

/** How many bytes the header takes, once at least 12 are known; null if `buf` is too short to tell. */
export function headerLength(buf: Uint8Array): number | null {
  if (buf.length < MAGIC.length + 4) return null
  for (let i = 0; i < MAGIC.length; i++) {
    if (buf[i] !== MAGIC[i]) throw new CheckpointError(i === MAGIC.length - 1 ? 'unsupported' : 'malformed')
  }
  const n = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength).readUInt32BE(MAGIC.length)
  if (n < 2 || n > HEADER_MAX_BYTES) throw new CheckpointError('malformed')
  return MAGIC.length + 4 + n
}

/** Parses the header at the start of `buf` (which holds at least `headerLength(buf)` bytes). */
export function decodeHeader(buf: Uint8Array): Header {
  const total = headerLength(buf)
  if (total === null || buf.length < total) throw new CheckpointError('malformed')
  const text = Buffer.from(buf.buffer, buf.byteOffset + MAGIC.length + 4, total - MAGIC.length - 4).toString('utf8')
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { throw new CheckpointError('malformed') }
  validateHeader(parsed)
  // Only one encoding of a header is valid: the canonical one.
  if (canonicalJson(parsed) !== text) throw new CheckpointError('malformed')
  return parsed
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const onlyKeys = (o: Record<string, unknown>, keys: readonly string[]) => Object.keys(o).every(k => keys.includes(k))

export function validateHeader(h: unknown): asserts h is Header {
  if (!isObj(h)) throw new CheckpointError('malformed')
  if (h.v !== 1 || h.alg !== ALG || h.segment !== SEGMENT_BYTES || h.compression !== COMPRESSION) throw new CheckpointError('unsupported')
  if (!onlyKeys(h, ['v', 'alg', 'segment', 'compression', 'noncePrefix', 'sessionId', 'seq', 'manifestSha256', 'envelope'])) throw new CheckpointError('malformed')
  assertBinding(h as unknown as Binding)
  if (fromB64(h.noncePrefix, true).length !== NONCE_PREFIX_BYTES) throw new CheckpointError('malformed')
  const e = h.envelope
  if (!isObj(e)) throw new CheckpointError('malformed')
  if (e.kind === 'kms-l2') {
    if (!onlyKeys(e, ['kind', 'purpose', 'name', 'keyRef', 'wrappedCek'])) throw new CheckpointError('malformed')
    if (e.purpose !== KMS_PURPOSE || typeof e.name !== 'string' || typeof e.keyRef !== 'string' || e.keyRef.length === 0 || e.keyRef.length > 512) throw new CheckpointError('malformed')
    if (fromB64(e.wrappedCek).length === 0) throw new CheckpointError('malformed')
    if (e.name !== kmsName(h.sessionId as string, h.seq as number)) throw new CheckpointError('binding')
  } else if (e.kind === 'device') {
    if (!onlyKeys(e, ['kind', 'recipientKeyId', 'enc', 'ct'])) throw new CheckpointError('malformed')
    if (typeof e.recipientKeyId !== 'string' || e.recipientKeyId.length === 0 || e.recipientKeyId.length > 256) throw new CheckpointError('malformed')
    if (fromB64(e.enc).length !== 32 || fromB64(e.ct).length !== KEY_BYTES + TAG_BYTES) throw new CheckpointError('malformed')
  } else {
    throw new CheckpointError('unsupported')
  }
}

/** The KMS name of one checkpoint's key: `<sessionId>/<seq>`. */
export const kmsName = (sessionId: string, seq: number): string => `${sessionId}/${seq}`
