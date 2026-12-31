/**
 * agentistics-checkpoint/v1 (RN.1): the sealed checkpoint of a session. Spec: `docs/checkpoint-format.md`.
 *
 * The files beside this one are kept byte-identical across every copy of the library, and each tests against
 * the same `checkpoint-v1-vectors.json`. Only this index is this copy's own: it plugs in this
 * package's HPKE (`../hpke.ts`) and node's zstd. Import it as `@agentistics/vault/checkpoint`; it is not
 * re-exported from the package root, whose names (`KEY_BYTES`, `TAG_BYTES`…) it would shadow.
 */
import type { KeyObject } from 'node:crypto'
import { pipeline, Readable, type Transform as NodeTransform } from 'node:stream'
import { createZstdCompress, createZstdDecompress } from 'node:zlib'
import { hpkeOpen, hpkeSeal, x25519PrivateFromRaw } from '../hpke.ts'
import type { CheckpointHpke } from './envelope.ts'
import type { Transform } from './checkpoint.ts'

export * from './format.ts'
export * from './stream.ts'
export * from './envelope.ts'
export * from './manifest.ts'
export * from './exclude.ts'
export * from './tar.ts'
export * from './checkpoint.ts'

export const checkpointHpke: CheckpointHpke = {
  seal: (spki, info, aad, plaintext, ephemeralRaw) =>
    hpkeSeal(spki, info, aad, plaintext, ephemeralRaw ? x25519PrivateFromRaw(ephemeralRaw) : undefined),
  open: (key: KeyObject, info, aad, sealed) => new Uint8Array(hpkeOpen(key, info, aad, sealed)),
}

function through(make: () => NodeTransform): Transform {
  return source => {
    const out = make()
    pipeline(Readable.from(source), out, err => { if (err) out.destroy(err) })
    return out
  }
}

export const zstdCompress: Transform = through(() => createZstdCompress())
export const zstdDecompress: Transform = through(() => createZstdDecompress())
