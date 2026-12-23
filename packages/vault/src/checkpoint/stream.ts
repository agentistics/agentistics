/**
 * The STREAM seal of agentistics-checkpoint/v1 (Hoang, Reyhanitabar, Rogaway, Vizár 2015), over
 * AES-256-GCM in 64 KiB segments. PURE: no I/O; the content key and the nonce prefix come from the caller.
 *
 *  - key    = HKDF-SHA256(ikm = CEK, no salt, info = "agx-ckpt/v1/stream"), 32 bytes
 *  - nonce  = noncePrefix (7) ‖ uint32-BE(counter) ‖ last flag (0x00, or 0x01 on the last segment)
 *  - AAD    = `checkpointAad(binding)`, the same for every segment (the place is in the nonce)
 *  - output = for each segment: ciphertext ‖ 16-byte tag. Every segment but the last holds exactly
 *    SEGMENT_BYTES of plaintext; the last holds 0..SEGMENT_BYTES. An empty payload is ONE empty last segment.
 *
 * Swapping, reordering or dropping a segment changes its counter; cutting the stream short leaves a
 * segment without the last flag at the end; forging the flag changes the nonce: all of them fail the tag.
 *
 * Opening yields each segment's plaintext only after its own tag checked, but a later segment can still
 * fail: what was yielded is provisional until the iterator finishes without throwing.
 */
import { createCipheriv, createDecipheriv, hkdfSync } from 'node:crypto'
import { CheckpointError, KEY_BYTES, NONCE_PREFIX_BYTES, PAYLOAD_MAX_BYTES, SEGMENT_BYTES, STREAM_KEY_INFO, TAG_BYTES, Rebuffer } from './format.ts'

export const SEALED_SEGMENT_BYTES = SEGMENT_BYTES + TAG_BYTES
const MAX_SEGMENTS = 0xffffffff

export interface StreamKey {
  cek: Uint8Array
  noncePrefix: Uint8Array
  aad: Uint8Array
  /** Plaintext ceiling, PAYLOAD_MAX_BYTES unless a caller (or a test) asks for less. */
  maxBytes?: number
}

function streamKey(cek: Uint8Array): Buffer {
  if (cek.length !== KEY_BYTES) throw new CheckpointError('key')
  return Buffer.from(hkdfSync('sha256', cek, new Uint8Array(0), STREAM_KEY_INFO, KEY_BYTES))
}

export function segmentNonce(prefix: Uint8Array, counter: number, last: boolean): Buffer {
  if (prefix.length !== NONCE_PREFIX_BYTES) throw new CheckpointError('malformed')
  if (!Number.isSafeInteger(counter) || counter < 0 || counter > MAX_SEGMENTS) throw new CheckpointError('too-large')
  const n = Buffer.alloc(12)
  n.set(prefix, 0)
  n.writeUInt32BE(counter, NONCE_PREFIX_BYTES)
  n[11] = last ? 1 : 0
  return n
}

function sealSegment(key: Buffer, k: StreamKey, counter: number, last: boolean, plain: Uint8Array): Uint8Array {
  const c = createCipheriv('aes-256-gcm', key, segmentNonce(k.noncePrefix, counter, last))
  c.setAAD(k.aad)
  return new Uint8Array(Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]))
}

function openSegment(key: Buffer, k: StreamKey, counter: number, last: boolean, sealed: Uint8Array): Uint8Array | null {
  if (sealed.length < TAG_BYTES) return null
  try {
    const d = createDecipheriv('aes-256-gcm', key, segmentNonce(k.noncePrefix, counter, last), { authTagLength: TAG_BYTES })
    d.setAAD(k.aad)
    d.setAuthTag(sealed.subarray(sealed.length - TAG_BYTES))
    return new Uint8Array(Buffer.concat([d.update(sealed.subarray(0, sealed.length - TAG_BYTES)), d.final()]))
  } catch {
    return null
  }
}

/** Seals a payload of any chunking into STREAM segments. Throws `too-large` past the ceiling. */
export async function* sealStream(plain: AsyncIterable<Uint8Array> | Iterable<Uint8Array>, k: StreamKey): AsyncGenerator<Uint8Array> {
  const key = streamKey(k.cek)
  const max = k.maxBytes ?? PAYLOAD_MAX_BYTES
  const buf = new Rebuffer()
  let counter = 0
  let total = 0
  for await (const piece of plain) {
    total += piece.length
    if (total > max) throw new CheckpointError('too-large')
    buf.push(piece)
    // Strictly more than a segment: only then is it certain this segment is not the last.
    while (buf.length > SEGMENT_BYTES) yield sealSegment(key, k, counter++, false, buf.take(SEGMENT_BYTES))
  }
  yield sealSegment(key, k, counter, true, buf.take(buf.length))
}

/** Opens STREAM segments (of any chunking). Refuses with `tampered`, `truncated`, `trailing` or `too-large`. */
export async function* openStream(sealed: AsyncIterable<Uint8Array> | Iterable<Uint8Array>, k: StreamKey): AsyncGenerator<Uint8Array> {
  const key = streamKey(k.cek)
  const max = k.maxBytes ?? PAYLOAD_MAX_BYTES
  const buf = new Rebuffer()
  let counter = 0
  for await (const piece of sealed) {
    buf.push(piece)
    while (buf.length > SEALED_SEGMENT_BYTES) {
      if ((counter + 1) * SEGMENT_BYTES > max) throw new CheckpointError('too-large')
      const unit = buf.take(SEALED_SEGMENT_BYTES)
      const plain = openSegment(key, k, counter, false, unit)
      if (plain === null) {
        // A whole last segment followed by more bytes: say so rather than "tampered".
        throw new CheckpointError(openSegment(key, k, counter, true, unit) !== null ? 'trailing' : 'tampered')
      }
      counter++
      yield plain
    }
  }
  const rest = buf.take(buf.length)
  if (rest.length < TAG_BYTES) throw new CheckpointError('truncated')
  const plain = openSegment(key, k, counter, true, rest)
  if (plain === null) {
    // A full segment that opens WITHOUT the last flag: the stream was cut right after it.
    throw new CheckpointError(rest.length === SEALED_SEGMENT_BYTES && openSegment(key, k, counter, false, rest) !== null ? 'truncated' : 'tampered')
  }
  if (counter * SEGMENT_BYTES + plain.length > max) throw new CheckpointError('too-large')
  yield plain
}
