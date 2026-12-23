/**
 * The two envelopes of a checkpoint's content key (CEK). PURE: the KMS, the HPKE and the randomness are
 * injected, so this file reaches no network and no key store.
 *
 *  - `kms-l2`: the CEK wrapped through the injected `CheckpointKms` with purpose `runner/checkpoint` and name
 *    `<sessionId>/<seq>`. A hosted adapter wraps it under the session's data key, itself wrapped by a
 *    workspace key in a managed KMS; `localCheckpointKms` is the reference adapter for tests and vectors.
 *    Used for suspend/resume on a remote runner and for a machine sending to a remote runner.
 *  - `device`: the CEK sealed by HPKE (X25519, base mode, info "agx-ckpt/v1/device") to the destination
 *    machine's envelope key. Used between a person's machines (C13) and from a remote runner to a machine.
 *
 * Both bind the CEK to the checkpoint AAD, so an envelope lifted onto another checkpoint does not open.
 */
import { createCipheriv, createDecipheriv, hkdfSync, type KeyObject } from 'node:crypto'
import {
  CheckpointError, DEVICE_HPKE_INFO, KEY_BYTES, KMS_PURPOSE, TAG_BYTES, checkpointAad, concat, fromB64, kmsName, toB64, utf8,
  type Binding, type DeviceEnvelope, type Envelope, type KmsEnvelope,
} from './format.ts'

/** A source of random bytes. Production passes `crypto.randomBytes`; the vectors pass a fixed stream. */
export type Random = (n: number) => Uint8Array

export interface KmsContext {
  purpose: typeof KMS_PURPOSE
  /** `<sessionId>/<seq>`. */
  name: string
  /** The checkpoint AAD. An adapter MUST bind the wrap to it. */
  aad: Uint8Array
}

/** The KMS side of `kms-l2`. `keyRef` is whatever the adapter needs to find its key again (opaque here). */
export interface CheckpointKms {
  wrap(ctx: KmsContext, cek: Uint8Array): Promise<{ keyRef: string; wrapped: Uint8Array }>
  unwrap(ctx: KmsContext & { keyRef: string }, wrapped: Uint8Array): Promise<Uint8Array>
}

/** The HPKE each repo already has (RFC 9180 base mode, X25519/HKDF-SHA256/AES-128-GCM), as a port. */
export interface CheckpointHpke {
  seal(recipientSpkiB64: string, info: Uint8Array, aad: Uint8Array, plaintext: Uint8Array, ephemeralRaw?: Uint8Array): { enc: string; ct: string }
  open(recipientPrivate: KeyObject, info: Uint8Array, aad: Uint8Array, sealed: { enc: string; ct: string }): Uint8Array
}

export interface DeviceRecipient {
  /** The machine's envelope key id, as the directory lists it. */
  keyId: string
  /** base64 SPKI DER of its X25519 public key. */
  spkiB64: string
}

export interface DeviceKey {
  keyId: string
  privateKey: KeyObject
}

export type EnvelopeTarget =
  | { kind: 'kms-l2'; kms: CheckpointKms }
  | { kind: 'device'; hpke: CheckpointHpke; recipient: DeviceRecipient }

export type EnvelopeOpener =
  | { kind: 'kms-l2'; kms: CheckpointKms }
  | { kind: 'device'; hpke: CheckpointHpke; key: DeviceKey }

const kmsContext = (b: Binding): KmsContext => ({ purpose: KMS_PURPOSE, name: kmsName(b.sessionId, b.seq), aad: checkpointAad(b) })

export async function wrapCek(target: EnvelopeTarget, b: Binding, cek: Uint8Array, random: Random): Promise<Envelope> {
  if (cek.length !== KEY_BYTES) throw new CheckpointError('key')
  if (target.kind === 'kms-l2') {
    const ctx = kmsContext(b)
    const { keyRef, wrapped } = await target.kms.wrap(ctx, cek)
    const env: KmsEnvelope = { kind: 'kms-l2', purpose: KMS_PURPOSE, name: ctx.name, keyRef, wrappedCek: toB64(wrapped) }
    return env
  }
  // The ephemeral key comes from the injected randomness, so a fixed stream gives a fixed vector.
  const sealed = target.hpke.seal(target.recipient.spkiB64, utf8(DEVICE_HPKE_INFO), checkpointAad(b), cek, random(32))
  const env: DeviceEnvelope = { kind: 'device', recipientKeyId: target.recipient.keyId, enc: sealed.enc, ct: sealed.ct }
  return env
}

export async function unwrapCek(opener: EnvelopeOpener, env: Envelope, b: Binding): Promise<Uint8Array> {
  if (opener.kind !== env.kind) throw new CheckpointError('binding')
  let cek: Uint8Array
  if (env.kind === 'kms-l2' && opener.kind === 'kms-l2') {
    const ctx = kmsContext(b)
    if (env.purpose !== ctx.purpose || env.name !== ctx.name) throw new CheckpointError('binding')
    try {
      cek = await opener.kms.unwrap({ ...ctx, keyRef: env.keyRef }, fromB64(env.wrappedCek))
    } catch (e) {
      if (e instanceof CheckpointError) throw e
      throw new CheckpointError('key')
    }
  } else if (env.kind === 'device' && opener.kind === 'device') {
    if (env.recipientKeyId !== opener.key.keyId) throw new CheckpointError('binding')
    try {
      cek = opener.hpke.open(opener.key.privateKey, utf8(DEVICE_HPKE_INFO), checkpointAad(b), { enc: env.enc, ct: env.ct })
    } catch {
      throw new CheckpointError('key')
    }
  } else {
    throw new CheckpointError('binding')
  }
  if (cek.length !== KEY_BYTES) throw new CheckpointError('key')
  return cek
}

export const LOCAL_KMS_KEY_REF = 'local/v1'
const LOCAL_KMS_INFO = 'agx-ckpt/v1/local-kms'

/**
 * The reference `CheckpointKms`: AES-256-GCM under HKDF(kek, info = "agx-ckpt/v1/local-kms|<purpose>|<name>"),
 * a random 12-byte nonce, the checkpoint AAD. Output: nonce ‖ ciphertext ‖ tag. For tests, the vectors and
 * a local backend; production wraps through a managed KMS.
 */
export function localCheckpointKms(kek: Uint8Array, random: Random): CheckpointKms {
  if (kek.length !== KEY_BYTES) throw new CheckpointError('key')
  const keyFor = (ctx: KmsContext) => Buffer.from(hkdfSync('sha256', kek, new Uint8Array(0), `${LOCAL_KMS_INFO}|${ctx.purpose}|${ctx.name}`, KEY_BYTES))
  return {
    async wrap(ctx, cek) {
      const nonce = random(12)
      const c = createCipheriv('aes-256-gcm', keyFor(ctx), nonce)
      c.setAAD(ctx.aad)
      return { keyRef: LOCAL_KMS_KEY_REF, wrapped: concat([nonce, c.update(cek), c.final(), c.getAuthTag()]) }
    },
    async unwrap(ctx, wrapped) {
      if (ctx.keyRef !== LOCAL_KMS_KEY_REF || wrapped.length !== 12 + KEY_BYTES + TAG_BYTES) throw new CheckpointError('key')
      const d = createDecipheriv('aes-256-gcm', keyFor(ctx), wrapped.subarray(0, 12), { authTagLength: TAG_BYTES })
      d.setAAD(ctx.aad)
      d.setAuthTag(wrapped.subarray(wrapped.length - TAG_BYTES))
      return new Uint8Array(Buffer.concat([d.update(wrapped.subarray(12, wrapped.length - TAG_BYTES)), d.final()]))
    },
  }
}
